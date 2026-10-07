import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import {mkdtemp, rm, readdir, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';

const require = createRequire(import.meta.url);
const SQL = await initSqlJs({locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm')});
const adminToken = 'round19-snapshot-fixture-admin-token-123456';
const bytes = await sharp({create:{width:12,height:12,channels:4,background:'#00ffff'}}).png().toBuffer();
const dataUrl = 'data:image/png;base64,' + bytes.toString('base64');
const attempt = index => `${String(index).padStart(8,'0')}-1111-4111-8111-111111111111`;
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(),'pod-round19-snapshot-'));
  let app = await startStorefrontServer({dataDir:root,port:0,adminToken,encryptionKey:'ab'.repeat(32)});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const post = (route,body)=>fetch(`http://127.0.0.1:${app.port}`+route,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${adminToken}`},body:JSON.stringify(body)});
  const asset = await app.store.saveAsset({name:'design.png',dataUrl});
  const product = createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'});
  product.exportWidth=600;product.exportHeight=600;
  product.slots=['first','second'].map((id,index)=>({id,type:'image',label:id,required:true,x:.1+index*.4,y:.2,width:.3,height:.4,fit:'contain'}));
  await app.store.upsert('products',product);
  const publishedResponse=await post('/api/customize/publish',{productId:product.id});
  assert.equal(publishedResponse.status,201,await publishedResponse.clone().text());
  const published=await publishedResponse.json();
  const snapshot=(attemptId,first=dataUrl)=>post('/api/customize/snapshots',{token:published.token,values:[{slotId:'first',dataUrl:first},{slotId:'second',dataUrl}],...(attemptId?{attemptId}:{})});
  const state=async()=>{
    const db=new SQL.Database(await readFile(path.join(root,'pod-studio.sqlite')));
    try {return {files:(await readdir(path.join(root,'assets'))).sort(),assets:db.exec('SELECT id FROM assets ORDER BY id')[0]?.values||[],secrets:db.exec('SELECT scope,id FROM secrets ORDER BY scope,id')[0]?.values||[],records:await app.store.list('customizations')};}
    finally {db.close();}
  };
  return {get app(){return app;},root,asset,snapshot,state,post,published,async reopen(){await app.close();app=await startStorefrontServer({dataDir:root,port:0,adminToken,encryptionKey:'ab'.repeat(32)});}};
}

test('public snapshot rejects a compressed upload over 40 million pixels before asset writes',async t=>{
  const f=await fixture(t),before=await f.state();
  const huge=await sharp({create:{width:8001,height:5000,channels:3,background:'#ffffff'}}).png().toBuffer();
  assert.ok(huge.length<12*1024*1024);
  const response=await f.snapshot(attempt(1),'data:image/png;base64,'+huge.toString('base64'));
  assert.equal(response.status,400,await response.clone().text());
  assert.deepEqual(await f.state(),before);
});

test('snapshot record write failure rolls back persisted uploads and preview',async t=>{
  const f=await fixture(t),before=await f.state();
  const upsert=f.app.store.upsert;
  f.app.store.upsert=async(collection,record)=>{const result=await upsert(collection,record);if(record.kind==='snapshot')throw new Error('Injected snapshot write acknowledgement failure');return result;};
  const response=await f.snapshot(attempt(2));
  assert.equal(response.status,500,await response.clone().text());
  assert.deepEqual(await f.state(),before);
});

for (const stage of ['first-upload','second-upload','preview','snapshot-token','preview-grant','attempt-secret','commit-marker','journal']) {
  test(`late ${stage} persisted-then-throw rolls back only this attempt and allows retry`,async t=>{
    const f=await fixture(t);
    const previousResponse=await f.snapshot(attempt(100));assert.equal(previousResponse.status,201);
    const previous=await previousResponse.json(),before=await f.state();
    let injected=false;
    const method=['first-upload','second-upload','preview'].includes(stage)?'saveAsset':['snapshot-token','preview-grant','attempt-secret'].includes(stage)?'setSecret':'upsert';
    const original=f.app.store[method];
    f.app.store[method]=async(...args)=>{
      const result=await original(...args);
      const target=method==='saveAsset'?args[0].name===({'first-upload':'custom-first.png','second-upload':'custom-second.png',preview:'customization-preview.png'})[stage]
        :method==='setSecret'?args[0]===({'snapshot-token':'storefront-snapshot','preview-grant':'storefront-asset-access','attempt-secret':'storefront-attempt'})[stage]
        :args[1].kind==='snapshot-write'&&args[1].state===(stage==='commit-marker'?'committed':'pending');
      if(target&&!injected){injected=true;throw new Error('Injected persisted write acknowledgement failure');}
      return result;
    };
    const failed=await f.snapshot(attempt(101));assert.equal(failed.status,500,await failed.clone().text());assert.equal(injected,true);
    assert.deepEqual(await f.state(),before,'existing immutable snapshot, assets, grants and replay must survive');
    f.app.store[method]=original;
    const replay=await f.snapshot(attempt(100));assert.equal(replay.status,201);assert.equal((await replay.json()).customizationToken,previous.customizationToken);
    const retry=await f.snapshot(attempt(101));assert.equal(retry.status,201,await retry.clone().text());
    const created=await retry.json(),after=await f.state();
    assert.equal(after.files.length,before.files.length+3);
    const retryReplay=await f.snapshot(attempt(101));assert.equal(retryReplay.status,201);assert.equal((await retryReplay.json()).customizationToken,created.customizationToken);
    assert.deepEqual((await f.state()).files,after.files);
    assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot-write').length,0);
  });
}

test('durable rollback journal survives cleanup failure and process restart',async t=>{
  const f=await fixture(t),before=await f.state();
  const setSecret=f.app.store.setSecret;
  f.app.store.setSecret=async(...args)=>{const result=await setSecret(...args);if(args[0]==='storefront-asset-access')throw new Error('Injected grant acknowledgement failure');return result;};
  f.app.store.deleteAsset=async()=>{throw new Error('Injected asset cleanup outage');};
  const failed=await f.snapshot(attempt(200));assert.equal(failed.status,503,await failed.clone().text());
  const pending=(await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot-write');
  assert.equal(pending.length,1);assert.equal(pending[0].state,'pending');assert.equal(pending[0].assets.length,3);
  assert.equal((await f.state()).files.length,before.files.length+3);
  await f.reopen();
  const retry=await f.snapshot(attempt(200));assert.equal(retry.status,201,await retry.clone().text());
  const after=await f.state();assert.equal(after.files.length,before.files.length+3);
  for(const id of pending[0].assets)assert.equal(await f.app.store.assetById(id),null);
  assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot').length,1);
  assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot-write').length,0);
});

test('failed committed journal removal survives restart and preserves completed replay',async t=>{
  const f=await fixture(t);
  const remove=f.app.store.delete;
  f.app.store.delete=async(collection,id)=>{if(id.startsWith('snapshot-write-'))throw new Error('Injected journal cleanup outage');return remove(collection,id);};
  const response=await f.snapshot(attempt(300));assert.equal(response.status,201,await response.clone().text());const result=await response.json();
  const before=await f.state();assert.equal(before.records.filter(record=>record.kind==='snapshot-write')[0].state,'committed');
  await f.reopen();
  const replay=await f.snapshot(attempt(300));assert.equal(replay.status,201);assert.equal((await replay.json()).customizationToken,result.customizationToken);
  assert.deepEqual((await f.state()).files,before.files);
  assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot-write').length,0);
});

test('a one-time SQLite persistence failure can be compensated and remains clean after reopen',async t=>{
  const f=await fixture(t),before=await f.state();
  const fs=(await import('node:fs/promises')).default;
  const writeFile=fs.writeFile;
  let injected=false,armed=false;
  const saveAsset=f.app.store.saveAsset;
  f.app.store.saveAsset=async value=>{armed=true;return saveAsset(value);};
  fs.writeFile=async(file,...args)=>{if(armed&&!injected&&String(file).includes('pod-studio.sqlite.')){injected=true;throw Object.assign(new Error('Injected database write failure'),{code:'EIO'});}return writeFile(file,...args);};
  let failed;
  try {failed=await f.snapshot(attempt(400));}finally {fs.writeFile=writeFile;f.app.store.saveAsset=saveAsset;}
  assert.equal(injected,true);assert.equal(failed.status,500,await failed.clone().text());assert.deepEqual(await f.state(),before);
  await f.reopen();assert.deepEqual(await f.state(),before);
  const retry=await f.snapshot(attempt(400));assert.equal(retry.status,201,await retry.clone().text());
});

test('the 40 million pixel boundary is accepted while the 12 MB byte limit remains enforced',async t=>{
  const f=await fixture(t);
  const boundary=await sharp({create:{width:8000,height:5000,channels:3,background:'#ffffff'}}).png().toBuffer();
  const accepted=await f.snapshot(attempt(500),'data:image/png;base64,'+boundary.toString('base64'));assert.equal(accepted.status,201,await accepted.clone().text());
  const before=await f.state();
  const oversized='data:image/png;base64,'+Buffer.alloc(12*1024*1024+1).toString('base64');
  const rejected=await f.snapshot(attempt(501),oversized);assert.equal(rejected.status,400,await rejected.clone().text());assert.deepEqual(await f.state(),before);
});

for(const encrypted of [true,false])test(`local asset and secret deletion removes only owned metadata/bytes (${encrypted?'encrypted':'session'})`,async t=>{
  const {createStorage}=await import('../server/storage.mjs');
  const fs=await import('node:fs/promises');
  const root=await mkdtemp(path.join(os.tmpdir(),'pod-round19-delete-'));
  const secure=encrypted?{encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()}:{};
  const store=await createStorage({dataDir:root,...secure});
  t.after(async()=>{await store.close();await rm(root,{recursive:true,force:true});});
  const keep=await store.saveAsset({name:'keep.png',dataUrl});
  const remove=await store.saveAsset({name:'remove.png',dataUrl,id:crypto.randomUUID()});
  const orphan=crypto.randomUUID();await fs.writeFile(path.join(root,'assets',orphan+'.png'),bytes);
  await store.setSecret('connection','keep','fixture-credential');
  await store.setSecret('storefront-asset-access','remove','fixture-grant');
  await store.deleteAsset(remove.id);await store.deleteAsset(remove.id);await store.deleteAsset(orphan);
  await store.clearSecret('storefront-asset-access','remove');await store.clearSecret('storefront-asset-access','remove');
  assert.equal(await store.assetById(remove.id),null);assert.deepEqual(await fs.readdir(path.join(root,'assets')),[path.basename(keep.path)]);
  assert.deepEqual(await readFile(keep.path),bytes);assert.equal(await store.getSecret('connection','keep'),'fixture-credential');assert.equal(await store.hasSecret('storefront-asset-access','remove'),false);
  await assert.rejects(store.deleteAsset('../outside'),/Invalid asset id/);
  await assert.rejects(store.saveAsset({id:keep.id,name:'overwrite.png',dataUrl}),/EEXIST/);
  assert.deepEqual(await readFile(keep.path),bytes);
});

test('SQLite commit-marker persistence failure resets durable pending state before compensation',async t=>{
  const f=await fixture(t),before=await f.state();
  const fs=(await import('node:fs/promises')).default;
  const originalWrite=fs.writeFile,upsert=f.app.store.upsert;
  let armed=false,injected=false;
  f.app.store.upsert=async(collection,record)=>{if(record.kind==='snapshot-write'&&record.state==='committed')armed=true;return upsert(collection,record);};
  fs.writeFile=async(file,...args)=>{if(armed&&!injected&&String(file).includes('pod-studio.sqlite.')){injected=true;throw new Error('Injected final marker disk persistence failure');}return originalWrite(file,...args);};
  let response;try{response=await f.snapshot(attempt(600));}finally{fs.writeFile=originalWrite;f.app.store.upsert=upsert;}
  assert.equal(injected,true);assert.equal(response.status,500,await response.clone().text());assert.deepEqual(await f.state(),before);
  await f.reopen();assert.deepEqual(await f.state(),before);
});

test('cleanup outage blocks its template retry without blocking an unrelated template',async t=>{
  const f=await fixture(t);
  const upsert=f.app.store.upsert;
  let failed=false;
  f.app.store.upsert=async(collection,record)=>{const result=await upsert(collection,record);if(record.kind==='snapshot'&&!failed){failed=true;throw new Error('Injected snapshot acknowledgement failure');}return result;};
  const fs=(await import('node:fs/promises')).default,originalRm=fs.rm;
  fs.rm=async(file,...args)=>{if(String(file).startsWith(path.join(f.root,'assets')+path.sep))throw new Error('Injected filesystem cleanup outage');return originalRm(file,...args);};
  t.after(()=>{fs.rm=originalRm;});
  const response=await f.snapshot(attempt(700));assert.equal(response.status,503,await response.clone().text());
  const before=await f.state();
  const blocked=await f.snapshot(attempt(700));assert.equal(blocked.status,503);assert.deepEqual(await f.state(),before,'retry must not create additional private assets during its cleanup outage');
  const product=await f.app.store.get('products','product');await f.app.store.upsert('products',{...product,id:'unrelated'});
  const published=await f.post('/api/customize/publish',{productId:'unrelated'}).then(response=>response.json());
  const unrelated=await f.post('/api/customize/snapshots',{token:published.token,attemptId:attempt(701),values:[{slotId:'first',dataUrl},{slotId:'second',dataUrl}]});
  assert.equal(unrelated.status,201,await unrelated.clone().text());
  assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot-write'&&record.state==='pending').length,1);
});

test('local failed cancellation persistence cannot delete bytes until the recovered fence is durably acknowledged',async t=>{
  const f=await fixture(t);
  const fs=(await import('node:fs/promises')).default,originalWrite=fs.writeFile;
  const upsert=f.app.store.upsert,cancelWrite=f.app.store.cancelWrite;
  let armed=false;
  f.app.store.upsert=async(collection,record,...options)=>{const result=await upsert(collection,record,...options);if(record.kind==='snapshot')throw new Error('Injected snapshot record acknowledgement failure');return result;};
  f.app.store.cancelWrite=async(...args)=>{armed=true;return cancelWrite(...args);};
  fs.writeFile=async(file,...args)=>{if(armed&&String(file).includes('pod-studio.sqlite.'))throw new Error('Injected cancellation persistence outage');return originalWrite(file,...args);};
  t.after(()=>{fs.writeFile=originalWrite;});
  const first=await f.snapshot(attempt(800));assert.equal(first.status,503);
  const filesBefore=(await readdir(path.join(f.root,'assets'))).sort();assert.equal(filesBefore.length,4);
  const retryWhileUnavailable=await f.snapshot(attempt(800));assert.equal(retryWhileUnavailable.status,503);
  assert.deepEqual((await readdir(path.join(f.root,'assets'))).sort(),filesBefore,'an in-memory cancellation row is not a durable acknowledgement');
  fs.writeFile=originalWrite;f.app.store.upsert=upsert;f.app.store.cancelWrite=cancelWrite;
  const recovered=await f.snapshot(attempt(800));assert.equal(recovered.status,201,await recovered.clone().text());
  const after=await f.state();assert.equal(after.files.length,4);assert.equal(after.records.filter(record=>record.kind==='snapshot-write').length,0);
  await f.reopen();assert.equal((await f.state()).files.length,4);
});
