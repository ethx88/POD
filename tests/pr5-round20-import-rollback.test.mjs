import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,mkdtemp,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {createRequire} from 'node:module';
import http from 'node:http';
import crypto from 'node:crypto';
import initSqlJs from 'sql.js';
import sharp from 'sharp';
import ts from 'typescript';
import {createCloudStorage} from '../server/cloud-storage.mjs';
import {createCatalogProduct,createProductType} from '../shared/catalog.mjs';
import {createStorefrontHandler} from '../server/storefront.mjs';

const require=createRequire(import.meta.url);
const SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')});
const assetSource=await readFile(new URL('../deploy/cloudflare/src/storage-assets.ts',import.meta.url),'utf8');
const assetCode=ts.transpileModule(assetSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const assetHandler=Function('exports',`${assetCode};return exports.handleAssetRequest;`)({});
const source=await readFile(new URL('../deploy/cloudflare/src/index.ts',import.meta.url),'utf8');
const storageCode=ts.transpileModule(source.slice(source.indexOf('const COLLECTIONS'),source.indexOf('export class PodStorefrontContainer')),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const privateHandler=Function('env','handleAssetRequest',`${storageCode};return storageRequest;`)({},assetHandler);
const adminToken='round20-cloud-rollback-admin-fixture-123456';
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
  const bindings={POD_STORAGE_ENCRYPTION_KEY:'round20-private-storage-encryption-fixture32',DB:{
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

function importBody() {
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Imported design',imageUrl:'/assets/catalog-0'},{id:'imported-product'});
  product.artworkUrl='';product.backArtworkUrl='';product.exportWidth=600;product.exportHeight=600;
  product.slots=[{id:'photo',label:'Photo',type:'image',required:false,x:.2,y:.2,width:.4,height:.4,fit:'contain'}];
  const front=product.catalog.layouts.find(layout=>layout.surfaceId==='front');
  front.secondaryArtworkUrl='/assets/catalog-1';front.colorArtworks={[product.catalog.selectedColorId]:'/assets/catalog-0'};
  return {product,assets:{'catalog-0':{name:'catalog-first.png',dataUrl},'catalog-1':{name:'catalog-second.png',dataUrl},artwork:{name:'legacy-front.png',dataUrl},backArtwork:{name:'legacy-back.png',dataUrl}}};
}
const importTemplate=(f,body=importBody())=>fetch(f.base+'/api/customize/admin/import-publish',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${adminToken}`},body:JSON.stringify(body)});

for(const stage of ['later-source','publication'])test(`failed remote import ${stage} rolls back every owned asset and incomplete template`,async t=>{
  const f=await fixture(t),before=f.state();let fired=false;
  f.setFault(request=>{
    const path=new URL(request.url).pathname;
    const target=stage==='later-source'?request.method==='PUT'&&path.startsWith('/assets/')&&Buffer.from(request.headers.get('x-asset-name')||'','base64url').toString()==='catalog-second.png'
      :request.method==='PUT'&&path.startsWith('/records/customizations/')&&!path.includes('/template-import-write-');
    if(target&&!fired){fired=true;return true;}return false;
  });
  const failed=await importTemplate(f);assert.equal(failed.status,500,await failed.clone().text());assert.equal(fired,true);
  assert.deepEqual(f.state(),before,'all imported sources and unpublished template records must be removed');
});


async function localFixture(t) {
  const root=await mkdtemp(path.join(os.tmpdir(),'pod-round20-import-'));
  let app=await startStorefrontServer({dataDir:root,port:0,adminToken,encryptionKey:'ab'.repeat(32)});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  await app.store.saveAsset({name:'unrelated.png',dataUrl});
  const state=async()=>{
    const db=new SQL.Database(await readFile(path.join(root,'pod-studio.sqlite')));
    try{return {objects:(await readdir(path.join(root,'assets'))).sort(),assets:db.exec('SELECT id FROM assets ORDER BY id')[0]?.values||[],secrets:db.exec('SELECT scope,id FROM secrets ORDER BY scope,id')[0]?.values||[],records:db.exec('SELECT id,data FROM records ORDER BY collection,id')[0]?.values||[]};}finally{db.close();}
  };
  return {get store(){return app.store;},get base(){return `http://127.0.0.1:${app.port}`;},state,async restart(){await app.close();app=await startStorefrontServer({dataDir:root,port:0,adminToken,encryptionKey:'ab'.repeat(32)});}};
}

async function seedImport(f) {
  const response=await importTemplate(f);assert.equal(response.status,201,await response.clone().text());
  const published=await response.json();
  const template=await fetch(f.base+'/api/customize/template/'+published.token);assert.equal(template.status,200);
  return {published,template:await template.json(),state:await f.state()};
}

for(const backend of ['local','cloud'])for(const stage of ['first-source','second-source','front-artwork','back-artwork','publication','publish-token','commit-marker','journal']) {
  test(`${backend} import ${stage} persisted-then-throw preserves prior publication and retry succeeds`,async t=>{
    const f=await (backend==='local'?localFixture(t):fixture(t));
    const prior=await seedImport(f);let injected=false;
    const method=['first-source','second-source','front-artwork','back-artwork'].includes(stage)?'saveAsset':stage==='publish-token'?'setSecret':'upsert';
    const original=f.store[method];
    f.store[method]=async(...args)=>{
      const result=await original(...args);
      const target=method==='saveAsset'?args[0].name===({'first-source':'catalog-first.png','second-source':'catalog-second.png','front-artwork':'legacy-front.png','back-artwork':'legacy-back.png'})[stage]
        :method==='setSecret'?args[0]==='storefront-publish':stage==='publication'?args[1].kind==='template'
        :args[1].kind==='template-import-write'&&args[1].state===(stage==='commit-marker'?'committed':'pending');
      if(target&&!injected){injected=true;throw new Error('Injected import write acknowledgement failure');}return result;
    };
    const failed=await importTemplate(f);assert.equal(failed.status,500,await failed.clone().text());assert.equal(injected,true);
    assert.deepEqual(await f.state(),prior.state);
    f.store[method]=original;
    const originalRead=await fetch(f.base+'/api/customize/template/'+prior.published.token);assert.equal(originalRead.status,200);assert.deepEqual(await originalRead.json(),prior.template);
    const retry=await importTemplate(f);assert.equal(retry.status,201,await retry.clone().text());
    assert.equal((await f.state()).assets.length,prior.state.assets.length+4,'each unique catalog source is saved once even when it appears in multiple fields');
    assert.equal((await f.store.list('customizations')).filter(record=>record.kind==='template-import-write').length,0);
  });
}

for(const backend of ['local','cloud'])test(`${backend} pending import journal survives cleanup outage and restart`,async t=>{
  const f=await (backend==='local'?localFixture(t):fixture(t)),prior=await seedImport(f);
  const upsert=f.store.upsert;
  f.store.upsert=async(...args)=>{const result=await upsert(...args);if(args[1].kind==='template')throw new Error('Injected publish acknowledgement failure');return result;};
  f.store.deleteAsset=async()=>{throw new Error('Injected import asset cleanup outage');};
  const failed=await importTemplate(f);assert.equal(failed.status,503);
  const pending=(await f.store.list('customizations')).find(record=>record.kind==='template-import-write');assert.equal(pending.state,'pending');assert.equal(pending.assets.length,4);
  await f.restart();
  const retried=await importTemplate(f);assert.equal(retried.status,201,await retried.clone().text());
  for(const id of pending.assets)assert.equal(await f.store.assetById(id),null);
  assert.equal((await f.state()).assets.length,prior.state.assets.length+4);
  const originalRead=await fetch(f.base+'/api/customize/template/'+prior.published.token);assert.equal(originalRead.status,200);assert.deepEqual(await originalRead.json(),prior.template);
});

for(const backend of ['local','cloud'])test(`${backend} committed import journal removal failure preserves its published token on recovery`,async t=>{
  const f=await (backend==='local'?localFixture(t):fixture(t)),prior=await seedImport(f);
  const remove=f.store.delete;
  f.store.delete=async(collection,id)=>{if(id.startsWith('template-import-write-'))throw new Error('Injected committed journal removal outage');return remove(collection,id);};
  const imported=await importTemplate(f);assert.equal(imported.status,201,await imported.clone().text());const result=await imported.json();
  const committed=(await f.store.list('customizations')).find(record=>record.kind==='template-import-write');assert.equal(committed.state,'committed');
  f.store.delete=remove;await f.restart();
  const next=await importTemplate(f);assert.equal(next.status,201,await next.clone().text());
  const original=await fetch(f.base+'/api/customize/template/'+result.token);assert.equal(original.status,200);
  for(const id of committed.assets)assert.ok(await f.store.assetById(id));
  assert.equal((await f.state()).assets.length,prior.state.assets.length+8);
  assert.equal((await f.store.list('customizations')).filter(record=>record.kind==='template-import-write').length,0);
});

for(const stage of ['asset','publication','journal','publish-token'])for(const phase of ['before',stage==='asset'?'r2':'sql']) {
  test(`cloud import late ${stage} ${phase} cannot resurrect canceled resources or mutate a successful retry`,async t=>{
    const f=await fixture(t),prior=await seedImport(f);
    f.setRace({phase,match:request=>{
      const pathname=new URL(request.url).pathname;if(request.method!=='PUT')return false;
      if(stage==='asset')return pathname.startsWith('/assets/');
      if(stage==='publication')return pathname.startsWith('/records/customizations/')&&!pathname.includes('/template-import-write-');
      if(stage==='journal')return pathname.startsWith('/records/customizations/template-import-write-');
      return pathname.startsWith('/secrets/storefront-publish/');
    }});
    const failed=await importTemplate(f);assert.equal(failed.status,500,await failed.clone().text());assert.deepEqual(f.state(),prior.state);
    const retried=await importTemplate(f);assert.equal(retried.status,201,await retried.clone().text());const result=await retried.json(),after=f.state();
    const late=await f.finishLate();assert.equal(late[0].status,409);assert.deepEqual(f.state(),after);
    assert.equal((await fetch(f.base+'/api/customize/template/'+result.token)).status,200);
    assert.deepEqual(await fetch(f.base+'/api/customize/template/'+prior.published.token).then(response=>response.json()),prior.template);
  });
}
