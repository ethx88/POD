import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
import sharp from 'sharp';
import {publishRemoteTemplate} from '../server/storefront.mjs';
const require=createRequire(import.meta.url);
const SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')});
import {startServer} from '../server/index.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
const secret='original-session-only-shopify-secret';
async function fixture(t,{writer='setSecret',codec=false}={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round60-session-'));let corrupt=codec;
 const options=codec?{encrypt:value=>Buffer.from(value),decrypt:value=>{const text=Buffer.from(value).toString();if(corrupt&&text===secret)throw Error('Fixture old credential decrypt failure');return text;}}:{};
 let app=await startServer({dataDir:dir,...options});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const owner={id:'shop',name:'Store',domain:'fixture.myshopify.com'},product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'}),mapping={id:'shop:product',storeId:'shop',productId:'product',remoteId:'gid://shopify/Product/1'},history={id:'history',productId:'product'};
 if(writer==='setSecret'){await app.store.upsert('stores',owner);await app.store.setSecret('store','shop',secret);}else await app.store.upsertCredential('stores',owner,{secret,expectedRecord:null});
 const bytes=await sharp({create:{width:2,height:2,channels:4,background:'#2468ac'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'original.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 await app.store.upsert('products',product);await app.store.upsert('remoteMaps',mapping);await app.store.upsert('catalogBackups',history);
 const intent=state=>({id:'bridge-import-intent-session-proof',kind:'bridge-import-intent',state,productId:'product',shopifyBinding:{storeId:'shop',remoteProductId:mapping.remoteId},attachmentPhase:'attaching'});
 return {get app(){return app;},dir,owner,product,mapping,history,intent,asset,bytes,
 setCorrupt(value){corrupt=value;},
 async verifierRows(){const db=new SQL.Database(await fs.readFile(path.join(dir,'pod-studio.sqlite')));try{return db.exec('SELECT * FROM store_recovery_verifiers');}finally{db.close();}},
 async rewrite(sql){await app.close();const db=new SQL.Database(await fs.readFile(path.join(dir,'pod-studio.sqlite')));try{db.run(sql);await fs.writeFile(path.join(dir,'pod-studio.sqlite'),db.export());}finally{db.close();}app=await startServer({dataDir:dir,...options});},
 async restart({withoutCodec=false}={}){await app.close();app=await startServer({dataDir:dir,...(withoutCodec?{}:options)});},
 request(value){return fetch(`http://127.0.0.1:${app.port}/api/records/stores`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...owner,secret:value})});},
 async preserved(checkpoint){assert.deepEqual(await app.store.get('stores','shop'),owner);assert.deepEqual(await app.store.get('products','product'),product);assert.deepEqual(await app.store.get('remoteMaps',mapping.id),mapping);assert.deepEqual(await app.store.get('catalogBackups',history.id),history);assert.deepEqual(await app.store.get('customizations',checkpoint.id),checkpoint);assert.deepEqual(await fs.readFile(asset.path),bytes);}
 };
}
for(const writer of ['setSecret','upsertCredential'])for(const state of ['pending','known'])test(`session restart restores only recorded secret for ${state}, writer=${writer}`,async t=>{
 const f=await fixture(t,{writer}),intent=f.intent(state);await f.app.store.compareImportAttempt(intent);await f.restart();assert.equal(await f.app.store.getSecret('store','shop'),null);
 assert.equal((await f.request('different-session-secret')).status,409);assert.equal(await f.app.store.getSecret('store','shop'),null);await f.preserved(intent);
 const response=await f.request(secret);assert.equal(response.status,200,await response.text());assert.equal(await f.app.store.getSecret('store','shop'),secret);await f.preserved(intent);
 await f.restart();assert.equal((await f.request(secret)).status,200);await f.preserved(intent);
 assert.equal((await fs.readFile(path.join(f.dir,'pod-studio.sqlite'))).includes(Buffer.from(secret)),false);
});
for(const state of ['pending','known'])test(`private verifier restores original despite old codec failure, state=${state}`,async t=>{
 const f=await fixture(t,{codec:true}),intent=f.intent(state);f.setCorrupt(false);await f.app.store.compareImportAttempt(intent);await f.restart();f.setCorrupt(true);
 assert.equal((await f.request('different-session-secret')).status,409);
 const response=await f.request(secret);assert.equal(response.status,200,await response.text());f.setCorrupt(false);assert.equal(await f.app.store.getSecret('store','shop'),secret);await f.preserved(intent);await f.restart();await f.preserved(intent);
});
test('legacy session recovery without durable proof remains fail closed',async t=>{
 const f=await fixture(t),intent=f.intent('pending');await f.app.store.compareImportAttempt(intent);await f.rewrite('DELETE FROM store_recovery_verifiers');
 assert.equal((await f.request(secret)).status,409);assert.equal((await f.request('different-session-secret')).status,409);await f.preserved(intent);assert.equal(await f.app.store.getSecret('store','shop'),null);
});
test('verifier cannot authorize credentials for a different Shopify identity',async t=>{
 const f=await fixture(t),intent=f.intent('known');await f.app.store.compareImportAttempt(intent);
 await f.app.store.upsert('stores',{...f.owner,domain:'different.myshopify.com'});await f.restart();
 const record=await f.app.store.get('stores','shop');await assert.rejects(f.app.store.upsertCredential('stores',record,{secret,expectedRecord:record}),{status:409});assert.equal(await f.app.store.getSecret('store','shop'),null);
});
test('direct secret restoration preserves proof and blocks replacement or clearing during recovery',async t=>{
 const f=await fixture(t),intent=f.intent('known');await f.app.store.compareImportAttempt(intent);await f.restart();
 await assert.rejects(f.app.store.setSecret('store','shop','different-session-secret'),{status:409});await assert.rejects(f.app.store.clearSecret('store','shop'),{status:409});
 await assert.rejects(f.app.store.upsertCredential('stores',f.owner,{clearSecret:true,expectedRecord:f.owner}),{status:409});
 await f.app.store.setSecret('store','shop',secret);assert.equal(await f.app.store.getSecret('store','shop'),secret);await f.restart();assert.equal((await f.request(secret)).status,200);await f.preserved(intent);
});
for(const operation of ['clear','delete','identity'])test(`terminal ${operation} removes obsolete verifier`,async t=>{
 const f=await fixture(t),intent=f.intent('reconciled');await f.app.store.compareImportAttempt(intent);
 if(operation==='clear')await f.app.store.clearSecret('store','shop');
 if(operation==='delete')await f.app.store.delete('stores','shop');
 if(operation==='identity')await f.app.store.upsertCredential('stores',{...f.owner,domain:'different.myshopify.com'},{expectedRecord:f.owner});
 await f.restart();assert.equal((await f.verifierRows()).length,0);
});
test('private proof is absent from public state and contains no raw session credential',async t=>{
 const f=await fixture(t);await f.app.store.compareImportAttempt(f.intent('pending'));const rows=await f.verifierRows();assert.equal(rows[0].values.length,1);
 const body=await (await fetch(`http://127.0.0.1:${f.app.port}/api/state`)).text();assert.equal(body.includes('credential_identity'),false);assert.equal(body.includes(String(rows[0].values[0][4])),false);assert.equal(body.includes(String(rows[0].values[0][5])),false);assert.equal(body.includes(secret),false);
 assert.equal((await fs.readFile(path.join(f.dir,'pod-studio.sqlite'))).includes(Buffer.from(secret)),false);
});
test('failed durable verifier rotation restores previous proof and session secret',async t=>{
 const f=await fixture(t),rename=fs.rename;let failed=false;fs.rename=async(...args)=>{if(!failed&&String(args[1])===path.join(f.dir,'pod-studio.sqlite')){failed=true;throw Object.assign(Error('Fixture persistence failure'),{code:'EIO'});}return rename(...args);};
 try{await assert.rejects(f.app.store.setSecret('store','shop','different-session-secret'));}finally{fs.rename=rename;}
 assert.equal(await f.app.store.getSecret('store','shop'),secret);const intent=f.intent('pending');await f.app.store.compareImportAttempt(intent);await f.restart();assert.equal((await f.request('different-session-secret')).status,409);assert.equal((await f.request(secret)).status,200);await f.preserved(intent);
});
for(const operation of ['set','clear'])test(`direct store secret ${operation} fences publication before intent admission`,async t=>{
 const f=await fixture(t),original=globalThis.fetch;let release,entered;const held=new Promise(done=>entered=done),resume=new Promise(done=>release=done),requests=[];
 const product={...f.product,slots:[{id:'name',type:'text',label:'Name',required:false,x:.2,y:.2,width:.3,height:.1,fontSize:24,maxLength:100}]};await f.app.store.upsert('products',product);await f.app.store.upsert('remoteMaps',{...f.mapping,catalogVariantIds:{[product.catalog.variants[0].id]:'gid://shopify/ProductVariant/1'}});
 globalThis.fetch=async(url,options)=>{if(!String(url).startsWith('https://recovery.example.test'))return original(url,options);requests.push(new URL(url).pathname);if(String(url).endsWith('/import-attempt-capabilities')){entered();await resume;return Response.json({version:1,idempotentImport:true});}return Response.json({version:2,topArtworkReferences:true});};t.after(()=>{release();globalThis.fetch=original;});
 const publication=publishRemoteTemplate(f.app.store,product,{origin:'https://recovery.example.test',token:'disposable-storefront-secret-at-least32'},{storeId:'shop'}),rejected=assert.rejects(publication,{status:409});await held;
 if(operation==='set')await f.app.store.setSecret('store','shop','different-session-secret');else await f.app.store.clearSecret('store','shop');release();await rejected;assert.equal(requests.includes('/api/customize/admin/import-publish'),false);assert.equal((await f.app.store.list('customizations')).some(record=>record.kind==='bridge-import-intent'),false);
});
test('session restoration of encrypted credential without codec fences captured store work',async t=>{
 const f=await fixture(t,{codec:true}),intent=f.intent('pending');f.setCorrupt(false);await f.app.store.compareImportAttempt(intent);
 await f.restart({withoutCodec:true});assert.equal(await f.app.store.getSecret('store','shop'),null);
 const scoped=f.app.store.forStoreIdentity(f.owner),version=f.app.store.mutationVersion();scoped.assertStoreIdentity();
 await f.app.store.setSecret('store','shop',secret);assert.equal(f.app.store.mutationVersion(),version+1);assert.throws(()=>scoped.assertStoreIdentity(),{status:409});assert.equal(await f.app.store.getSecret('store','shop'),secret);await f.preserved(intent);
 await f.restart({withoutCodec:true});assert.equal((await f.request(secret)).status,200);await f.preserved(intent);
});
test('session replacement cannot resurrect encrypted old credential after codec returns',async t=>{
 const f=await fixture(t,{codec:true});f.setCorrupt(false);
 await f.restart({withoutCodec:true});const replacement='replacement-cross-codec-session-secret';await f.app.store.setSecret('store','shop',replacement);assert.equal(await f.app.store.getSecret('store','shop'),replacement);
 const intent=f.intent('known');await f.app.store.compareImportAttempt(intent);await f.restart();assert.equal(await f.app.store.getSecret('store','shop'),null);await f.preserved(intent);
 assert.equal((await f.request(secret)).status,409);assert.equal((await f.request(replacement)).status,200);assert.equal(await f.app.store.getSecret('store','shop'),replacement);await f.preserved(intent);
 await f.restart();assert.equal(await f.app.store.getSecret('store','shop'),replacement);await f.preserved(intent);
});
