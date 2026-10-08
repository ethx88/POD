import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.mjs';
const nativeFetch = globalThis.fetch;
const line = i => ({id:`line-${i}`,product:{id:'gid://shopify/Product/7'},variant:{id:'gid://shopify/ProductVariant/70'},customAttributes:[{key:'_pod_customization_token',value:`token_${String(i).padStart(32,'0')}`}]});
const order = (id, lines) => ({id:`gid://shopify/Order/${id}`,name:`#${id}`,createdAt:'2020-01-01T00:00:00Z',updatedAt:'2020-01-01T00:00:00Z',lineItems:{nodes:lines,pageInfo:{hasNextPage:false}}});
async function fixture(t) {
 const dataDir = await fs.mkdtemp(path.join(os.tmpdir(),'pod-order-retry-')); let app = await startServer({dataDir});
 t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir,{recursive:true,force:true});});
 const shop = {id:'shop',domain:'fixture.myshopify.com'}; await app.store.upsert('stores',shop); await app.store.setSecret('store','shop','fixture-token');
 await app.store.setSecret('settings','storefront',JSON.stringify({url:'https://personal.example',secret:'fixture-admin-token-with-at-least-32-chars'}));
 const setup = async () => {await app.store.setSecret('store','shop','fixture-token'); await app.store.setSecret('settings','storefront',JSON.stringify({url:'https://personal.example',secret:'fixture-admin-token-with-at-least-32-chars'}));};
 return {get app(){return app;},shop,refresh:() => nativeFetch(`http://127.0.0.1:${app.port}/api/stores/shop/orders`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),async restart(){await app.close();app=await startServer({dataDir});await setup();}};
}
const binding = id => ({id:`snapshot-${id}`,kind:'snapshot',template:{shopifyBinding:{storeId:'shop',remoteProductId:'gid://shopify/Product/7'},shopifyVariantId:'70',shopifyVariants:{'70':'variant'}}});
test('unchanged historical order recovers transient snapshot transport failure after SQLite restart without history refetch',async t => {
 const f = await fixture(t); let outage = true, history = 0, lookups = 0;
 globalThis.fetch = async (input, options) => {
  if (String(input).startsWith('https://personal.example/')) {lookups++; return outage ? new Response('Unavailable',{status:503}) : Response.json(binding(1));}
  if (!String(input).includes('.myshopify.com/')) return nativeFetch(input,options);
  const {variables} = JSON.parse(options.body); const recent = variables.filter.includes('updated_at'); if(!recent)history++;
  return Response.json({data:{orders:{nodes:recent?[]:[order(1,[line(1)])],pageInfo:{hasNextPage:false}}}});
 };
 assert.equal((await f.refresh()).status,200); assert.equal((await f.app.store.get('orders','shop:1')).lineItems[0].customizationReviewReason,'snapshot_resolution_failed');
 const saved = await f.app.store.get('orders','shop:1'); await f.app.store.upsert('orders',{...saved,reviewStatus:'reviewed'});
 await f.restart(); outage = false; assert.equal((await f.refresh()).status,200);
 const recovered = await f.app.store.get('orders','shop:1'); assert.equal(recovered.lineItems[0].customizationSnapshotId,'snapshot-1'); assert.equal(recovered.lineItems[0].customizationReviewReason,undefined); assert.equal(recovered.reviewStatus,'reviewed'); assert.equal(history,1); assert.equal(lookups,2);
});

