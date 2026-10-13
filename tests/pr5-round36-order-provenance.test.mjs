import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
const codec={encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()};
async function fixture(t){const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-order-provenance-'));let app=await startServer({dataDir,...codec});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});return{get app(){return app;},dataDir,post:body=>fetch(`http://127.0.0.1:${app.port}/api/records/orders`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),async restart(){await app.close();app=await startServer({dataDir,...codec});}};}
const owned=(id='owned')=>({id,name:'#1',storeId:'shop',createdAt:'2026-10-08T00:00:00Z',remoteId:'gid://shopify/Order/1',remoteStoreDomain:'fixture.myshopify.com',lineItems:[{id:'line',customAttributes:[{key:'history',value:'immutable'}]}]});
test('exact legacy review patch preserves raw invalid required fields through retry and SQLite restart',async t=>{
 const f=await fixture(t),legacy={id:'legacy',name:'',storeId:[],createdAt:1,lineItems:{historical:'raw'}};await f.app.store.upsert('orders',legacy);
 assert.equal((await f.post({id:'legacy',reviewStatus:'reviewed'})).status,200);assert.deepEqual(await f.app.store.get('orders','legacy'),{...legacy,reviewStatus:'reviewed'});
 assert.equal((await f.post({id:'legacy',reviewStatus:'reviewed'})).status,200);assert.equal((await f.post({id:'legacy',reviewStatus:'new'})).status,200);await f.restart();assert.deepEqual(await f.app.store.get('orders','legacy'),{...legacy,reviewStatus:'new'});
 for(const patch of [{id:'legacy',reviewStatus:'approved'},{id:'legacy',reviewStatus:'reviewed',name:''},{id:'legacy',reviewStatus:'reviewed',extra:true},{id:'legacy'},{id:'new',reviewStatus:'reviewed'}]){assert.equal((await f.post(patch)).status,400);assert.deepEqual(await f.app.store.get('orders','legacy'),{...legacy,reviewStatus:'new'});}
});
test('public writes cannot change proven imported ownership or reassign its store-deletion scope',async t=>{
 const f=await fixture(t),record=owned();await f.app.store.upsert('orders',record);await f.app.store.upsert('stores',{id:'shop',name:'Shop',domain:record.remoteStoreDomain});
 for(const patch of [{storeId:'other'},{remoteId:'gid://shopify/Order/2'},{remoteStoreDomain:'other.myshopify.com'},{remoteId:null},{remoteStoreDomain:null},{storeId:'other',remoteId:'gid://shopify/Order/2',remoteStoreDomain:'other.myshopify.com'}]){assert.equal((await f.post({id:record.id,...patch})).status,409);assert.deepEqual(await f.app.store.get('orders',record.id),record);}
 assert.equal((await f.post({...record,name:'Updated label',reviewStatus:'reviewed'})).status,200);assert.equal((await f.post({id:record.id,reviewStatus:'new'})).status,200);await f.restart();assert.equal((await f.app.store.get('orders',record.id)).storeId,'shop');
 await f.app.store.delete('stores','shop');assert.equal(await f.app.store.get('orders',record.id),null);
});

test('old-domain and unchanged noncanonical imported provenance stay immutable while manual repairs remain explicit',async t=>{
 const f=await fixture(t),old={...owned('old'),remoteStoreDomain:'https://OLD.myshopify.com/'},manual={id:'manual',name:'#manual',storeId:'shop',createdAt:'2026-10-08'};await f.app.store.upsert('orders',old);await f.app.store.upsert('orders',manual);await f.app.store.upsert('stores',{id:'shop',name:'Shop',domain:'fixture.myshopify.com'});
 assert.equal((await f.post({id:'old',reviewStatus:'reviewed'})).status,200);assert.equal((await f.post({...old,name:'Old history',reviewStatus:'reviewed'})).status,200);const preserved={...old,name:'Old history',reviewStatus:'reviewed'};
 assert.equal((await f.post({id:'old',remoteStoreDomain:'fixture.myshopify.com'})).status,409);assert.deepEqual(await f.app.store.get('orders','old'),preserved);
 assert.equal((await f.post({id:'manual',storeId:'other'})).status,200);assert.equal((await f.app.store.get('orders','manual')).storeId,'other');
 const invalid={id:'repair',name:'',storeId:[],createdAt:1,lineItems:{legacy:true}};await f.app.store.upsert('orders',invalid);assert.equal((await f.post({id:'repair',name:'Repaired',storeId:'shop',createdAt:'2026-10-08',lineItems:[]})).status,200);
 await f.app.store.delete('stores','shop');assert.deepEqual(await f.app.store.get('orders','old'),preserved);await f.restart();assert.deepEqual(await f.app.store.get('orders','old'),preserved);
});
for(const action of ['import','delete'])test(`a delayed public review cannot overwrite the ${action} winner or resurrect cascaded history`,async t=>{
 const f=await fixture(t),original=owned();await f.app.store.upsert('orders',original);await f.app.store.upsert('stores',{id:'shop',name:'Shop',domain:original.remoteStoreDomain});
 const get=f.app.store.get;let entered,release,paused=false;const started=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
 f.app.store.get=async(collection,id)=>{const captured=await get(collection,id);if(collection==='orders'&&id===original.id&&!paused){paused=true;entered();await blocked;}return captured;};
 const request=f.post({id:original.id,reviewStatus:'reviewed'});await started;
 const winner={...original,name:'Latest remote import',lineItems:[...original.lineItems,{id:'new-line',title:'Imported'}]};
 if(action==='import')await f.app.store.commitOrderRefresh({id:'checkpoint',storeId:'shop'},null,winner,original);else await f.app.store.delete('stores','shop');
 release();assert.equal((await request).status,409);assert.deepEqual(await get('orders',original.id),action==='import'?winner:null);await f.restart();assert.deepEqual(await f.app.store.get('orders',original.id),action==='import'?winner:null);
});
test('create-only public CAS cannot overwrite a concurrently imported order with the same local ID',async t=>{
 const f=await fixture(t),get=f.app.store.get,winner=owned('new');let entered,release,paused=false;const started=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
 f.app.store.get=async(collection,id)=>{const captured=await get(collection,id);if(collection==='orders'&&id==='new'&&!paused){paused=true;entered();await blocked;}return captured;};
 const request=f.post({id:'new',name:'Manual create',storeId:'other',createdAt:'2026-10-08'});await started;await f.app.store.commitOrderRefresh({id:'checkpoint',storeId:'shop'},null,winner,null);release();assert.equal((await request).status,409);assert.deepEqual(await get('orders','new'),winner);await f.restart();assert.deepEqual(await f.app.store.get('orders','new'),winner);
});
test('public review persist failure restores old state without leaking to unrelated acknowledgement and retry preserves raw history',async t=>{
 const f=await fixture(t),record={id:'legacy',name:'',storeId:'shop',createdAt:1,lineItems:[{raw:'historical'}]};await f.app.store.upsert('orders',record);
 const rename=fs.rename;let failed=false;fs.rename=async(...args)=>{if(!failed&&String(args[1])===path.join(f.dataDir,'pod-studio.sqlite')){failed=true;throw Object.assign(Error('Fixture EIO'),{code:'EIO'});}return rename(...args);};
 let response;try{response=await f.post({id:record.id,reviewStatus:'reviewed'});}finally{fs.rename=rename;}
 assert.equal(response.status,500);assert.deepEqual(await f.app.store.get('orders',record.id),record);
 const disk=await createStorage({dataDir:f.dataDir,...codec});assert.deepEqual(await disk.get('orders',record.id),record);await disk.close();await f.app.store.upsert('designs',{id:'recovery',title:'Unrelated acknowledgement'});await f.restart();assert.deepEqual(await f.app.store.get('orders',record.id),record);assert.equal((await f.post({id:record.id,reviewStatus:'reviewed'})).status,200);await f.restart();assert.deepEqual(await f.app.store.get('orders',record.id),{...record,reviewStatus:'reviewed'});
});

for(const action of ['delete','identity-change'])test(`a new proven public order cannot commit after its captured live store ${action}`,async t=>{
 const f=await fixture(t),record=owned('new-proven');await f.app.store.upsert('stores',{id:'shop',name:'Shop',domain:record.remoteStoreDomain});const get=f.app.store.get;let entered,release,paused=false;const started=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
 f.app.store.get=async(collection,id)=>{const captured=await get(collection,id);if(collection==='orders'&&id===record.id&&!paused){paused=true;entered();await blocked;}return captured;};
 const request=f.post(record);await started;if(action==='delete')await f.app.store.delete('stores','shop');else {const owner=await get('stores','shop');await f.app.store.upsertCredential('stores',{...owner,domain:'replacement.myshopify.com'},{secret:'replacement-token',expectedRecord:owner});}release();assert.equal((await request).status,409);assert.equal(await get('orders',record.id),null);await f.restart();assert.equal(await f.app.store.get('orders',record.id),null);
});
