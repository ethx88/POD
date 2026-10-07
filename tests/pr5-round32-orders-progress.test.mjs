import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.mjs';
const nativeFetch=globalThis.fetch;
const remoteOrder=id=>({id:`gid://shopify/Order/${id}`,name:`#${id}`,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',displayFinancialStatus:'PAID',displayFulfillmentStatus:'UNFULFILLED',currentTotalPriceSet:{shopMoney:{amount:'24',currencyCode:'USD'}},lineItems:{nodes:[],pageInfo:{hasNextPage:false}}});
async function fixture(t){const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-order-progress-'));let app=await startServer({dataDir});t.after(async()=>{globalThis.fetch=nativeFetch;await app.close();await fs.rm(dataDir,{recursive:true,force:true});});const shop={id:'shop',domain:'fixture.myshopify.com'};await app.store.upsert('stores',shop);await app.store.setSecret('store',shop.id,'fixture-token');return{get app(){return app;},shop,dataDir,refresh:()=>nativeFetch(`http://127.0.0.1:${app.port}/api/stores/shop/orders`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),async restart(){await app.close();app=await startServer({dataDir});await app.store.setSecret('store',shop.id,'fixture-token');}};}
test('actual order refresh bounds pages and completed-order writes instead of downloading every historical page',async t=>{
 const f=await fixture(t);let pages=0,writes=0;const upsert=f.app.store.upsert;
 f.app.store.upsert=async(collection,record,...args)=>{if(collection==='orders')writes++;return upsert(collection,record,...args);};
 globalThis.fetch=async(input,options)=>{if(!String(input).startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);const {variables}=JSON.parse(options.body);const page=Number(variables.after||0);pages++;return Response.json({data:{orders:{nodes:Array.from({length:20},(_,i)=>remoteOrder(page*20+i+1)),pageInfo:{hasNextPage:page<11,endCursor:String(page+1)}}}});};
 const response=await f.refresh();assert.equal(response.status,200,await response.clone().text());
 assert.ok(pages<=4,`historical pages read: ${pages}`);assert.ok(writes<=20,`completed order writes: ${writes}`);assert.ok((await f.app.store.list('orders')).length<=20);
});
test('history cursor survives restart while the recent lane imports new orders and preserves reviewed history',async t=>{
 const f=await fixture(t),pages=[];
 globalThis.fetch=async(input,options)=>{if(!String(input).startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);const {variables}=JSON.parse(options.body);pages.push(variables);const recent=variables.filter?.includes('updated_at');const page=Number(variables.after||0);return Response.json({data:{orders:{nodes:recent?[remoteOrder(1000)]:Array.from({length:20},(_,i)=>remoteOrder(page*20+i+1)),pageInfo:{hasNextPage:!recent&&page<2,endCursor:String(page+1)}}}});};
 assert.equal((await f.refresh()).status,200);await f.restart();
 assert.equal((await f.refresh()).status,200);assert.ok(await f.app.store.get('orders','shop:1000'));
 const reviewed={...remoteOrder(21),id:'shop:21',remoteId:'gid://shopify/Order/21',remoteStoreDomain:f.shop.domain,storeId:f.shop.id,reviewStatus:'reviewed'};await f.app.store.upsert('orders',reviewed);
 assert.equal((await f.refresh()).status,200);assert.equal(pages.at(-1).after,'1');assert.equal((await f.app.store.get('orders','shop:21')).reviewStatus,'reviewed');
 const checkpoints=await f.app.store.list('orderRefreshes');assert.equal(checkpoints.length,1);assert.equal(checkpoints[0].history.after,'2');
 const state=await nativeFetch(`http://127.0.0.1:${f.app.port}/api/state`);assert.equal((await state.json()).orderRefreshes,undefined);
});
test('throttle has one transport attempt and resumes the exact staged line cursor after SQLite restart',async t=>{
 const f=await fixture(t);let throttle=true;const calls=[];
 const lines=(start,count)=>Array.from({length:count},(_,index)=>({id:`line-${start+index}`,title:'Line',quantity:1,customAttributes:[]}));
 const order={...remoteOrder(1),lineItems:{nodes:lines(0,100),pageInfo:{hasNextPage:true,endCursor:'100'}}};
 globalThis.fetch=async(input,options)=>{if(!String(input).startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);const {query,variables}=JSON.parse(options.body);calls.push({query,variables});
  if(query.includes('PodStudioOrderResume'))return Response.json({data:{order}});
  if(query.includes('PodStudioOrderLineItems')){if(throttle&&variables.after==='300')return new Response('',{status:429,headers:{'retry-after':'0'}});const start=Number(variables.after);return Response.json({data:{order:{updatedAt:order.updatedAt,lineItems:{nodes:lines(start,100),pageInfo:{hasNextPage:start<500,endCursor:String(start+100)}}}}});}
  const recent=variables.filter?.includes('updated_at');return Response.json({data:{orders:{nodes:recent?[]:[order],pageInfo:{hasNextPage:false}}}});
 };
 assert.equal((await f.refresh()).status,500);assert.equal(calls.length,4);assert.equal(calls.filter(call=>call.variables.after==='300').length,1);assert.equal(await f.app.store.get('orders','shop:1'),null);
 const cp=(await f.app.store.list('orderRefreshes'))[0];assert.equal(cp.history.pending.pageInfo.endCursor,'300');await f.restart();throttle=false;
 for(let i=0;i<6&&!(await f.app.store.get('orders','shop:1'));i++){const before=calls.length;assert.equal((await f.refresh()).status,200);assert.ok(calls.length-before<=4);}
 const saved=await f.app.store.get('orders','shop:1');assert.equal(saved.lineItems.length,600);assert.equal(new Set(saved.lineItems.map(line=>line.id)).size,600);assert.equal(saved.lineItemsIncomplete,false);
 assert.equal(calls.filter(call=>call.variables.after==='100').length,1,'persisted line pages are not downloaded again');
});
test('foreign legacy and deterministic identity slots never overwrite old history and matching slots retry idempotently',async t=>{
 const f=await fixture(t);const {storeCredentialIdentity}=await import('../server/shopify.mjs'),crypto=await import('node:crypto');const digest=crypto.createHash('sha256').update(storeCredentialIdentity(f.shop)).digest('hex');
 const old={id:'shop:1',storeId:'shop',remoteId:'gid://shopify/Order/1',remoteStoreDomain:'old.myshopify.com',reviewStatus:'reviewed',lineItems:[{id:'historic'}]},occupied={...old,id:`shop:${digest}:1`,remoteStoreDomain:f.shop.domain,remoteId:'gid://shopify/Order/999'};
 await f.app.store.upsert('orders',old);await f.app.store.upsert('orders',occupied);
 globalThis.fetch=async(input,options)=>String(input).startsWith('https://fixture.myshopify.com/')?Response.json({data:{orders:{nodes:[remoteOrder(1)],pageInfo:{hasNextPage:false}}}}):nativeFetch(input,options);
 assert.equal((await f.refresh()).status,200);const imported=await f.app.store.get('orders',`shop:${digest}:1:1`);assert.ok(imported);assert.equal(imported.remoteStoreDomain,f.shop.domain);
 await f.restart();assert.equal((await f.refresh()).status,200);assert.equal((await f.app.store.list('orders')).length,3);
 assert.deepEqual(await f.app.store.get('orders',old.id),old);assert.deepEqual(await f.app.store.get('orders',occupied.id),occupied);
});
test('inflight store replacement rejects remote order writes and private cursor advancement',async t=>{
 const f=await fixture(t);globalThis.fetch=async(input,options)=>{if(!String(input).startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);await f.app.store.upsertCredential('stores',{...f.shop,domain:'new.myshopify.com'},{expectedRecord:f.shop});return Response.json({data:{orders:{nodes:[remoteOrder(1)],pageInfo:{hasNextPage:false}}}});};
 assert.equal((await f.refresh()).status,409);assert.deepEqual(await f.app.store.list('orders'),[]);assert.deepEqual(await f.app.store.list('orderRefreshes'),[]);
});
test('snapshot binding resolution is bounded and resumes all lines without publishing a partial order',async t=>{
 const f=await fixture(t);await f.app.store.setSecret('settings','storefront',JSON.stringify({url:'https://personal.example',secret:'fixture-admin-token-with-at-least-32-chars'}));let lookups=0,queries=0;
 const lines=Array.from({length:65},(_,i)=>({id:`line-${i}`,product:{id:'gid://shopify/Product/7'},variant:{id:'gid://shopify/ProductVariant/70'},customAttributes:[{key:'_pod_customization_token',value:`token_${String(i).padStart(32,'0')}`}]}));
 const order={...remoteOrder(1),lineItems:{nodes:lines,pageInfo:{hasNextPage:false}}};
 globalThis.fetch=async(input,options)=>{const url=String(input);if(url.startsWith('https://personal.example/')){lookups++;assert.ok(options.headers.authorization||options.headers.Authorization);return Response.json({id:`snapshot-${lookups}`,kind:'snapshot',template:{shopifyBinding:{storeId:'shop',remoteProductId:'gid://shopify/Product/7'},shopifyVariantId:'70',shopifyVariants:{'70':'variant'}}});}if(!url.startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);queries++;const {query,variables}=JSON.parse(options.body);if(query.includes('PodStudioOrderResume'))return Response.json({data:{order}});return Response.json({data:{orders:{nodes:variables.filter?.includes('updated_at')?[]:[order],pageInfo:{hasNextPage:false}}}});};
 for(let i=0;i<6&&!(await f.app.store.get('orders','shop:1'));i++){const before=lookups,graphBefore=queries;assert.equal((await f.refresh()).status,200);assert.ok(lookups-before<=32);assert.ok(queries-graphBefore<=4);if(lookups<65)assert.equal(await f.app.store.get('orders','shop:1'),null);}
 const saved=await f.app.store.get('orders','shop:1');assert.equal(saved.lineItems.length,65);assert.ok(saved.lineItems.every(line=>line.customizationSnapshotId));assert.equal(lookups,65);
});
test('lost completed-order acknowledgement resumes the durable page index without duplicate history',async t=>{
 const f=await fixture(t),commit=f.app.store.commitOrderRefresh;let lost=false,queries=0;
 f.app.store.commitOrderRefresh=async(...args)=>{const saved=await commit(...args);if(args[2]&&!lost){lost=true;throw Error('Fixture lost acknowledgement');}return saved;};
 globalThis.fetch=async(input,options)=>{if(!String(input).startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);queries++;const {variables}=JSON.parse(options.body);return Response.json({data:{orders:{nodes:variables.filter?.includes('updated_at')?[]:Array.from({length:20},(_,i)=>remoteOrder(i+1)),pageInfo:{hasNextPage:false}}}});};
 assert.equal((await f.refresh()).status,500);const cp=(await f.app.store.list('orderRefreshes'))[0];assert.equal(cp.history.page.index,1);assert.equal((await f.app.store.list('orders')).length,1);
 await f.restart();assert.equal((await f.refresh()).status,200);assert.equal((await f.refresh()).status,200);assert.equal((await f.app.store.list('orders')).length,20);assert.equal(queries,2,'remaining staged nodes require no repeated history query');
});
for(const kind of ['missing-page-info','repeated-cursor'])test(`malformed ${kind} fails closed and retry can read a corrected page`,async t=>{
 const f=await fixture(t);let bad=true;
 globalThis.fetch=async(input,options)=>{if(!String(input).startsWith('https://fixture.myshopify.com/'))return nativeFetch(input,options);const {variables}=JSON.parse(options.body);const recent=variables.filter?.includes('updated_at');return Response.json({data:{orders:{nodes:[],...(bad&&!recent?(kind==='missing-page-info'?{}:{pageInfo:{hasNextPage:true,endCursor:'same'}}):{pageInfo:{hasNextPage:false}})}}});};
 assert.equal((await f.refresh()).status,500);assert.deepEqual(await f.app.store.list('orders'),[]);bad=false;assert.equal((await f.refresh()).status,200);assert.equal((await f.refresh()).status,200);
});
test('occupied identity candidates fail closed without overwriting any foreign order',async t=>{
 const f=await fixture(t),crypto=await import('node:crypto'),{storeCredentialIdentity}=await import('../server/shopify.mjs');const digest=crypto.createHash('sha256').update(storeCredentialIdentity(f.shop)).digest('hex'),base=`shop:${digest}:1`;
 const records=['shop:1',base,...Array.from({length:63},(_,i)=>`${base}:${i+1}`)].map(id=>({id,storeId:'foreign',remoteId:'gid://shopify/Order/1',remoteStoreDomain:'foreign.myshopify.com',reviewStatus:'reviewed'}));for(const record of records)await f.app.store.upsert('orders',record);
 globalThis.fetch=async(input,options)=>String(input).startsWith('https://fixture.myshopify.com/')?Response.json({data:{orders:{nodes:[remoteOrder(1)],pageInfo:{hasNextPage:false}}}}):nativeFetch(input,options);
 assert.equal((await f.refresh()).status,409);for(const record of records)assert.deepEqual(await f.app.store.get('orders',record.id),record);
});

for (const kind of ['order-identity', 'line-items', 'null-line', 'attributes-type']) test(`invalid ${kind} node cannot poison a persisted page after upstream correction`, async t => {
 const f = await fixture(t); let bad = true, historyReads = 0;
 globalThis.fetch = async (input, options) => {
  if (!String(input).startsWith('https://fixture.myshopify.com/')) return nativeFetch(input, options);
  const {variables} = JSON.parse(options.body), recent = variables.filter?.includes('updated_at');
  if (!recent) historyReads++;
  const node = remoteOrder(2);
  if (bad && !recent) {if (kind === 'order-identity') node.id = 'malformed'; else if (kind === 'line-items') delete node.lineItems.pageInfo; else if (kind === 'null-line') node.lineItems.nodes = [null]; else node.lineItems.nodes = [{id:'line',customAttributes:{key:'bad'}}];}
  return Response.json({data:{orders:{nodes:recent ? [] : [remoteOrder(1),node],pageInfo:{hasNextPage:false}}}});
 };
 assert.equal((await f.refresh()).status,500);
 assert.ok(await f.app.store.get('orders','shop:1'), 'good completed order remains committed');
 const checkpoint = (await f.app.store.list('orderRefreshes'))[0];
 assert.equal(checkpoint.history.page,undefined); assert.equal(checkpoint.history.pending,undefined);
 bad = false; await f.restart();
 assert.equal((await f.refresh()).status,200); assert.equal((await f.refresh()).status,200);
 assert.ok(await f.app.store.get('orders','shop:2')); assert.equal((await f.app.store.list('orders')).length,2);
 assert.equal(historyReads,2,'corrected upstream page is fetched again');
});

test('concurrent refreshes serialize captured-identity checkpoints and preserve a concurrent merchant review', async t => {
 const f = await fixture(t); let entered, release; const started = new Promise(resolve => entered = resolve), blocked = new Promise(resolve => release = resolve); let first = true;
 globalThis.fetch = async (input, options) => {
  if (!String(input).startsWith('https://fixture.myshopify.com/')) return nativeFetch(input, options);
  const {variables} = JSON.parse(options.body);
  if (first) {first = false; entered(); await blocked;}
  return Response.json({data:{orders:{nodes:variables.filter?.includes('updated_at') ? [] : [remoteOrder(1)],pageInfo:{hasNextPage:false}}}});
 };
 const one = f.refresh(); await started; const two = f.refresh(); release();
 assert.equal((await one).status,200); assert.equal((await two).status,200);
 const checkpoint = (await f.app.store.list('orderRefreshes'))[0]; assert.equal(checkpoint.history.done,true); assert.equal(checkpoint.recent,null);
 const saved = await f.app.store.get('orders','shop:1'), expected = structuredClone(checkpoint);
 await f.app.store.upsert('orders',{...saved,reviewStatus:'reviewed'});
 await assert.rejects(f.app.store.commitOrderRefresh({...checkpoint,revision:checkpoint.revision+1},expected,{...saved,name:'stale'},saved),{code:'REVISION_CONFLICT'});
 assert.equal((await f.app.store.get('orders','shop:1')).reviewStatus,'reviewed'); assert.deepEqual((await f.app.store.list('orderRefreshes'))[0],expected);
 await f.restart(); assert.equal((await f.app.store.get('orders','shop:1')).reviewStatus,'reviewed');
});

test('actual domain replacement starts an independent window and preserves the old remote order across restart', async t => {
 const f = await fixture(t), domains = [];
 globalThis.fetch = async (input, options) => {
  if (!String(input).includes('.myshopify.com/')) return nativeFetch(input, options);
  domains.push(new URL(input).hostname);
  return Response.json({data:{orders:{nodes:[remoteOrder(1)],pageInfo:{hasNextPage:false}}}});
 };
 assert.equal((await f.refresh()).status,200);
 const old = await f.app.store.get('orders','shop:1');
 await f.app.store.upsert('orders',{...old,reviewStatus:'reviewed'});
 const current = await f.app.store.get('stores','shop');
 await f.app.store.upsertCredential('stores',{...current,domain:'replacement.myshopify.com'},{expectedRecord:current});
 await f.restart(); assert.equal((await f.refresh()).status,200);
 const orders = await f.app.store.list('orders'); assert.equal(orders.length,2);
 assert.deepEqual(await f.app.store.get('orders','shop:1'),{...old,reviewStatus:'reviewed'});
 const replacement = orders.find(order => order.remoteStoreDomain === 'replacement.myshopify.com');
 assert.ok(replacement); assert.notEqual(replacement.id,old.id); assert.equal(replacement.reviewStatus,undefined);
 assert.equal((await f.app.store.list('orderRefreshes')).length,2); assert.deepEqual(domains,[f.shop.domain,'replacement.myshopify.com']);
});