async function seedFailed(f, id, count) {
 const value = {id:`shop:${id}`,remoteId:`gid://shopify/Order/${id}`,remoteStoreDomain:f.shop.domain,storeId:'shop',name:`#${id}`,remoteUpdatedAt:'2020-01-01T00:00:00Z',lineItemsIncomplete:false,lineItems:Array.from({length:count},(_,i)=>({...line(i),customizationReviewReason:'snapshot_resolution_failed'}))};
 await f.app.store.upsert('orders',value); return value;
}
function mockRemote(handler, nodes = [], recentNodes = []) {
 globalThis.fetch = async (input, options) => {
  if (String(input).startsWith('https://personal.example/')) return handler(String(input),options);
  if (!String(input).includes('.myshopify.com/')) return nativeFetch(input,options);
  const {variables} = JSON.parse(options.body);
  return Response.json({data:{orders:{nodes:variables.filter.includes('updated_at')?recentNodes:nodes,pageInfo:{hasNextPage:false}}}});
 };
}
test('retry rotates past four outage tokens, preserves recent/history progress, and cleans its private cursor after recovery',async t => {
 const f = await fixture(t); await seedFailed(f,1,12); let outage = true; const looked = [];
 mockRemote(url => {const index = Number(decodeURIComponent(url.split('/').at(-1)).slice(6));looked.push(index);return outage && index < 4 ? new Response('Unavailable',{status:503}) : Response.json(binding(index));},[order(99,[])],[order(100,[])]);
 assert.equal((await f.refresh()).status,200); assert.ok(await f.app.store.get('orders','shop:99'),'history progresses during outage'); assert.deepEqual(looked,[0]);
 const deferred = await f.app.store.get('orders','shop:1'); assert.ok(deferred.lineItems.slice(0,4).every(item=>item.customizationReviewReason==='snapshot_resolution_failed'));
 assert.equal((await f.app.store.list('orderRefreshes'))[0].retry.progress['shop:1'].nextLine,4);
 await f.restart(); assert.equal((await f.refresh()).status,200); assert.deepEqual(looked.slice(1),[4,5,6,7]); assert.ok(await f.app.store.get('orders','shop:100'),'recent new orders progress during outage');
 const checkpoint = (await f.app.store.list('orderRefreshes'))[0]; assert.ok(checkpoint.retry.progress['shop:1']); assert.ok(!JSON.stringify(checkpoint.retry).includes('token_'));
 outage = false;
 for(let i=0;i<8 && Object.keys((await f.app.store.list('orderRefreshes'))[0].retry.progress).length;i++) assert.equal((await f.refresh()).status,200);
 const saved = await f.app.store.get('orders','shop:1'); assert.ok(saved.lineItems.every(item=>item.customizationSnapshotId && !item.customizationReviewReason)); assert.deepEqual((await f.app.store.list('orderRefreshes'))[0].retry.progress,{});
 const state = await (await nativeFetch(`http://127.0.0.1:${f.app.port}/api/state`)).json(); assert.equal(state.orderRefreshes,undefined);
});
test('definitive missing snapshots and invalid binding terminate retry instead of building an infinite backlog',async t => {
 const f = await fixture(t); await seedFailed(f,1,2); let lookups = 0;
 mockRemote(url => {lookups++;return url.endsWith('0'.repeat(32)) ? new Response('Missing',{status:404}) : Response.json({...binding(1),template:{...binding(1).template,shopifyBinding:{storeId:'foreign',remoteProductId:'gid://shopify/Product/7'}}});});
 assert.equal((await f.refresh()).status,200); const saved = await f.app.store.get('orders','shop:1'); assert.deepEqual(saved.lineItems.map(item=>item.customizationReviewReason),['snapshot_not_found','snapshot_store_mismatch']);
 for(let i=0;i<3;i++)assert.equal((await f.refresh()).status,200);assert.equal(lookups,2);assert.deepEqual((await f.app.store.list('orderRefreshes'))[0].retry.progress,{});
});
test('retry reservations share the 32 resolver and 20 complete-order budgets with historical imports',async t => {
 const f = await fixture(t); await seedFailed(f,1,10); await seedFailed(f,2,10); let lookups = 0,queries = 0,commits = 0;
 const commit = f.app.store.commitOrderRefresh; f.app.store.commitOrderRefresh = async (...args) => {if(args[2])commits++;return commit(...args);};
 globalThis.fetch = async (input,options) => {
  if(String(input).startsWith('https://personal.example/')){lookups++;return Response.json(binding(lookups));}
  if(!String(input).includes('.myshopify.com/'))return nativeFetch(input,options);queries++;
  return Response.json({data:{orders:{nodes:Array.from({length:20},(_,i)=>order(i+100,[line(i+100)])),pageInfo:{hasNextPage:false}}}});
 };
 assert.equal((await f.refresh()).status,200);assert.equal(lookups,26);assert.equal(commits,20);assert.ok(queries<=4);assert.equal((await f.app.store.list('orders')).length,20);
 const batch = await f.app.store.readOrderRefreshBatch('',14);assert.equal(batch.length,14);assert.ok(batch.every((value,index)=>!index||batch[index-1].id<value.id));await assert.rejects(f.app.store.readOrderRefreshBatch('',15));
});
test('CAS conflict preserves a merchant review winner and retries the association on a later refresh',async t => {
 const f = await fixture(t),original = await seedFailed(f,1,1),commit = f.app.store.commitOrderRefresh; let raced = false;
 mockRemote(()=>Response.json(binding(1)));
 f.app.store.commitOrderRefresh = async (...args) => {if(args[2]&&!raced){raced=true;await f.app.store.upsert('orders',{...original,reviewStatus:'reviewed'});}return commit(...args);};
 assert.equal((await f.refresh()).status,409);assert.deepEqual(await f.app.store.get('orders','shop:1'),{...original,reviewStatus:'reviewed'});assert.deepEqual(await f.app.store.list('orderRefreshes'),[]);
 assert.equal((await f.refresh()).status,200); const saved=await f.app.store.get('orders','shop:1');assert.equal(saved.reviewStatus,'reviewed');assert.equal(saved.lineItems[0].customizationSnapshotId,'snapshot-1');await f.restart();assert.equal((await f.app.store.get('orders','shop:1')).reviewStatus,'reviewed');
});
test('retry never associates foreign history and an inflight identity replacement rejects checkpoint and order writes',async t => {
 const f = await fixture(t),original=await seedFailed(f,1,1),foreign={...original,id:'foreign:1',storeId:'foreign',remoteStoreDomain:'foreign.myshopify.com'};await f.app.store.upsert('orders',foreign);let lookups=0;
 mockRemote(async()=>{lookups++;await f.app.store.upsertCredential('stores',{...f.shop,domain:'replacement.myshopify.com'},{expectedRecord:f.shop});return Response.json(binding(1));});
 assert.equal((await f.refresh()).status,409);assert.equal(lookups,1);assert.deepEqual(await f.app.store.get('orders','shop:1'),original);assert.deepEqual(await f.app.store.get('orders','foreign:1'),foreign);assert.deepEqual(await f.app.store.list('orderRefreshes'),[]);
});

