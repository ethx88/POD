import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct,createProductType,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {createStorage} from '../server/storage.mjs';
import {reconcileShopifyProduct} from '../server/shopify.mjs';
const nativeFetch=globalThis.fetch;
const codec={encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()};
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-reconcile-owner-'));let app=await startServer({dataDir:dir,...codec});t.after(async()=>{globalThis.fetch=nativeFetch;await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const owner={id:'shop',name:'Shop',domain:'fixture.myshopify.com'};await app.store.upsert('stores',owner);await app.store.setSecret('store',owner.id,'disposable-token');
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#2468ac'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'art.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
 const product={...createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'}),status:'ready'};await app.store.upsert('products',product);
 const proof={id:'proof',title:'Proof',productId:product.id,imageUrl:asset.url,status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(product)}};await app.store.upsert('mockups',proof);
 const mapping={id:'shop:product',storeId:owner.id,productId:product.id,remoteId:'gid://shopify/Product/1',handle:'established-handle',needsReconcile:true,pendingMedia:{old:{unresolved:true},owned:{filename:'owned.webp'}},catalogVariantIds:Object.fromEntries(product.catalog.variants.filter(v=>v.enabled).map((v,index)=>[v.id,`gid://shopify/ProductVariant/${index+1}`]))};await app.store.upsert('remoteMaps',mapping);
 const remote={id:mapping.remoteId,title:'Existing remote',handle:mapping.handle,updatedAt:'2026-10-08T00:00:00Z',status:'DRAFT',descriptionHtml:'',tags:[],options:[{id:'gid://shopify/ProductOption/1',name:'Color',optionValues:product.catalog.typeSnapshot.colors.map(color=>({name:color.name}))},{id:'gid://shopify/ProductOption/2',name:product.catalog.typeSnapshot.sizeLabel,optionValues:product.catalog.typeSnapshot.sizes.map(size=>({name:size.name}))}],variants:{nodes:product.catalog.variants.filter(v=>v.enabled).map((v,index)=>({id:`gid://shopify/ProductVariant/${index+1}`,price:String(v.price),selectedOptions:[{name:'Color',value:v.colorName},{name:product.catalog.typeSnapshot.sizeLabel,value:v.sizeName}]})),pageInfo:{hasNextPage:false}}};
 const request=(route,body,method='POST')=>nativeFetch(`http://127.0.0.1:${app.port}${route}`,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 return {dir,get app(){return app;},owner,product,proof,mapping,remote,asset,bytes,request,reconcile:()=>request('/api/stores/shop/reconcile',{productId:product.id,expectedRemoteUpdatedAt:remote.updatedAt}),async restart(){await app.close();app=await startServer({dataDir:dir,...codec});}};
}
function remoteFixture(t,f,{held=false}={}){
 const entered=deferred(),release=deferred(),calls=[];globalThis.fetch=async(url,options)=>{if(!String(url).startsWith('https://fixture.myshopify.com/'))return nativeFetch(url,options);const body=JSON.parse(options.body);calls.push(body);assert.ok(body.query.includes('PodStudioRemoteProduct'),'reconcile must not create or mutate a remote listing');entered.resolve();if(held)await release.promise;return Response.json({data:{product:f.remote}});};t.after(()=>release.resolve());return {entered,release,calls};
}
for(const mutation of ['delete','identical-recreate','identical-pair-recreate','edit','mapping-owner','mapping-same-remote','proof-change'])test(`reconcile cannot acknowledge stale mapping after held remote read and ${mutation}`,async t=>{
 const f=await fixture(t),remote=remoteFixture(t,f,{held:true}),pending=f.reconcile();await Promise.race([remote.entered.promise,pending.then(async response=>{throw Error('Missing barrier '+response.status+' '+await response.clone().text());})]);let product=f.product,mapping=f.mapping;
 if(['delete','identical-recreate','identical-pair-recreate'].includes(mutation)){assert.equal((await f.request('/api/records/products/product',undefined,'DELETE')).status,200);product=null;mapping=null;if(mutation!=='delete'){product=structuredClone(f.product);await f.app.store.upsert('products',product);}if(mutation==='identical-pair-recreate'){mapping=structuredClone(f.mapping);await f.app.store.upsert('remoteMaps',mapping);}}
 if(mutation==='edit'){product={...f.product,title:'Concurrent title',revision:f.product.revision+1};await f.app.store.upsert('products',product);}
 if(mutation==='mapping-owner'){mapping={...f.mapping,remoteId:'gid://shopify/Product/99',handle:'new-owner'};await f.app.store.upsert('remoteMaps',mapping);}
 if(mutation==='mapping-same-remote'){mapping={...f.mapping,reviewOwner:'New owner of same remote ID'};await f.app.store.upsert('remoteMaps',mapping);}
 if(mutation==='proof-change')await f.app.store.upsert('mockups',{...f.proof,title:'Concurrent proof'});
 remote.release.resolve();const response=await pending;assert.equal(response.status,409,await response.clone().text());assert.deepEqual(await f.app.store.get('products','product'),product);assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),mapping);assert.equal(remote.calls.length,1);assert.equal(f.remote.id,f.mapping.remoteId,'remote listing remains retained');
 await f.restart();assert.deepEqual(await f.app.store.get('products','product'),product);assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),mapping);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);assert.deepEqual(await f.app.store.get('mockups',f.proof.id),['delete','identical-recreate','identical-pair-recreate'].includes(mutation)?null:mutation==='proof-change'?{...f.proof,title:'Concurrent proof'}:f.proof);
});
test('unchanged reconciliation keeps established remote ownership and handle, clears unresolved media only, and survives restart',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,f);const response=await f.reconcile();assert.equal(response.status,200,await response.clone().text());assert.equal((await response.json()).reconciled,true);const mapping=await f.app.store.get('remoteMaps',f.mapping.id);assert.equal(mapping.remoteId,f.mapping.remoteId);assert.equal(mapping.handle,f.mapping.handle);assert.deepEqual(mapping.pendingMedia,{owned:f.mapping.pendingMedia.owned});assert.equal(mapping.needsReconcile,false);assert.deepEqual(mapping.catalogVariantIds,f.mapping.catalogVariantIds);assert.equal(remote.calls.length,1);await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps',mapping.id),mapping);assert.deepEqual(await f.app.store.get('products',f.product.id),f.product);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('reconciliation EIO restores old owned checkpoint; unrelated acknowledgement cannot leak it and explicit retry succeeds',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,f),rename=fs.rename;let failed=false;fs.rename=async(...args)=>{if(!failed&&args[1]===path.join(f.dir,'pod-studio.sqlite')){failed=true;throw Error('Fixture EIO');}return rename(...args);};let response;try{response=await f.reconcile();}finally{fs.rename=rename;}assert.equal(response.status,500);assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);const disk=await createStorage({dataDir:f.dir,...codec});try{assert.deepEqual(await disk.get('remoteMaps',f.mapping.id),f.mapping);}finally{await disk.close();}
 await f.app.store.upsert('designs',{id:'unrelated'});await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);assert.equal((await f.reconcile()).status,200);assert.equal(remote.calls.length,2);assert.equal((await f.app.store.get('remoteMaps',f.mapping.id)).remoteId,f.mapping.remoteId);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});

