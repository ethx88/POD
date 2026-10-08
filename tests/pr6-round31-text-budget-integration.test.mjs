import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import ts from 'typescript';
import sharp from 'sharp';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {startServer} from '../server/index.mjs';
import {createStorefrontHandler} from '../server/storefront.mjs';
import {createProductType,createCatalogProduct,assertPrintPanelBudget} from '../shared/catalog.mjs';
import {assertCatalogTextRasterBudget} from '../shared/text-raster-budget.mjs';
import {resolvePrintSurface,resolvePrintSurfaces,layoutDrawsInk} from '../shared/print-layout.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
const text=(id,label)=>({id,type:'text',text:label,font:'Lora',weight:400,sizePt:36,color:'#ff00ff',align:'center',tracking:0,x:.2,y:.2,width:.6,height:.2,rotation:0});
function product(kind) {
  const p=createCatalogProduct(createProductType(kind,`${kind}-type`,kind),{id:'design',title:'Design',imageUrl:''},{id:kind});p.exportWidth=600;p.exportHeight=600;
  for(const layout of p.catalog.layouts)layout.layers=[text(layout.surfaceId,layout.surfaceId)];
  return p;
}
const source=await fs.readFile(new URL('../server/storefront.mjs',import.meta.url),'utf8');
const ast=ts.createSourceFile('storefront.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const body=name=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(ast).replace(/^export /,'');
function routingHarness() {
  const calls=[];
  const renderPrint=async(store,template,values,view,id,budget)=>{calls.push({view,id,budget,prior:budget.actualPixels,values});budget.actualPixels+=10;return Buffer.from([1]);};
  const render=Function('assertPrintPanelBudget','assertCatalogTextRasterBudget','resolvePrintSurface','resolvePrintSurfaces','layoutDrawsInk','renderPrintArtworkView','renderNativeSnapshotView','concatenateNativeViews',`${body('customizationSlotTarget')}\n${body('renderArtwork')}\nreturn renderArtwork;`)(assertPrintPanelBudget,assertCatalogTextRasterBudget,resolvePrintSurface,resolvePrintSurfaces,layoutDrawsInk,renderPrint,async()=>Buffer.from([1]),async()=>Buffer.from([1]));
  return {render,calls};
}
test('actual snapshot routing shares sixth-argument budget between backpack physical panels and owns slots once',async()=>{
  const p=product('backpack');p.catalog.selectedSurfaceId='front-pocket';
  const h=routingHarness(),values={name:{type:'text',value:'Pocket'}};await h.render({}, {product:p,slots:[]}, values);
  assert.deepEqual(h.calls.map(call=>call.id),['main-panel','front-pocket']);
  assert.equal(h.calls[0].budget,h.calls[1].budget);assert.deepEqual(h.calls.map(call=>call.prior),[0,10]);
  assert.equal(h.calls[1].values,values);assert.deepEqual(h.calls[0].values,{});
});
test('actual snapshot routing caches one physical wrap raster across both views and keeps a shared budget across distinct front/back surfaces',async()=>{
  const wrap=routingHarness();await wrap.render({}, {product:product('mug'),slots:[]}, {});assert.equal(wrap.calls.length,1);
  const shirt=routingHarness();await shirt.render({}, {product:product('tshirt'),slots:[]}, {});
  assert.deepEqual(shirt.calls.map(call=>call.view),['front','back']);assert.equal(shirt.calls[0].budget,shirt.calls[1].budget);assert.equal(shirt.calls[1].prior,10);
});
test('explicit selected surfaceId remains the fifth argument and real Pango charges the sixth shared budget',async()=>{
  const p=product('backpack'),before=structuredClone(p),budget={actualPixels:0};
  const pocket=await renderPrintArtworkView({assetById:async()=>null},{product:p,slots:[]},{},'front','front-pocket',budget);
  assert.deepEqual([(await sharp(pocket).metadata()).width,(await sharp(pocket).metadata()).height],[600,330]);
  const first=budget.actualPixels;assert.ok(first>0);
  const main=await renderPrintArtworkView({assetById:async()=>null},{product:p,slots:[]},{},'front','main-panel',budget);
  assert.deepEqual([(await sharp(main).metadata()).width,(await sharp(main).metadata()).height],[545,600]);assert.ok(budget.actualPixels>first);
  assert.deepEqual(p,before);
});
test('canonical A4 calendar API/publication/customer PNG renders selected February and rejects an oversized unselected page without writes',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round31-calendar-integration-'));const app=await startServer({dataDir:dir});
  const ADMIN='calendar-integration-admin-secret-12345',handler=createStorefrontHandler({store:app.store,adminToken:ADMIN});
  const server=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{await new Promise(resolve=>server.close(resolve));await app.close();await fs.rm(dir,{recursive:true,force:true});});
  const post=(route,body,api=false)=>fetch(`http://127.0.0.1:${api?app.port:server.address().port}${route}`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${ADMIN}`},body:JSON.stringify(body)});
  const state=async()=>({products:await app.store.list('products'),customizations:await app.store.list('customizations'),version:app.store.mutationVersion(),files:await Promise.all((await fs.readdir(dir,{recursive:true})).sort().map(async file=>{const absolute=path.join(dir,file);return(await fs.stat(absolute)).isFile()?[file,createHash('sha256').update(await fs.readFile(absolute)).digest('hex')]:[file];}))});
  const type=createProductType('calendar','calendar-type','Calendar');type.calendarYear=2028;
  const p=createCatalogProduct(type,{id:'design',title:'Calendar',imageUrl:''},{id:'calendar'});p.exportWidth=2480;p.exportHeight=3508;p.catalog.selectedSurfaceId='month-02';
  p.slots=[{id:'name',type:'text',label:'Name',required:false,x:.1,y:.1,width:.5,height:.1,fontSize:24,maxLength:20}];
  assert.equal(p.catalog.layouts.length,13);assert.ok(p.catalog.layouts.find(layout=>layout.surfaceId==='month-02').layers.some(layer=>layer.id==='calendar-date-29'));
  await app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const saved=await post('/api/records/products',p,true);assert.equal(saved.status,200,await saved.clone().text());
  const publish=await post('/api/customize/publish',{productId:p.id});assert.equal(publish.status,201,await publish.clone().text());const {token}=await publish.json();
  const response=await post('/api/customize/snapshots',{token,values:[]});assert.equal(response.status,201,await response.clone().text());
  const image=await fetch((await response.json()).previewUrl);const pixels=Buffer.from(await image.arrayBuffer());const metadata=await sharp(pixels).metadata();assert.deepEqual([metadata.width,metadata.height],[1024,1024],'canonical A4 print canvas reaches the native template source resolution cap');
  if(process.env.POD_QA_ARTIFACT_DIR){await fs.mkdir(process.env.POD_QA_ARTIFACT_DIR,{recursive:true});await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'calendar-a4-february-2028.png'),pixels);}
  const snapshot=(await app.store.list('customizations')).find(record=>record.kind==='snapshot');assert.equal(snapshot.template.product.catalog.selectedSurfaceId,'month-02');assert.equal(snapshot.template.product.catalog.typeSnapshot.calendarYear,2028);
  const before=await state();
  for(const layout of p.catalog.layouts) {
    const oversized=structuredClone(p);oversized.catalog.layouts.find(candidate=>candidate.surfaceId===layout.surfaceId).layers.push({...text('oversized','W'.repeat(5000)),sizePt:5000,tracking:1000});
    const invalid=await post('/api/records/products',oversized,true);assert.equal(invalid.status,400,await invalid.clone().text());assert.match((await invalid.json()).error,/budget/);assert.deepEqual(await state(),before);
  }
  const stored=await app.store.get('products',p.id);const raw=structuredClone(stored);raw.catalog.layouts.find(layout=>layout.surfaceId==='month-12').layers.push({...text('unsafe-old','W'.repeat(5000)),sizePt:5000,tracking:1000});await app.store.upsert('products',raw);
  const historical=await state();const unsafePublish=await post('/api/customize/publish',{productId:p.id});assert.equal(unsafePublish.status,400,await unsafePublish.clone().text());assert.deepEqual(await state(),historical);
  assert.equal(createHash('sha256').update(await fs.readFile((await app.store.assetById(snapshot.previewAssetId)).path)).digest('hex'),createHash('sha256').update(pixels).digest('hex'),'existing immutable February preview survives rejected publication');
});
