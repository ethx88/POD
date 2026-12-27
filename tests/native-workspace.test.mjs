import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {startServer} from '../server/index.mjs';

test('native session exports and previews without modifying records', async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'pod-workspace-'));
  const session=randomUUID();
  const saved=[];
  const service=await startServer({dataDir,workspace:{session,async save(bytes,view) {
    saved.push({view,bytes});return 'front.webp';
  }}});
  t.after(async()=>{await service.close();await rm(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+service.port;
  const post=(url,body,headers={})=>fetch(base+'/api/'+url,{method:'POST',
    headers:{'content-type':'application/json','x-pod-session':session,...headers},body:JSON.stringify(body)});
  const state=()=>fetch(base+'/api/state').then(r=>r.json());
  assert.equal((await post('workspace/image',{},{'x-pod-session':'wrong'})).status,403);
  assert.equal((await post('workspace/image',{},{origin:base})).status,403);
  assert.equal((await post('workspace/image',{data:'bad',view:'front'})).status,400);
  const {productTypes}=await state();
  assert.equal(new Set(productTypes.map(row=>row.kind)).size,51);
  const type=productTypes[0];
  const edit={id:type.id,revision:type.revision,title:'Revised title'};
  assert.ok((await post('records/productTypes',edit)).ok);
  assert.equal((await post('records/productTypes',edit)).status,409);
  const png=await (await import('sharp')).default('public/samples/bloom.svg').png().toBuffer();
  const asset=await (await post('assets',{name:'flower.png',dataUrl:'data:image/png;base64,'+png.toString('base64')})).json();
  assert.ok((await post('records/designs',{id:'flower',title:'Flower',imageUrl:'/assets/'+asset.id,tags:[]})).ok);
  const batch=await (await post('catalog/batch',{designId:'flower',batchId:'first',items:[{typeId:type.id,productId:'sample'}]})).json();
  assert.deepEqual(batch.errors,[]);
  const before=await state();
  const webp=await (await import('sharp')).default(png).webp().toBuffer();
  const body={data:'data:image/webp;base64,'+webp.toString('base64'),view:'front'};
  const {preview}=await (await post('workspace/image',body)).json();
  assert.deepEqual(Buffer.from(await (await fetch(base+preview)).arrayBuffer()),webp);
  assert.equal(saved.length,0);
  assert.equal((await post('workspace/image',{...body,save:true})).status,200);
  assert.deepEqual(saved,[{view:'front',bytes:webp}]);
  assert.deepEqual((await state()).products,before.products);
});

test('native credentials are deferred, isolated and usable after restart',{skip:process.platform!=='win32'},async t=>{
  const {encrypt,decrypt}=await import('../desktop/secure.mjs');
  const {readFile,writeFile}=await import('node:fs/promises');
  const {default:init}=await import('sql.js');
  const SQL=await init();
  const dataDir=await mkdtemp(path.join(tmpdir(),'pod-dpapi-'));
  const metadata=path.join(dataDir,'Local State');
  await writeFile(metadata,'synthetic profile metadata');
  const legacy=await startServer({dataDir,encrypt:async()=> 'opaque-fixture',decrypt:async()=>{throw Error('legacy read');}});
  const servicePost=(server,collection,record)=>fetch('http://127.0.0.1:'+server.port+'/api/records/'+collection,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(record)});
  assert.ok((await servicePost(legacy,'stores',{id:'store',name:'Fixture',domain:'fixture.myshopify.com',secret:'legacy'})).ok);
  assert.ok((await servicePost(legacy,'connections',{id:'ai',name:'Fixture',provider:'openai',secret:'legacy'})).ok);
  await legacy.close();
  async function snapshot(){
    const db=new SQL.Database(await readFile(path.join(dataDir,'pod-studio.sqlite')));
    try {return db.exec('SELECT * FROM secrets ORDER BY scope,id');} finally {db.close();}
  }
  const before=await snapshot();
  const open=()=>startServer({dataDir,workspace:{session:randomUUID()},encrypt,decrypt});
  let app=await open();
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true,maxRetries:5});});
  const state=()=>fetch('http://127.0.0.1:'+app.port+'/api/state').then(r=>r.json());
  assert.equal((await state()).connections[0].needsReconnect,true);
  assert.equal((await state()).stores[0].needsReconnect,true);
  assert.equal(await app.store.getSecret('connection','ai'),null);
  const type=(await state()).productTypes[0];
  assert.ok((await servicePost(app,'productTypes',{id:type.id,revision:type.revision,title:'Offline edit'})).ok);
  await app.close();
  assert.deepEqual(await snapshot(),before);
  app=await open();
  assert.equal((await state()).connections[0].needsReconnect,true);
  const replacement=randomUUID();
  assert.ok((await servicePost(app,'connections',{id:'ai',secret:replacement})).ok);
  assert.equal((await state()).stores[0].needsReconnect,true);
  assert.ok((await servicePost(app,'stores',{id:'store',secret:replacement})).ok);
  await app.close();
  assert.deepEqual(await snapshot(),before);
  assert.equal((await readFile(path.join(dataDir,'pod-studio.sqlite'))).includes(Buffer.from(replacement)),false);
  app=await open();
  assert.equal((await state()).connections[0].needsReconnect,undefined);
  assert.equal((await state()).stores[0].hasSecret,true);
  assert.equal(await app.store.getSecret('connection','ai')===replacement,true);
  assert.equal(await app.store.getSecret('store','store')===replacement,true);
  assert.equal(await readFile(metadata,'utf8'),'synthetic profile metadata');
  assert.deepEqual(await snapshot(),before);
});