for(const replace of [false,true])test(`fieldless legacy mapping keeps its record ID and exact owner CAS replace=${replace}`,async t=>{
 const f=await fixture(t),legacy=structuredClone(f.mapping);delete legacy.storeId;delete legacy.productId;await f.app.store.upsert('remoteMaps',legacy);const remote=remoteFixture(t,f,{held:replace});const pending=f.reconcile();let winner;
 if(replace){await remote.entered.promise;winner={...legacy,storeId:f.owner.id,productId:f.product.id,reviewOwner:'Canonical owner'};await f.app.store.upsert('remoteMaps',winner);remote.release.resolve();}
 const response=await pending;assert.equal(response.status,replace?409:200,await response.clone().text());const mapping=await f.app.store.get('remoteMaps',legacy.id);if(replace)assert.deepEqual(mapping,winner);else{assert.equal(mapping.id,legacy.id);assert.equal(mapping.remoteId,legacy.remoteId);assert.equal(mapping.handle,legacy.handle);assert.equal(mapping.storeId,f.owner.id);assert.equal(mapping.productId,f.product.id);}
 await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps',legacy.id),mapping);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});

test('epoch is captured before queued reconcile lock admission and fresh retry preserves established ownership',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,f,{held:true}),storage=f.app.store.forStoreIdentity(f.owner),options={expectedRemoteUpdatedAt:f.remote.updatedAt};const first=reconcileShopifyProduct(f.owner,f.product,storage,options);await remote.entered.promise;const second=reconcileShopifyProduct(f.owner,f.product,storage,options),check=assert.rejects(second,error=>error.code==='REVISION_CONFLICT');remote.release.resolve();assert.equal((await first).reconciled,true);await check;const owned=await f.app.store.get('remoteMaps',f.mapping.id);assert.equal(owned.remoteId,f.mapping.remoteId);assert.equal(owned.handle,f.mapping.handle);assert.equal((await reconcileShopifyProduct(f.owner,f.product,storage,options)).reconciled,true);assert.equal(remote.calls.length,3);
});

