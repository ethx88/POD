import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import test from 'node:test';
import sharp from 'sharp';
import ts from 'typescript';
import {normalizeQuad, validateQuad, isRecipeOutdated} from '../src/lib/mockup-renderer.ts';
import {createServer} from 'vite';
import {createProductType, createCatalogProduct, migrateCatalog, MOCKUP_COMPOSITOR, hasCatalogSnapshot} from '../shared/catalog.mjs';
import {catalogLifestyleVisualState, catalogMockupVariants, isCurrentApprovedMockup, hasValidCalendarMockupPage, LIFESTYLE_PROJECTION} from '../shared/mockup-readiness.mjs';
import {resolvePrintSurface} from '../shared/print-layout.mjs';
import {createStorage} from '../server/storage.mjs';
import {deriveMockupApprovals, syncShopifyProduct} from '../server/shopify.mjs';

const require = createRequire(import.meta.url);
const fullQuad = [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
function fixture() {
  const product = createCatalogProduct(createProductType('tshirt','lifestyle-type','Lifestyle'), {id:'design',title:'Lifestyle',imageUrl:'/assets/source'}, {id:'lifestyle-product'});
  product.slots = [{id:'name',label:'Name',type:'text',required:false,x:.1,y:.1,width:.3,height:.1}];
  const mockup = {id:'lifestyle',productId:product.id,imageUrl:'/assets/image',status:'approved',lifestyleRecipe:{version:1,compositor:MOCKUP_COMPOSITOR,projection:LIFESTYLE_PROJECTION,view:'front',backgroundUrl:'/assets/photo',maskUrl:'/assets/mask',quad:fullQuad,texture:34,shadow:0,opacity:94,displacement:9,product:structuredClone(product)}};
  return {product,mockup};
}

test('lifestyle snapshot binds catalog layers, selected color, size geometry and its own renderer identity', () => {
  const {product,mockup} = fixture();
  assert.ok(isCurrentApprovedMockup(mockup,product));
  assert.ok(catalogMockupVariants(mockup,product).variantIds.length);
  assert.equal(mockup.templateRecipe,undefined);
  for (const mutate of [p=>p.catalog.layouts[0].artworkUrl='/assets/new',p=>p.catalog.layouts[0].placement.x+=.1,p=>p.catalog.typeSnapshot.surfaces[0].widthMm+=20,p=>p.catalog.variants.filter(v=>v.colorId===p.catalog.selectedColorId).forEach(v=>v.colorHex='#112233')]) {
    const changed=structuredClone(product);mutate(changed);
    assert.equal(isCurrentApprovedMockup(mockup,changed),false);
    assert.throws(()=>catalogMockupVariants(mockup,changed),/older lifestyle/);
  }
  const nativeChanged=structuredClone(product);nativeChanged.catalog.typeSnapshot.templateRevision='future-native';nativeChanged.mockupBackgroundColor='#112233';
  assert.ok(isCurrentApprovedMockup(mockup,nativeChanged),'lifestyle does not consume native coverage or the studio background');
  for (const key of ['backgroundUrl','maskUrl','texture','shadow','opacity','displacement']) {
    const altered=structuredClone(mockup.lifestyleRecipe);altered[key]=typeof altered[key]==='number'?altered[key]+1:altered[key]+'-changed';
    assert.notDeepEqual(catalogLifestyleVisualState(product,altered),catalogLifestyleVisualState(product,mockup.lifestyleRecipe));
  }
  for (const patch of [{projection:'native-alpha-v4'},{compositor:'obsolete'},{version:2}]) {
    const invalid=structuredClone(mockup);Object.assign(invalid.lifestyleRecipe,patch);assert.equal(isCurrentApprovedMockup(invalid,product),false);
  }
  assert.deepEqual(mockup.lifestyleRecipe.product.slots,product.slots);
});

test('visible layer edits retire lifestyle approval while hidden and other-surface edits do not', () => {
  const {product,mockup}=fixture();
  const layer={id:'name',name:'Name',type:'text',visible:true,locked:true,text:'Original',font:'Be Vietnam Pro',weight:400,sizePt:16,color:'#112233',align:'left',tracking:0,x:.1,y:.1,width:.8,height:.3,rotation:0};
  product.catalog.layouts[0].layers=[layer,{...layer,id:'hidden',visible:false}];
  mockup.lifestyleRecipe.product=structuredClone(product);
  for(const mutate of [p=>p.catalog.layouts[0].layers[0].text='Changed',p=>p.catalog.layouts[0].layers[0].color='#ff0000',p=>p.catalog.layouts[0].layers[0].rotation=30,p=>p.catalog.layouts[0].layers[1].visible=true]) {
    const changed=structuredClone(product);mutate(changed);assert.equal(isCurrentApprovedMockup(mockup,changed),false);
  }
  const unchanged=structuredClone(product);unchanged.catalog.layouts[0].layers[1].text='Different hidden text';unchanged.catalog.layouts[1].artworkUrl='/assets/new-back';
  assert.ok(isCurrentApprovedMockup(mockup,unchanged));
  for(const patch of [{quad:[]},{quad:[fullQuad[0],fullQuad[2],fullQuad[1],fullQuad[3]]},{opacity:NaN},{backgroundUrl:''}]) {
    const invalid=structuredClone(mockup);Object.assign(invalid.lifestyleRecipe,patch);assert.equal(isCurrentApprovedMockup(invalid,product),false);
  }
  const legacy=structuredClone(product);delete legacy.catalog;assert.equal(isCurrentApprovedMockup(mockup,legacy),false);
});

test('actual Lifestyle reopen restores immutable catalog recipe and leaves old recipe semantics intact', async () => {
  const text = await fs.readFile(new URL('../src/pages/Mockups.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('Mockups.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let method;
  function visit(node) {if (ts.isFunctionDeclaration(node) && node.name?.text === 'openRecipe') method = node;ts.forEachChild(node,visit);}
  visit(ast);assert.ok(method);
  const captured = {};
  const bindings = {products:[], studio:{notify(message) {throw new Error(message);}}, window:{scrollTo(){}},
    MOCKUP_COMPOSITOR,LIFESTYLE_PROJECTION,hasValidCalendarMockupPage,resolvePrintSurface,normalizeQuad,validateQuad,catalogLifestyleVisualState,isRecipeOutdated,hasCatalogSnapshot,
    assetIdFromUrl(url){return url.split('/').at(-1);}};
  for(const name of ['ProductId','Background','MaskUrl','Quad','Texture','Shadow','Opacity','Displacement','Snapshot','LifestyleSnapshot','LifestyleView','LifestyleSurfaceId','EditingMockupId','ShowComposite','Tab','RecipeWarning','RecipeVersion']) {
    bindings['set'+name]=value=>{captured[name]=value;};
  }
  const {product,mockup}=fixture();bindings.products=[product];
  product.catalog.layouts[0].artworkUrl='/assets/current';
  const code=ts.transpileModule('return '+method.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const open=Function(...Object.keys(bindings),code)(...Object.values(bindings));
  open(mockup);
  assert.equal(captured.Tab,'lifestyle');assert.equal(captured.LifestyleView,'front');
  assert.deepEqual(captured.LifestyleSnapshot,mockup.lifestyleRecipe.product);
  assert.notEqual(captured.LifestyleSnapshot,mockup.lifestyleRecipe.product);
  assert.equal(captured.Snapshot,null);assert.ok(captured.RecipeWarning);
  const legacy={id:'legacy-image',productId:product.id,recipe:{version:1,backgroundUrl:'/assets/photo',quad:fullQuad,texture:0,shadow:0,opacity:100,displacement:0,productSnapshot:{title:'Old',artworkUrl:'/assets/original',placement:structuredClone(product.placement)}}};
  open(legacy);assert.equal(captured.LifestyleSnapshot,null);assert.equal(captured.RecipeVersion,1);
  assert.deepEqual(captured.Snapshot,legacy.recipe.productSnapshot);assert.notEqual(captured.Snapshot,legacy.recipe.productSnapshot);
});

function bytes(url) {return Buffer.from(url.split(',')[1],'base64');}
async function pixels(url) {return sharp(bytes(url)).ensureAlpha().raw().toBuffer({resolveWithObject:true});}
function at(image,x,y) {return [...image.data.subarray((Math.round(y*image.info.height)*image.info.width+Math.round(x*image.info.width))*4,(Math.round(y*image.info.height)*image.info.width+Math.round(x*image.info.width))*4+3)];}

test('real lifestyle PNG compositor retains full stack and immutable recipe through SQLite reopen', {timeout:60000}, async t => {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'pod-lifestyle-fixture-'));
  let storage,vite;
  t.after(async()=>{
    try {vite?.httpServer?.closeAllConnections();await vite?.close();}
    finally {await storage?.close();await fs.rm(tmp,{recursive:true,force:true});}
  });
  const reservation=net.createServer();
  await new Promise((resolve,reject)=>{reservation.once('error',reject);reservation.listen(0,'127.0.0.1',resolve);});
  const fixturePort=reservation.address().port;
  await new Promise((resolve,reject)=>reservation.close(error=>error?reject(error):resolve()));
  vite=await createServer({configFile:false,cacheDir:path.join(tmp,'vite-cache'),logLevel:'silent',
    optimizeDeps:{noDiscovery:true,include:[]},
    server:{host:'127.0.0.1',port:fixturePort,strictPort:false,watch:null,hmr:false,preTransformRequests:false}});

  vite.middlewares.use((request,response,next)=>{if(request.url==='/__lifestyle_fixture'){response.setHeader('content-type','text/html');response.end('<!doctype html><title>Lifestyle fixture</title>');}else next();});
  await vite.listen();
  const port=vite.httpServer.address().port;
  const env={...process.env,POD_LIFESTYLE_QA_URL:`http://127.0.0.1:${port}/__lifestyle_fixture`,POD_LIFESTYLE_QA_RESULT:path.join(tmp,'result.json')};delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(require('electron'),['scripts/qa/lifestyle-catalog.cjs'],{env,timeout:45000,killSignal:'SIGKILL',maxBuffer:1024*1024});
  const result=JSON.parse(await fs.readFile(env.POD_LIFESTYLE_QA_RESULT,'utf8'));
  const front=await pixels(result.images.front),back=await pixels(result.images.back);
  assert.deepEqual(at(front,.2,.2),[255,255,0],'selected color overrides only the first image');
  assert.deepEqual(at(front,.4,.4),[0,255,0],'the second layer paints over the first');
  assert.deepEqual(at(front,.8,.2),[221,221,221],'hidden image never paints');
  assert.deepEqual(at(back,.5,.5),[0,0,255],'the chosen back surface has its own stack');
  assert.ok(front.data.some((value,index)=>index%4===0&&value<80),'text paints even with a color override');
  assert.deepEqual(bytes(result.images.front),bytes(result.images.reopened));
  assert.deepEqual(bytes(result.images.front),bytes(result.images.snapshot),'current product edit leaves recipe unchanged');
  const textOnly=await pixels(result.images.textOnly);assert.ok(textOnly.data.some((value,index)=>index%4===0&&value<80));
  const wrapFront=await pixels(result.images.wrapFront),wrapBack=await pixels(result.images.wrapBack);
  assert.deepEqual(at(wrapFront,.3,.5),[0,255,0]);assert.deepEqual(at(wrapBack,.3,.5),[0,255,0],'opposed repeat reaches the back half');
  assert.equal(result.missingLayerRejected,true);
  assert.equal(result.panelRecipe.surfaceId,'front-pocket');assert.equal(result.calendarRecipe.surfaceId,'month-02');
  const pocket=await pixels(result.images.pocket),main=await pixels(result.images.main);
  assert.deepEqual(at(pocket,.5,.5),[0,0,255]);assert.deepEqual(at(main,.5,.5),[255,0,0]);
  assert.deepEqual(bytes(result.images.pocket),bytes(result.images.pocketReopened));
  const automatic=await pixels(result.images.autoContrast);
  let white=0,manualRed=0;for(let i=0;i<automatic.data.length;i+=4){if(automatic.data[i]>245&&automatic.data[i+1]>245&&automatic.data[i+2]>245)white++;if(automatic.data[i]>245&&automatic.data[i+1]<20&&automatic.data[i+2]<20)manualRed++;}
  assert.ok(white>100,'automatic text uses the black variant despite stale white product.color');assert.ok(manualRed>100,'manual text retains its original red');
  assert.notDeepEqual(bytes(result.images.month02),bytes(result.images.cover));
  assert.deepEqual(bytes(result.images.month02),bytes(result.images.month02Reopened));assert.equal(result.calendarRecipe.product.catalog.typeSnapshot.calendarYear,2028);
  assert.equal(result.invalidCalendarRejected,true);
  assert.equal(result.calendarRecipe.product.catalog.layouts.find(l=>l.surfaceId==='month-02').layers.find(l=>l.id==='manual-overlay').text,'CUSTOM');
  storage=await createStorage({dataDir:path.join(tmp,'data')});
  const original=await storage.saveAsset({name:'source.png',dataUrl:result.source});
  const image=await storage.saveAsset({name:'lifestyle.png',dataUrl:result.images.front});
  const product=result.recipe.product;
  const mockup={id:'new-lifestyle',productId:product.id,imageUrl:image.url,status:'approved',lifestyleRecipe:result.recipe};
  await storage.upsert('products',product);await storage.upsert('mockups',mockup);await storage.close();
  storage=await createStorage({dataDir:path.join(tmp,'data')});
  assert.deepEqual(await storage.get('mockups',mockup.id),mockup);
  assert.deepEqual(await fs.readFile(original.path),bytes(result.source));
  assert.deepEqual(await fs.readFile(image.path),bytes(result.images.front));
  for(const [name,recipe,png] of [['pocket',result.panelRecipe,result.images.pocket],['month02',result.calendarRecipe,result.images.month02]]) {
    const media=await storage.saveAsset({name:name+'.png',dataUrl:png});
    const record={id:name,productId:recipe.product.id,imageUrl:media.url,status:'approved',lifestyleRecipe:recipe};
    await storage.upsert('mockups',record);
    assert.deepEqual(await storage.get('mockups',name),record);assert.deepEqual(await fs.readFile(media.path),bytes(png));
    assert.deepEqual((await deriveMockupApprovals(recipe.product,[record],storage)).mockupIds,[name]);
  }
  assert.deepEqual((await deriveMockupApprovals(product,[mockup],storage)).mockupIds,[mockup.id]);
  const store={id:'store',domain:'fixture.myshopify.com',authMode:'token'};await storage.upsert('stores',store);await storage.setSecret('store',store.id,'fake-token');
  product.status='ready';product.mockupIds=[mockup.id];
  let transport=false;const previous=globalThis.fetch;
  globalThis.fetch=async()=>{transport=true;throw new Error('fixture transport reached');};
  try {await assert.rejects(syncShopifyProduct(store,product,storage),/fixture transport reached/);assert.equal(transport,true,'new lifestyle passes preflight before network transport');}
  finally {globalThis.fetch=previous;}
  const legacy={...structuredClone(product),id:'migrated-lifestyle'};delete legacy.catalog;
  await storage.upsert('products',legacy);await migrateCatalog(storage);
  const migrated=await storage.get('products',legacy.id);
  const migratedRecipe={...structuredClone(result.recipe),product:structuredClone(migrated)};
  const newAfterBackup={...mockup,id:'after-migration',productId:migrated.id,lifestyleRecipe:migratedRecipe};
  migrated.mockupIds=[newAfterBackup.id];
  assert.deepEqual((await deriveMockupApprovals(migrated,[newAfterBackup],storage)).mockupIds,[newAfterBackup.id]);
  await storage.upsert('mockups',newAfterBackup);
  globalThis.fetch=async()=>{throw new Error('migrated transport reached');};
  try {await assert.rejects(syncShopifyProduct(store,migrated,storage),/migrated transport reached/);}
  finally {globalThis.fetch=previous;}
  assert.deepEqual(await fs.readFile(original.path),bytes(result.source));
});
