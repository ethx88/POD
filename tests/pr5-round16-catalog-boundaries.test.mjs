import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createProductType,createCatalogProduct,validateProductType,validateCatalogProduct} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';
const layer={id:'ink',type:'image',name:'Ink',src:'',visible:true,locked:false,x:.2,y:.2,width:.4,height:.4,rotation:0};
function fixture(){const type=createProductType('tshirt');return createCatalogProduct(type,{id:'design',title:'Boundary',imageUrl:''},{id:'boundary-product'});}
test('catalog product kind must match its embedded type',()=>{const p=fixture();p.kind='mug';assert.throws(()=>validateCatalogProduct(p),/kind.*snapshot/i);});
test('size overrides contain dimensions only',()=>{for(const field of ['kind','safeInsetMm','handleGapMm','views','quad','dpi']){const t=createProductType('mug');t.sizes[0].surfaceOverrides={[t.surfaces[0].id]:{widthMm:200,heightMm:100,[field]:0}};assert.throws(()=>validateProductType(t),/dimension/i,field);}});
test('every authored layer respects physical safe bounds on enabled sizes',()=>{for(const patch of [{x:0},{y:0},{x:-.1},{x:.05,y:.05,width:.9,height:.9,rotation:45},{visible:false,x:0}]){const p=fixture();p.catalog.layouts[0].layers=[{...layer,...patch}];assert.throws(()=>validateCatalogProduct(p),/printable area/);}
 const p=fixture(),surface=p.catalog.typeSnapshot.surfaces[0],size=p.catalog.typeSnapshot.sizes[1];size.surfaceOverrides={[surface.id]:{widthMm:30,heightMm:30}};p.catalog.layouts[0].layers=[{...layer,x:.1,y:.1}];assert.throws(()=>validateCatalogProduct(p),/printable area/);
 for(const v of p.catalog.variants)if(v.sizeId===size.id)v.enabled=false;assert.doesNotThrow(()=>validateCatalogProduct(p));
 for(const v of p.catalog.variants)v.enabled=false;p.catalog.selectedSizeId=size.id;assert.throws(()=>validateCatalogProduct(p),/printable area/);
});
test('SQLite API rejects invalid snapshots and preserves records and asset bytes',async t=>{const dir=await mkdtemp(path.join(os.tmpdir(),'pod-boundaries-')),app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});const png=await sharp({create:{width:8,height:8,channels:4,background:'#23c4de'}}).png().toBuffer();const asset=await app.store.saveAsset({name:'ink.png',dataUrl:'data:image/png;base64,'+png.toString('base64')});const p=fixture();p.catalog.layouts[0].layers=[{...layer,src:asset.url}];const url=`http://127.0.0.1:${app.port}/api/records/products`;const post=value=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});await app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const savedResponse=await post(p);assert.equal(savedResponse.status,200,await savedResponse.clone().text());const saved=await savedResponse.json();for(const mutate of [v=>v.kind='mug',v=>v.catalog.layouts[0].layers[0].x=0,v=>v.catalog.typeSnapshot.sizes[0].surfaceOverrides={[v.catalog.typeSnapshot.surfaces[0].id]:{widthMm:200,heightMm:200,safeInsetMm:0}}]){const invalid=structuredClone(saved);mutate(invalid);const response=await post(invalid);assert.equal(response.status,400,await response.clone().text());assert.deepEqual(await app.store.get('products',saved.id),saved);}assert.deepEqual(await readFile((await app.store.assetById(asset.id)).path),png);});