test('observational reconcile has no local write and remote review timestamp mismatch cannot mutate ownership',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,f);let response=await f.request('/api/stores/shop/reconcile',{productId:f.product.id});assert.equal(response.status,200);assert.equal((await response.json()).remoteId,f.mapping.remoteId);assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);response=await f.request('/api/stores/shop/reconcile',{productId:f.product.id,expectedRemoteUpdatedAt:'2025-01-01T00:00:00Z'});assert.equal(response.status,409);assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);assert.equal(remote.calls.length,2);
});

for(const firstRead of ['stores','products'])test(`API captures reconcile epoch before held ${firstRead} read and identical owner recreation`,async t=>{
 const f=await fixture(t),remote=remoteFixture(t,f),get=f.app.store.get,entered=deferred(),release=deferred();let held=false;t.after(()=>release.resolve());
 f.app.store.get=async(...args)=>{const value=await get(...args);if(!held&&args[0]===firstRead&&args[1]===(firstRead==='stores'?f.owner.id:f.product.id)){held=true;entered.resolve();await release.promise;}return value;};
 const pending=f.reconcile();await entered.promise;
 if(firstRead==='stores'){await f.app.store.delete('stores',f.owner.id);await f.app.store.upsert('stores',structuredClone(f.owner));await f.app.store.setSecret('store',f.owner.id,'disposable-token');}
 else{await f.app.store.delete('products',f.product.id);await f.app.store.upsert('products',structuredClone(f.product));}
 await f.app.store.upsert('remoteMaps',structuredClone(f.mapping));release.resolve();const response=await pending;assert.equal(response.status,409,await response.clone().text());assert.deepEqual(await get('remoteMaps',f.mapping.id),f.mapping);assert.deepEqual(await get('products',f.product.id),f.product);assert.equal(remote.calls.length,1);await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});

test('API held pre-entry read with unchanged owner still acknowledges valid reconciliation',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,f),get=f.app.store.get,entered=deferred(),release=deferred();let held=false;t.after(()=>release.resolve());f.app.store.get=async(...args)=>{const value=await get(...args);if(!held&&args[0]==='products'&&args[1]===f.product.id){held=true;entered.resolve();await release.promise;}return value;};const pending=f.reconcile();await entered.promise;release.resolve();const response=await pending;assert.equal(response.status,200,await response.clone().text());assert.equal(remote.calls.length,1);assert.equal((await get('remoteMaps',f.mapping.id)).needsReconcile,false);assert.deepEqual(await get('products',f.product.id),f.product);
});
