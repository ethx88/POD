import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import ts from 'typescript';
import sharp from 'sharp';
import {planTextRaster,assertTextRasterTotal,assertRenderedTextRaster,assertCatalogTextRasterBudget,TEXT_RASTER_LIMITS} from '../shared/text-raster-budget.mjs';
import {createHash} from 'node:crypto';
import {startServer} from '../server/index.mjs';
import {createStorefrontHandler} from '../server/storefront.mjs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {renderPrintArtworkView} from '../server/storefront.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
const source=await fs.readFile(new URL('../server/storefront.mjs',import.meta.url),'utf8');
const ast=ts.createSourceFile('storefront.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const raster=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='catalogTextLayer');
assert.ok(raster,'actual text raster function exists');
const escapeXml=value=>value.replace(/[&<>"']/g,'');
function instrumentation(extra={planTextRaster,assertTextRasterTotal,assertRenderedTextRaster,TEXT_RASTER_LIMITS}) {
  let calls=0,active=0,peak=0;
  const fakeSharp=input=>({png(){return this;},resize(){return this;},composite(){return this;},async toBuffer(options){
    if(input.text){calls++;active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,0));active--;}
    return options?.resolveWithObject?{data:Buffer.from([1]),info:{width:extra.actualWidth??8,height:extra.actualHeight??8}}:Buffer.from([1]);
  }});
  const keys=['sharp','escapeXml','clippedComposite',...Object.keys(extra)];
  const values=[fakeSharp,escapeXml,async()=>null,...Object.values(extra)];
  const render=Function(...keys,`${raster.getText(ast)};return catalogTextLayer;`)(...values);
  return {render,get calls(){return calls;},get peak(){return peak;}};
}
const layer=(text,extra={})=>({id:'text',type:'text',text,font:'Lora',weight:400,sizePt:36,color:'#1234ab',align:'center',tracking:0,x:.1,y:.1,width:.8,height:.8,rotation:0,...extra});
const surface={widthMm:300,heightMm:400,dpi:300};
for(const [label,entry,shape] of [
  ['2500 nonblank lines',layer(Array(2500).fill('A').join('\n')),{widthMm:10,heightMm:10}],
  ['large tracked unbroken line',layer('W'.repeat(5000),{sizePt:5000,tracking:1000}),surface],
]) test(`actual raster preflight rejects ${label} before any Sharp text allocation`,async()=>{
  const h=instrumentation();
  await assert.rejects(()=>h.render(entry,2400,2400,shape),/raster|budget|line/i);
  assert.equal(h.calls,0);
});
test('valid multiline raster schedules at most one text allocation at a time',async()=>{
  const h=instrumentation();await h.render(layer('One\n\nTwo\nThree'),600,600,surface);
  assert.equal(h.calls,3);assert.equal(h.peak,1,'Promise.all must not schedule all text rasters concurrently');
});
test('valid actual PNG text preserves font, weight, tracking, alignment and immutable layer stack',async()=>{
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});
  product.exportWidth=600;product.exportHeight=600;
  product.catalog.layouts[0].layers=[layer('An & <B>\nFamily',{tracking:12,weight:700,sizePt:48,align:'right'})];
  const before=structuredClone(product);
  const output=await renderPrintArtworkView({assetById:async()=>null},{product,slots:[]},{});
  const pixels=await sharp(output).ensureAlpha().raw().toBuffer();
  assert.ok(pixels.some((value,index)=>index%4===3&&value>0));assert.deepEqual(product,before);
  const sha=createHash('sha256').update(pixels).digest('hex');
  if(process.env.POD_QA_EXPECTED_TEXT_SHA)assert.equal(sha,(await fs.readFile(process.env.POD_QA_EXPECTED_TEXT_SHA,'utf8')).trim(),'valid text pixels match captured baseline');
  if(process.env.POD_QA_ARTIFACT_DIR){await fs.mkdir(process.env.POD_QA_ARTIFACT_DIR,{recursive:true});await fs.writeFile(`${process.env.POD_QA_ARTIFACT_DIR}/valid-text.png`,output);await fs.writeFile(`${process.env.POD_QA_ARTIFACT_DIR}/valid-text.sha256`,sha+'\n');}
});
test('actual dimension postcondition stops before a second raster even when a glyph exceeds the screen estimate',async()=>{
  const h=instrumentation({planTextRaster,assertTextRasterTotal,assertRenderedTextRaster,TEXT_RASTER_LIMITS,actualWidth:8193,actualHeight:1});
  await assert.rejects(()=>h.render(layer('First\nSecond'),600,600,surface),/actual dimensions/);assert.equal(h.calls,1);
});
test('screen and actual request totals honor exact boundaries and reject nonfinite/negative input',()=>{
  assert.doesNotThrow(()=>assertTextRasterTotal(TEXT_RASTER_LIMITS.requestPixels));
  for(const value of [TEXT_RASTER_LIMITS.requestPixels+1,NaN,Infinity,-1])assert.throws(()=>assertTextRasterTotal(value),/budget/);
  const exact={actualPixels:TEXT_RASTER_LIMITS.requestPixels-1};assert.equal(assertRenderedTextRaster({width:1,height:1},0,exact),1);
  assert.throws(()=>assertRenderedTextRaster({width:1,height:1},0,exact),/request/);
  for(const patch of [{font:{}},{weight:NaN},{color:{}},{tracking:NaN},{tracking:Infinity},{tracking:-1001},{sizePt:NaN},{sizePt:Infinity},{sizePt:1e308},{width:Infinity},{height:NaN}])assert.throws(()=>planTextRaster(layer('Text',patch),600,600,surface),/budget/);
  assert.doesNotThrow(()=>planTextRaster(layer(Array(64).fill('A').join('\n')),600,600,surface));
  for(const separator of ['\n','\r','\r\n','\u0085','\u2028','\u2029'])assert.throws(()=>planTextRaster(layer(Array(65).fill('A').join(separator)),600,600,surface),/line count/);
});
test('Unicode and negative tracking remain real raster-positive and hostile combining/tab costs reject safely',async()=>{
  for(const text of ['Tiếng Việt có dấu','漢字かなカナ','Hello 🌈 👨‍👩‍👧‍👦','e\u0301 a\u0308','First\tSecond']) {
    for(const tracking of [0,-12,12]) {
      const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});product.exportWidth=600;product.exportHeight=600;
      product.catalog.layouts[0].layers=[layer(text,{tracking})];assert.doesNotThrow(()=>assertCatalogTextRasterBudget(product));
      const pixels=await sharp(await renderPrintArtworkView({assetById:async()=>null},{product,slots:[]},{})).ensureAlpha().raw().toBuffer();
      assert.ok(pixels.some((value,index)=>index%4===3&&value>0),`${text}/${tracking}: glyphs survive`);
    }
  }
  for(const text of ['a'+'\u0301'.repeat(1000),'\t'.repeat(2000)+'A','漢'.repeat(5000),'🌈'.repeat(2500)])assert.throws(()=>planTextRaster(layer(text,{sizePt:5000,tracking:-1000}),2400,2400,surface),/budget/);
});
const ADMIN='round31-text-raster-admin-secret';
async function apiFixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round31-text-api-'));const app=await startServer({dataDir:dir});
  const handler=createStorefrontHandler({store:app.store,adminToken:ADMIN});
  const server=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{await new Promise(resolve=>server.close(resolve));await app.close();await fs.rm(dir,{recursive:true,force:true});});
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});product.exportWidth=600;product.exportHeight=600;
  product.slots=[{id:'name',label:'Name',type:'text',required:false,x:.1,y:.1,width:.5,height:.1,fontSize:24,maxLength:20}];
  product.catalog.layouts[0].layers=[layer('Safe design')];
  const post=(route,body,api=false)=>fetch(`http://127.0.0.1:${api?app.port:server.address().port}${route}`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${ADMIN}`},body:JSON.stringify(body)});
  const state=async()=>({products:await app.store.list('products'),customizations:await app.store.list('customizations'),version:app.store.mutationVersion(),files:await Promise.all((await fs.readdir(dir,{recursive:true})).sort().map(async file=>{const absolute=path.join(dir,file);return (await fs.stat(absolute)).isFile()?[file,createHash('sha256').update(await fs.readFile(absolute)).digest('hex')]:[file];}))});
  return {app,post,product,state};
}
function adversaries(product) {
  const many=structuredClone(product);many.catalog.layouts[0].layers=Array.from({length:80},(_,index)=>layer('Small text',{id:`text-${index}`}));
  const large=structuredClone(product);large.catalog.layouts[0].layers=[layer('W'.repeat(5000),{sizePt:5000,tracking:1000})];
  const lines=structuredClone(product);lines.catalog.layouts[0].layers=[layer(Array(2500).fill('A').join('\n'))];
  const override=structuredClone(product);const size=override.catalog.typeSnapshot.sizes[1];size.surfaceOverrides={front:{widthMm:16,heightMm:16}};override.catalog.layouts[0].placement={x:.4,y:.4,width:.2,height:.2,rotation:0};override.catalog.layouts[0].layers[0]=layer('Safe design',{x:.4,y:.4,width:.2,height:.2});override.slots??=[];override.slots[0]={...override.slots[0],x:.4,y:.4,width:.2,height:.2};
  return [many,large,lines,override];
}
test('actual API, local publication and bridge reject over-budget text before SQLite/assets/secrets mutation',async t=>{
  const f=await apiFixture(t);
  for(const product of adversaries(f.product)) {
    const before=await f.state();const api=await f.post('/api/records/products',product,true);assert.equal(api.status,400,await api.clone().text());assert.match((await api.json()).error,/budget/);assert.deepEqual(await f.state(),before);
    await f.app.store.upsert('products',product);const stored=await f.state();
    const publish=await f.post('/api/customize/publish',{productId:product.id});assert.equal(publish.status,400,await publish.clone().text());assert.match((await publish.json()).error,/budget/);assert.deepEqual(await f.state(),stored);
    const bridge=structuredClone(product);
    const imported=await f.post('/api/customize/admin/import-publish',{product:bridge,assets:{}});assert.equal(imported.status,400,await imported.clone().text());assert.match((await imported.json()).error,/budget/);assert.deepEqual(await f.state(),stored);
  }
});
test('historical unsafe published template rejects customer snapshot before writes, and valid template still exports native PNG',async t=>{
  const f=await apiFixture(t);await f.app.store.upsert('products',f.product);
  const publish=await f.post('/api/customize/publish',{productId:f.product.id});assert.equal(publish.status,201,await publish.clone().text());const {token}=await publish.json();
  const valid=await f.post('/api/customize/snapshots',{token,values:[]});assert.equal(valid.status,201,await valid.clone().text());
  const image=await fetch((await valid.json()).previewUrl);const png=Buffer.from(await image.arrayBuffer());assert.equal((await sharp(png).metadata()).format,'png');
  const published=(await f.app.store.list('customizations')).find(record=>record.kind==='template');assert.ok(published);
  published.template.product=adversaries(f.product)[2];await f.app.store.upsert('customizations',published);
  const before=await f.state();const unsafe=await f.post('/api/customize/snapshots',{token,values:[]});assert.equal(unsafe.status,400,await unsafe.clone().text());assert.deepEqual(await f.state(),before);
});
test('enabled-size alternatives use the expensive unselected size while disabled alternatives do not spend raster budget',()=>{
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});product.exportWidth=600;product.exportHeight=600;
  product.catalog.layouts[0].layers=[layer('Safe design')];
  const costly=adversaries(product)[3];
  assert.throws(()=>assertCatalogTextRasterBudget(costly),/budget/);
  for(const variant of costly.catalog.variants)if(variant.sizeId===costly.catalog.typeSnapshot.sizes[1].id)variant.enabled=false;
  assert.doesNotThrow(()=>assertCatalogTextRasterBudget(costly));
});
test('actual prepared container includes the exact helper bytes and imports a guarded storefront outside the checkout',async t=>{
  const repo=fileURLToPath(new URL('..',import.meta.url));const sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'round31-container-'));t.after(()=>fs.rm(sandbox,{recursive:true,force:true}));
  for(const directory of ['deploy/cloudflare/scripts','public/storefront','public/samples'])await fs.mkdir(path.join(sandbox,directory),{recursive:true});
  for(const directory of ['shared','src/lib','public/mockup-templates/v4','server','assets/storefront-fonts'])await fs.cp(path.join(repo,directory),path.join(sandbox,directory),{recursive:true});
  const script=path.join(sandbox,'deploy/cloudflare/scripts/prepare-container.mjs');await fs.copyFile(path.join(repo,'deploy/cloudflare/scripts/prepare-container.mjs'),script);
  execFileSync(process.execPath,[script]);await fs.symlink(path.join(repo,'node_modules'),path.join(sandbox,'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const container=path.join(sandbox,'deploy/cloudflare/container');
  assert.deepEqual(await fs.readFile(path.join(container,'shared/text-raster-budget.mjs')),await fs.readFile(path.join(repo,'shared/text-raster-budget.mjs')));
  const module=await import(pathToFileURL(path.join(container,'server/storefront.mjs')).href);assert.equal(typeof module.renderArtwork,'function');
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});
  product.catalog.layouts[0].layers=[layer(Array(65).fill('A').join('\n'))];
  await assert.rejects(()=>module.renderArtwork({assetById:async()=>null},{product,slots:[]},{}),/line count/);
});