// Execute production callbacks with controlled state rather than mirroring their fitting rules.
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {fitLayer as fitCanvasLayer,fitResizedLayer as fitCanvasResizedLayer,fitLayerToSurfaces,resizeLayer,getPrintableRect,layoutWithLayers} from '../shared/print-layout.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
function callback(name,bindings){const text=readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),source=ts.createSourceFile('editor.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let expression;function visit(node){if(ts.isVariableDeclaration(node)&&node.name.getText(source)===name&&ts.isCallExpression(node.initializer))expression=node.initializer.arguments[0].getText(source);ts.forEachChild(node,visit);}visit(source);assert.ok(expression,name);const code=ts.transpileModule(`const result=${expression}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(bindings),code+';return result;')(...Object.values(bindings));}
function editorFit(surfaces,imageSurfaces=surfaces){const bindings={fitCanvasLayer,fitCanvasResizedLayer,fitLayerToSurfaces,layerFitSurfaces:surfaces,imageFitSurfaces:imageSurfaces};return {fitLayer:callback('fitLayer',bindings),fitResizedLayer:callback('fitResizedLayer',bindings)};}
function checkPhysical(layer,surfaces){for(const s of surfaces){const rect=getPrintableRect(s),r=layer.rotation*Math.PI/180,a=s.widthMm/s.heightMm,ex=(layer.width*Math.abs(Math.cos(r))+layer.height*Math.abs(Math.sin(r))/a)/2,ey=(layer.width*Math.abs(Math.sin(r))*a+layer.height*Math.abs(Math.cos(r)))/2;assert.ok(layer.x+layer.width/2-ex>=rect.x-1e-10);assert.ok(layer.x+layer.width/2+ex<=rect.x+rect.width+1e-10);assert.ok(layer.y+layer.height/2-ey>=rect.y-1e-10);assert.ok(layer.y+layer.height/2+ey<=rect.y+rect.height+1e-10);}}
test('actual editor add, patch, duplicate and pointer resize/rotate fit physical size intersections',()=>{const surfaces=[{kind:'wrap',widthMm:240,heightMm:90,safeInsetMm:8,handleGapMm:30},{kind:'wrap',widthMm:100,heightMm:160,safeInsetMm:8,handleGapMm:30}],fit=editorFit(surfaces);let written;const layers=[{...layer,src:'/samples/design.png'},{...layer,id:'locked',locked:true,x:0}];const before=structuredClone(layers);const bindings={...fit,layers,printAspect:240/90,writeLayers:value=>written=value,setSelectedId(){},crypto:{randomUUID:()=> 'copy'}};
 callback('addLayer',bindings)({...layer,x:-.2,width:.95,height:.9,rotation:37});checkPhysical(written.at(-1),surfaces);
 callback('patchLayer',bindings)('ink',{x:0,y:0,width:.9,height:.9,rotation:75});checkPhysical(written[0],surfaces);assert.deepEqual(written[1],before[1],'untouched locked history is preserved');assert.equal(written[0].src,before[0].src);
 callback('duplicateLayer',bindings)('ink');checkPhysical(written.at(-1),surfaces);
 for(const mode of ['rotate','se','move']){const dragRef={current:{pointerId:1,mode,base:layers[0],originX:.4,originY:.4,next:null}},move=callback('moveDrag',{...fit,dragRef,stageRef:{current:{getBoundingClientRect:()=>({left:0,top:0,width:240,height:90})}},snapEnabled:false,display:{rotateSnap:15,snapPx:6},printAspect:240/90,resizeLayer,rafRef:{current:1},paint(){}});move({pointerId:1,clientX:0,clientY:0,altKey:true,shiftKey:false});checkPhysical(dragRef.current.next,surfaces);}
 assert.deepEqual(layers,before);assert.deepEqual(editorFit([]).fitLayer(layer,1),fitCanvasLayer(layer,1),'legacy editor keeps existing fit semantics');
});
test('fitted physical layer persists and production PNG keeps ink inside the safe margin',async t=>{const dir=await mkdtemp(path.join(os.tmpdir(),'pod-fitted-png-')),app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});const png=await sharp({create:{width:8,height:8,channels:4,background:'#ff0000'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'red.png',dataUrl:'data:image/png;base64,'+png.toString('base64')});const p=fixture(),surface=p.catalog.typeSnapshot.surfaces[0];const fitted=editorFit([surface]).fitLayer({...layer,src:asset.url,x:0,y:0,width:1,height:1},surface.widthMm/surface.heightMm);p.catalog.layouts[0].layers=[fitted];validateCatalogProduct(p);await app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const response=await fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)});assert.equal(response.status,200,await response.clone().text());const saved=await response.json();assert.deepEqual(saved.catalog.layouts[0].layers,[fitted]);const output=await renderPrintArtworkView(app.store,{product:saved,slots:[]},{}),{data,info}=await sharp(output).ensureAlpha().raw().toBuffer({resolveWithObject:true});let minX=info.width,minY=info.height,maxX=-1,maxY=-1;for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++)if(data[(y*info.width+x)*4+3]>10){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}const rect=getPrintableRect(surface);assert.ok(maxX>minX);assert.ok(minX>=Math.floor(rect.x*info.width)-1);assert.ok(minY>=Math.floor(rect.y*info.height)-1);assert.ok(maxX<=Math.ceil((rect.x+rect.width)*info.width));assert.ok(maxY<=Math.ceil((rect.y+rect.height)*info.height));assert.deepEqual(await readFile((await app.store.assetById(asset.id)).path),png);});
test('actual editor surface selection resolves all enabled sizes and draft selected-size fallback',()=>{const p=fixture(),catalog=p.catalog,surface=catalog.typeSnapshot.surfaces[0],size=catalog.typeSnapshot.sizes[1];size.surfaceOverrides={[surface.id]:{widthMm:120,heightMm:95}};const resolve=()=>callback('layerFitSurfaces',{catalog,surface})();const active=resolve();assert.equal(active.length,new Set(catalog.variants.filter(v=>v.enabled).map(v=>v.sizeId)).size);assert.ok(active.some(s=>s.widthMm===120&&s.heightMm===95));for(const v of catalog.variants)v.enabled=false;catalog.selectedSizeId=size.id;assert.deepEqual(resolve(),[{...surface,...size.surfaceOverrides[surface.id]}]);assert.deepEqual(callback('layerFitSurfaces',{catalog:undefined,surface:undefined})(),[]);});


