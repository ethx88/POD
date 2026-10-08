import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
function gate(){let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};}
async function fixture(t,create=false){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round51-ready-')),app=await startServer({dataDir:dir}),bytes=await sharp({create:{width:8,height:8,channels:4,background:'#ff3355'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'proof.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product={id:'legacy',title:'Legacy',kind:'tshirt',color:'#ffffff',price:20,artworkUrl:asset.url,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:2400,sizes:['S'],createdAt:'2026-01-01T00:00:00Z',status:'draft',mockupIds:['proof','alternate']};
 const proof={id:'proof',title:'Proof',productId:product.id,status:'approved',imageUrl:asset.url,createdAt:'2026-01-01T00:00:00Z',templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',product:structuredClone(product)}};
 if(!create)await app.store.upsert('products',product);await app.store.upsert('mockups',proof);const backup={id:'immutable-history',products:[structuredClone(product)],mockups:[structuredClone(proof)]};await app.store.upsert('catalogBackups',backup);
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});const api=(route,body,method='POST')=>fetch(`http://127.0.0.1:${app.port}${route}`,{method,headers:{'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 return {dir,app,product,proof,backup,asset,bytes,api,async readback(expected){const reopened=await createStorage({dataDir:dir});try{assert.deepEqual(await reopened.get('products',product.id),expected);assert.deepEqual(await reopened.get('catalogBackups',backup.id),backup);assert.deepEqual(await fs.readFile(asset.path),bytes);}finally{await reopened.close();}}};
}
for(const create of [false,true])for(const action of ['revoke','delete'])test(`actual ${create?'new':'existing'} legacy Ready write rejects concurrent proof ${action} before queued commit`,async t=>{
 const f=await fixture(t,create),entered=gate(),release=gate(),method=create?'upsertRevision':'upsertSnapshot',write=f.app.store[method];let paused=false;
 f.app.store[method]=async(...args)=>{if(!paused&&args[0]==='products'&&args[1].status==='ready'){paused=true;entered.resolve();await release.promise;}return write(...args);};t.after(()=>release.resolve());
 assert.deepEqual((await deriveMockupApprovals(f.product,[f.proof],f.app.store)).mockupIds,['proof']);const pending=f.api('/api/records/products',{...f.product,status:'ready'});await entered.promise;
 const changed=action==='revoke'?await f.api('/api/records/mockups',{id:f.proof.id,status:'draft'}):await f.api('/api/records/mockups/'+f.proof.id,null,'DELETE');assert.equal(changed.status,200,await changed.clone().text());release.resolve();const response=await pending;assert.equal(response.status,409,await response.clone().text());
 const stored=await f.app.store.get('products',f.product.id);assert.deepEqual(stored,create?null:f.product);assert.equal((await deriveMockupApprovals(f.product,await f.app.store.list('mockups'),f.app.store)).mockupIds.length,0);await f.readback(stored);
});
function pauseReady(f, create = false) {
 const entered = gate(), release = gate(), method = create ? 'upsertRevision' : 'upsertSnapshot', write = f.app.store[method];
 let paused = false;
 f.app.store[method] = async (...args) => {
  if (!paused && args[0] === 'products' && args[1].status === 'ready') { paused = true; entered.resolve(); await release.promise; }
  return write(...args);
 };
 return {entered, release};
}
for (const create of [false, true]) test(`normal ${create ? 'new' : 'existing'} legacy Ready writes keep valid proof and durable bytes`, async t => {
 const f = await fixture(t, create), response = await f.api('/api/records/products', {...f.product, status: 'ready'});
 assert.equal(response.status, 200, await response.clone().text());
 const saved = await response.json(); assert.deepEqual(saved, {...f.product, status: 'ready'});
 assert.deepEqual((await deriveMockupApprovals(saved, await f.app.store.list('mockups'), f.app.store)).mockupIds, ['proof']);
 await f.readback(saved);
});
test('alternate proof preserves retry eligibility but cannot bypass captured approval epoch', async t => {
 const f = await fixture(t), alternate = {...f.proof, id: 'alternate'};
 await f.app.store.upsert('mockups', alternate);
 const {entered, release} = pauseReady(f), pending = f.api('/api/records/products', {...f.product, status: 'ready'});
 await entered.promise;
 try { assert.equal((await f.api('/api/records/mockups', {id: 'proof', status: 'draft'})).status, 200); }
 finally { release.resolve(); }
 assert.equal((await pending).status, 409);
 assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
 assert.deepEqual((await deriveMockupApprovals(f.product, await f.app.store.list('mockups'), f.app.store)).mockupIds, ['alternate']);
 const retry = await f.api('/api/records/products', {...f.product, status: 'ready'});
 assert.equal(retry.status, 200, await retry.clone().text()); await f.readback(await retry.json());
});
for (const create of [false, true]) test(`legacy ${create ? 'create' : 'whole-row'} CAS preserves concurrent merchant winner`, async t => {
 const f = await fixture(t, create), {entered, release} = pauseReady(f, create);
 const pending = f.api('/api/records/products', {...f.product, status: 'ready'}); await entered.promise;
 const winner = {...f.product, title: 'Merchant winner'};
 try { await f.app.store.upsert('products', winner); } finally { release.resolve(); }
 assert.equal((await pending).status, 409); await f.readback(winner);
});
test('storage queued snapshot guard observes approval mutation queued ahead of it', async t => {
 const f = await fixture(t), store = f.app.store, expectedMutationVersion = store.mutationVersion();
 // A durable write keeps the mutation queue occupied until its disk persistence settles.
 const blocker = store.upsert('catalogBackups', {id: 'queue-blocker'});
 const revocation = store.upsert('mockups', {...f.proof, status: 'draft'});
 assert.equal(store.mutationVersion(), expectedMutationVersion, 'queued proof mutation has not executed at snapshot entry');
 const ready = store.upsertSnapshot('products', {...f.product, status: 'ready'}, f.product, {expectedMutationVersion});
 const rejected = assert.rejects(ready, {code: 'REVISION_CONFLICT'});
 await blocker; await revocation; await rejected;
 assert.deepEqual(await store.get('products', f.product.id), f.product); await f.readback(f.product);
});
test('storage snapshot still enforces whole-row CAS independently of approval epoch', async t => {
 const f = await fixture(t), store = f.app.store, winner = {...f.product, title: 'Changed before snapshot'};
 await store.upsert('products', winner);
 await assert.rejects(store.upsertSnapshot('products', {...f.product, status: 'ready'}, f.product, {expectedMutationVersion: store.mutationVersion()}), {code: 'REVISION_CONFLICT'});
 await f.readback(winner);
});
test('snapshot epoch option distinguishes explicit zero from omitted legacy option', async t => {
 const f = await fixture(t), store = f.app.store;
 assert.ok(store.mutationVersion() > 0);
 await assert.rejects(store.upsertSnapshot('products', {...f.product, status: 'ready'}, f.product, {expectedMutationVersion: 0}), {code: 'REVISION_CONFLICT'});
 assert.deepEqual(await store.get('products', f.product.id), f.product);
 const edited = {...f.product, title: 'Legacy draft edit'};
 assert.deepEqual(await store.upsertSnapshot('products', edited, f.product), edited);
 await f.readback(edited);
});
test('legacy non-Ready metadata save is not fenced by unrelated approval mutation', async t => {
 const f = await fixture(t), entered = gate(), release = gate(), write = f.app.store.upsertSnapshot;
 f.app.store.upsertSnapshot = async (...args) => { entered.resolve(); await release.promise; return write(...args); };
 const edited = {...f.product, title: 'Draft metadata'}, pending = f.api('/api/records/products', edited);
 await entered.promise;
 try { assert.equal((await f.api('/api/records/mockups', {id: 'proof', status: 'draft'})).status, 200); } finally { release.resolve(); }
 const response = await pending; assert.equal(response.status, 200, await response.clone().text());
 await f.readback(edited);
});
