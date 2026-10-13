import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import {createProductType, createCatalogProduct, validateCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {createCalendarLayers, updateCalendarYear} from '../shared/calendar.mjs';
import {constrainSurfacePlacement, fitLayerToSurfaces, resolvePrintSurface, layoutDrawsInk} from '../shared/print-layout.mjs';
import {catalogMockupVariants, isCurrentApprovedMockup, countCurrentApprovedMockups, hasValidCalendarMockupPage, LIFESTYLE_PROJECTION} from '../shared/mockup-readiness.mjs';
import {startServer} from '../server/index.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
const geometry = layer => Object.fromEntries(['x','y','width','height','rotation'].map(k => [k,layer[k]]));
const ast = ts.createSourceFile('ProductEditor.tsx', await fs.readFile(new URL('../src/editor/ProductEditor.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const node = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'getSurfaceLayout');
const getSurfaceLayout = Function('createCalendarLayers','constrainSurfacePlacement','fitLayerToSurfaces','FULL_PLACEMENT', ts.transpileModule('const action='+node.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return action;')(createCalendarLayers,constrainSurfacePlacement,fitLayerToSurfaces,{x:0,y:0,width:1,height:1,rotation:0});
async function fixture(t) {const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round43-calendar-'));let app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});return {get app(){return app;},async restart(){await app.close();app=await startServer({dataDir});},async post(p){return fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)});}};}
test('layerless calendar editor preserves stored flat artwork while explicit year authoring retains photo placement through API/restart/native PNG',async t=>{
 const f=await fixture(t),bytes=await sharp({create:{width:20,height:28,channels:4,background:'#cc3355'}}).png().toBuffer();
 const asset=await f.app.store.saveAsset({name:'photo.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
 const p=createCatalogProduct(createProductType('calendar'),{id:'design',title:'Saved calendar',imageUrl:asset.url},{id:'saved-calendar'});
 const placement={x:.2,y:.15,width:.4,height:.25,rotation:11};
 for(const layout of p.catalog.layouts){delete layout.layers;layout.placement={...placement};}
 const before=structuredClone(p),next={...p,catalog:updateCalendarYear(p.catalog,2032,p.artworkUrl,p.designId)};
 for(const layout of next.catalog.layouts){assert.deepEqual(geometry(layout.layers.find(l=>l.id==='calendar-photo')),placement);const stored=p.catalog.layouts.find(item=>item.surfaceId===layout.surfaceId),editorLayout=getSurfaceLayout(p.catalog,layout.surfaceId,p);assert.deepEqual(editorLayout,stored,'editor reads saved flat layout without implicit date authoring');assert.equal(editorLayout.layers,undefined);assert.deepEqual(editorLayout.placement,placement);}
 await f.app.store.upsert('productTypes', next.catalog.typeSnapshot);
  validateCatalogProduct(next);const r=await f.post(next);assert.equal(r.status,200,await r.clone().text());const saved=await r.json();
 assert.equal(saved.catalog.layouts.find(l=>l.surfaceId==='month-02').layers.filter(l=>l.id.startsWith('calendar-date-')).length,29);
 const scoped=structuredClone(saved);for(const layout of scoped.catalog.layouts)layout.layers=layout.layers.filter(l=>l.id==='calendar-photo');
 const photo=await renderPrintArtworkView(f.app.store,{product:scoped,slots:[]},{},'front','cover');assert.equal((await sharp(photo).metadata()).format,'png');
 const reset=structuredClone(scoped);const resetPhoto=reset.catalog.layouts[0].layers[0];Object.assign(resetPhoto,{x:.04,y:.04,width:.92,height:.76,rotation:0});assert.notDeepEqual(photo,await renderPrintArtworkView(f.app.store,{product:reset,slots:[]},{},'front','cover'),'actual native photo pixels retain saved geometry instead of default cover bounds');
 assert.deepEqual(p,before);await f.restart();assert.deepEqual(await f.app.store.get('products',p.id),saved);assert.deepEqual(await fs.readFile(asset.path),bytes);
});
test('calendar proof resolves renamed semantic page before exact visual comparison, while changed geometry/content/year and ordinary IDs remain stale',()=>{
 const p=createCatalogProduct(createProductType('calendar'),{id:'design',title:'Calendar',imageUrl:''},{id:'calendar-proof'});p.catalog.selectedSurfaceId='month-02';
 const proof={id:'proof',title:'Proof',productId:p.id,status:'approved',imageUrl:'/assets/history',templateRecipe:{version:2,view:'front',surfaceId:'month-02',templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(p)}};
 const next=structuredClone(p);next.catalog.typeSnapshot.surfaces.find(s=>s.id==='month-02').id='february';next.catalog.layouts.find(l=>l.surfaceId==='month-02').surfaceId='february';next.catalog.selectedSurfaceId='february';
 const frozen=structuredClone(proof);assert.deepEqual(catalogMockupVariants(proof,next).variantIds,next.catalog.variants.filter(v=>v.enabled&&v.colorId===p.catalog.selectedColorId).map(v=>v.id));assert.equal(countCurrentApprovedMockups(next,[proof]),1);
 for(const change of [q=>q.catalog.typeSnapshot.calendarYear++,q=>q.catalog.typeSnapshot.surfaces.find(s=>s.id==='february').widthMm++,q=>q.catalog.layouts.find(l=>l.surfaceId==='february').layers.find(l=>l.id==='calendar-month-title').text='Changed',q=>q.catalog.typeSnapshot.surfaces.find(s=>s.id==='february').month=3,q=>q.catalog.selectedSurfaceId='missing']){const altered=structuredClone(next);change(altered);assert.equal(isCurrentApprovedMockup(proof,altered),false);}
 assert.deepEqual(proof,frozen);
 const ordinary=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Shirt',imageUrl:'/samples/bloom.png'},{id:'shirt'});const old={...proof,productId:'shirt',templateRecipe:{...proof.templateRecipe,surfaceId:'front',product:structuredClone(ordinary)}};ordinary.catalog.typeSnapshot.surfaces[0].id='renamed';ordinary.catalog.layouts[0].surfaceId='renamed';ordinary.catalog.selectedSurfaceId='renamed';assert.equal(isCurrentApprovedMockup(old,ordinary),false);
});

test('selected layoutless portrait panel raster uses its effective physical size in actual browser/native PNG instead of legacy export aspect', {timeout:60000},async t=>{
 const f=await fixture(t),bytes=await sharp({create:{width:18,height:12,channels:4,background:'#c73540'}}).png().toBuffer();
 const asset=await f.app.store.saveAsset({name:'panel.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
 const p=createCatalogProduct(createProductType('backpack'),{id:'design',title:'Pocket',imageUrl:''},{id:'portrait-pocket'});p.artworkUrl=asset.url;p.catalog.selectedSurfaceId='front-pocket';p.catalog.layouts=p.catalog.layouts.filter(l=>l.surfaceId!=='front-pocket');p.exportWidth=900;p.exportHeight=300;
 p.catalog.typeSnapshot.sizes.find(s=>s.id===p.catalog.selectedSizeId).surfaceOverrides={'front-pocket':{widthMm:100,heightMm:220}};
 const expected=structuredClone(p);expected.catalog.layouts.push({surfaceId:'front-pocket',artworkUrl:asset.url,designId:'design',placement:structuredClone(p.placement)});
 const {renderArtwork}=await import('../server/storefront.mjs');const native=await renderArtwork(f.app.store,{product:p,slots:[]},{}),nativeExpected=await renderArtwork(f.app.store,{product:expected,slots:[]},{});assert.deepEqual(native,nativeExpected,'native missing layout and explicit flat layout share the effective panel raster');
 const {createServer}=await import('vite'),{createRequire}=await import('node:module'),{execFile}=await import('node:child_process'),{promisify}=await import('node:util');const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'round43-panel-browser-'));
 const vite=await createServer({configFile:false,logLevel:'silent',cacheDir:path.join(tmp,'cache'),server:{host:'127.0.0.1',port:0,hmr:false,watch:null,proxy:{'/assets':{target:`http://127.0.0.1:${f.app.port}`}}}});t.after(async()=>{await vite.close();await fs.rm(tmp,{recursive:true,force:true});});vite.middlewares.use('/__panel',(_req,res)=>{res.setHeader('content-type','text/html');res.end('<html><body></body></html>');});await vite.listen();
 const browser=`(async()=>{const {renderProductMockup,renderCatalogArtwork}=await import('/src/lib/product-mockup.ts');const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');const {updateCalendarYear}=await import('/shared/calendar.mjs');const {loadSource}=await import('/src/editor/layer-composite.ts');const rows=[];for(const product of ${JSON.stringify([p,expected])})rows.push((await renderProductMockup(product,{view:'front',surfaceId:'front-pocket',maxDimension:620,strict:true})).toDataURL());const c=createCatalogProduct(createProductType('calendar'),{id:'photo',title:'Photo',imageUrl:${JSON.stringify(asset.url)}},{id:'calendar-browser'});const l=c.catalog.layouts[0];delete l.layers;l.placement={x:.2,y:.15,width:.4,height:.25,rotation:11};const next=updateCalendarYear(c.catalog,2032,c.artworkUrl,c.designId);const image=new Image();image.src=c.artworkUrl;await image.decode();const surface=c.catalog.typeSnapshot.surfaces[0];async function pixels(layout,source=image){const value=await renderCatalogArtwork(source,layout,surface,c.catalog.selectedColorId,true);const out=document.createElement('canvas');out.width=value.width;out.height=value.height;out.getContext('2d').putImageData(value,0,0);return out.toDataURL();}const before=await pixels(l),after=await pixels({...next.layouts[0],layers:next.layouts[0].layers.filter(l=>l.id==='calendar-photo')});const bitmapBefore=await pixels(l,await loadSource(c.artworkUrl));const wrong=await pixels({...next.layouts[0],layers:next.layouts[0].layers.filter(l=>l.id==='calendar-photo').map(l=>({...l,x:.04,y:.04,width:.92,height:.76,rotation:0}))});return {rows,before,after,bitmapBefore,wrong};})()`;
 const script=path.join(tmp,'fixture.cjs'),result=path.join(tmp,'result.json');await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
 const env={...process.env,POD_URL:`http://127.0.0.1:${vite.httpServer.address().port}/__panel`,POD_RESULT:result};delete env.ELECTRON_RUN_AS_NODE;await promisify(execFile)(createRequire(import.meta.url)('electron'),[script],{env,timeout:50000,killSignal:'SIGKILL',maxBuffer:1024*1024});const captured=JSON.parse(await fs.readFile(result,'utf8'));const [actual,explicit]=captured.rows;assert.equal(actual===explicit,true,'browser missing layout must match explicit effective portrait panel PNG');
 const decode=async value=>sharp(Buffer.from(value.split(',')[1],'base64')).raw().toBuffer({resolveWithObject:true});
 function ink(r){let minX=Infinity,minY=Infinity,maxX=-1,maxY=-1,total=0,sumX=0,sumY=0;for(let y=0;y<r.info.height;y++)for(let x=0;x<r.info.width;x++){const a=r.data[(y*r.info.width+x)*4+3];if(a>128){minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}total+=a;sumX+=x*a;sumY+=y*a;}return {bounds:[minX,minY,maxX,maxY],center:[sumX/total,sumY/total]};}
 const oldInk=ink(await decode(captured.before)),newInk=ink(await decode(captured.after)),wrongInk=ink(await decode(captured.wrong));
 assert.ok(oldInk.bounds.some((n,i)=>Math.abs(n-wrongInk.bounds[i])>50),'the former hardcoded photo box visibly moves authored alpha bounds');
 t.diagnostic(JSON.stringify({historicalImage:oldInk,updatedImage:newInk,hardcodedDefaults:wrongInk,byteIdentical:captured.before===captured.after,sameDecoderByteIdentical:captured.bitmapBefore===captured.after}));
 oldInk.bounds.forEach((n,i)=>assert.ok(Math.abs(n-newInk.bounds[i])<=1,'HTMLImageElement and ImageBitmap interpolation retain the same authored box within one edge pixel'));oldInk.center.forEach((n,i)=>assert.ok(Math.abs(n-newInk.center[i])<.01,'source decoder does not move the authored image center'));
});

test('renamed same calendar page keeps genuine saved native proof through actual Ready API, negative writes and SQLite restart without changing frozen images',async t=>{
 const f=await fixture(t),type=createProductType('calendar');type.calendarYear=2028;
 const p=createCatalogProduct(type,{id:'design',title:'Dates',imageUrl:''},{id:'renamed-page'});p.catalog.selectedSurfaceId='month-02';
 const png=await renderPrintArtworkView(f.app.store,{product:p,slots:[]},{},'front','month-02');const image=await f.app.store.saveAsset({name:'approved.png',dataUrl:`data:image/png;base64,${png.toString('base64')}`});
 const proof={id:'saved-proof',title:'Approved February',productId:p.id,status:'approved',imageUrl:image.url,createdAt:'2026-01-01T00:00:00Z',templateRecipe:{version:2,view:'front',surfaceId:'month-02',templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(p)}};
 await f.app.store.upsert('mockups',proof);await f.app.store.upsert('products',p);const backup={id:'catalog-v1',products:[structuredClone(p)],mockups:[structuredClone(proof)]};await f.app.store.upsert('catalogBackups',backup);
 const next=structuredClone(p);next.catalog.typeSnapshot.surfaces.find(s=>s.id==='month-02').id='february';next.catalog.layouts.find(l=>l.surfaceId==='month-02').surfaceId='february';next.catalog.selectedSurfaceId='february';next.status='ready';
 const r=await f.post(next);assert.equal(r.status,200,await r.clone().text());const saved=await r.json();
 assert.equal(countCurrentApprovedMockups(saved,[proof]),1);assert.deepEqual(await renderPrintArtworkView(f.app.store,{product:saved,slots:[]},{},'front','february'),png);
 for(const mutate of [q=>q.catalog.typeSnapshot.calendarYear++,q=>q.catalog.typeSnapshot.surfaces.find(s=>s.id==='february').heightMm++,q=>q.catalog.layouts.find(l=>l.surfaceId==='february').layers.find(l=>l.id==='calendar-month-title').text='Changed']){
  const bad=structuredClone(saved);mutate(bad);const rejected=await f.post(bad);assert.equal(rejected.status,400,await rejected.clone().text());assert.deepEqual(await f.app.store.get('products',saved.id),saved);
 }
 await f.restart();assert.deepEqual(await f.app.store.get('products',saved.id),saved);assert.deepEqual(await f.app.store.get('mockups',proof.id),proof);assert.deepEqual(await f.app.store.get('catalogBackups',backup.id),backup);assert.deepEqual(await fs.readFile(image.path),png);
});

test('Lifestyle calendar rename retains composition and semantic page while ambiguous/month/back/invalid frozen IDs fail closed',()=>{
 const p=createCatalogProduct(createProductType('calendar'),{id:'design',title:'Calendar',imageUrl:''},{id:'lifestyle-calendar'});p.catalog.selectedSurfaceId='month-02';
 const recipe={version:1,view:'front',surfaceId:'month-02',backgroundUrl:'/samples/photo.png',quad:[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}],texture:0,shadow:0,opacity:100,displacement:0,compositor:MOCKUP_COMPOSITOR,projection:LIFESTYLE_PROJECTION,product:structuredClone(p)};
 const proof={id:'life',productId:p.id,status:'approved',imageUrl:'/assets/saved-photo',lifestyleRecipe:recipe},next=structuredClone(p);next.catalog.typeSnapshot.surfaces.find(s=>s.id==='month-02').id='february';next.catalog.layouts.find(l=>l.surfaceId==='month-02').surfaceId='february';next.catalog.selectedSurfaceId='february';
 assert.equal(countCurrentApprovedMockups(next,[proof]),1);
 for(const mutate of [q=>q.catalog.typeSnapshot.surfaces.find(s=>s.id==='month-03').month=2,q=>q.catalog.typeSnapshot.surfaces.find(s=>s.id==='february').views=['back'],q=>q.catalog.selectedSurfaceId='missing',q=>q.catalog.typeSnapshot.calendarYear++]){const bad=structuredClone(next);mutate(bad);assert.equal(isCurrentApprovedMockup(proof,bad),false);}
 for(const mutate of [r=>r.surfaceId='missing',r=>r.view='back',r=>r.product.catalog.typeSnapshot.surfaces.find(s=>s.id==='month-03').month=2,r=>r.opacity=101]){const bad=structuredClone(proof);mutate(bad.lifestyleRecipe);assert.equal(isCurrentApprovedMockup(bad,next),false);}
 const changed=structuredClone(next);changed.catalog.layouts.find(l=>l.surfaceId==='february').layers.find(l=>l.id==='calendar-month-title').text='Changed';assert.equal(isCurrentApprovedMockup(proof,changed),false);
});


test('public one-argument calendar page validation supports actual Lifestyle authoring while explicit null and invalid current snapshots fail closed', async () => {
 const product=createCatalogProduct(createProductType('calendar'),{id:'design',title:'Calendar',imageUrl:''},{id:'public-calendar'});product.catalog.selectedSurfaceId='month-02';
 const recipe={product,view:'front',surfaceId:'month-02'};
 assert.equal(hasValidCalendarMockupPage(recipe),true);assert.equal(hasValidCalendarMockupPage(recipe,undefined),true);
 assert.equal(hasValidCalendarMockupPage(recipe,null),false);assert.equal(hasValidCalendarMockupPage(recipe,{}),false);
 const source=await fs.readFile(new URL('../src/lib/lifestyle-catalog.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('lifestyle-catalog.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const extract=(name,bindings)=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert.ok(node);const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(bindings),code+';return '+name)(...Object.values(bindings));};
 const lifestyleSurface=extract('lifestyleSurface',{hasCatalogSnapshot:(await import('../shared/catalog.mjs')).hasCatalogSnapshot,resolvePrintSurface,layoutDrawsInk,hasValidCalendarMockupPage});
 const createRecipe=extract('createCatalogLifestyleRecipe',{lifestyleSurface,MOCKUP_COMPOSITOR,LIFESTYLE_PROJECTION});
 const authored=createRecipe(product,'front',{backgroundUrl:'/lifestyle/model.png',quad:[{x:.2,y:.2},{x:.8,y:.2},{x:.8,y:.8},{x:.2,y:.8}],texture:0,shadow:0,displacement:0,opacity:100},'month-02');
 assert.equal(authored.surfaceId,'month-02');assert.deepEqual(authored.product,product);assert.notEqual(authored.product,product);
});
