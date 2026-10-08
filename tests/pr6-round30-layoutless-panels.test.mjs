import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as printLayout from '../shared/print-layout.mjs';
import * as catalogHelpers from '../shared/catalog.mjs';
import * as geometry from '../src/editor/geometry.mjs';
import * as projection from '../src/lib/product-surfaces.mjs';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {createSnapshotMemoryStore} from './helpers/snapshot-memory-store.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
import {createStorefrontHandler,renderPrintArtworkView,renderArtwork} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
import {mockupDrawsInk} from '../shared/mockup-readiness.mjs';

// Execute the actual browser renderer with a recording Canvas adapter.
function harness(overrides = {}) {
  const loads = [], operations = [], composites = [];
  class Canvas {
    width = 1; height = 1;
    context = {
      canvas: this,
      createImageData: (width, height) => ({width, height, data: new Uint8ClampedArray(width * height * 4)}),
      getImageData: (x, y, width, height) => {
        const image = this.context.createImageData(width, height);
        image.data.fill(255);
        return image;
      },
      drawImage: (source) => operations.push({source: source.src ?? source, mode: this.context.globalCompositeOperation, target: this}),
      putImageData: (image) => { this.pixels = image; },
      fillRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {},
      translate() {}, rotate() {}, scale() {}, rect() {},
    };
    getContext() { return this.context; }
  }
  class Image {
    naturalWidth = 64; naturalHeight = 32;
    set src(url) {
      this.url = url; loads.push(url);
      queueMicrotask(() => url.includes('missing') ? this.onerror() : this.onload());
    }
    get src() { return this.url; }
  }
  const base = {templateUrl: 'source', materialLayerUrl: 'optical', coverageLayerUrl: 'coverage', shadowLayerUrl: 'shadow', templateView: {x: 0, y: 0, width: .5, height: 1}, quad: printLayout.zoneToQuad([.1, .1, .9, .9]), displacement: 0, occlusions: [], ...overrides};
  const requires = {
    '../../shared/print-layout.mjs': printLayout,
    '../../shared/catalog.mjs': catalogHelpers,
    '../editor/geometry.mjs': geometry,
    '../editor/layer-composite': {
      ensureFontsReady: async () => {},
      composeLayers: async (layers, options) => {
        composites.push({layers, options});
        if (options.strict && layers.some((layer) => layer.src?.includes('missing'))) throw new Error('Missing layer');
        const canvas = new Canvas(); canvas.width = options.width; canvas.height = options.height; return canvas;
      },
    },
    './product-surfaces.mjs': {...projection, getSurfaceConfig: () => base},
  };
  const source = fs.readFileSync(new URL('../src/lib/product-mockup.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {exports, require: (id) => {
    assert.ok(requires[id], `Unexpected renderer dependency ${id}`); return requires[id];
  }, Image, document: {createElement: () => new Canvas()}, queueMicrotask, Uint8ClampedArray});
  return {render: exports.renderProductMockup, loads, operations, composites};
}
const ADMIN='round30-layoutless-panel-admin-secret';
const digest=buffer=>createHash('sha256').update(buffer).digest('hex');
const raw=buffer=>sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject:true});
async function fixture(t,selected='main-panel') {
  const root=await mkdtemp(path.join(os.tmpdir(),'round30-panel-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const store=createSnapshotMemoryStore({root});
  const bytes=await sharp({create:{width:16,height:16,channels:4,background:'#ff00ff'}}).png().toBuffer();
  const asset=await store.saveAsset({name:'original.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
  const product=createCatalogProduct(createProductType('backpack','bag-type','Bag'),{id:'design',title:'Design',imageUrl:asset.url},{id:'bag'});
  product.exportWidth=600;product.exportHeight=600;product.catalog.selectedSurfaceId=selected;
  product.slots=[{id:'name',type:'text',label:'Name',required:false,x:.1,y:.1,width:.5,height:.1,fontSize:24,maxLength:20}];
  product.catalog.layouts=[];
  const handler=createStorefrontHandler({store,adminToken:ADMIN});
  const server=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=(route,body)=>fetch(`http://127.0.0.1:${server.address().port}${route}`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${ADMIN}`},body:JSON.stringify(body)});
  return {store,product,asset,bytes,post};
}
async function snapshot(f) {
  await f.store.upsert('products',f.product);
  const publish=await f.post('/api/customize/publish',{productId:f.product.id});assert.equal(publish.status,201,await publish.clone().text());
  const response=await f.post('/api/customize/snapshots',{token:(await publish.json()).token,values:[]});assert.equal(response.status,201,await response.clone().text());
  const preview=await fetch((await response.json()).previewUrl);assert.equal(preview.status,200);return Buffer.from(await preview.arrayBuffer());
}
for(const selected of ['main-panel','front-pocket']) test(`customer PNG borrows flat artwork only for selected ${selected}, matching actual browser authority`,async t=>{
  const f=await fixture(t,selected),before=structuredClone(f.product);
  const browser=harness();await browser.render(f.product,{view:'front',surfaceId:selected,maxDimension:600});
  assert.equal(browser.loads.filter(url=>url===f.asset.url).length,1,'actual renderer loads flat fallback once');
  assert.equal(mockupDrawsInk({templateRecipe:{view:'front',surfaceId:selected,product:f.product}},f.product),true);
  const surface=printLayout.resolvePrintSurface(f.product.catalog,'front',selected);
  const flat=await renderPrintArtworkView(f.store,{product:f.product,slots:f.product.slots},{},'front',selected);
  const expected=await renderNativeSnapshotView(f.product,'front',[{surface,artwork:flat}]);
  const actual=await snapshot(f);
  assert.deepEqual(digest((await raw(actual)).data),digest((await raw(expected)).data),'unselected layoutless peer has no duplicated native ink');
  assert.deepEqual(f.product,before);assert.deepEqual(await f.store.get('products',f.product.id),before);
  assert.deepEqual(await import('node:fs/promises').then(fs=>fs.readFile(f.asset.path)),f.bytes,'original source bytes remain immutable');
  if(process.env.POD_QA_ARTIFACT_DIR){await mkdir(process.env.POD_QA_ARTIFACT_DIR,{recursive:true});await writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,`${selected}-snapshot.png`),actual);await writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,`${selected}-expected.png`),expected);}
});
test('present blank selected layout suppresses flat source and missing peer stays blank in browser/readiness/customer PNG',async t=>{
  const f=await fixture(t);f.product.catalog.layouts=[{surfaceId:'main-panel',artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0}}];
  const browser=harness();await browser.render(f.product,{view:'front',surfaceId:'main-panel',maxDimension:600});assert.equal(browser.loads.includes(f.asset.url),false);
  assert.equal(mockupDrawsInk({templateRecipe:{view:'front',surfaceId:'main-panel',product:f.product}},f.product),false);
  const expected=await renderNativeSnapshotView(f.product,'front',[]);
  assert.deepEqual(digest((await raw(await snapshot(f))).data),digest((await raw(expected)).data));
});
test('authored unselected peer retains its own quad and ink instead of being skipped with missing layouts',async t=>{
  const f=await fixture(t);const pocket=printLayout.resolvePrintSurface(f.product.catalog,'front','front-pocket');
  f.product.catalog.layouts=[{surfaceId:'front-pocket',artworkUrl:f.asset.url,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0}}];
  const panels=[];for(const id of ['main-panel','front-pocket'])panels.push({surface:printLayout.resolvePrintSurface(f.product.catalog,'front',id),artwork:await renderPrintArtworkView(f.store,{product:f.product,slots:[]},{},'front',id)});
  assert.deepEqual(digest((await raw(await snapshot(f))).data),digest((await raw(await renderNativeSnapshotView(f.product,'front',panels))).data),'two authored print canvases receive one native coverage pass');
  assert.ok(pocket.quad?.length===4);
});
test('back view keeps its selected flat fallback but never lends it to another layoutless back panel',async t=>{
  const f=await fixture(t);
  const type=createProductType('tshirt','shirt-type','Shirt');
  const back=type.surfaces.find(surface=>surface.views.includes('back'));
  type.surfaces.push({...structuredClone(back),id:'back-peer',name:'Back peer',quad:[{x:.2,y:.6},{x:.4,y:.6},{x:.4,y:.8},{x:.2,y:.8}]});
  f.product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:f.asset.url},{id:'shirt'});
  f.product.exportWidth=600;f.product.exportHeight=600;f.product.backArtworkUrl=f.asset.url;
  f.product.catalog.selectedSurfaceId='front';f.product.catalog.layouts=[];
  f.product.slots=[{id:'name',type:'text',label:'Name',required:false,x:.1,y:.1,width:.5,height:.1,fontSize:24,maxLength:20}];
  const browser=harness();await browser.render(f.product,{view:'back',maxDimension:600});assert.equal(browser.loads.filter(url=>url===f.asset.url).length,1);
  const views=[];
  for(const view of ['front','back']) {
    const surface=printLayout.resolvePrintSurface(f.product.catalog,view);
    const flat=await renderPrintArtworkView(f.store,{product:f.product,slots:f.product.slots},{},view,surface.id);
    views.push(await renderNativeSnapshotView(f.product,view,[{surface,artwork:flat}]));
  }
  const expected=await sharp({create:{width:1200,height:600,channels:4,background:'#e8e6e2'}}).composite(views.map((input,i)=>({input,left:i*600,top:0}))).png().toBuffer();
  const actual=await snapshot(f);assert.equal((await sharp(actual).metadata()).width,1200);
  assert.equal(digest((await raw(actual)).data),digest((await raw(expected)).data),'back native view retains exactly one layoutless flat fallback');
  const original=structuredClone(f.product);
  await renderArtwork(f.store,{product:f.product,slots:f.product.slots},{name:{type:'text',value:'Front only'}});
  assert.deepEqual(f.product,original,'front slot target and stored selection remain unchanged');
});
