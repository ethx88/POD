import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import initSqlJs from 'sql.js';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const nativeFetch=globalThis.fetch;
const codec={encrypt:secret=>Buffer.from(secret),decrypt:bytes=>Buffer.from(bytes).toString()};
async function fixture(t) {
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-orders-boundary-'));let app=await startServer({dataDir,...codec});
 t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 return {get app(){return app;},dataDir,async restart(transform){await app.close();if(transform)await transform(dataDir);app=await startServer({dataDir,...codec});},api:(url,body,method='POST')=>nativeFetch(`http://127.0.0.1:${app.port}${url}`,{method,headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})})};
}
const shop={id:'shop',name:'Shop',domain:'fixture.myshopify.com'};
const order=(id,extra={})=>({id,name:`#${id}`,storeId:'shop',createdAt:'2026-10-08T00:00:00Z',...extra});
const proven=(id,extra={})=>order(id,{remoteId:'gid://shopify/Order/1',remoteStoreDomain:shop.domain,...extra});
test('direct store deletion atomically cascades late proven orders and keeps ambiguous or foreign history after restart',async t=>{
 const f=await fixture(t);await f.app.store.upsert('stores',shop);await f.app.store.setSecret('store','shop','fixture-token');
 const ambiguous=proven('array-gid',{remoteId:['gid://shopify/Order/1']}),normalized=proven('normalized',{remoteStoreDomain:'https://FIXTURE.myshopify.com/'}),old=proven('old'),late=proven('late'),foreign=proven('foreign',{remoteStoreDomain:'old.myshopify.com'}),legacy=order('legacy'),other=proven('other',{storeId:'other'});
 for(const value of [ambiguous,normalized,old,foreign,legacy,other])await f.app.store.upsert('orders',value);
 const scoped=f.app.store.forStoreIdentity(shop);const staleUiOrders=await f.app.store.list('orders');assert.ok(!staleUiOrders.some(value=>value.id==='late'));
 await f.app.store.upsert('orders',late);await f.app.store.upsert('orderRefreshes',{id:'checkpoint',storeId:'shop',identity:'private'});await f.app.store.upsert('remoteMaps',{id:'shop:product',storeId:'shop',productId:'product'});
 assert.equal((await f.api('/api/records/stores/shop',undefined,'DELETE')).status,200);
 assert.equal(await f.app.store.get('orders','late'),null);assert.equal(await f.app.store.get('orders','old'),null);assert.equal(await f.app.store.get('orders','normalized'),null);
 for(const value of [ambiguous,foreign,legacy,other])assert.deepEqual(await f.app.store.get('orders',value.id),value);
 assert.equal(await f.app.store.get('stores','shop'),null);assert.equal(await f.app.store.getSecret('store','shop'),null);assert.deepEqual(await f.app.store.list('orderRefreshes'),[]);assert.deepEqual(await f.app.store.list('remoteMaps'),[]);
 assert.throws(()=>scoped.commitOrderRefresh({id:'late-checkpoint',storeId:'shop'},null,late,null),{status:409});
 await f.restart();assert.equal(await f.app.store.get('orders','late'),null);for(const value of [ambiguous,foreign,legacy,other])assert.deepEqual(await f.app.store.get('orders',value.id),value);
});
test('public order writes reject malformed identities, truthy nonstring timestamps, line items and review states before persistence',async t=>{
 const f=await fixture(t);const invalid=[{id:'bad',createdAt:1},order('number',{createdAt:1}),order('name',{name:5}),order('store',{storeId:[]}),order('date',{createdAt:''}),order('review',{reviewStatus:'approved'}),order('lines',{lineItems:{}}),order('line',{lineItems:[null]}),order('quantity',{lineItems:[{quantity:-1}]}),order('attributes',{lineItems:[{customAttributes:{key:'x'}}]}),order('attribute-value',{lineItems:[{customAttributes:[{key:'x',value:4}]}]}),order('status',{financialStatus:{}})];
 for(const value of invalid){const response=await f.api('/api/records/orders',value);assert.equal(response.status,400,JSON.stringify(value));assert.equal(await f.app.store.get('orders',value.id),null);}
 await f.restart();assert.deepEqual(await f.app.store.list('orders'),[]);
});

