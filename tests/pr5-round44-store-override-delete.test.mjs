import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
async function fixture(t){const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round44-override-'));let app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});return {get app(){return app;},async restart(){await app.close();app=await startServer({dataDir});},async request(route,body){return fetch(`http://127.0.0.1:${app.port}${route}`,{method:body===undefined?'DELETE':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}};}
function product(id){const p=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id});p.storeOverrides={shop:{currency:'USD',prices:{}}};return p;}
async function shop(f){await f.app.store.upsert('stores',{id:'shop',name:'Shop',domain:'fixture.myshopify.com',currency:'USD'});}
function heldList(store,collection){const original=store.list.bind(store);let release,entered;const gate=new Promise(r=>release=r),hit=new Promise(r=>entered=r);let held=false;store.list=async name=>{const rows=await original(name);if(name===collection&&!held){held=true;entered();await gate;}return rows;};return {hit,release,restore(){store.list=original;}};}
test('product save cannot commit a store override after its validated store is deleted',async t=>{const f=await fixture(t);await shop(f);const p=product('save-after-delete');await f.app.store.upsert('productTypes',p.catalog.typeSnapshot);const hold=heldList(f.app.store,'stores');const save=f.request('/api/records/products',p);await hold.hit;let r=await f.request('/api/records/stores/shop');assert.equal(r.status,200);hold.release();r=await save;assert.equal(r.status,409,await r.clone().text());assert.equal(await f.app.store.get('products',p.id),null);await f.restart();assert.equal(await f.app.store.get('stores','shop'),null);assert.equal(await f.app.store.get('products',p.id),null);});
test('store delete rechecks usage after a concurrent product override commits',async t=>{const f=await fixture(t);await shop(f);const p=product('save-before-delete');await f.app.store.upsert('productTypes',p.catalog.typeSnapshot);const hold=heldList(f.app.store,'products');const deleting=f.request('/api/records/stores/shop');await hold.hit;let r=await f.request('/api/records/products',p);assert.equal(r.status,200,await r.clone().text());const saved=await r.json();hold.release();r=await deleting;assert.equal(r.status,409,await r.clone().text());assert.ok(await f.app.store.get('stores','shop'));await f.restart();assert.deepEqual(await f.app.store.get('products',p.id),saved);assert.ok(await f.app.store.get('stores','shop'));});

for(const mode of ['catalog-edit','legacy-create','legacy-edit'])test(`${mode} uses the same store-existence admission fence without replacing existing data`,async t=>{
 const f=await fixture(t);await shop(f);let p=product(mode);if(mode.startsWith('legacy')){delete p.catalog;delete p.revision;}let original=null;
 if(mode.endsWith('edit')){const initial={...p,storeOverrides:{}};await f.app.store.upsert('products',initial);original=await f.app.store.get('products',p.id);p={...original,storeOverrides:p.storeOverrides};}
 const hold=heldList(f.app.store,'stores'),saving=f.request('/api/records/products',p);await hold.hit;const removed=await f.request('/api/records/stores/shop');assert.equal(removed.status,200);hold.release();const response=await saving;assert.equal(response.status,409,await response.clone().text());assert.deepEqual(await f.app.store.get('products',p.id),original);
});

test('API store deletion ignores nonobject historical overrides, preserves foreign history and allows unrelated product writes',async t=>{
 const f=await fixture(t);await shop(f);const other={id:'other',domain:'foreign.myshopify.com'};await f.app.store.upsert('stores',other);
 await f.app.store.setSecret('store','shop','selected');await f.app.store.setSecret('store','other','foreign');
 const foreignOrder={id:'foreign-order',storeId:'shop',remoteStoreDomain:'old.myshopify.com',remoteId:'gid://shopify/Order/4'},ownedOrder={id:'owned-order',storeId:'shop',remoteStoreDomain:'fixture.myshopify.com',remoteId:'gid://shopify/Order/5'},foreignMap={id:'foreign-map',storeId:'other',productId:'foreign',remoteId:'gid://shopify/Product/7'};
 for(const order of [foreignOrder,ownedOrder])await f.app.store.upsert('orders',order);await f.app.store.upsert('remoteMaps',foreignMap);
 const raw=[{id:'array-history',storeOverrides:['shop']},{id:'string-history',storeOverrides:'shop'},{id:'null-history',storeOverrides:null}];for(const item of raw)await f.app.store.upsert('products',item);
 const r=await f.request('/api/records/stores/shop');assert.equal(r.status,200,await r.clone().text());assert.equal(await f.app.store.get('orders','owned-order'),null);assert.deepEqual(await f.app.store.get('orders','foreign-order'),foreignOrder);assert.deepEqual(await f.app.store.get('remoteMaps',foreignMap.id),foreignMap);assert.equal(await f.app.store.getSecret('store','other'),'foreign');
 for(const item of raw)assert.deepEqual(await f.app.store.get('products',item.id),item);
 const p=product('unrelated');p.storeOverrides={other:{currency:'USD',prices:{}}};await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const saved=await f.request('/api/records/products',p);assert.equal(saved.status,200,await saved.clone().text());
});