test('actual editor first-image write mirrors geometry valid on disabled retained sizes through API and SQLite', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pod-disabled-image-'));
  const app = await startServer({dataDir: dir});
  t.after(async () => {await app.close(); await rm(dir, {recursive: true, force: true});});
  const product = fixture(), catalog = product.catalog, surface = catalog.typeSnapshot.surfaces[0];
  const size = catalog.typeSnapshot.sizes[1];
  size.surfaceOverrides = {[surface.id]: {widthMm: 30, heightMm: 30}};
  for (const variant of catalog.variants) if (variant.sizeId === size.id) variant.enabled = false;
  const enabledSurfaces = callback('layerFitSurfaces', {catalog, surface})();
  const allSurfaces = callback('imageFitSurfaces', {catalog, surface})();
  assert.ok(!enabledSurfaces.some(item => item.widthMm === 30));
  assert.ok(allSurfaces.some(item => item.widthMm === 30));
  const png = await sharp({create: {width: 8, height: 8, channels: 4, background: '#fe2345'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'disabled-fit.png', dataUrl: 'data:image/png;base64,' + png.toString('base64')});
  const authored = {...layer, src: asset.url, designId: 'personal-design', x: .1, y: .1, width: .8, height: .8, rotation: 37};
  const text = {id: 'personal', type: 'text', name: 'Personal', text: 'Keep text', font: 'Lora', weight: 400, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .1, y: .1, width: .8, height: .1, rotation: 0};
  const before = structuredClone(product);
  const historic = {id: 'disabled-historic', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: before}};
  await app.store.upsert('mockups', historic);
  const fit = editorFit(enabledSurfaces, allSurfaces);
  checkPhysical(fit.fitLayer(authored, surface.widthMm / surface.heightMm), allSurfaces);
  assert.deepEqual(fit.fitLayer(text, surface.widthMm / surface.heightMm), editorFit(enabledSurfaces).fitLayer(text, surface.widthMm / surface.heightMm), 'text keeps enabled-only policy');
  let written, history;
  const write = callback('writeLayers', {catalog, surface, imageFitSurfaces: allSurfaces, fitLayerToSurfaces, layoutWithLayers,
    updateLayout: (recipe, withHistory) => {written = recipe(catalog.layouts[0]); history = withHistory;}});
  const fittedImage = fit.fitLayer(authored, surface.widthMm / surface.heightMm);
  write([fittedImage, text], false);
  assert.equal(history, false);
  assert.notDeepEqual(fittedImage, authored);
  assert.deepEqual(written.layers[0], fittedImage, 'write preserves already fitted authored image');
  assert.equal(written.layers[0].src, asset.url);
  assert.deepEqual(written.layers[1], text);
  for (const key of ['x', 'y', 'width', 'height', 'rotation']) assert.ok(Math.abs(written.placement[key] - written.layers[0][key]) < 1e-12, 'already fitting legacy placement matches authored geometry within arithmetic precision');
  checkPhysical(written.layers[0], allSurfaces);
  const next = {...product, catalog: {...catalog, layouts: catalog.layouts.map(item => item.surfaceId === written.surfaceId ? written : item)}};
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(next)});
  assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  assert.deepEqual((await app.store.get('products', saved.id)).catalog.layouts[0], written);
  assert.deepEqual(await app.store.get('mockups', historic.id), historic);
  assert.deepEqual(await readFile((await app.store.assetById(asset.id)).path), png);
  assert.deepEqual(product, before);
});


