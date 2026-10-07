import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import {mkdtemp, rm, readdir, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';

const secret='transient-snapshot-fixture-admin-token-123456';
const binding={storeId:'shop',remoteProductId:'gid://shopify/Product/1'};
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const bytes=await sharp({create:{width:12,height:12,channels:4,background:'#00ffff'}}).png().toBuffer();
const dataUrl='data:image/png;base64,'+bytes.toString('base64');
async function fixture(t,{brokenArtwork=false}={}) {
  const root=await mkdtemp(path.join(os.tmpdir(),'pod-transient-upload-'));
  const app=await startStorefrontServer({dataDir:root,port:0,adminToken:secret,encryptionKey:'ab'.repeat(32)});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.port}`;
  const post=(pathname,body)=>fetch(base+pathname,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify(body)});
  const asset=await app.store.saveAsset({name:'design.png',dataUrl});
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'});
  product.exportWidth=600;product.exportHeight=600;
  product.slots=[{id:'photo',type:'image',label:'Photo',required:true,x:.2,y:.2,width:.4,height:.4,fit:'contain'}];
  if(brokenArtwork)product.catalog.layouts[0].artworkUrl='/assets/missing';
  await app.store.upsert('products',product);
  const variant=product.catalog.variants.find(variant=>variant.enabled);
  await app.store.upsert('remoteMaps',{id:'shop:product',remoteId:binding.remoteProductId,catalogVariantIds:{[variant.id]:'gid://shopify/ProductVariant/1'}});
  const response=await post('/api/customize/publish',{productId:product.id,storeId:'shop'});assert.equal(response.status,201,await response.clone().text());const published=await response.json();
  const activation=await post('/api/customize/admin/activate-publication',{token:published.token,shopifyBinding:binding});assert.equal(activation.status,200,await activation.clone().text());
  const files=()=>readdir(path.join(root,'assets')).then(files=>files.sort());
  const snapshot=attemptId=>post('/api/customize/snapshots',{token:published.token,variantId:'1',values:[{slotId:'photo',dataUrl}],...(attemptId?{attemptId}:{})});
  return {app,base,post,published,files,snapshot,asset};
}
test('failed render does not persist private customer upload bytes or an asset record',async t=>{
  const f=await fixture(t,{brokenArtwork:true}),before=await f.files();let writes=0;
  const saveAsset=f.app.store.saveAsset;f.app.store.saveAsset=async value=>{writes++;return saveAsset(value);};
  const response=await f.snapshot();assert.equal(response.status,404,await response.clone().text());
  assert.equal(writes,0,'customer images remain transient until a snapshot can commit');assert.deepEqual(await f.files(),before);
  assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot').length,0);
  assert.deepEqual(await readFile((await f.app.store.assetById(f.asset.id)).path),bytes);
});
test('superseded publication at the final commit check leaves no private upload records or bytes',async t=>{
  const f=await fixture(t),before=await f.files();let writes=0,checks=0,entered,release;
  const paused=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const get=f.app.store.get,saveAsset=f.app.store.saveAsset;
  f.app.store.get=async(collection,id)=>{if(collection==='customizations'&&id.startsWith('publication-')&&++checks===2){entered();await gate;}return get(collection,id);};
  f.app.store.saveAsset=async value=>{writes++;return saveAsset(value);};
  const pending=f.snapshot();await paused;
  const writesDuringRender=writes;
  const id=`publication-${hash(JSON.stringify([binding.storeId,binding.remoteProductId]))}`;
  await f.app.store.upsert('customizations',{id,kind:'publication',shopifyBinding:binding,templateId:'replacement',version:2});release();
  const response=await pending;assert.equal(response.status,409,await response.clone().text());assert.equal(writesDuringRender,0,'render must not write upload assets before the final publication check');assert.equal(writes,0);assert.deepEqual(await f.files(),before);
  assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot').length,0);
});
test('successful snapshot persists owned readable upload metadata and replay creates no additional assets',async t=>{
  const f=await fixture(t),before=await f.files();const attemptId='11111111-1111-4111-8111-111111111111';
  const response=await f.snapshot(attemptId);assert.equal(response.status,201,await response.clone().text());const result=await response.json();
  const records=(await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot');assert.equal(records.length,1);
  const record=records[0],value=record.values.photo;assert.deepEqual(Object.keys(value).sort(),['assetId','mimeType','name','type']);assert.equal(value.type,'image');assert.equal(value.mimeType,'image/png');
  const owned=await f.app.store.assetById(value.assetId);assert.deepEqual(await readFile(owned.path),bytes);assert.equal((await f.files()).length,before.length+2);
  const readback=await fetch(`${f.base}/api/customize/snapshots/${result.customizationToken}`,{headers:{authorization:`Bearer ${secret}`}});assert.equal(readback.status,200);const sanitized=await readback.json();
  assert.equal(sanitized.values.photo.type,'image');assert.equal(sanitized.values.photo.dataUrl,undefined);assert.equal(sanitized.values.photo.buffer,undefined);
  const uploaded=await fetch(sanitized.values.photo.url);assert.equal(uploaded.status,200);assert.deepEqual(Buffer.from(await uploaded.arrayBuffer()),bytes);
  const after=await f.files();const replay=await f.snapshot(attemptId);assert.equal(replay.status,201);assert.equal((await replay.json()).customizationToken,result.customizationToken);assert.deepEqual(await f.files(),after);
  assert.deepEqual((await f.app.store.list('customizations')).filter(item=>item.kind==='snapshot'),records);
});

test('concurrent image attempt replay shares one persisted upload and one preview',async t=>{
  const f=await fixture(t),before=await f.files(),attemptId='22222222-2222-4222-8222-222222222222';
  const responses=await Promise.all([f.snapshot(attemptId),f.snapshot(attemptId)]);
  const results=await Promise.all(responses.map(async response=>{assert.equal(response.status,201,await response.clone().text());return response.json();}));
  assert.equal(results[0].customizationToken,results[1].customizationToken);assert.equal((await f.files()).length,before.length+2);
  assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='snapshot').length,1);
});
