import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {startServer} from '../server/index.mjs';

test('native session routes tools and previews without modifying records', async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'pod-workspace-'));
  const session=randomUUID();
  const routes=[];
  const service=await startServer({dataDir,workspace:{session,open:route=>routes.push(route),
    render:async(product,view)=>({bytes:Buffer.from(product.mockupBackgroundColor+view)})}});
  t.after(async()=>{await service.close();await rm(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+service.port;
  const post=(url,body,headers={})=>fetch(base+'/api/'+url,{method:'POST',
    headers:{'content-type':'application/json','x-pod-session':session,...headers},body:JSON.stringify(body)});
  const state=()=>fetch(base+'/api/state').then(r=>r.json());
  const route='/designs';
  assert.equal((await post('workspace/open',{route},{'x-pod-session':'wrong'})).status,403);
  assert.equal((await post('workspace/open',{route},{origin:base})).status,403);
  assert.equal((await post('workspace/open',{route})).status,200);
  assert.deepEqual(routes,['#/designs']);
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
  const body={id:'sample',revision:before.products[0].revision,background:'#123456',view:'back'};
  assert.equal((await post('workspace/render',{...body,revision:-1})).status,409);
  const {preview}=await (await post('workspace/render',body)).json();
  assert.equal(await (await fetch(base+preview)).text(),'#123456back');
  assert.deepEqual((await state()).products,before.products);
});