test('valid manual and imported orders preserve nullable Shopify fields and partial review writes without timestamp normalization',async t=>{
 const f=await fixture(t);const manual=order('manual',{createdAt:'September 12, 2026',financialStatus:'CUSTOM_MERCHANT_STATE',fulfillmentStatus:null,lineItems:[{title:null,sku:'',quantity:0,product:null,variant:null,customAttributes:[{key:'Note',value:''}]}]});
 const imported=proven('imported',{reviewStatus:'new',lineItemsIncomplete:false,lineItems:[{id:'gid://shopify/LineItem/1',quantity:1,product:{id:'gid://shopify/Product/7'},variant:{id:'gid://shopify/ProductVariant/70'},customAttributes:[{key:'_pod_customization_token',value:'token_01234567890123456789012345678901'}]}]});
 for(const value of [manual,imported]){assert.equal((await f.api('/api/records/orders',value)).status,200);assert.deepEqual(await f.app.store.get('orders',value.id),value);}
 assert.equal((await f.api('/api/records/orders',{id:'imported',reviewStatus:'reviewed'})).status,200);assert.deepEqual(await f.app.store.get('orders','imported'),{...imported,reviewStatus:'reviewed'});
 const historical=order('historical',{createdAt:1});await f.app.store.upsert('orders',historical);await f.restart();assert.deepEqual(await f.app.store.get('orders','manual'),manual);assert.deepEqual(await f.app.store.get('orders','historical'),historical);
});
test('SQLite deletion failure rolls back store, credential, checkpoints, mappings and owned orders together',async t=>{
 const f=await fixture(t);await f.app.store.upsert('stores',shop);await f.app.store.setSecret('store','shop','fixture-token');const value=proven('owned');await f.app.store.upsert('orders',value);await f.app.store.upsert('orderRefreshes',{id:'checkpoint',storeId:'shop'});await f.app.store.upsert('remoteMaps',{id:'shop:p',storeId:'shop',productId:'p'});
 await f.restart(async dir=>{const SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')});const file=path.join(dir,'pod-studio.sqlite'),db=new SQL.Database(await fs.readFile(file));db.run("CREATE TRIGGER block_store_delete BEFORE DELETE ON records WHEN OLD.collection = 'stores' BEGIN SELECT RAISE(ABORT, 'fixture delete failure'); END");await fs.writeFile(file,Buffer.from(db.export()));db.close();});
 assert.equal((await f.api('/api/records/stores/shop',undefined,'DELETE')).status,500);assert.deepEqual(await f.app.store.get('stores','shop'),shop);assert.deepEqual(await f.app.store.get('orders','owned'),value);assert.equal(await f.app.store.getSecret('store','shop'),'fixture-token');assert.equal((await f.app.store.list('remoteMaps')).length,1);assert.equal((await f.app.store.list('orderRefreshes')).length,1);
 await f.restart();assert.deepEqual(await f.app.store.get('orders','owned'),value);assert.equal(await f.app.store.getSecret('store','shop'),'fixture-token');
});
test('persist acknowledgement failure restores the complete old store state without later export leakage',async t=>{
 const f=await fixture(t);await f.app.store.upsert('stores',shop);await f.app.store.setSecret('store','shop','fixture-token');const value=proven('owned');await f.app.store.upsert('orders',value);await f.app.store.upsert('orderRefreshes',{id:'checkpoint',storeId:'shop'});await f.app.store.upsert('remoteMaps',{id:'shop:p',storeId:'shop',productId:'p'});
 const rename=fs.rename;let failed=false;fs.rename=async(...args)=>{if(!failed&&String(args[1])===path.join(f.dataDir,'pod-studio.sqlite')){failed=true;throw Object.assign(Error('Fixture EIO'),{code:'EIO'});}return rename(...args);};
 let response;try{response=await f.api('/api/records/stores/shop',undefined,'DELETE');}finally{fs.rename=rename;}
 assert.equal(response.status,500);assert.deepEqual(await f.app.store.get('stores','shop'),shop);assert.deepEqual(await f.app.store.get('orders','owned'),value);assert.equal(await f.app.store.getSecret('store','shop'),'fixture-token');assert.equal((await f.app.store.list('remoteMaps')).length,1);assert.equal((await f.app.store.list('orderRefreshes')).length,1);
 const disk=await createStorage({dataDir:f.dataDir,...codec});assert.deepEqual(await disk.get('stores','shop'),shop);assert.deepEqual(await disk.get('orders','owned'),value);assert.equal(await disk.getSecret('store','shop'),'fixture-token');assert.equal((await disk.list('remoteMaps')).length,1);assert.equal((await disk.list('orderRefreshes')).length,1);await disk.close();
 await f.app.store.upsert('designs',{id:'recovery',title:'Unrelated acknowledgement'});await f.restart();assert.deepEqual(await f.app.store.get('stores','shop'),shop);assert.deepEqual(await f.app.store.get('orders','owned'),value);assert.equal(await f.app.store.getSecret('store','shop'),'fixture-token');assert.equal((await f.app.store.list('remoteMaps')).length,1);assert.equal((await f.app.store.list('orderRefreshes')).length,1);
 assert.equal((await f.api('/api/records/stores/shop',undefined,'DELETE')).status,200);await f.restart();assert.equal(await f.app.store.get('orders','owned'),null);assert.equal(await f.app.store.get('stores','shop'),null);assert.equal(await f.app.store.getSecret('store','shop'),null);
});

test('unchanged long historical strings remain reviewable while oversized new writes are rejected',async t=>{
 const f=await fixture(t),historical=proven('long',{name:'N'.repeat(300),createdAt:'Historical timestamp '.repeat(10),financialStatus:'Merchant status '.repeat(10),remoteStoreDomain:'https://FIXTURE.myshopify.com/',lineItems:[{title:'Title'.repeat(1100),customAttributes:[{key:'K'.repeat(300),value:'V'.repeat(51000)}]}]});
 await f.app.store.upsert('orders',historical);assert.equal((await f.api('/api/records/orders',{id:'long',reviewStatus:'reviewed'})).status,200);assert.deepEqual(await f.app.store.get('orders','long'),{...historical,reviewStatus:'reviewed'});
 assert.equal((await f.api('/api/records/orders',{...historical,id:'new-long'})).status,400);assert.equal((await f.api('/api/records/orders',{id:'long',name:historical.name+' changed'})).status,400);assert.deepEqual(await f.app.store.get('orders','long'),{...historical,reviewStatus:'reviewed'});
 await f.restart();assert.equal((await f.app.store.get('orders','long')).createdAt,historical.createdAt);
});

test('an actual inflight Shopify refresh cannot reinsert orders after the store cascade commits',async t=>{
 const f=await fixture(t);await f.app.store.upsert('stores',shop);await f.app.store.setSecret('store','shop','fixture-token');let entered,release;const started=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
 t.after(()=>{globalThis.fetch=nativeFetch;});
 globalThis.fetch=async(input,options)=>{if(!String(input).startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);entered();await blocked;return Response.json({data:{orders:{nodes:[{id:'gid://shopify/Order/99',name:'#99',createdAt:'2026-10-08T00:00:00Z',lineItems:{nodes:[],pageInfo:{hasNextPage:false}}}],pageInfo:{hasNextPage:false}}}});};
 const refreshing=f.api('/api/stores/shop/orders',{});await started;assert.equal((await f.api('/api/records/stores/shop',undefined,'DELETE')).status,200);release();assert.equal((await refreshing).status,409);assert.deepEqual(await f.app.store.list('orders'),[]);assert.deepEqual(await f.app.store.list('orderRefreshes'),[]);await f.restart();assert.deepEqual(await f.app.store.list('orders'),[]);
});
test('invalid order updates preserve the prior valid record and all its historical attributes',async t=>{
 const f=await fixture(t),valid=proven('stable',{reviewStatus:'reviewed',lineItems:[{title:'Artwork',quantity:1,customAttributes:[{key:'History',value:'immutable'}]}]});assert.equal((await f.api('/api/records/orders',valid)).status,200);
 for(const patch of [{createdAt:null},{updatedAt:1},{remoteUpdatedAt:{}},{remoteId:'123'},{remoteStoreDomain:'foreign.example'},{lineItemsIncomplete:1},{lineItems:[{quantity:1.5}]},{lineItems:[{product:{id:'invalid'}}]},{lineItems:[{customAttributes:[null]}]}]){assert.equal((await f.api('/api/records/orders',{id:valid.id,...patch})).status,400);assert.deepEqual(await f.app.store.get('orders',valid.id),valid);}
 await f.restart();assert.deepEqual(await f.app.store.get('orders',valid.id),valid);
});

test('empty optional string metadata stays reviewable after restart while malformed types are rejected',async t=>{
 const f=await fixture(t),value=order('empty-optionals',{total:'',currency:'',financialStatus:'',fulfillmentStatus:'',updatedAt:'',remoteUpdatedAt:''});
 assert.equal((await f.api('/api/records/orders',value)).status,200);assert.equal((await f.api('/api/records/orders',{id:value.id,reviewStatus:'reviewed'})).status,200);
 const reviewed={...value,reviewStatus:'reviewed'};assert.deepEqual(await f.app.store.get('orders',value.id),reviewed);
 for(const field of ['total','currency','financialStatus','fulfillmentStatus','updatedAt','remoteUpdatedAt']){assert.equal((await f.api('/api/records/orders',{id:value.id,[field]:1})).status,400);assert.deepEqual(await f.app.store.get('orders',value.id),reviewed);}
 await f.restart();assert.deepEqual(await f.app.store.get('orders',value.id),reviewed);
});
