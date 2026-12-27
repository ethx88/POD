import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {getSurfaceConfig} from '../src/lib/product-surfaces.mjs';
const secret='round25-bowl-bridge-fixture-secret-32';
async function fixture(t){
 const repo=fileURLToPath(new URL('../',import.meta.url)),root=await fs.mkdtemp(path.join(os.tmpdir(),'pod-r25-bowl-'));
 for(const dir of ['server','shared','src/lib'])await fs.cp(path.join(repo,dir),path.join(root,dir),{recursive:true});
 await fs.symlink(path.join(repo,'node_modules'),path.join(root,'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
 for(const revision of [undefined,'pet-bowl-r2']){const config=getSurfaceConfig('pet-bowl','front',revision);for(const[field,color]of [['templateUrl','#808080'],['coverageLayerUrl','#ffffff'],['materialLayerUrl',revision?'#ff0000':'#00000000'],['shadowLayerUrl','#00000000']]){const file=path.join(root,'public',config[field]);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,await sharp({create:{width:640,height:320,channels:4,background:color}}).png().toBuffer());}}
 const {startServer}=await import(pathToFileURL(path.join(root,'server/index.mjs')).href),{startStorefrontServer}=await import(pathToFileURL(path.join(root,'server/storefront-cli.mjs')).href),{renderArtwork}=await import(pathToFileURL(path.join(root,'server/storefront.mjs')).href);
 const app=await startServer({dataDir:path.join(root,'desktop')}),remote=await startStorefrontServer({dataDir:path.join(root,'remote'),port:0,publicBaseUrl:'https://bowl.example',adminToken:secret,encryptionKey:'ab'.repeat(32)});
 const nativeFetch=globalThis.fetch,payloads=[];
 globalThis.fetch=async(url,options)=>{if(String(url).startsWith('https://bowl.example/')){if(String(url).endsWith('/import-publish'))payloads.push(JSON.parse(options.body));return nativeFetch(String(url).replace('https://bowl.example',`http://127.0.0.1:${remote.port}`),options);}return nativeFetch(url,options);};
 t.after(async()=>{globalThis.fetch=nativeFetch;await app.close();await remote.close();await fs.rm(root,{recursive:true,force:true});});
 await app.store.setSecret('settings','storefront',JSON.stringify({url:'https://bowl.example',secret}));
 const post=(base,route,body)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify(body)});
 const desktop=`http://127.0.0.1:${app.port}`,remoteBase=`http://127.0.0.1:${remote.port}`;
 return {root,app,remote,payloads,renderArtwork,create:p=>post(desktop,'/api/records/products',p),publish:id=>post(desktop,'/api/customize/publish',{productId:id}),import:p=>post(remoteBase,'/api/customize/admin/import-publish',{product:p,assets:{}}),snapshot:token=>post(remoteBase,'/api/customize/snapshots',{token,values:[]}),read:token=>post(remoteBase,'/api/customize/admin/snapshot',{token})};
}
function product(id,revision){return {id,title:id,kind:'pet-bowl',color:'#00ff00',price:20,status:'draft',sizes:['One size'],placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:320,exportHeight:320,slots:[{id:'photo',type:'image',label:'Photo',required:false,x:.2,y:.2,width:.3,height:.3,fit:'contain'}],...(revision?{templateAssetRevision:revision}:{})};}
async function json(response,status){assert.equal(response.status,status,await response.clone().text());return response.json();}

test('outbound catalog-less r2 bowl retains its revision through actual bridge and public snapshot renderer',async t=>{
 const f=await fixture(t),p=product('r2-bowl','pet-bowl-r2');await json(await f.create(p),200);
 const proofBytes=await sharp({create:{width:8,height:8,channels:4,background:'#3399ee'}}).png().toBuffer(),asset=await f.app.store.saveAsset({name:'approved.png',dataUrl:'data:image/png;base64,'+proofBytes.toString('base64')});
 const approval={id:'approved',productId:p.id,status:'approved',imageUrl:asset.url,templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',product:structuredClone(p)}};await f.app.store.upsert('mockups',approval);
 const saved=await f.app.store.get('products',p.id),published=await json(await f.publish(p.id),201);
 assert.equal(f.payloads.at(-1).product.templateAssetRevision,'pet-bowl-r2');
 const template=(await f.remote.store.list('customizations')).find(r=>r.kind==='template');assert.equal(template.template.product.templateAssetRevision,'pet-bowl-r2');assert.equal(template.template.product.catalog,undefined);
 const result=await json(await f.snapshot(published.token),201),preview=await fetch(result.previewUrl);assert.equal(preview.status,200);
 const actual=Buffer.from(await preview.arrayBuffer()),expected=await f.renderArtwork(f.app.store,{product:saved,slots:saved.slots},{});assert.deepEqual(actual,expected,'remote selects the same r2 immutable optical/source assets as the saved local product');
 const snapshots=(await f.remote.store.list('customizations')).filter(r=>r.kind==='snapshot');assert.equal(snapshots[0].template.product.templateAssetRevision,'pet-bowl-r2');
 assert.deepEqual(await f.app.store.get('mockups',approval.id),approval);assert.deepEqual(await fs.readFile(asset.path),proofBytes);assert.deepEqual(await f.app.store.get('products',p.id),saved);
});

test('inbound r2 and missing legacy revision stay distinct without rewriting old snapshots or image bytes',async t=>{
 const f=await fixture(t),legacy=product('legacy-bowl'),current=product('r2-bowl','pet-bowl-r2');
 const old=await json(await f.import(legacy),201),oldResult=await json(await f.snapshot(old.token),201),oldPreview=Buffer.from(await(await fetch(oldResult.previewUrl)).arrayBuffer());
 const oldSnapshot=(await f.remote.store.list('customizations')).find(r=>r.kind==='snapshot');
 const published=await json(await f.import(current),201),result=await json(await f.snapshot(published.token),201),preview=Buffer.from(await(await fetch(result.previewUrl)).arrayBuffer());
 assert.equal(preview.equals(oldPreview),false,'remote r2 snapshot must not render the legacy source');
 const records=await f.remote.store.list('customizations');assert.equal(records.find(r=>r.kind==='template'&&r.template.product.id===current.id).template.product.templateAssetRevision,'pet-bowl-r2');
 assert.notDeepEqual(preview,oldPreview,'captured r2 and absent legacy revision select different source assets');assert.deepEqual(await f.remote.store.get('customizations',oldSnapshot.id),oldSnapshot);
 assert.equal(Object.hasOwn(oldSnapshot.template.product,'templateAssetRevision'),false);assert.deepEqual(Buffer.from(await(await fetch(oldResult.previewUrl)).arrayBuffer()),oldPreview);
 const {createStorage}=await import('../server/storage.mjs'),reopened=await createStorage({dataDir:path.join(f.root,'remote')});
 try{assert.deepEqual(await reopened.get('customizations',oldSnapshot.id),oldSnapshot);const asset=await reopened.assetById(oldSnapshot.previewAssetId);assert.deepEqual(await fs.readFile(asset.path),oldPreview);}finally{await reopened.close();}
});

test('bridge rejects unsupported revision or kind without creating templates or assets',async t=>{
 const f=await fixture(t),before=await f.remote.store.list('customizations');
 for(const invalid of [{...product('invalid'),'templateAssetRevision':'unknown'},{...product('wrong-kind','pet-bowl-r2'),kind:'mug'}]){
  const response=await f.import(invalid);assert.equal(response.status,400,await response.clone().text());assert.deepEqual(await f.remote.store.list('customizations'),before);
 }
});