test('actual text patch preserves locked first image while fitting only its legacy placement through API', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pod-locked-image-'));
  const app = await startServer({dataDir: dir});
  t.after(async () => {await app.close(); await rm(dir, {recursive: true, force: true});});
  const product = fixture(), catalog = product.catalog, surface = catalog.typeSnapshot.surfaces[0];
  const size = catalog.typeSnapshot.sizes[1];
  size.surfaceOverrides = {[surface.id]: {widthMm: 30, heightMm: 30}};
  for (const variant of catalog.variants) if (variant.sizeId === size.id) variant.enabled = false;
  const png = await sharp({create: {width: 8, height: 8, channels: 4, background: '#fe2345'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'locked-fit.png', dataUrl: 'data:image/png;base64,' + png.toString('base64')});
  const locked = {...layer, src: asset.url, designId: 'locked-design', locked: true, x: .02, y: .02, width: .4, height: .4};
  const personal = {id: 'personal', type: 'text', name: 'Personal', text: 'Keep text', font: 'Lora', weight: 400, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .2, y: .2, width: .4, height: .1, rotation: 0};
  catalog.layouts[0] = {...catalog.layouts[0], artworkUrl: asset.url, designId: locked.designId, layers: [locked, personal]};
  validateCatalogProduct(product);
  const before = structuredClone(product);
  const historic = {id: 'locked-historic', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: before}};
  await app.store.upsert('mockups', historic);
  const enabledSurfaces = callback('layerFitSurfaces', {catalog, surface})();
  const allSurfaces = callback('imageFitSurfaces', {catalog, surface})();
  let written;
  const writeLayers = callback('writeLayers', {catalog, surface, imageFitSurfaces: allSurfaces, fitLayerToSurfaces, layoutWithLayers,
    updateLayout: recipe => {written = recipe(catalog.layouts[0]);}});
  const patch = callback('patchLayer', {...editorFit(enabledSurfaces, allSurfaces), layers: catalog.layouts[0].layers, printAspect: surface.widthMm / surface.heightMm, writeLayers});
  patch('personal', {text: 'Changed personal text'});
  assert.deepEqual(written.layers[0], locked, 'untouched locked geometry and content stay exact');
  assert.equal(written.layers[1].text, 'Changed personal text');
  checkPhysical(written.placement, allSurfaces);
  assert.notDeepEqual(written.placement, Object.fromEntries(['x', 'y', 'width', 'height', 'rotation'].map(key => [key, locked[key]])), 'legacy fallback fits separately from native layers');
  const next = {...product, catalog: {...catalog, layouts: catalog.layouts.map(item => item.surfaceId === written.surfaceId ? written : item)}};
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(next)});
  assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  assert.deepEqual((await app.store.get('products', saved.id)).catalog.layouts[0], written);
  assert.deepEqual(await app.store.get('mockups', historic.id), historic);
  assert.deepEqual(await readFile((await app.store.assetById(asset.id)).path), png);
  assert.deepEqual(product, before);
});

test("fitting preserves exact already-printable coordinates and identity", async()=>{
 const {fitLayerToSurfaces}=await import("../shared/print-layout.mjs");
 const surface={kind:"flat",widthMm:210,heightMm:297,safeInsetMm:3,handleGapMm:0};
 for(const x of [.1,.04,.08]) {const original={...layer,x,y:.1,width:.118,height:.039};assert.strictEqual(fitLayerToSurfaces(original,[surface]),original);}
});
