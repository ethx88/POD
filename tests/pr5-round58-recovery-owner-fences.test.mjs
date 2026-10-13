import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
const oldConnection = {url: 'https://old.example.test', secret: 'old-token-abcdefghijklmnopqrstuvwxyz'};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const identity = value => hash(JSON.stringify([value.url, hash(value.secret)]));
const gate = () => {let resolve; const promise = new Promise(done => resolve = done); return {promise, resolve};};
async function fixture(t) {
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recovery-owner-'));
 let pause;
 const codec = {encrypt: async value => {if (pause && value.includes('new-token')) {pause.entered.resolve(); await pause.release.promise;} return Buffer.from(value);}, decrypt: value => Buffer.from(value).toString()};
 let app = await startServer({dataDir: dir, ...codec});
 t.after(async () => {await app.close(); await fs.rm(dir, {recursive:true, force:true});});
 await app.store.setSecret('settings', 'storefront', JSON.stringify(oldConnection));
 const product = createCatalogProduct(createProductType('tshirt'), {id:'design',title:'Recovery owner',imageUrl:''}, {id:'product'}), mapping = {id:'shop:product', storeId:'shop', productId:'product', remoteId:'gid://shopify/Product/1'}, backup = {id:'backup', productId:'product', title:'Preserved history'};
 await app.store.upsert('products', product); await app.store.upsert('remoteMaps', mapping); await app.store.upsert('catalogBackups', backup);
 const bytes = await sharp({create:{width:2,height:2,channels:4,background:'#123456'}}).png().toBuffer();
 const asset = await app.store.saveAsset({name:'owner.png', dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const intent = (state = 'pending', extra = {}) => ({id:'bridge-import-intent-owner',kind:'bridge-import-intent',productId:product.id,remoteIdentity:identity(oldConnection),state,dispatched:true,attemptId:'attempt',...extra});
 return {get app(){return app;}, product, mapping, backup, asset, bytes, intent,
 pauseEncryption(){pause={entered:gate(),release:gate()};return pause;},
 async restart(){await app.close(); app=await startServer({dataDir:dir,...codec});},
 request(route, body, method='POST'){return fetch(`http://127.0.0.1:${app.port}${route}`,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});},
 async preserved(expectedIntent){assert.deepEqual(await app.store.get('products', product.id),product);assert.deepEqual(await app.store.get('remoteMaps',mapping.id),mapping);assert.deepEqual(await app.store.get('catalogBackups',backup.id),backup);assert.deepEqual(await app.store.get('customizations',expectedIntent.id),expectedIntent);assert.deepEqual(JSON.parse(await app.store.getSecret('settings','storefront')),oldConnection);assert.deepEqual(await fs.readFile(asset.path),bytes);}
 };
}
for (const state of ['pending','known-bound']) test(`API preserves recovery owner for ${state} across reopen`,async t=>{
 const f=await fixture(t), intent=f.intent(state==='pending'?'pending':'known', state==='known-bound'?{shopifyBinding:{storeId:'shop',remoteProductId:f.mapping.remoteId},attachmentPhase:'staged'}:{});
 await f.app.store.compareImportAttempt(intent);
 for(const body of [{...oldConnection,url:'https://new.example.test'}, {...oldConnection,secret:'new-token-abcdefghijklmnopqrstuvwxyz'}]) {const response=await f.request('/api/storefront/connection',body);assert.equal(response.status,409,await response.text());}
 assert.equal((await f.request('/api/records/products/product',undefined,'DELETE')).status,409);
 assert.equal((await f.request('/api/storefront/connection',{url:oldConnection.url})).status,200);
 await f.preserved(intent);await f.restart();await f.preserved(intent);
});
for(const terminal of [{state:'reconciled'},{state:'known'},{state:'known',shopifyBinding:{storeId:'shop',remoteProductId:'gid://shopify/Product/1'},attachmentPhase:'active'}])test(`completed publication allows rotation and deletion ${JSON.stringify(terminal)}`,async t=>{
 const f=await fixture(t);await f.app.store.compareImportAttempt(f.intent(terminal.state,terminal));
 assert.equal((await f.request('/api/storefront/connection',{...oldConnection,secret:'new-token-abcdefghijklmnopqrstuvwxyz'})).status,200);
 assert.equal((await f.request('/api/records/products/product',undefined,'DELETE')).status,200);
});
test('credential rotation rechecks intent admitted while encryption awaits',async t=>{
 const f=await fixture(t), pause=f.pauseEncryption();
 const request=f.request('/api/storefront/connection',{...oldConnection,secret:'new-token-abcdefghijklmnopqrstuvwxyz'});await pause.entered.promise;
 const intent=f.intent();await f.app.store.compareImportAttempt(intent);pause.release.resolve();assert.equal((await request).status,409);await f.restart();await f.preserved(intent);
});
test('product deletion refuses an independently pending owner',async t=>{
 const f=await fixture(t), intent=f.intent();await f.app.store.compareImportAttempt(intent);
 assert.equal((await f.request('/api/records/products/product',undefined,'DELETE')).status,409);await f.restart();await f.preserved(intent);
});
test('product deletion rechecks an intent admitted while the API request is paused',async t=>{
 const f=await fixture(t), entered=gate(), release=gate(), remove=f.app.store.delete;
 f.app.store.delete=async(...args)=>{if(args[0]==='products'){entered.resolve();await release.promise;}return remove(...args);};
 const request=f.request('/api/records/products/product',undefined,'DELETE');await entered.promise;
 const intent=f.intent();await f.app.store.compareImportAttempt(intent);release.resolve();assert.equal((await request).status,409);await f.restart();await f.preserved(intent);
});
test('storage fencing also preserves session-only credentials',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'session-recovery-'));
 const {createStorage}=await import('../server/storage.mjs'), store=await createStorage({dataDir:dir});
 t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});
 await store.setSecret('settings','storefront',JSON.stringify(oldConnection));
 const intent={id:'bridge-import-intent-session',kind:'bridge-import-intent',state:'pending',productId:'product',remoteIdentity:identity(oldConnection)};
 await store.compareImportAttempt(intent);
 await assert.rejects(store.setSecret('settings','storefront',JSON.stringify({...oldConnection,secret:'new-token-abcdefghijklmnopqrstuvwxyz'})),{status:409});
 assert.equal((await store.setSecret('settings','storefront',JSON.stringify(oldConnection))).persisted,false);
 assert.deepEqual(JSON.parse(await store.getSecret('settings','storefront')),oldConnection);
});
for(const mutation of ['credential','product','store'])test(`publication rejects ${mutation} change before intent admission`,async t=>{
 const f=await fixture(t), {publishRemoteTemplate}=await import('../server/storefront.mjs'), entered=gate(), release=gate(), nativeFetch=globalThis.fetch, requests=[];
 const product={...f.product,slots:[{id:'name',type:'text',label:'Name',required:false,x:.2,y:.2,width:.3,height:.1,fontSize:24,maxLength:100}]};
 await f.app.store.upsert('products',product);
 if(mutation==='store'){await f.app.store.upsert('stores',{id:'shop',name:'Store',domain:'fixture.myshopify.com'});await f.app.store.setSecret('store','shop','disposable-token');await f.app.store.upsert('remoteMaps',{...f.mapping,catalogVariantIds:{[product.catalog.variants[0].id]:'gid://shopify/ProductVariant/1'}});}
 globalThis.fetch=async(url,options)=>{
  if(!String(url).startsWith(oldConnection.url))return nativeFetch(url,options);
  requests.push(new URL(url).pathname);
  if(String(url).endsWith('/import-attempt-capabilities')){entered.resolve();await release.promise;return Response.json({version:1,idempotentImport:true});}
  if(String(url).endsWith('/bridge-capabilities'))return Response.json({version:2,topArtworkReferences:true});
  return Response.json({token:'abcdefghijklmnopqrstuvwxyz0123456789',url:oldConnection.url+'/customize/abcdefghijklmnopqrstuvwxyz0123456789'});
 };
 t.after(()=>{release.resolve();globalThis.fetch=nativeFetch;});
 const publication=publishRemoteTemplate(f.app.store,product,{origin:oldConnection.url,token:oldConnection.secret},mutation==='store'?{storeId:'shop'}:{});
 // Install the rejection handler before the delayed mutation completes.
 const rejected=assert.rejects(publication,{status:409});await entered.promise;
 const response=mutation==='credential'?await f.request('/api/storefront/connection',{...oldConnection,secret:'new-token-abcdefghijklmnopqrstuvwxyz'}):await f.request(mutation==='store'?'/api/records/stores/shop':'/api/records/products/product',undefined,'DELETE');
 assert.equal(response.status,200);release.resolve();await rejected;
 assert.equal(requests.filter(route=>route==='/api/customize/admin/import-publish').length,0);
 assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='bridge-import-intent').length,0);
 await f.restart();assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='bridge-import-intent').length,0);
 assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);assert.deepEqual(await f.app.store.get('catalogBackups',f.backup.id),f.backup);
 if(mutation==='credential'){assert.deepEqual(await f.app.store.get('products',product.id),product);assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);}
 else if(mutation==='product'){assert.equal(await f.app.store.get('products',product.id),null);assert.equal(await f.app.store.get('remoteMaps',f.mapping.id),null);}
 else{assert.deepEqual(await f.app.store.get('products',product.id),product);assert.equal(await f.app.store.get('stores','shop'),null);assert.equal(await f.app.store.getSecret('store','shop'),null);assert.equal(await f.app.store.get('remoteMaps',f.mapping.id),null);}
});
for(const state of ['pending','known'])test(`store deletion preserves ${state} bound recovery ownership across reopen`,async t=>{
 const f=await fixture(t), owner={id:'shop',name:'Recovery store',domain:'fixture.myshopify.com'}, token='disposable-shopify-secret', intent=f.intent(state,{shopifyBinding:{storeId:'shop',remoteProductId:f.mapping.remoteId},attachmentPhase:'attaching'});
 await f.app.store.upsert('stores',owner);await f.app.store.setSecret('store','shop',token);await f.app.store.compareImportAttempt(intent);
 assert.equal((await f.request('/api/records/stores/shop',undefined,'DELETE')).status,409);
 await f.preserved(intent);assert.deepEqual(await f.app.store.get('stores','shop'),owner);assert.equal(await f.app.store.getSecret('store','shop'),token);
 await f.restart();await f.preserved(intent);assert.deepEqual(await f.app.store.get('stores','shop'),owner);assert.equal(await f.app.store.getSecret('store','shop'),token);
});
for(const terminal of [{state:'reconciled'},{state:'known',attachmentPhase:'active'}])test(`store deletion allows terminal bound publication ${terminal.state}`,async t=>{
 const f=await fixture(t);await f.app.store.upsert('stores',{id:'shop',name:'Store',domain:'fixture.myshopify.com'});await f.app.store.setSecret('store','shop','disposable-token');
 const intent=f.intent(terminal.state,{...terminal,shopifyBinding:{storeId:'shop',remoteProductId:f.mapping.remoteId}});await f.app.store.compareImportAttempt(intent);
 assert.equal((await f.request('/api/records/stores/shop',undefined,'DELETE')).status,200);
 await f.restart();assert.equal(await f.app.store.get('stores','shop'),null);assert.equal(await f.app.store.get('remoteMaps',f.mapping.id),null);assert.equal(await f.app.store.getSecret('store','shop'),null);assert.deepEqual(await f.app.store.get('products',f.product.id),f.product);assert.deepEqual(await f.app.store.get('customizations',intent.id),intent);
});
test('store deletion rechecks bound intent admitted while API preflight is paused',async t=>{
 const f=await fixture(t), owner={id:'shop',name:'Store',domain:'fixture.myshopify.com'}, token='disposable-token';
 await f.app.store.upsert('stores',owner);await f.app.store.setSecret('store','shop',token);
 const entered=gate(),release=gate(),remove=f.app.store.delete;
 f.app.store.delete=async(...args)=>{if(args[0]==='stores'){entered.resolve();await release.promise;}return remove(...args);};
 const request=f.request('/api/records/stores/shop',undefined,'DELETE');await entered.promise;
 const intent=f.intent('pending',{shopifyBinding:{storeId:'shop',remoteProductId:f.mapping.remoteId}});await f.app.store.compareImportAttempt(intent);release.resolve();assert.equal((await request).status,409);
 await f.restart();await f.preserved(intent);assert.deepEqual(await f.app.store.get('stores','shop'),owner);assert.equal(await f.app.store.getSecret('store','shop'),token);
});
