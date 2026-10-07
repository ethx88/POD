import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import http from 'node:http';
import crypto from 'node:crypto';
import initSqlJs from 'sql.js';
import sharp from 'sharp';
import ts from 'typescript';
import {createCloudStorage} from '../server/cloud-storage.mjs';
import {createStorefrontHandler} from '../server/storefront.mjs';

const require=createRequire(import.meta.url);
const SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')});
const assetSource=await readFile(new URL('../deploy/cloudflare/src/storage-assets.ts',import.meta.url),'utf8');
const assetCode=ts.transpileModule(assetSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const assetHandler=Function('exports',`${assetCode};return exports.handleAssetRequest;`)({});
const source=await readFile(new URL('../deploy/cloudflare/src/index.ts',import.meta.url),'utf8');
const storageCode=ts.transpileModule(source.slice(source.indexOf('const COLLECTIONS'),source.indexOf('export class PodStorefrontContainer')),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const privateHandler=Function('env','handleAssetRequest',`${storageCode};return storageRequest;`)({},assetHandler);
const adminToken='round19-cloud-rollback-admin-fixture-123456';
const bytes=await sharp({create:{width:12,height:12,channels:4,background:'#00ffff'}}).png().toBuffer();
const dataUrl='data:image/png;base64,'+bytes.toString('base64');

async function fixture(t){
  const db=new SQL.Database();
  db.run(await readFile(new URL('../deploy/cloudflare/migrations/0001_storefront.sql',import.meta.url),'utf8'));
  db.run(await readFile(new URL('../deploy/cloudflare/migrations/0002_asset_grant_expiry.sql',import.meta.url),'utf8'));
  db.run(await readFile(new URL('../deploy/cloudflare/migrations/0003_snapshot_write_cancellations.sql',import.meta.url),'utf8'));
  const objects=new Map(),requests=[];
  let race=null;
  const late=[];
  async function pauseMutation(kind,args) {
    if(race?.active && race.phase===kind && (kind==='r2' || args.includes(race.writeId))) {
      race.active=false;race.entered();await race.gate;
    }
  }
  const bindings={POD_STORAGE_ENCRYPTION_KEY:'round19-private-storage-encryption-fixture32',DB:{
    prepare(sql){return {sql,args:[],bind(...args){this.args=args.map(value=>value instanceof ArrayBuffer?new Uint8Array(value):value);return this;},async run(){if(this.sql.startsWith('INSERT INTO '))await pauseMutation('sql',this.args);db.run(this.sql,this.args);return {meta:{changes:db.getRowsModified()}};},async first(){const statement=db.prepare(this.sql);statement.bind(this.args);try{return statement.step()?statement.getAsObject():null;}finally{statement.free();}},async all(){const result=db.exec(this.sql,this.args)[0];return {results:(result?.values||[]).map(row=>Object.fromEntries(result.columns.map((column,index)=>[column,row[index]])))};}};},
    async batch(entries){if(entries.length)await pauseMutation('sql',entries[0].args);const results=[];db.run('BEGIN');try{for(const entry of entries)results.push(await entry.run());db.run('COMMIT');}catch(error){db.run('ROLLBACK');throw error;}return results;},
  },ASSETS:{
    async put(key,value){if(objects.has(key))return null;objects.set(key,Buffer.from(value));await pauseMutation('r2',[]);return {key};},
    async get(key){const data=objects.get(key);return data?{body:data,size:data.length}:null;},
    async delete(key){objects.delete(key);},
  }};
  let fault=()=>false;
  const fetchImpl=async(url,init)=>{
    const request=new Request(url,init);requests.push({method:request.method,path:new URL(request.url).pathname});
    if(race && !race.fired && race.match(request)) {
      race.fired=true;race.writeId=request.headers.get('x-pod-write-id');
      let release,entered;
      race.gate=new Promise(resolve=>{release=resolve;});
      const enteredGate=new Promise(resolve=>{entered=resolve;});
      race.release=release;race.entered=entered;race.active=true;
      const pending=race.phase==='before'?(async()=>{await race.gate;return privateHandler(request,bindings);})():privateHandler(request,bindings);
      late.push(pending);
      if(race.phase!=='before')await enteredGate;
      return Response.json({error:'Injected timeout while backend mutation is outstanding'},{status:500});
    }
    let response;try{response=await privateHandler(request,bindings);}catch{return Response.json({error:'Storage operation failed'},{status:500});}
    if(fault(request))return Response.json({error:'Injected cloud lost acknowledgement'},{status:500});
    return response;
  };
  const store=createCloudStorage({fetchImpl});
  let handler=createStorefrontHandler({store,adminToken});
  const server=http.createServer(async(req,res)=>{if(await handler(req,res,new URL(req.url,'http://localhost')))return;res.writeHead(404);res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{race?.release?.();await Promise.allSettled(late);await new Promise(resolve=>server.close(resolve));db.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(route,body)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${adminToken}`},body:JSON.stringify(body)});
  await store.upsert('products',{id:'fixture',title:'Fixture',kind:'tshirt',color:'#ffffff',artworkUrl:'',exportWidth:320,exportHeight:320,slots:[{id:'photo',label:'Photo',type:'image',required:true,x:.1,y:.1,width:.4,height:.4,fit:'contain'}]});
  const publishedResponse=await post('/api/customize/publish',{productId:'fixture'});assert.equal(publishedResponse.status,201,await publishedResponse.clone().text());const published=await publishedResponse.json();
  const snapshot=attemptId=>post('/api/customize/snapshots',{token:published.token,values:[{slotId:'photo',dataUrl}],attemptId});
  const state=()=>({objects:[...objects.keys()].sort(),assets:db.exec('SELECT id FROM assets ORDER BY id')[0]?.values||[],secrets:db.exec('SELECT scope,id FROM secrets ORDER BY scope,id')[0]?.values||[],records:db.exec('SELECT id,data FROM records ORDER BY collection,id')[0]?.values||[]});
  return {store,bindings,objects,requests,snapshot,state,base,setFault(value){fault=value;},restart(){handler=createStorefrontHandler({store:createCloudStorage({fetchImpl}),adminToken});},setRace(value){race=value;},async finishLate(){race?.release?.();return Promise.all(late);}};
}

for(const stage of ['upload','preview','record','token','grant','attempt'])test(`cloud ${stage} lost acknowledgement rolls back actual D1/R2 handler writes`,async t=>{
  const f=await fixture(t),before=f.state();let fired=false;
  f.setFault(request=>{
    const pathname=new URL(request.url).pathname;
    const matched=stage==='upload'?request.method==='PUT'&&pathname.startsWith('/assets/')
      :stage==='preview'?request.method==='PUT'&&pathname.startsWith('/assets/')&&Buffer.from(request.headers.get('x-asset-name')||'','base64url').toString()==='customization-preview.png'
      :stage==='record'?request.method==='PUT'&&pathname.startsWith('/records/customizations/')&&!pathname.includes('/snapshot-write-')
      :request.method==='PUT'&&pathname.startsWith('/secrets/'+({token:'storefront-snapshot',grant:'storefront-asset-access',attempt:'storefront-attempt'})[stage]+'/');
    if(matched&&!fired){fired=true;return true;}return false;
  });
  const attemptId='11111111-1111-4111-8111-111111111111';
  const failed=await f.snapshot(attemptId);assert.equal(failed.status,500,await failed.clone().text());assert.equal(fired,true);assert.deepEqual(f.state(),before);
  assert.ok(f.requests.some(request=>request.method==='DELETE'&&request.path.startsWith('/assets/')));
  f.setFault(()=>false);
  const retry=await f.snapshot(attemptId);assert.equal(retry.status,201,await retry.clone().text());const result=await retry.json(),after=f.state();
  const replay=await f.snapshot(attemptId);assert.equal(replay.status,201);assert.equal((await replay.json()).customizationToken,result.customizationToken);
  assert.deepEqual(f.state().objects,after.objects);
});

test('cloud cleanup is idempotent, deletes orphan bodies, and preserves unrelated assets/secrets',async t=>{
  const f=await fixture(t);
  const keep=await f.store.saveAsset({name:'keep.png',dataUrl});
  const orphan=crypto.randomUUID();f.objects.set(`assets/${orphan}`,bytes);
  const remove=await f.store.saveAsset({name:'remove.png',dataUrl,id:crypto.randomUUID()});
  await f.store.setSecret('connection','keep','fixture-credential');
  await f.store.setSecret('storefront-attempt','remove','fixture-attempt');
  await f.store.deleteAsset(orphan);await f.store.deleteAsset(remove.id);await f.store.deleteAsset(remove.id);
  await f.store.clearSecret('storefront-attempt','remove');await f.store.clearSecret('storefront-attempt','remove');
  assert.equal(f.objects.has(`assets/${orphan}`),false);assert.equal(await f.store.assetById(remove.id),null);
  assert.deepEqual((await f.store.assetById(keep.id)).data,bytes);assert.equal(await f.store.getSecret('connection','keep'),'fixture-credential');
  const publicDelete=await fetch(f.base+'/assets/'+keep.id,{method:'DELETE'});assert.equal(publicDelete.status,404);assert.ok(await f.store.assetById(keep.id));
  const invalid=await assetHandler(new Request('http://pod.storage/assets/invalid',{method:'DELETE'}),f.bindings,'invalid');assert.equal(invalid.status,400);
});

test('cloud failed cleanup journal is recovered by a fresh handler without touching a completed snapshot',async t=>{
  const f=await fixture(t),existing='11111111-1111-4111-8111-111111111111',failedAttempt='22222222-2222-4222-8222-222222222222';
  const completed=await f.snapshot(existing);assert.equal(completed.status,201);const completedResult=await completed.json(),before=f.state();
  let grantFailure=false;
  f.setFault(request=>{
    const pathname=new URL(request.url).pathname;
    if(request.method==='PUT'&&pathname.startsWith('/secrets/storefront-asset-access/')&&!grantFailure){grantFailure=true;return true;}
    return request.method==='DELETE'&&pathname.startsWith('/assets/');
  });
  const failed=await f.snapshot(failedAttempt);assert.equal(failed.status,503,await failed.clone().text());
  const journal=(await f.store.list('customizations')).find(record=>record.kind==='snapshot-write');assert.equal(journal.state,'pending');
  f.setFault(()=>false);f.restart();
  const retry=await f.snapshot(failedAttempt);assert.equal(retry.status,201,await retry.clone().text());
  assert.equal(f.state().objects.length,before.objects.length+2);
  for(const id of journal.assets)assert.equal(await f.store.assetById(id),null);
  const replay=await f.snapshot(existing);assert.equal(replay.status,201);assert.equal((await replay.json()).customizationToken,completedResult.customizationToken);
  assert.equal((await f.store.list('customizations')).filter(record=>record.kind==='snapshot-write').length,0);
});

for(const stage of ['upload','preview','record','journal','token','grant','attempt']) {
  for(const phase of ['before',stage==='upload'||stage==='preview'?'r2':'sql']) {
    test(`backend ${stage} PUT finishing ${phase==='before'?'after rollback':'across final mutation await'} cannot resurrect canceled attempt writes`,async t=>{
      const f=await fixture(t);
      const existingAttempt='11111111-1111-4111-8111-111111111111',retryAttempt='22222222-2222-4222-8222-222222222222';
      const completed=await f.snapshot(existingAttempt);assert.equal(completed.status,201);const previous=await completed.json(),before=f.state();
      const match=request=>{
        const pathname=new URL(request.url).pathname;if(request.method!=='PUT')return false;
        if(stage==='upload'||stage==='preview')return pathname.startsWith('/assets/')&&(stage==='upload'||Buffer.from(request.headers.get('x-asset-name')||'','base64url').toString()==='customization-preview.png');
        if(stage==='record')return pathname.startsWith('/records/customizations/')&&!pathname.includes('/snapshot-write-');
        if(stage==='journal')return pathname.startsWith('/records/customizations/snapshot-write-');
        return pathname.startsWith('/secrets/'+({token:'storefront-snapshot',grant:'storefront-asset-access',attempt:'storefront-attempt'})[stage]+'/');
      };
      f.setRace({phase,match});
      const failed=await f.snapshot(retryAttempt);assert.equal(failed.status,500,await failed.clone().text());
      assert.deepEqual(f.state(),before,'rollback must restore all reachable records and bytes before delayed handler resumes');
      // Reuse the same deterministic attempt key with a new write UUID before the old mutation finishes.
      const retried=await f.snapshot(retryAttempt);assert.equal(retried.status,201,await retried.clone().text());const result=await retried.json(),afterRetry=f.state();
      const late=await f.finishLate();assert.equal(late.length,1);assert.equal(late[0].status,409,'the authoritative SQL fence must reject the canceled owner after its last await');
      assert.deepEqual(f.state(),afterRetry,'the late old PUT must not orphan data or overwrite the new attempt secret');
      const replay=await f.snapshot(retryAttempt);assert.equal(replay.status,201);assert.equal((await replay.json()).customizationToken,result.customizationToken);
      const oldReplay=await f.snapshot(existingAttempt);assert.equal(oldReplay.status,201);assert.equal((await oldReplay.json()).customizationToken,previous.customizationToken);
    });
  }
}

test('failed cancellation acknowledgement keeps the durable journal and retries its fence before cleanup',async t=>{
  const f=await fixture(t);let grantFailed=false;
  f.setFault(request=>{
    const pathname=new URL(request.url).pathname;
    if(request.method==='PUT'&&pathname.startsWith('/secrets/storefront-asset-access/')&&!grantFailed){grantFailed=true;return true;}
    return pathname.startsWith('/snapshot-write-cancellations/');
  });
  const id='33333333-3333-4333-8333-333333333333';
  const failed=await f.snapshot(id);assert.equal(failed.status,503);
  const journal=(await f.store.list('customizations')).find(record=>record.kind==='snapshot-write');assert.equal(journal.state,'pending');
  assert.equal(f.state().objects.length,2);
  assert.equal(f.requests.some(request=>request.method==='DELETE'),false,'no cleanup may start before a durable fence acknowledgement');
  f.setFault(()=>false);f.restart();
  const retry=await f.snapshot(id);assert.equal(retry.status,201,await retry.clone().text());
  assert.equal(f.state().objects.length,2);for(const assetId of journal.assets)assert.equal(await f.store.assetById(assetId),null);
});

test('permanent canceled-owner asset metadata recovers a failed late R2 deletion after the journal was removed',async t=>{
  const f=await fixture(t);
  const race={phase:'before',match:request=>request.method==='PUT'&&new URL(request.url).pathname.startsWith('/assets/')};
  f.setRace(race);
  const attemptId='44444444-4444-4444-8444-444444444444';
  const failed=await f.snapshot(attemptId);assert.equal(failed.status,500);
  assert.equal(f.state().objects.length,0);assert.equal((await f.store.list('customizations')).filter(record=>record.kind==='snapshot-write').length,0);
  const cancellation=await f.bindings.DB.prepare('SELECT scope_key,asset_ids FROM snapshot_write_cancellations WHERE write_id = ?').bind(race.writeId).first();
  const assetIds=JSON.parse(cancellation.asset_ids);assert.equal(assetIds.length,2);
  const originalDelete=f.bindings.ASSETS.delete;
  f.bindings.ASSETS.delete=async()=>{throw new Error('Injected late handler R2 deletion outage');};
  await assert.rejects(f.finishLate(),/late handler R2 deletion/);
  assert.equal(f.state().objects.length,1,'the fixture must reproduce late bytes remaining after cleanup failed');
  assert.equal(f.state().assets.length,0,'the final SQL cancellation fence still prevents orphan asset metadata');
  f.bindings.ASSETS.delete=originalDelete;f.restart();
  const retry=await f.snapshot(attemptId);assert.equal(retry.status,201,await retry.clone().text());
  assert.equal(f.state().objects.length,2,'same-scope request must remove late failed bodies before saving the new upload and preview');
  for(const id of assetIds)assert.equal(f.objects.has(`assets/${id}`),false);
  assert.deepEqual(JSON.parse((await f.bindings.DB.prepare('SELECT asset_ids FROM snapshot_write_cancellations WHERE write_id = ?').bind(race.writeId).first()).asset_ids),assetIds,'owned IDs cannot be cleared while unbounded late writes are possible');
});

test('indexed canceled-owner cleanup rotates failed probes so a newer owner is not starved after sixteen old failures',async t=>{
  const f=await fixture(t);
  const template=(await f.store.list('customizations')).find(record=>record.kind==='template');
  const scopeKey=`snapshot-template-${template.id}`;
  const oldAssets=new Set();let newest;
  for(let index=1;index<=17;index++){
    const writeId=`${String(index).padStart(8,'0')}-1111-4111-8111-111111111111`,assetId=crypto.randomUUID();
    await f.store.cancelWrite(writeId,{scopeKey,assetIds:[assetId]});f.objects.set(`assets/${assetId}`,bytes);
    if(index<17)oldAssets.add(`assets/${assetId}`);else newest=`assets/${assetId}`;
  }
  const originalDelete=f.bindings.ASSETS.delete;
  f.bindings.ASSETS.delete=async key=>{if(oldAssets.has(key))throw new Error('Injected older owner deletion outage');return originalDelete(key);};
  await assert.rejects(f.store.recoverCanceledAssets(scopeKey),/recovery incomplete/);
  assert.equal(f.objects.has(newest),true,'the first bounded batch covers only the sixteen old owners');
  await assert.rejects(f.store.recoverCanceledAssets(scopeKey),/recovery incomplete/);
  assert.equal(f.objects.has(newest),false,'fair rotation must probe the newer canceled owner on the next request');
  const rows=await f.bindings.DB.prepare('SELECT write_id,asset_ids,last_checked_at FROM snapshot_write_cancellations WHERE scope_key = ?').bind(scopeKey).all();
  assert.equal(rows.results.length,17);assert.ok(rows.results.every(row=>JSON.parse(row.asset_ids).length===1));assert.ok(rows.results.some(row=>row.last_checked_at>16));
});
