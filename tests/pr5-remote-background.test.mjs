import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import crypto from 'node:crypto';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';

// A detached, read-only baseline module can reproduce a regression without reverting production edits.
const storefront = await import(process.env.POD_BACKGROUND_BASELINE_MODULE
  ? pathToFileURL(process.env.POD_BACKGROUND_BASELINE_MODULE).href
  : '../server/storefront.mjs');
const adminToken = 'disposable-background-bridge-admin-secret-123456';
const raw = buffer => sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject:true});
const hexRgb = value => value.slice(1).match(/../g).map(channel => parseInt(channel,16));
const hash = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

async function fixture(t, remote) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(),'remote-background-'));
  const store = await createStorage({dataDir,encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()});
  const handler = storefront.createStorefrontHandler({store,adminToken,...(remote
    ? {remoteUrl:remote.base,remoteToken:adminToken}
    : {publicBaseUrl:'https://background-snapshot.example'})});
  const server = http.createServer(async(req,res)=>{
    if(!await handler(req,res,new URL(req.url,`http://${req.headers.host}`)))res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await store.close();await rm(dataDir,{recursive:true,force:true});});
  return {store,base:`http://127.0.0.1:${server.address().port}`};
}
async function post(server,route,body,authorized=true) {
  return fetch(server.base+route,{method:'POST',headers:{'content-type':'application/json',...(authorized?{authorization:`Bearer ${adminToken}`}:{})},body:JSON.stringify(body)});
}
async function createProduct(local,background,fromType=false) {
  const source = await sharp({create:{width:48,height:32,channels:4,background:'#ee2674'}}).png().toBuffer();
  const asset = await local.store.saveAsset({name:'owned-design.png',dataUrl:`data:image/png;base64,${source.toString('base64')}`});
  const type = createProductType('tshirt','background-type','Background shirt');
  if(fromType)type.defaultBackground=background;
  const product = createCatalogProduct(type,{id:'design',title:'Design',imageUrl:asset.url},{id:'background-product'});
  product.exportWidth=600;product.exportHeight=600;
  if(!fromType)product.mockupBackgroundColor=background;
  product.slots=[{id:'name',type:'text',label:'Name',required:false,x:.2,y:.2,width:.6,height:.2,fontSize:24,maxLength:30,color:'#111111'}];
  await local.store.upsert('products',product);
  return {product,source};
}
async function publish(local,product) {
  const response = await post(local,'/api/customize/publish',{productId:product.id});
  assert.equal(response.status,201,await response.clone().text());return response.json();
}
async function snapshot(remote,token) {
  const response = await post(remote,'/api/customize/snapshots',{token,values:[]},false);
  assert.equal(response.status,201,await response.clone().text());
  const result = await response.json();
  const preview = await fetch(remote.base+new URL(result.previewUrl).pathname);
  assert.equal(preview.status,200);return {...result,bytes:Buffer.from(await preview.arrayBuffer())};
}
async function evidence(name,remote,local) {
  if(!process.env.POD_BACKGROUND_EVIDENCE_DIR)return;
  await mkdir(process.env.POD_BACKGROUND_EVIDENCE_DIR,{recursive:true});
  await writeFile(path.join(process.env.POD_BACKGROUND_EVIDENCE_DIR,`${name}-remote.png`),remote);
  await writeFile(path.join(process.env.POD_BACKGROUND_EVIDENCE_DIR,`${name}-local.png`),local);
}

