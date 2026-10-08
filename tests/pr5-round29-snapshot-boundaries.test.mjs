import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {startServer} from '../server/index.mjs';
import {createStorefrontHandler, renderPrintArtworkView} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {mockupDrawsInk, catalogVisualState} from '../shared/mockup-readiness.mjs';
const ADMIN = 'round29-snapshot-admin-secret-123456';
const badColors = [{}, [], 1, true, null, '', '#fff', 'red', '#GG0000'];
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round29-'));
  let app = await startServer({dataDir: dir});
  const handler = createStorefrontHandler({store: app.store, adminToken: ADMIN});
  const server = http.createServer(async (req,res) => {if (!await handler(req,res,new URL(req.url,'http://localhost'))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async () => {await new Promise(resolve => server.close(resolve)); await app.close(); await fs.rm(dir,{recursive:true,force:true});});
  const post = (route,body,publicApi=false) => fetch(`http://127.0.0.1:${publicApi ? app.port : server.address().port}${route}`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${ADMIN}`},body:JSON.stringify(body)});
  const urls=[];
  for (const color of ['#ff0000','#00ffff']) {
    const png=await sharp({create:{width:16,height:16,channels:4,background:color}}).png().toBuffer();
    urls.push((await app.store.saveAsset({name:'ink.png',dataUrl:`data:image/png;base64,${png.toString('base64')}`})).url);
  }
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:urls[0]},{id:'product'});
  product.exportWidth=320; product.exportHeight=320; product.backArtworkUrl=urls[1];
  product.slots=[{id:'name',label:'Name',type:'text',required:false,x:.1,y:.1,width:.5,height:.1,fontSize:24,maxLength:20}];
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  return {get app(){return app;},post,product,urls,dir,async restart(){await app.close();app=await startServer({dataDir:dir});}};
}
async function pixels(input) {return sharp(input).ensureAlpha().raw().toBuffer({resolveWithObject:true});}
function ink(p,color) {let count=0;for(let i=0;i<p.data.length;i+=4) if(p.data[i+3]>0&&color.every((v,j)=>Math.abs(p.data[i+j]-v)<12)) count++;return count;}
async function state(f) {
  const disk={};
  for(const file of (await fs.readdir(f.dir,{recursive:true})).sort()) {
    const absolute=path.join(f.dir,file);if((await fs.stat(absolute)).isFile()) disk[file]=createHash('sha256').update(await fs.readFile(absolute)).digest('hex');
  }
  return {products:await f.app.store.list('products'),customizations:await f.app.store.list('customizations'),version:f.app.store.mutationVersion(),disk};
}
async function customerSnapshot(f) {
  const saved=await f.post('/api/records/products',f.product,true);
  assert.equal(saved.status,200,await saved.clone().text()); f.product=await saved.json();
  const published=await f.post('/api/customize/publish',{productId:f.product.id});
  assert.equal(published.status,201,await published.clone().text());
  const response=await f.post('/api/customize/snapshots',{token:(await published.json()).token,values:[]});
  assert.equal(response.status,201,await response.clone().text());
  const preview=await fetch((await response.json()).previewUrl);
  assert.equal(preview.status,200);
  return Buffer.from(await preview.arrayBuffer());
}
test('missing catalog layouts use both flat artworks in customer PNG and native compositor, matching approval state',async t=>{
  const f=await fixture(t); f.product.catalog.layouts=[];
  for(const [view,color] of [['front',[255,0,0]],['back',[0,255,255]]]) {
    assert.equal(mockupDrawsInk({templateRecipe:{view,product:f.product}},f.product),true);
    const flat=await renderPrintArtworkView(f.app.store,{product:f.product,slots:f.product.slots},{},view);
    assert.ok(ink(await pixels(flat),color)>100,'flat ink survives missing layout');
  }
  const before=catalogVisualState(f.product,undefined,'front');
  const changed=structuredClone(f.product); changed.artworkUrl=f.urls[1];
  assert.notDeepEqual(catalogVisualState(changed,undefined,'front'),before,'approval fingerprint tracks fallback source');
  const actual=await customerSnapshot(f), p=await pixels(actual);
  assert.equal(p.info.width,640,'back flat ink requires a second native panel');
  assert.ok(ink(p,[255,0,0])>100); assert.ok(ink(p,[0,255,255])>100);
  const natives=[];
  for(const view of ['front','back']) natives.push(await renderNativeSnapshotView(f.product,view,await renderPrintArtworkView(f.app.store,{product:f.product,slots:f.product.slots},{},view)));
  const expected=await sharp({create:{width:640,height:320,channels:4,background:'#00000000'}}).composite(natives.map((input,i)=>({input,left:i*320,top:0}))).png().toBuffer();
  assert.deepEqual((await pixels(expected)).data,p.data,'customer PNG preserves calibrated native output for both views');
  const webp=await sharp(actual).webp({lossless:true}).toBuffer();
  assert.deepEqual((await pixels(webp)).data,p.data,'actual WebP conversion preserves snapshot ink');
  if(process.env.POD_QA_ARTIFACT_DIR) {
    await fs.mkdir(process.env.POD_QA_ARTIFACT_DIR,{recursive:true});
    await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'customer-layoutless-front-back.png'),actual);
    await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'customer-layoutless-front-back.webp'),webp);
    await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'native-expected-front-back.png'),expected);
  }
});
test('missing back layout renders flat back ink in the actual customer snapshot while front layout stays authored',async t=>{
  const f=await fixture(t); f.product.catalog.layouts=f.product.catalog.layouts.filter(layout=>layout.surfaceId!=='back');
  const p=await pixels(await customerSnapshot(f));assert.equal(p.info.width,640);assert.ok(ink(p,[0,255,255])>100);
});
test('present blank layouts suppress flat fallback including the back peer',async t=>{
  const f=await fixture(t);
  for(const layout of f.product.catalog.layouts) {layout.layers=[];layout.artworkUrl='';layout.colorArtworks={};}
  assert.equal(ink(await pixels(await renderPrintArtworkView(f.app.store,{product:f.product,slots:f.product.slots},{})),[255,0,0]),0);
  const p=await pixels(await customerSnapshot(f)); assert.equal(p.info.width,320); assert.equal(ink(p,[0,255,255]),0);
});
test('invalid optional text colors reject actual product writes, publication and bridge import without mutation',async t=>{
  const f=await fixture(t);
  for(const color of badColors) {
    const candidate=structuredClone(f.product); candidate.slots[0].color=color;
    const before=await state(f); const response=await f.post('/api/records/products',candidate,true);
    assert.equal(response.status,400,`API rejects ${JSON.stringify(color)}: ${await response.clone().text()}`); assert.deepEqual(await state(f),before);
    await f.app.store.upsert('products',candidate); const stored=await state(f);
    const publish=await f.post('/api/customize/publish',{productId:candidate.id}); assert.equal(publish.status,400);assert.deepEqual(await state(f),stored);
    const bridge=structuredClone(candidate); delete bridge.catalog; bridge.artworkUrl='';bridge.backArtworkUrl='';
    const imported=await f.post('/api/customize/admin/import-publish',{product:bridge,assets:{}});assert.equal(imported.status,400);assert.deepEqual(await state(f),stored);
  }
  const records=await f.app.store.list('products');await f.restart();assert.deepEqual(await f.app.store.list('products'),records,'rejected publication/import leaves the stored historical product unchanged after SQLite restart');
});
test('omitted and six digit text colors remain valid through product API, publication and customer PNG',async t=>{
  const f=await fixture(t);
  for(const color of [undefined,'#12aBcF']) {
    const candidate=structuredClone(f.product);candidate.id=color?'hex':'default';if(color!==undefined)candidate.slots[0].color=color;
    const response=await f.post('/api/records/products',candidate,true);assert.equal(response.status,200,await response.clone().text());
    f.product=await response.json();
    const bridge=structuredClone(f.product);delete bridge.catalog;bridge.artworkUrl='';bridge.backArtworkUrl='';
    const imported=await f.post('/api/customize/admin/import-publish',{product:bridge,assets:{}});
    assert.equal(imported.status,201,await imported.clone().text());
    const publish=await f.post('/api/customize/publish',{productId:f.product.id});assert.equal(publish.status,201,await publish.clone().text());
    const snap=await f.post('/api/customize/snapshots',{token:(await publish.json()).token,values:[{slotId:'name',value:'Customer'}]});assert.equal(snap.status,201,await snap.clone().text());
    const p=await pixels(Buffer.from(await (await fetch((await snap.json()).previewUrl)).arrayBuffer()));assert.ok(p.info.width>=320);
    assert.equal((await f.app.store.get('products',f.product.id)).slots[0].color,color);
    const flat=await pixels(await renderPrintArtworkView(f.app.store,{product:f.product,slots:f.product.slots},{name:{type:'text',value:'Customer'}}));
    assert.ok(ink(flat,color?[18,171,207]:[34,34,34])>10,'default or explicit hex glyph ink survives rendering');
  }
});
