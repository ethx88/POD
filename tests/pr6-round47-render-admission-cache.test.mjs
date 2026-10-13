import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as printLayout from '../shared/print-layout.mjs';
import * as geometry from '../src/editor/geometry.mjs';
import * as projection from '../src/lib/product-surfaces.mjs';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {createSnapshotMemoryStore} from './helpers/snapshot-memory-store.mjs';
import * as catalogHelpers from '../shared/catalog.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
import {createStorefrontHandler,renderPrintArtworkView,renderArtwork} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
import {mockupDrawsInk} from '../shared/mockup-readiness.mjs';

// Execute the actual browser renderer with a recording Canvas adapter.
function harness(overrides = {}) {
  const loads = [], operations = [], composites = [], canvases = [];
  class Canvas {
    constructor() {canvases.push(this);}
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
  return {render: exports.renderProductMockup, loads, operations, composites, canvases};
}
const ADMIN='round30-layoutless-panel-admin-secret';
const digest=buffer=>createHash('sha256').update(buffer).digest('hex');
const raw=buffer=>sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject:true});
async function fixture(t,selected='wrap') {
  const root=await mkdtemp(path.join(os.tmpdir(),'round30-panel-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const store=createSnapshotMemoryStore({root});
  const bytes=await sharp({create:{width:16,height:16,channels:4,background:'#ff00ff'}}).png().toBuffer();
  const asset=await store.saveAsset({name:'original.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
  const product=createCatalogProduct(createProductType('mug','mug-type','Mug'),{id:'design',title:'Design',imageUrl:asset.url},{id:'bag'});
  product.exportWidth=600;product.exportHeight=600;product.catalog.selectedSurfaceId=selected;
  product.slots=[{id:'name',type:'text',label:'Name',required:false,x:.2,y:.3,width:.3,height:.1,fontSize:20,maxLength:10}];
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
function historicalPanels(count,view='front'){
 const p=createCatalogProduct(createProductType('backpack'),{id:'design',title:'Design',imageUrl:'/assets/art'},{id:'historical'}),first=p.catalog.typeSnapshot.surfaces[0];p.catalog.typeSnapshot.surfaces=Array.from({length:count},(_,i)=>({...structuredClone(first),id:'panel-'+i,views:[view]}));p.catalog.layouts=p.catalog.typeSnapshot.surfaces.map(surface=>({surfaceId:surface.id,artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0}}));p.catalog.selectedSurfaceId='panel-0';return p;
}
for(const blank of [true,false])test(`actual browser renderer rejects three same-view historical panels before any Canvas or image creation, blank=${blank}`,async()=>{
 const p=historicalPanels(3),before=structuredClone(p);if(!blank)for(const layout of p.catalog.layouts)layout.artworkUrl='/assets/art';const raw=structuredClone(p),h=harness();await assert.rejects(h.render(p,{view:'front',maxDimension:320}),/giới hạn|catalog|panel budget/i);assert.equal(h.loads.length,0);assert.equal(h.canvases.length,0);assert.deepEqual(p,raw);assert.equal(before.catalog.typeSnapshot.surfaces.length,3);
});
test('browser budgets only requested view, preserves one/two panels and selected calendar alternative',async()=>{
 const mixed=historicalPanels(4);mixed.catalog.typeSnapshot.surfaces.forEach((surface,i)=>surface.views=[i===0?'front':'back']);const front=harness();await front.render(mixed,{view:'front',maxDimension:320});assert.ok(front.canvases.length>0);const back=harness();await assert.rejects(back.render(mixed,{view:'back',maxDimension:320}),/giới hạn|catalog|panel budget/i);assert.equal(back.loads.length,0);assert.equal(back.canvases.length,0);
 for(const count of [1,2]){const p=historicalPanels(count),h=harness(),before=structuredClone(p);await h.render(p,{view:'front',maxDimension:320});assert.ok(h.canvases.length>0);assert.deepEqual(p,before);}
 const calendar=createCatalogProduct(createProductType('calendar'),{id:'design',title:'Calendar',imageUrl:'/assets/art'},{id:'calendar'});calendar.catalog.selectedSurfaceId='month-06';const h=harness(),before=structuredClone(calendar);await h.render(calendar,{view:'front',surfaceId:'month-06',maxDimension:320});assert.equal(h.composites.length,1);assert.ok(h.composites[0].layers.some(layer=>layer.text?.includes('THÁNG 6')));assert.deepEqual(calendar,before);
});
for(const sameArtwork of [false,true])test(`actual HTTP snapshot uses each view's layoutless wrap artwork and placement, sameArtwork=${sameArtwork}`,async t=>{
 const f=await fixture(t);f.product.exportWidth=f.product.exportHeight=320;const blueBytes=await sharp({create:{width:16,height:16,channels:4,background:'#2244ff'}}).png().toBuffer(),blue=await f.store.saveAsset({name:'back.png',dataUrl:'data:image/png;base64,'+blueBytes.toString('base64')});f.product.backArtworkUrl=sameArtwork?f.asset.url:blue.url;f.product.backPlacement={x:.6,y:.1,width:.2,height:.4,rotation:0};const before=structuredClone(f.product),views=[];
 for(const view of ['front','back']){const surface=printLayout.resolvePrintSurface(f.product.catalog,view);const flat=await renderPrintArtworkView(f.store,{product:f.product,slots:[]},{},view,surface.id);views.push(await renderNativeSnapshotView(f.product,view,[{surface,artwork:flat}]));}
 const expected=await sharp({create:{width:640,height:320,channels:4,background:'#e8e6e2'}}).composite(views.map((input,i)=>({input,left:i*320,top:0}))).png().toBuffer(),actual=await snapshot(f);if(process.env.POD_ROUND47_ARTIFACT_DIR){await mkdir(process.env.POD_ROUND47_ARTIFACT_DIR,{recursive:true});await writeFile(path.join(process.env.POD_ROUND47_ARTIFACT_DIR,`wrap-${sameArtwork}-actual.png`),actual);await writeFile(path.join(process.env.POD_ROUND47_ARTIFACT_DIR,`wrap-${sameArtwork}-expected.png`),expected);}assert.equal(digest((await raw(actual)).data),digest((await raw(expected)).data),'front/back native pixels match independent view flat renders');assert.deepEqual(f.product,before);assert.deepEqual(await f.store.get('products',f.product.id),before);assert.deepEqual(await import('node:fs/promises').then(fs=>fs.readFile(f.asset.path)),f.bytes);assert.deepEqual(await import('node:fs/promises').then(fs=>fs.readFile(blue.path)),blueBytes);
});
test('authored wrap shares one decoded flat canvas including selected photo slot across both native views',async t=>{
 const f=await fixture(t),type=f.product.catalog.typeSnapshot;f.product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:f.asset.url},{id:'authored-wrap'});f.product.exportWidth=f.product.exportHeight=320;f.product.slots=[{id:'photo',label:'Photo',type:'image',required:false,x:.2,y:.3,width:.2,height:.2,fit:'contain'}];const slotBytes=await sharp({create:{width:16,height:16,channels:4,background:'#2244ff'}}).png().toBuffer(),slot=await f.store.saveAsset({name:'slot.png',dataUrl:'data:image/png;base64,'+slotBytes.toString('base64')});const reads=[],assetById=f.store.assetById;f.store.assetById=async id=>{reads.push(id);return assetById(id);};const before=structuredClone(f.product),values={photo:{type:'image',assetId:slot.id}};const actual=await renderArtwork(f.store,{product:f.product,slots:f.product.slots},values);assert.equal(reads.filter(id=>id===f.asset.id).length,1);assert.equal(reads.filter(id=>id===slot.id).length,1);const surface=printLayout.resolvePrintSurface(f.product.catalog,'front'),flat=await renderPrintArtworkView(f.store,{product:f.product,slots:f.product.slots},values,'front',surface.id),views=[];for(const view of ['front','back'])views.push(await renderNativeSnapshotView(f.product,view,[{surface,artwork:flat}]));const expected=await sharp({create:{width:640,height:320,channels:4,background:'#e8e6e2'}}).composite(views.map((input,i)=>({input,left:i*320,top:0}))).png().toBuffer();assert.equal(digest((await raw(actual)).data),digest((await raw(expected)).data));assert.deepEqual(f.product,before);assert.deepEqual(await import('node:fs/promises').then(fs=>fs.readFile(slot.path)),slotBytes);
});
test('present authored blank wrap suppresses legacy front/back fallback and reads no artwork assets',async t=>{
 const f=await fixture(t);f.product.backArtworkUrl=f.asset.url;f.product.catalog.layouts=[{surfaceId:'wrap',artworkUrl:'',layers:[],placement:{x:.2,y:.2,width:.6,height:.6,rotation:0}}];f.product.exportWidth=f.product.exportHeight=320;let reads=0;const assetById=f.store.assetById;f.store.assetById=async id=>{reads++;return assetById(id);};const before=structuredClone(f.product),actual=await renderArtwork(f.store,{product:f.product,slots:[]},{});assert.equal(reads,0);const expected=await sharp({create:{width:640,height:320,channels:4,background:'#e8e6e2'}}).composite([{input:await renderNativeSnapshotView(f.product,'front',[]),left:0,top:0},{input:await renderNativeSnapshotView(f.product,'back',[]),left:320,top:0}]).png().toBuffer();assert.equal(digest((await raw(actual)).data),digest((await raw(expected)).data));assert.deepEqual(f.product,before);
});
