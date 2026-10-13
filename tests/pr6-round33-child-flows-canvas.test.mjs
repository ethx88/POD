import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'vite';

test('actual Products create modal and Customize flat preview match authoritative generated and selected-panel Canvas renders', {timeout:60000}, async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'round33-component-canvas-'));let vite;
 t.after(async()=>{try{await vite?.close();}finally{await fs.rm(tmp,{recursive:true,force:true});}});
 vite=await createServer({configFile:false,logLevel:'silent',cacheDir:path.join(tmp,'vite-cache'),esbuild:{jsx:'automatic'},plugins:[{name:'round33-fixture',enforce:'pre',resolveId(id){if(id.endsWith('/__round33-react.ts'))return id;},load(id){if(id.endsWith('/__round33-react.ts'))return "export {default as React} from 'react';export {createRoot} from 'react-dom/client';";},transform(code,id){if(id.split('?')[0].endsWith('/src/pages/Customize.tsx'))return code+'\nexport {customizationArtwork};';}}],optimizeDeps:{include:['react','react-dom/client','react-dom','react/jsx-runtime','lucide-react']},server:{host:'127.0.0.1',port:0,hmr:false,watch:null}});
 vite.middlewares.use((req,res,next)=>{if(req.url==='/__round33_fixture'){res.setHeader('content-type','text/html');res.end('<!doctype html><div id="root"></div>');}else next();});await vite.listen();
 const browser=`(async()=>{
 const {React,createRoot}=await import('/src/__round33-react.ts');const {StudioContext}=await import('/src/studio.tsx');
 const {CreateProductModal}=await import('/src/pages/Products.tsx');const {customizationArtwork}=await import('/src/pages/Customize.tsx');
 const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');const {composeLayers}=await import('/src/editor/layer-composite.ts');
 Object.defineProperty(window,'devicePixelRatio',{value:1});const root=createRoot(document.getElementById('root'));
 const wait=()=>new Promise(resolve=>setTimeout(resolve,70));
 const capture=async type=>{root.render(React.createElement(StudioContext.Provider,{value:{state:{productTypes:Array.isArray(type)?type:[type]},applyDesign:()=>{}}},React.createElement(CreateProductModal,{onClose:()=>{}})));await wait();for(let i=0;i<150;i++){if(document.querySelector('.pod-preview-error'))throw Error(document.querySelector('.pod-preview-error').textContent);const canvas=document.querySelector('.pod-product-preview');if(canvas&&!document.querySelector('.pod-preview-state'))return canvas.toDataURL('image/png');await wait();}throw Error('preview timeout');};
 const results={};
 for(const kind of ['calendar','pet-bowl','backpack','tshirt']) {
 const type=createProductType(kind,'type-'+kind);if(kind==='calendar'){type.calendarYear=2028;type.surfaces.unshift(type.surfaces.splice(2,1)[0]);}
 const first=type.combinations.find(c=>c.enabled);first.enabled=false;const enabled=type.combinations.find(c=>c.enabled);
 const selectedSize=type.sizes.find(s=>s.id===enabled.sizeId);selectedSize.surfaceOverrides={[type.surfaces[0].id]:{widthMm:140,heightMm:210}};
 type.sizes[0].surfaceOverrides={[type.surfaces[0].id]:{widthMm:120,heightMm:180}};
 type.surfaces[0].quad=[{x:.2,y:.2},{x:.7,y:.25},{x:.75,y:.8},{x:.25,y:.75}];
 const before=JSON.stringify(type);results[kind]=await capture(type);
 const expected=createCatalogProduct(type,{id:'expected-design',title:'Preview',imageUrl:''},{id:'expected',colorIds:[enabled.colorId],sizeIds:[enabled.sizeId]});
 results[kind+'Expected']=(await renderProductMockup(expected,{maxDimension:620,surfaceId:expected.catalog.selectedSurfaceId})).toDataURL('image/png');
 results[kind+'Unchanged']=JSON.stringify(type)===before;
 if(kind==='calendar'){const historical=structuredClone(type);historical.id='historical-unavailable';historical.combinations.forEach(pair=>pair.enabled=false);const historicalBefore=JSON.stringify(historical);results.mixed=await capture([type,historical]);results.mixedCanvasCount=document.querySelectorAll('.pod-product-preview').length;results.mixedDisabledCount=document.querySelectorAll('.pc-create-card:disabled').length;results.historicalUnchanged=JSON.stringify(historical)===historicalBefore;const layers=expected.catalog.layouts[0].layers;results.semantics={title:layers.find(l=>l.id==='calendar-month-title').text,dates:layers.filter(l=>l.id.startsWith('calendar-date-')).length,weekday:layers.find(l=>l.id==='calendar-weekday-0').text};const prior=structuredClone(type);prior.calendarYear=2027;const old=createCatalogProduct(prior,{id:'d',title:'D',imageUrl:''},{id:'old',colorIds:[enabled.colorId],sizeIds:[enabled.sizeId]});results.priorYear=(await renderProductMockup(old,{maxDimension:620,surfaceId:old.catalog.selectedSurfaceId})).toDataURL('image/png');}
 }
 const image=document.createElement('canvas');image.width=16;image.height=16;image.getContext('2d').fillStyle='#ff00ff';image.getContext('2d').fillRect(0,0,16,16);
 const bag=createCatalogProduct(createProductType('backpack','bag-type'),{id:'d',title:'D',imageUrl:image.toDataURL()},{id:'bag'});bag.catalog.selectedSurfaceId=bag.catalog.typeSnapshot.surfaces[1].id;bag.catalog.layouts=[];
 const resolved=customizationArtwork(bag),options={width:320,height:320,zoneHeightMm:resolved.zoneHeightMm,imageFit:'contain',strict:true};
 const flatData=async layers=>{const source=await composeLayers(layers,options);const canvas=document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;canvas.getContext('2d').drawImage(source,0,0);return canvas.toDataURL();};
 results.customize=await flatData(resolved.layers);
 results.customizeExpected=await flatData([{id:'expected',type:'image',src:bag.artworkUrl,...bag.placement}]);
 bag.catalog.layouts=[{surfaceId:bag.catalog.selectedSurfaceId,artworkUrl:'',placement:bag.placement}];results.blank=await flatData(customizationArtwork(bag).layers);
 root.unmount();return results;
 })()`;
 const script=path.join(tmp,'fixture.cjs'),result=path.join(tmp,'result.json');
 await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_ROUND33_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_ROUND33_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
 const require=createRequire(import.meta.url),env={...process.env,NODE_PATH:path.resolve('node_modules'),POD_ROUND33_URL:`http://127.0.0.1:${vite.httpServer.address().port}/__round33_fixture`,POD_ROUND33_RESULT:result};delete env.ELECTRON_RUN_AS_NODE;
 await promisify(execFile)(require('electron'),[script],{env,timeout:50000,killSignal:'SIGKILL',maxBuffer:1024*1024});
 const captured=JSON.parse(await fs.readFile(result,'utf8'));
 const images=Object.fromEntries(Object.entries(captured).map(([key,value])=>[key,typeof value==='string'?createHash('sha256').update(value).digest('hex'):value]));
 for(const kind of ['calendar','pet-bowl','backpack','tshirt']) {assert.equal(images[kind],images[kind+'Expected'],kind+' modal pixels');assert.equal(captured[kind+'Unchanged'],true);}
 assert.equal(images.mixed,images.calendarExpected);assert.equal(captured.mixedCanvasCount,1);assert.equal(captured.mixedDisabledCount,1);assert.equal(captured.historicalUnchanged,true);
 assert.deepEqual(captured.semantics,{title:'THÁNG 2 · 2028',dates:29,weekday:'T2'});assert.notEqual(images.calendar,images.priorYear);
 assert.equal(images.customize,images.customizeExpected);assert.notEqual(images.customize,images.blank);
});
