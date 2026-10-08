import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import * as catalog from '../shared/catalog.mjs';
import * as print from '../shared/print-layout.mjs';
import * as readiness from '../shared/mockup-readiness.mjs';
import {startServer} from '../server/index.mjs';
const source=await fs.readFile(new URL('../src/pages/Products.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('Products.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function named(name,root=ast){let result;function visit(n){if(!result&&ts.isFunctionDeclaration(n)&&n.name?.text===name)result=n;ts.forEachChild(n,visit);}visit(root);assert.ok(result,name);return result;}
function execute(node,bindings){const code=ts.transpileModule(node.getText(ast).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;return Function(...Object.keys(bindings),code+';return '+node.name.text)(...Object.values(bindings));}
const React={createElement:(type,props,...children)=>({type,props:props||{},children})};
function elements(n){return n&&typeof n==='object'?[n,...(n.children||[]).flat(Infinity).flatMap(elements)]:[];}
function bindings(studio){const b={...catalog,...print,...readiness,React,Modal:'Modal',RefreshCw:'RefreshCw',useStudio:()=>studio,useState:value=>[value,()=>{}]};for(const name of ['stableSuffix','priceLabel','surfaceSummary','projectTypeUpdateGroups','variantsForTypeUpdate','priceRangeForType','typeUpdateVisualSignature','typeUpdateChangesVisualState'])b[name]=execute(named(name),b);return b;}
function product(){const p=catalog.createCatalogProduct(catalog.createProductType('tshirt','type'),{id:'design',title:'Design',imageUrl:''},{id:'product'});return p;}
function setup(p){const notices=[],opened=[],studio={state:{stores:[{id:'shop',name:'Shop'}],mockups:[]},notify:(...args)=>notices.push(args),openEditor:value=>opened.push(value)};const latest=structuredClone(p.catalog.typeSnapshot);latest.revision++;return {studio,latest,notices,opened,b:bindings(studio)};}
async function fixture(t){const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round47-overrides-'));let app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});return {get app(){return app;},async restart(){await app.close();app=await startServer({dataDir});},async save(record){const r=await fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(record)});assert.equal(r.status,200,await r.clone().text());return r.json();}};}
test('actual whole modal safely gates historical empty override and exposes explicit editor repair without writes or lost evidence',async t=>{
 const f=await fixture(t),p=product();p.storeOverrides={shop:{}};assert.equal(catalog.hasCatalogSnapshot(p),true);await f.app.store.upsert('products',p);
 const bytes=await sharp({create:{width:4,height:4,channels:4,background:'#aa3355'}}).png().toBuffer(),asset=await f.app.store.saveAsset({name:'history.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});const history={id:'history',productId:p.id,status:'approved',imageUrl:asset.url,templateRecipe:{product:structuredClone(p)}};await f.app.store.upsert('mockups',history);const backup={id:'catalog-v1',products:[structuredClone(p)],mockups:[history]};await f.app.store.upsert('catalogBackups',backup);
 const raw=await f.app.store.get('products',p.id),s=setup(raw);let closed=0;const before=JSON.stringify(raw),epoch=f.app.store.mutationVersion();const tree=execute(named('UpdateTypeModal'),s.b)({product:raw,latest:s.latest,onClose(){closed++;},onSaved(){throw Error('Must not save');}});
 const nodes=elements(tree),notice=nodes.find(n=>n.props.role==='alert');assert.ok(notice,'repair notice replaces unsafe projections');assert.match(notice.children.flat().join(''),/Nội dung & cửa hàng/);const button=nodes.find(n=>n.type==='button'&&n.children.some(c=>typeof c==='string'&&c.includes('Mở editor')));assert.ok(button);button.props.onClick();assert.equal(closed,1);assert.equal(s.opened[0],raw);assert.equal(JSON.stringify(raw),before);assert.equal(f.app.store.mutationVersion(),epoch);
 await f.restart();assert.deepEqual(await f.app.store.get('products',p.id),p);assert.deepEqual(await f.app.store.get('mockups',history.id),history);assert.deepEqual(await f.app.store.get('catalogBackups',backup.id),backup);assert.deepEqual(await fs.readFile(asset.path),bytes);
});
test('actual apply callback reports malformed override before pruning and does not save or mutate the historical record',async()=>{
 const p=product();p.storeOverrides={shop:{}};const s=setup(p),before=JSON.stringify(p);let saved=0;
 await execute(named('apply',named('UpdateTypeModal')),{...s.b,product:p,current:p.catalog.typeSnapshot,target:s.latest,palette:true,prices:true,surfaces:false,storePrices:{},missingForeignPrices:[],studio:s.studio,setBusy(){},saveRecord:async()=>saved++,onSaved(){}})();
 assert.equal(saved,0);assert.equal(JSON.stringify(p),before);assert.equal(s.notices.length,1);assert.match(s.notices[0][0],/Nội dung & cửa hàng/);assert.equal(s.notices[0][1].error,true);
});

test('shape-only gate covers unsafe historic containers while usable optional metadata and partial currency stay editable',async()=>{
 const cases=[false,42,'old',[],{shop:null},{shop:[]},{shop:'old'},{shop:{}},{shop:{currency:'USD'}},{shop:{currency:42,prices:{}}},{shop:{currency:'USD',prices:null}},{shop:{currency:'USD',prices:[]}},{shop:{currency:'USD',prices:'old'}},...['title','description','descriptionHtml'].map(key=>({shop:{currency:'USD',prices:{},[key]:{old:true}}}))];
 for(const overrides of cases){
  const p=product();p.storeOverrides=overrides;const before=JSON.stringify(p),s=setup(p);let saved=0;
  const tree=execute(named('UpdateTypeModal'),s.b)({product:p,latest:s.latest,onClose(){},onSaved(){}});assert.ok(elements(tree).some(n=>n.props.role==='alert'),JSON.stringify(overrides));
  await execute(named('apply',named('UpdateTypeModal')),{...s.b,product:p,current:p.catalog.typeSnapshot,target:s.latest,palette:true,prices:true,surfaces:false,storePrices:{},missingForeignPrices:[],studio:s.studio,setBusy(){},saveRecord:async()=>saved++,onSaved(){}})();
  assert.equal(saved,0);assert.match(s.notices[0][0],/Nội dung & cửa hàng/);assert.equal(JSON.stringify(p),before);
 }
 for(const overrides of [undefined,null,{}, {shop:{currency:'USD',prices:{},title:null,description:null,descriptionHtml:null}}, {shop:{currency:'US',prices:{}}}]){
  const p=product();p.storeOverrides=overrides;const s=setup(p),before=JSON.stringify(p);const tree=execute(named('UpdateTypeModal'),s.b)({product:p,latest:s.latest,onClose(){},onSaved(){}});assert.equal(elements(tree).some(n=>n.props.role==='alert'),false);assert.equal(tree.props.title,'Cập nhật từ Product Type');assert.equal(JSON.stringify(p),before);
 }
});

test('explicit API repair then actual type refresh preserves merchant metadata, zero prices, manual variants and raw history across restart',async t=>{
 const f=await fixture(t);await f.app.store.upsert('stores',{id:'shop',name:'Shop',domain:'fixture.myshopify.com',currency:'USD'});
 const p=product();p.storeOverrides={shop:{}};p.catalog.variants[0].price=37;p.catalog.variants[0].priceOverride=true;p.catalog.variants[0].cost=null;await f.app.store.upsert('products',p);
 const backup={id:'catalog-v1',products:[structuredClone(p)]};await f.app.store.upsert('catalogBackups',backup);
 const old=await f.app.store.get('products',p.id),raw=JSON.stringify(old),variantId=old.catalog.variants[0].id;
 const repaired=await f.save({...old,storeOverrides:{shop:{currency:'USD',prices:{[variantId]:0},title:'Merchant title',description:'Merchant description',descriptionHtml:'<p>Merchant HTML</p>',merchantNote:{keep:true}}}});
 assert.equal(JSON.stringify(old),raw);assert.deepEqual(await f.app.store.get('catalogBackups',backup.id),backup);
 const s=setup(repaired);s.latest.sizes.forEach(size=>{size.price=29;size.cost=8;});let saved,complete=0;
 await execute(named('apply',named('UpdateTypeModal')),{...s.b,product:repaired,current:repaired.catalog.typeSnapshot,target:s.latest,palette:true,prices:true,surfaces:true,storePrices:{},missingForeignPrices:[],studio:s.studio,setBusy(){},saveRecord:async(collection,next)=>{assert.equal(collection,'products');saved=await f.save(next);},onSaved(){complete++;}})();
 assert.ok(saved,JSON.stringify(s.notices));assert.equal(complete,1);assert.deepEqual(saved.storeOverrides,repaired.storeOverrides);assert.equal(saved.catalog.variants[0].id,variantId);assert.equal(saved.catalog.variants[0].price,37);assert.equal(saved.catalog.variants[0].priceOverride,true);assert.equal(saved.catalog.typeRevision,s.latest.revision);assert.equal(JSON.stringify(old),raw);
 await f.restart();assert.deepEqual(await f.app.store.get('products',p.id),saved);assert.deepEqual(await f.app.store.get('catalogBackups',backup.id),backup);
});