test('bounded line scanning reaches a late failed line and prunes deleted cursor ownership',async t => {
 const f=await fixture(t),saved=await seedFailed(f,1,130);saved.lineItems=saved.lineItems.map((value,index)=>index===120?value:line(index));await f.app.store.upsert('orders',saved);let lookups=0;
 mockRemote(()=>{lookups++;return new Response('Unavailable',{status:503});});
 assert.equal((await f.refresh()).status,200);assert.equal(lookups,0,'first chunk inspects only 64 lines');
 await f.restart();assert.equal((await f.refresh()).status,200);assert.equal(lookups,1,'second chunk reaches line 120 without rescanning prefix');
 assert.ok((await f.app.store.list('orderRefreshes'))[0].retry.progress['shop:1']);await f.app.store.delete('orders','shop:1');
 assert.equal((await f.refresh()).status,200);assert.deepEqual((await f.app.store.list('orderRefreshes'))[0].retry.progress,{});
});
test('local storage errors propagate without terminal snapshot failure or cursor advancement',async t => {
 const f=await fixture(t),original=await seedFailed(f,1,1),getSecret=f.app.store.getSecret;let failed=false;
 f.app.store.getSecret=async(...args)=>{if(args[0]==='storefront-snapshot'&&!failed){failed=true;throw Error('Fixture local read fault');}return getSecret(...args);};
 mockRemote(()=>Response.json(binding(1)));assert.equal((await f.refresh()).status,500);assert.deepEqual(await f.app.store.get('orders','shop:1'),original);
 assert.equal((await f.refresh()).status,200);assert.equal((await f.app.store.get('orders','shop:1')).lineItems[0].customizationSnapshotId,'snapshot-1');
});
