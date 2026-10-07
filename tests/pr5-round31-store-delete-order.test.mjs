import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';

async function removeCallback(bindings) {
 const text=await fs.readFile(new URL('../src/pages/Connections.tsx',import.meta.url),'utf8'),source=ts.createSourceFile('Connections.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const page=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='StoresPage');
 let callback;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='remove')callback=node.getText(source);ts.forEachChild(node,visit);}visit(page);assert.ok(callback);
 const code=ts.transpileModule('const result='+callback,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return Function(...Object.keys(bindings),code+';return result;')(...Object.values(bindings));
}
async function fixture(t) {
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-store-delete-'));
 const secure={encrypt:value=>Buffer.from(value).toString('base64'),decrypt:value=>Buffer.from(value,'base64').toString()};
 let app=await startServer({dataDir,...secure});
 t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const shop={id:'store',name:'Selected store',domain:'selected.myshopify.com'},other={id:'other',name:'Other store',domain:'other.myshopify.com'};
 const orders=[{id:'first',storeId:shop.id},{id:'second',storeId:shop.id},{id:'unrelated',storeId:other.id}];
 const mapping={id:'store:product',storeId:shop.id,productId:'product',remoteId:'gid://shopify/Product/1'};
 await app.store.upsert('stores',shop);await app.store.setSecret('store',shop.id,'selected-secret');await app.store.upsert('remoteMaps',mapping);
 await app.store.upsert('stores',other);await app.store.setSecret('store',other.id,'other-secret');
 for(const order of orders)await app.store.upsert('orders',order);
 const notices=[],calls=[],state={orders},studio={ask(value){this.confirm=value.onConfirm;},refresh:async()=>{},notify:(message,options)=>notices.push({message,options})};
 const deleteRecord=async(collection,id)=>{calls.push([collection,id]);const response=await fetch(`http://127.0.0.1:${app.port}/api/records/${collection}/${id}`,{method:'DELETE'});const value=await response.json();if(!response.ok)throw Error(value.error);return value;};
 const remove=await removeCallback({studio,state,deleteRecord});
 const reopen=()=>createStorage({dataDir,...secure});
 return {get app(){return app;},shop,other,orders,mapping,notices,calls,remove,studio,reopen,async restart(){await app.close();app=await startServer({dataDir,...secure});}};
}
for(const failingId of ['first','second'])test(`failed child ${failingId} keeps parent credentials/maps retryable across SQLite restart`,async t=>{
 const f=await fixture(t),original=f.app.store.delete;
 f.app.store.delete=async(collection,id)=>{if(collection==='orders'&&id===failingId)throw Error('Fixture child delete failed');return original(collection,id);};
 f.remove(f.shop);await f.studio.confirm();
 assert.equal(f.notices.length,1);assert.equal(f.notices[0].options?.error,true);assert.match(f.notices[0].message,/Internal server error/);
 assert.equal(f.calls.some(([collection])=>collection==='stores'),false,'parent deletion must not be dispatched after a child failure');
 const snapshot=await f.reopen();try{
  assert.deepEqual(await snapshot.get('stores',f.shop.id),f.shop);assert.equal(await snapshot.getSecret('store',f.shop.id),'selected-secret');assert.deepEqual(await snapshot.get('remoteMaps',f.mapping.id),f.mapping);
  assert.deepEqual(await snapshot.get('orders',failingId),f.orders.find(order=>order.id===failingId));
  assert.equal(Boolean(await snapshot.get('orders','first')),failingId==='first');
  assert.deepEqual(await snapshot.get('orders','unrelated'),f.orders[2]);assert.equal(await snapshot.getSecret('store',f.other.id),'other-secret');
 }finally{await snapshot.close();}
 await f.restart();f.remove(f.shop);await f.studio.confirm();
 assert.equal(await f.app.store.get('stores',f.shop.id),null);assert.equal(await f.app.store.getSecret('store',f.shop.id),null);assert.equal(await f.app.store.get('remoteMaps',f.mapping.id),null);
 assert.equal(await f.app.store.get('orders','first'),null);assert.equal(await f.app.store.get('orders','second'),null);assert.deepEqual(await f.app.store.get('orders','unrelated'),f.orders[2]);
 assert.deepEqual(await f.app.store.get('stores',f.other.id),f.other);assert.equal(await f.app.store.getSecret('store',f.other.id),'other-secret');
 assert.equal(f.notices.at(-1).message,'Đã gỡ cửa hàng');assert.equal(f.notices.at(-1).options?.error,undefined);
 await f.restart();assert.equal(await f.app.store.get('stores',f.shop.id),null);assert.deepEqual(await f.app.store.get('orders','unrelated'),f.orders[2]);
});
test('successful actual deletion completes all cached children before the parent and preserves unrelated store identity',async t=>{
 const f=await fixture(t);f.remove(f.shop);await f.studio.confirm();
 assert.deepEqual(f.calls,[['orders','first'],['orders','second'],['stores','store']]);
 assert.equal(await f.app.store.get('stores','store'),null);assert.equal(await f.app.store.getSecret('store','store'),null);
 assert.deepEqual(await f.app.store.get('stores','other'),f.other);assert.equal(await f.app.store.getSecret('store','other'),'other-secret');
});
test('pending child delete retains the parent until its result settles and reports failure without orphaning orders',async t=>{
 const f=await fixture(t),original=f.app.store.delete;let release,entered;
 const gate=new Promise(resolve=>{release=resolve;}),entry=new Promise(resolve=>{entered=resolve;});
 f.app.store.delete=async(collection,id)=>{if(collection==='orders'&&id==='second'){entered();await gate;throw Error('Fixture deferred child failure');}return original(collection,id);};
 f.remove(f.shop);const work=f.studio.confirm();await entry;
 try {assert.deepEqual(await f.app.store.get('stores',f.shop.id),f.shop);assert.equal(await f.app.store.getSecret('store',f.shop.id),'selected-secret');assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);assert.equal(await f.app.store.get('orders','first'),null);assert.deepEqual(await f.app.store.get('orders','second'),f.orders[1]);assert.equal(f.calls.some(([collection])=>collection==='stores'),false);}
 finally {release();await work;}
 assert.equal(f.notices.length,1);assert.equal(f.notices[0].options?.error,true);assert.deepEqual(await f.app.store.get('stores',f.shop.id),f.shop);
});