import {createStorage} from '../server/storage.mjs';
async function storageFixture(t){const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round44-admission-'));let store=await createStorage({dataDir,encrypt:v=>Buffer.from(v),decrypt:v=>Buffer.from(v).toString()});t.after(async()=>{await store.close();await fs.rm(dataDir,{recursive:true,force:true});});return {dataDir,get store(){return store;},async restart(){await store.close();store=await createStorage({dataDir,encrypt:v=>Buffer.from(v),decrypt:v=>Buffer.from(v).toString()});}};}
function heldPersist(f,{fail=false}={}){const original=fs.rename;let release,entered,held=false;const gate=new Promise(r=>release=r),hit=new Promise(r=>entered=r);fs.rename=async(...args)=>{if(!held&&args[1]===path.join(f.dataDir,'pod-studio.sqlite')){held=true;entered();await gate;if(fail)throw Object.assign(Error('Fixture EIO'),{code:'EIO'});}return original(...args);};return {hit,release,restore(){fs.rename=original;}};}
for(const first of ['delete','save'])test(`queued ${first} winner fences the opposite mutation at admission and survives restart`,async t=>{
 const f=await storageFixture(t);await f.store.upsert('stores',{id:'shop'});const p={id:'queued-product',revision:1,storeOverrides:{shop:{currency:'USD',prices:{}}}},hold=heldPersist(f);
 try{const winner=first==='delete'?f.store.delete('stores','shop',{requireUnusedStore:true}):f.store.upsertRevision('products',p,null,{requiredStoreIds:['shop']});await hold.hit;
 const loser=assert.rejects(first==='delete'?f.store.upsertRevision('products',p,null,{requiredStoreIds:['shop']}):f.store.delete('stores','shop',{requireUnusedStore:true}),e=>e.code==='REVISION_CONFLICT');hold.release();await winner;await loser;}finally{hold.release();hold.restore();}
 await f.restart();assert.equal(Boolean(await f.store.get('stores','shop')),first==='save');assert.equal(Boolean(await f.store.get('products',p.id)),first==='save');
});

test('failed admitted deletion rolls back SQL, credential, mappings and owned orders before a queued override winner',async t=>{
 const f=await storageFixture(t),shop={id:'shop',domain:'fixture.myshopify.com'},map={id:'owned-map',storeId:'shop',productId:'product',remoteId:'gid://shopify/Product/1'},order={id:'owned-order',storeId:'shop',remoteStoreDomain:shop.domain,remoteId:'gid://shopify/Order/1'};await f.store.upsert('stores',shop);await f.store.setSecret('store','shop','original');await f.store.upsert('remoteMaps',map);await f.store.upsert('orders',order);const version=f.store.mutationVersion(),hold=heldPersist(f,{fail:true}),p={id:'winner',revision:1,storeOverrides:{shop:{currency:'USD',prices:{}}}};
 try{const rejected=assert.rejects(f.store.delete('stores','shop',{requireUnusedStore:true}),/Fixture EIO/);await hold.hit;const winner=f.store.upsertRevision('products',p,null,{requiredStoreIds:['shop']});hold.release();await rejected;await winner;}finally{hold.release();hold.restore();}
 assert.ok(f.store.mutationVersion()>version);await f.restart();assert.deepEqual(await f.store.get('stores','shop'),shop);assert.deepEqual(await f.store.get('products','winner'),p);assert.deepEqual(await f.store.get('remoteMaps',map.id),map);assert.deepEqual(await f.store.get('orders',order.id),order);assert.equal(await f.store.getSecret('store','shop'),'original');
});
