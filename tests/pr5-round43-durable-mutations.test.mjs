import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createStorage} from '../server/storage.mjs';
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-durable-mutation-'));let store=await createStorage({dataDir:dir,encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()});t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});return {dir,get store(){return store;},async restart(){await store.close();store=await createStorage({dataDir:dir,encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()});}};}
for(const failure of ['writeFile','rename'])for(const mutation of ['edit','delete'])test(`rejected ${mutation} from fs.${failure} cannot leak through unrelated acknowledged write or restart`,async t=>{
 const f=await fixture(t),original={id:'product',title:'Original',revision:1};await f.store.upsert('products',original);const operation=fs[failure];let injected=false;fs[failure]=async(...args)=>{const target=failure==='rename'?args[1]:args[0];if(!injected&&String(target).startsWith(path.join(f.dir,'pod-studio.sqlite'))){injected=true;throw Object.assign(Error('Fixture EIO'),{code:'EIO'});}return operation(...args);};
 try{await assert.rejects(mutation==='edit'?f.store.upsertRevision('products',{...original,title:'Rejected edit',revision:2},1):f.store.delete('products','product'),/Fixture EIO/);}finally{fs[failure]=operation;}
 assert.equal(injected,true);await f.store.upsert('designs',{id:'winner',title:'Unrelated acknowledged winner'});assert.deepEqual(await f.store.get('products','product'),original);assert.equal((await f.store.get('designs','winner')).title,'Unrelated acknowledged winner');await f.restart();assert.deepEqual(await f.store.get('products','product'),original);assert.equal((await f.store.get('designs','winner')).title,'Unrelated acknowledged winner');
});

function deferred() {let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
function failNextDisk(f, {held=false}={}) {
 const original=fs.rename, entered=deferred(), release=deferred();let injected=false;
 fs.rename=async(...args)=>{if(!injected&&args[1]===path.join(f.dir,'pod-studio.sqlite')){injected=true;entered.resolve();if(held)await release.promise;throw Object.assign(Error('Fixture EIO'),{code:'EIO'});}return original(...args);};
 return {entered,release,restore(){fs.rename=original;}};
}

test('admission is synchronous; rejected owner cannot erase queued same-record winner, and reads never return pending edit',async t=>{
 const f=await fixture(t),original={id:'product',revision:1,title:'Original'};await f.store.upsert('products',original);
 const version=f.store.mutationVersion(),fault=failNextDisk(f,{held:true});
 const rejected=f.store.upsertRevision('products',{...original,revision:2,title:'Rejected'},1);assert.ok(f.store.mutationVersion()>version);const rejectedCheck=assert.rejects(rejected,/Fixture EIO/);
 await fault.entered.promise;
 const winner=f.store.upsertRevision('products',{...original,revision:2,title:'Winner'},1);
 let readSettled=false;const read=f.store.get('products','product').then(value=>{readSettled=true;return value;});await Promise.resolve();assert.equal(readSettled,false);
 fault.release.resolve();try{await rejectedCheck;await winner;}finally{fault.restore();}
 assert.equal((await read).title,'Winner');assert.ok(f.store.mutationVersion()>version+1);await f.restart();assert.equal((await f.store.get('products','product')).title,'Winner');
});

test('queued CAS checks admitted committed state, not state when requested',async t=>{
 const f=await fixture(t),original={id:'product',revision:1};await f.store.upsert('products',original);
 const originalRename=fs.rename,entered=deferred(),release=deferred();let held=false;
 fs.rename=async(...args)=>{if(!held&&args[1]===path.join(f.dir,'pod-studio.sqlite')){held=true;entered.resolve();await release.promise;}return originalRename(...args);};
 try{const first=f.store.upsertRevision('products',{id:'product',revision:2},1);await entered.promise;const second=assert.rejects(f.store.upsertRevision('products',{id:'product',revision:3},1),error=>error.code==='REVISION_CONFLICT');release.resolve();await first;await second;}finally{fs.rename=originalRename;}
 assert.equal((await f.store.get('products','product')).revision,2);
});

test('queued captured identity rechecks after deletion and never writes orphan mapping',async t=>{
 const f=await fixture(t),owner={id:'shop',domain:'fixture.myshopify.com'};await f.store.upsert('stores',owner);const scoped=f.store.forStoreIdentity(owner);
 const originalRename=fs.rename,entered=deferred(),release=deferred();let held=false;
 fs.rename=async(...args)=>{if(!held&&args[1]===path.join(f.dir,'pod-studio.sqlite')){held=true;entered.resolve();await release.promise;}return originalRename(...args);};
 try{const deletion=f.store.delete('stores','shop');await entered.promise;const write=assert.rejects(scoped.upsert('remoteMaps',{id:'orphan',storeId:'shop'}),error=>error.status===409);release.resolve();await deletion;await write;}finally{fs.rename=originalRename;}
 assert.equal(await f.store.get('remoteMaps','orphan'),null);await f.restart();assert.equal(await f.store.get('stores','shop'),null);
});

test('persistent secret rejected edit and clear cannot leak into later export',async t=>{
 const f=await fixture(t);await f.store.setSecret('store','shop','Original');
 for(const action of [()=>f.store.setSecret('store','shop','Rejected'),()=>f.store.clearSecret('store','shop')]){const fault=failNextDisk(f);try{await assert.rejects(action(),/Fixture EIO/);}finally{fault.restore();}assert.equal(await f.store.getSecret('store','shop'),'Original');}
 await f.store.upsert('designs',{id:'winner'});await f.restart();assert.equal(await f.store.getSecret('store','shop'),'Original');
});

test('session-only secret and grant survive unrelated failure and rejected clear',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-durable-session-'));const store=await createStorage({dataDir:dir});t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});
 await store.setSecret('store','shop','Session');await store.setSecret('storefront-asset-access','grant','Grant',{expiresAt:Date.now()+60_000});
 const fault=failNextDisk({dir});try{await assert.rejects(store.clearSecret('store','shop'),/Fixture EIO/);}finally{fault.restore();}
 assert.equal(await store.getSecret('store','shop'),'Session');assert.equal(await store.getSecret('storefront-asset-access','grant'),'Grant');await store.upsert('designs',{id:'winner'});assert.equal(await store.getSecret('store','shop'),'Session');
});

