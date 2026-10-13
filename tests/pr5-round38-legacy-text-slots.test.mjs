import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {constrainSurfacePlacement,layersForColor,layersFromLayout,resolveLayoutArtwork,resolvePrintSurface} from '../shared/print-layout.mjs';

const baseSlot={id:'name',type:'text',label:'Name',required:true,x:.2,y:.2,width:.5,height:.2};
async function fixture(t,rules) {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round38-slots-'));let app;
  t.after(async()=>{if(app)await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
  const store=await createStorage({dataDir});const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#aa4422'}}).png().toBuffer();
  const asset=await store.saveAsset({name:'history.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
  const raw={id:'legacy',title:'Legacy text slots',kind:'tshirt',color:'#ffffff',price:29,status:'draft',sizes:['S'],exportWidth:1800,exportHeight:2400,createdAt:'2026-10-08T00:00:00Z',artworkUrl:asset.url,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},slots:[{...baseSlot,...rules}],mockupIds:['history']};
  const history={id:'history',productId:raw.id,title:'History',imageUrl:asset.url,createdAt:raw.createdAt,templateRecipe:{version:2,product:structuredClone(raw)}};
  await store.upsert('products',raw);await store.upsert('mockups',history);await store.close();app=await startServer({dataDir});
  return {raw,history,asset,bytes,get app(){return app;},async restart(){await app.close();app=undefined;app=await startServer({dataDir});},post(route,body){return fetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});}};
}
async function evidence(f,backup){assert.deepEqual(await f.app.store.get('catalogBackups','catalog-v1'),backup);assert.deepEqual(await f.app.store.get('mockups','history'),f.history);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);}
const source=await fs.readFile(new URL('../src/pages/Customize.tsx',import.meta.url),'utf8');const ast=ts.createSourceFile('Customize.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function action(name,bindings){let found;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found=node;ts.forEachChild(node,visit);}visit(ast);assert.ok(found);const code=ts.transpileModule(`const action=${found.getText(ast)};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(bindings),code+'return action;')(...Object.values(bindings));}
function previewFor(product){return action('customizationArtwork',{constrainSurfacePlacement,layersForColor,layersFromLayout,resolveLayoutArtwork,resolvePrintSurface})(product);}
async function customize(f,product,operation='save',openPreview=false){let draft=product;const notices=[],requests=[],publications=[];const binding={product,preview:previewFor(product),previewError:'',slots:product.slots,busyRef:{current:false},storeId:'store',setBusy(){},setDraft(change){draft=typeof change==='function'?change(draft):change;},setPublished(){},studio:{refresh:async()=>{},notify:(message,options)=>notices.push({message,...options})},saveRecord:async(collection,payload)=>{requests.push(payload);const response=await f.post(`/api/records/${collection}`,payload);if(!response.ok)throw Error(await response.text());return response.json();},api:async(route,body)=>{const response=await f.post(route,body);if(!response.ok)throw Error(await response.text());const result=await response.json();publications.push(result);return result;}};await action(operation,binding)(openPreview);return {draft,notices,requests,publications};}

test('actual SQLite migration and unchanged metadata saves preserve historical optional text rules, backup, recipe and PNG',async t=>{
  for(const rules of [{},{fontSize:1000,maxLength:10000},{fontSize:null,maxLength:null},{fontSize:.5,maxLength:10000}]) {
    const f=await fixture(t,rules),backup=await f.app.store.get('catalogBackups','catalog-v1');let product=await f.app.store.get('products','legacy');assert.ok(product.catalog);assert.deepEqual(product.slots,f.raw.slots);await evidence(f,backup);
    const response=await f.post('/api/records/products',{...product,title:'Renamed metadata'});assert.equal(response.status,200,await response.clone().text());product=await response.json();assert.deepEqual(product.slots,f.raw.slots);
    await f.restart();assert.deepEqual((await f.app.store.get('products','legacy')).slots,f.raw.slots);await evidence(f,backup);
    const published=await f.post('/api/customize/publish',{productId:product.id});assert.equal(published.status,400,'old rules cannot bypass current public render guards');
  }
});
test('actual Customize Save materializes displayed missing defaults then publishes, while oversized rules require explicit repair',async t=>{
  for(const rules of [{},{fontSize:20},{maxLength:30},{fontSize:1000,maxLength:10000}]) {
    const f=await fixture(t,rules),backup=await f.app.store.get('catalogBackups','catalog-v1');let product=await f.app.store.get('products','legacy');const result=await customize(f,product,'save',true);
    if(rules.fontSize===1000){assert.ok(result.notices.some(item=>item.error),'oversized rules produce a repair notice');assert.equal(result.requests.length,0,'no silent clamp or metadata save before repair');assert.deepEqual(await f.app.store.get('products','legacy'),product);
      const repaired={...product,slots:[{...product.slots[0],fontSize:240,maxLength:500}]};const saved=await customize(f,repaired,'save',true);assert.ok(saved.notices.every(item=>!item.error),JSON.stringify(saved.notices));product=saved.draft;
    }else{assert.ok(result.notices.every(item=>!item.error),JSON.stringify(result.notices));assert.equal(result.requests[0].slots[0].fontSize,rules.fontSize??64);assert.equal(result.requests[0].slots[0].maxLength,rules.maxLength??24);product=result.draft;
      const token=new URL(result.publications[0].url).pathname.split('/').at(-1);const snapshot=await f.post('/api/customize/snapshots',{token,values:[{slotId:'name',value:'An'}]});assert.equal(snapshot.status,201,await snapshot.clone().text());const body=await snapshot.json();const png=await fetch(new URL(body.previewUrl,`http://127.0.0.1:${f.app.port}`));assert.equal(png.status,200);const metadata=await sharp(Buffer.from(await png.arrayBuffer())).metadata();assert.equal(metadata.format,'png');assert.ok(metadata.width>0&&metadata.height>0);}
    await f.restart();assert.deepEqual((await f.app.store.get('products','legacy')).slots,product.slots);await evidence(f,backup);
  }
});
test('compatibility does not grandfather edited, copied, malformed or new text slots',async t=>{
  const f=await fixture(t,{fontSize:1000,maxLength:10000});const product=await f.app.store.get('products','legacy');
  for(const slot of [{...product.slots[0],label:'Edited'},{...product.slots[0],id:'new'},{...product.slots[0],color:{}},{...baseSlot,fontSize:1001,maxLength:10000},{...baseSlot,fontSize:1000,maxLength:10001}]) {
    const response=await f.post('/api/records/products',{...product,slots:[slot]});assert.equal(response.status,400);assert.deepEqual(await f.app.store.get('products','legacy'),product);
  }
  for(const rules of [{},{fontSize:1000,maxLength:10000},{fontSize:null,maxLength:null}]){const response=await f.post('/api/records/products',{...f.raw,id:'new-product',slots:[{...baseSlot,...rules}]});assert.equal(response.status,400);assert.equal(await f.app.store.get('products','new-product'),null);}
});

test('actual Attach action adopts only missing displayed defaults and retains the busy guard through dispatch',async()=>{
  const product={id:'synced',status:'synced',slots:[{...baseSlot}]};const busyRef={current:false},requests=[],events=[];let draft=product;
  const run=action('attachToShopify',{product,preview:previewFor(product),previewError:'',slots:product.slots,storeId:'store',busyRef,setBusy:()=>{},setPublished:()=>{},setDraft:update=>{draft=update(draft);},studio:{refresh:async()=>{},notify:()=>{}},
    saveRecord:async(collection,payload)=>{assert.equal(busyRef.current,true);requests.push(payload);return {...payload,revision:2};},
    api:async(route,body)=>{assert.equal(busyRef.current,true);events.push([route,body]);return {ok:true,url:'https://example.test/customizer',mode:'remote'};},
  });await run();assert.equal(busyRef.current,false);assert.deepEqual(requests[0].slots,[{...baseSlot,fontSize:64,maxLength:24}]);assert.deepEqual(draft.slots,requests[0].slots);assert.deepEqual(product.slots,[baseSlot]);assert.deepEqual(events,[['/api/stores/store/customize',{productId:'synced'}]]);
});
test('old optional rule compatibility still rejects malformed historical rules and colors without mutations',async t=>{
  for(const rules of [{fontSize:1001,maxLength:10000},{fontSize:1000,maxLength:10001},{fontSize:'64',maxLength:24},{fontSize:64,maxLength:1.5},{fontSize:64,maxLength:24,color:{}}]) {
    const f=await fixture(t,rules),product=await f.app.store.get('products','legacy');const response=await f.post('/api/records/products',product);assert.equal(response.status,400);assert.deepEqual(await f.app.store.get('products','legacy'),product);
  }
});