for(const fromType of [false,true]) {
  test(`authenticated bridge preserves ${fromType?'custom type default copied into product':'explicit product'} background and owned source bytes in native PNG`,async t=>{
    const remote=await fixture(t),local=await fixture(t,remote);
    assert.equal((await fetch(remote.base+'/api/customize/admin/status')).status,403,'public backend enforces administrator bearer');
    const background=fromType?'#894831':'#23647b';
    const {product,source}=await createProduct(local,background,fromType);
    assert.equal(product.mockupBackgroundColor,background,'catalog creation copies type default into product when selected');
    const original=structuredClone(product);
    const published=await publish(local,product),result=await snapshot(remote,published.token);
    const localBytes=await storefront.renderArtwork(local.store,{product,slots:product.slots},{});
    await evidence(fromType?'type-default':'explicit',result.bytes,localBytes);
    const remotePixels=await raw(result.bytes),localPixels=await raw(localBytes);
    assert.deepEqual([...remotePixels.data.subarray(0,3)],hexRgb(background),'customer native preview uses the same selected background');
    assert.deepEqual(remotePixels.data,localPixels.data,'entire remote native PNG matches local native rendering');
    const imported=(await remote.store.list('customizations')).find(record=>record.kind==='template').template.product;
    assert.equal(imported.mockupBackgroundColor,background,'published template stores the exact background field');
    const sourceUrl=imported.catalog.layouts.find(layout=>layout.surfaceId==='front').artworkUrl;
    const remoteAsset=await remote.store.assetById(sourceUrl.split('/').pop());
    assert.equal(hash(await readFile(remoteAsset.path)),hash(source),'bridge preserves original owned artwork bytes');
    assert.deepEqual(await local.store.get('products',product.id),original,'remote publishing does not mutate desktop product');
  });
}

test('background change creates a new token and PNG while existing template/snapshot retain their original bytes',async t=>{
  const remote=await fixture(t),local=await fixture(t,remote);
  const {product}=await createProduct(local,'#23647b');
  const originalPublished=await publish(local,product),original=await snapshot(remote,originalPublished.token);
  const templatesBefore=await remote.store.list('customizations');
  const oldTemplate=templatesBefore.find(record=>record.kind==='template');
  const oldSnapshot=templatesBefore.find(record=>record.kind==='snapshot');
  product.mockupBackgroundColor='#a96327';await local.store.upsert('products',product);
  const changedPublished=await publish(local,product),changed=await snapshot(remote,changedPublished.token);
  assert.notEqual(changedPublished.token,originalPublished.token,'changed background produces a distinct immutable publish token');
  assert.notEqual(changed.customizationToken,original.customizationToken);
  assert.deepEqual([...(await raw(changed.bytes)).data.subarray(0,3)],hexRgb(product.mockupBackgroundColor));
  assert.notEqual(hash(changed.bytes),hash(original.bytes),'new background reaches the actual saved PNG');
  const retainedTemplates=await remote.store.list('customizations');
  assert.deepEqual(retainedTemplates.find(record=>record.id===oldTemplate.id),oldTemplate);
  assert.deepEqual(retainedTemplates.find(record=>record.id===oldSnapshot.id),oldSnapshot);
  const oldPreview=await fetch(remote.base+new URL(original.previewUrl).pathname);
  assert.deepEqual(Buffer.from(await oldPreview.arrayBuffer()),original.bytes,'old grant serves exactly the originally approved PNG bytes');
  const oldReplay=await snapshot(remote,originalPublished.token);
  assert.deepEqual(oldReplay.bytes,original.bytes,'old published template still renders its original background');
});

test('publish and authenticated import reject malformed explicit background before persisting a template',async t=>{
  const remote=await fixture(t),local=await fixture(t,remote);
  const {product}=await createProduct(local,'#23647b');
  const countBefore=(await remote.store.list('customizations')).length;
  for(const invalid of ['#123','red','#1234567',null,42]) {
    const invalidProduct={...product,mockupBackgroundColor:invalid};await local.store.upsert('products',invalidProduct);
    const response=await post(local,'/api/customize/publish',{productId:invalidProduct.id});
    assert.equal(response.status,400,`local publish rejects ${JSON.stringify(invalid)}`);
    const direct={id:'invalid-background',title:'Invalid background',kind:'tshirt',color:'#ffffff',price:20,placement:product.placement,createdAt:product.createdAt,status:'draft',slots:product.slots,mockupBackgroundColor:invalid};
    const imported=await post(remote,'/api/customize/admin/import-publish',{product:direct,assets:{}});
    assert.equal(imported.status,400,`authenticated remote bridge rejects ${JSON.stringify(invalid)}`);
  }
  assert.equal((await remote.store.list('customizations')).length,countBefore,'invalid colors cannot create published records');
});