import crypto from 'node:crypto';
import sharp from 'sharp';
async function png() {return sharp({create:{width:4,height:3,channels:4,background:'#cc2244'}}).png().toBuffer();}

test('saveAsset metadata EIO removes only the new owned file and exact ID can retry',async t=>{
 const f=await fixture(t),bytes=await png(),dataUrl=`data:image/png;base64,${bytes.toString('base64')}`;
 const existing=await f.store.saveAsset({name:'Existing',dataUrl});const id=crypto.randomUUID(),fault=failNextDisk(f);
 try{await assert.rejects(f.store.saveAsset({id,name:'Rejected',dataUrl}),/Fixture EIO/);}finally{fault.restore();}
 assert.equal(await f.store.assetById(id),null);await assert.rejects(fs.stat(path.join(f.dir,'assets',`${id}.png`)),{code:'ENOENT'});assert.deepEqual(await fs.readFile(existing.path),bytes);
 const retried=await f.store.saveAsset({id,name:'Retried',dataUrl});assert.deepEqual(await fs.readFile(retried.path),bytes);await f.restart();assert.equal((await f.store.assetById(id)).name,'Retried');
});

test('deleteAsset metadata EIO retains readable bytes; post-ack rm failure keeps metadata deleted and retry cleans orphan',async t=>{
 const f=await fixture(t),bytes=await png(),asset=await f.store.saveAsset({name:'Owned',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
 const fault=failNextDisk(f);try{await assert.rejects(f.store.deleteAsset(asset.id),/Fixture EIO/);}finally{fault.restore();}
 assert.ok(await f.store.assetById(asset.id));assert.deepEqual(await fs.readFile(asset.path),bytes);
 const originalRm=fs.rm;fs.rm=async(file,...args)=>{if(file===asset.path)throw Object.assign(Error('Fixture removal EIO'),{code:'EIO'});return originalRm(file,...args);};
 try{await assert.rejects(f.store.deleteAsset(asset.id),/Asset cleanup incomplete/);}finally{fs.rm=originalRm;}
 assert.equal(await f.store.assetById(asset.id),null);assert.deepEqual(await fs.readFile(asset.path),bytes);await f.store.deleteAsset(asset.id);await assert.rejects(fs.stat(asset.path),{code:'ENOENT'});await f.restart();assert.equal(await f.store.assetById(asset.id),null);
});

test('rejected cancel keeps local fence; unrelated export cannot leak fence and explicit recovery acknowledges before cleanup',async t=>{
 const f=await fixture(t),writeId=crypto.randomUUID(),bytes=await png(),asset=await f.store.saveAsset({writeId,name:'Owned',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
 const fault=failNextDisk(f);try{await assert.rejects(f.store.cancelWrite(writeId,{scopeKey:'scope',assetIds:[asset.id]}),/Fixture EIO/);}finally{fault.restore();}
 await assert.rejects(f.store.upsert('customizations',{id:'late'},{writeId}),/canceled/);assert.deepEqual(await fs.readFile(asset.path),bytes);await f.store.upsert('designs',{id:'winner'});
 const disk=await createStorage({dataDir:f.dir});try{await disk.upsert('customizations',{id:'disk-fence-probe'},{writeId});}finally{await disk.close();}
 // The independent disk probe established that the rejected fence was not exported.
 await f.store.recoverCanceledAssets('scope');assert.equal(await f.store.assetById(asset.id),null);await assert.rejects(fs.stat(asset.path),{code:'ENOENT'});await assert.rejects(f.store.upsert('customizations',{id:'late'},{writeId}),/canceled/);
 await f.restart();await assert.rejects(f.store.upsert('customizations',{id:'late'},{writeId}),/canceled/);
});

test('close drains rejected mutation, rejects new writes, and restart excludes failed state',async t=>{
 const f=await fixture(t);await f.store.upsert('products',{id:'product',revision:1});const fault=failNextDisk(f,{held:true});
 const rejected=assert.rejects(f.store.upsert('products',{id:'product',revision:2}),/Fixture EIO/);await fault.entered.promise;const closing=f.store.close();await assert.rejects(f.store.upsert('designs',{id:'late'}),/closing/);fault.release.resolve();try{await rejected;await closing;}finally{fault.restore();}
 await f.restart();assert.equal((await f.store.get('products','product')).revision,1);assert.equal(await f.store.get('designs','late'),null);
});

test('same-ID asset lifecycle prevents old absent-metadata cleanup deleting a newly acknowledged file',async t=>{
 const f=await fixture(t),id=crypto.randomUUID(),bytes=await png(),file=path.join(f.dir,'assets',`${id}.png`),entered=deferred(),release=deferred();const originalRm=fs.rm;let held=false;
 fs.rm=async(target,...args)=>{if(!held&&target===file){held=true;entered.resolve();await release.promise;}return originalRm(target,...args);};
 try{const deletion=f.store.deleteAsset(id);await entered.promise;let saved=false;const creation=f.store.saveAsset({id,name:'New owner',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`}).then(value=>{saved=true;return value;});await new Promise(resolve=>setImmediate(resolve));assert.equal(saved,false);release.resolve();await deletion;await creation;}finally{fs.rm=originalRm;}
 assert.equal((await f.store.assetById(id)).name,'New owner');assert.deepEqual(await fs.readFile(file),bytes);await f.restart();assert.deepEqual(await fs.readFile((await f.store.assetById(id)).path),bytes);
});

test('encryption preparation does not block cancellation and writeId rechecks at admission',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-durable-encrypt-')),entered=deferred(),release=deferred();const store=await createStorage({dataDir:dir,encrypt:async value=>{entered.resolve();await release.promise;return Buffer.from(value);},decrypt:value=>Buffer.from(value).toString()});t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});
 const writeId=crypto.randomUUID(),writing=store.setSecret('storefront-asset-access','grant','Rejected',{writeId}),check=assert.rejects(writing,/canceled/);await entered.promise;await store.cancelWrite(writeId);release.resolve();await check;assert.equal(await store.hasSecret('storefront-asset-access','grant'),false);
});

test('credential EIO restores SQL and session-only credential while invalidating captured identity',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-durable-credential-')),store=await createStorage({dataDir:dir});t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});const original={id:'shop',domain:'original.myshopify.com'};
 await store.upsertCredential('stores',original,{secret:'Original',expectedRecord:null});const scoped=store.forStoreIdentity(original),fault=failNextDisk({dir});
 try{await assert.rejects(store.upsertCredential('stores',{...original,domain:'rejected.myshopify.com'},{secret:'Rejected',expectedRecord:original}),/Fixture EIO/);}finally{fault.restore();}
 assert.deepEqual(await store.get('stores','shop'),original);assert.equal(await store.getSecret('store','shop'),'Original');assert.throws(()=>scoped.assertStoreIdentity(),error=>error.status===409);await store.upsert('designs',{id:'winner'});
 const disk=await createStorage({dataDir:dir});try{assert.deepEqual(await disk.get('stores','shop'),original);}finally{await disk.close();}
});

test('failed cancellation recovery never removes bytes before explicit fence acknowledgement',async t=>{
 const f=await fixture(t),writeId=crypto.randomUUID(),bytes=await png(),asset=await f.store.saveAsset({name:'Owned',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
 for(const operation of [()=>f.store.cancelWrite(writeId,{scopeKey:'scope',assetIds:[asset.id]}),()=>f.store.recoverCanceledAssets('scope')]){const fault=failNextDisk(f);try{await assert.rejects(operation(),/Fixture EIO/);}finally{fault.restore();}assert.ok(await f.store.assetById(asset.id));assert.deepEqual(await fs.readFile(asset.path),bytes);}
 await f.store.recoverCanceledAssets('scope');assert.equal(await f.store.assetById(asset.id),null);await assert.rejects(fs.stat(asset.path),{code:'ENOENT'});
});

test('close drains accepted asset preparation before closing metadata storage',async t=>{
 const f=await fixture(t),bytes=await png(),id=crypto.randomUUID(),entered=deferred(),release=deferred(),originalWrite=fs.writeFile;const file=path.join(f.dir,'assets',`${id}.png`);
 fs.writeFile=async(target,...args)=>{if(target===file){entered.resolve();await release.promise;}return originalWrite(target,...args);};
 try{const writing=f.store.saveAsset({id,name:'Accepted',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});await entered.promise;const closing=f.store.close();await assert.rejects(f.store.saveAsset({name:'Late',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`}),/closing/);release.resolve();await writing;await closing;}finally{fs.writeFile=originalWrite;}
 await f.restart();assert.deepEqual(await fs.readFile((await f.store.assetById(id)).path),bytes);
});

test('failed owned-file cleanup reports UUID recovery and cannot delete unrelated acknowledged assets',async t=>{
 const f=await fixture(t),bytes=await png(),dataUrl=`data:image/png;base64,${bytes.toString('base64')}`,other=await f.store.saveAsset({name:'Other',dataUrl}),id=crypto.randomUUID(),file=path.join(f.dir,'assets',`${id}.png`);const fault=failNextDisk(f),originalRm=fs.rm;
 fs.rm=async(target,...args)=>{if(target===file)throw Error('Fixture cleanup unavailable');return originalRm(target,...args);};
 try{await assert.rejects(f.store.saveAsset({id,name:'Rejected',dataUrl}),error=>error instanceof AggregateError&&error.message.includes(id)&&error.errors.some(cause=>cause.message.includes('Fixture EIO')));}finally{fault.restore();fs.rm=originalRm;}
 assert.equal(await f.store.assetById(id),null);assert.deepEqual(await fs.readFile(other.path),bytes);assert.deepEqual(await fs.readFile(file),bytes);await f.store.deleteAsset(id);await assert.rejects(fs.stat(file),{code:'ENOENT'});assert.deepEqual(await fs.readFile(other.path),bytes);
});

import initSqlJs from 'sql.js';
test('rollback restoration failure rejects caller and queue, closes fail-closed, and leaves durable original recoverable',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-durable-fatal-')),store=await createStorage({dataDir:dir}),SQL=await initSqlJs(),Database=SQL.Database;t.after(async()=>{SQL.Database=Database;await fs.rm(dir,{recursive:true,force:true});});const original={id:'product',revision:1};await store.upsert('products',original);const fault=failNextDisk({dir},{held:true});
 const failed=store.upsert('products',{id:'product',revision:2}),check=assert.rejects(failed,/rollback failed/);await fault.entered.promise;const queued=assert.rejects(store.upsert('designs',{id:'winner'}),/rollback failed/);SQL.Database=function(){throw Error('Fixture restore failure');};fault.release.resolve();try{await check;await queued;}finally{fault.restore();SQL.Database=Database;}
 await assert.rejects(store.get('products','product'),/rollback failed/);await assert.rejects(store.upsert('products',{id:'later'}),/rollback failed/);await assert.rejects(store.close(),/rollback failed/);
 const recovered=await createStorage({dataDir:dir});try{assert.deepEqual(await recovered.get('products','product'),original);assert.equal(await recovered.get('designs','winner'),null);}finally{await recovered.close();}
});

test('actual rollback heap restore loop accepts 150000 historical entries without argument expansion',async()=>{
 const source=await fs.readFile(new URL('../server/storage.mjs',import.meta.url),'utf8'),start=source.indexOf('        sessionGrantHeap.length = 0;'),end=source.indexOf('\n      } catch (restoreFailure)',start);assert.ok(start>=0&&end>start);
 const restore=Function('sessionGrantHeap','heap',source.slice(start,end)),heap=Array.from({length:150_000},(_,index)=>({key:String(index),expiresAt:index})),restored=[{key:'discarded',expiresAt:0}];restore(restored,heap);assert.equal(restored.length,heap.length);assert.deepEqual(restored.at(-1),heap.at(-1));
});

test('scoped injected adapter acknowledged winner is outside enclosing transaction and survives losing CAS',async t=>{
 const f=await fixture(t),owner={id:'shop',domain:'fixture.myshopify.com'},original={id:'order',name:'Original'};await f.store.upsert('stores',owner);await f.store.upsert('orders',original);const commit=f.store.commitOrderRecord;f.store.commitOrderRecord=async(...args)=>{await f.store.upsert('orders',{...original,name:'Acknowledged winner'});return commit(...args);};const scoped=f.store.forStoreIdentity(owner);
 await assert.rejects(scoped.commitOrderRecord({...original,name:'Losing proposal'},original),error=>error.code==='REVISION_CONFLICT');assert.equal((await f.store.get('orders','order')).name,'Acknowledged winner');await f.restart();assert.equal((await f.store.get('orders','order')).name,'Acknowledged winner');
});
