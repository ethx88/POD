import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import ts from 'typescript';
import sharp from 'sharp';
import {createServer} from 'vite';
import {startServer} from '../server/index.mjs';
import {createProductType,createCatalogProduct,productHasInk,hasCatalogSnapshot} from '../shared/catalog.mjs';
import {layoutDrawsInk,resolvePrintSurface,resolvePrintSurfaces} from '../shared/print-layout.mjs';
import {countCurrentApprovedMockups,mockupDrawsInk} from '../shared/mockup-readiness.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';

function action(name,bindings,file='../src/pages/Products.tsx') {
 const text=readFileSync(new URL(file,import.meta.url),'utf8'),ast=ts.createSourceFile('Products',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let node;
 function visit(item){if(ts.isFunctionDeclaration(item)&&item.name?.text===name)node=item;ts.forEachChild(item,visit);}visit(ast);assert.ok(node);
 const code=ts.transpileModule(`const action=${node.getText(ast)};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(bindings),`${code}\nreturn action;`)(...Object.values(bindings));
}
const digest=value=>createHash('sha256').update(value).digest('hex');
const readableCatalog=action('readableCatalog',{hasCatalogSnapshot});
const needsCatalogRepair=action('needsCatalogRepair',{hasCatalogSnapshot});

test('actual Mockups component keeps selected layoutless pocket in preview/export/recipe, native PNG and current proof through Ready API and SQLite reopen',{timeout:60000},async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round35-panel-'));let app=await startServer({dataDir:dir}),vite;
 t.after(async()=>{await vite?.close();await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:16,height:16,channels:4,background:'#ff00cc'}}).png().toBuffer();const asset=await app.store.saveAsset({name:'original.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const type=createProductType('backpack','pocket-type');type.sizes[0].surfaceOverrides={'front-pocket':{widthMm:120,heightMm:180}};
 const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:asset.url},{id:'round35-pocket'});product.catalog.selectedSurfaceId='front-pocket';product.catalog.layouts=[];product.exportWidth=600;product.exportHeight=600;
 const post=async(collection,body)=>{const r=await fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
 await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const draft=await post('products',product),before=structuredClone(draft);
 const historical={id:'round35-history',title:'Approved historical PNG',productId:draft.id,imageUrl:asset.url,status:'approved',createdAt:'2020-01-01T00:00:00Z',templateRecipe:{version:2,templateRevision:'legacy-template',view:'front',product:structuredClone(draft)}};await app.store.upsert('mockups',historical);
 const proxyEvents=[];
 const diagnosticFile=process.env.POD_ROUND35_DIAGNOSTICS||path.join(os.tmpdir(),`pod-round35-network-${process.pid}-${asset.id}.json`);
 const assetFacts=async()=>{const row=await app.store.assetById(asset.id);if(!row)return {id:asset.id,record:null};try{const data=await fs.readFile(row.path);return {id:asset.id,path:row.path,mimeType:row.mimeType,size:data.length,sha256:digest(data),metadata:await sharp(data).metadata()};}catch(error){return {id:asset.id,path:row.path,error:error.message};}};
 const beforeLaunch=await assetFacts();
 // Preserve the browser's host so the backend can verify the same origin on any fixture port.
 const assetProxy={target:`http://127.0.0.1:${app.port}`,changeOrigin:false,configure(proxy){
  proxy.on('proxyReq',(outgoing,req)=>proxyEvents.push({event:'request',url:req.url,origin:req.headers.origin,host:outgoing.getHeader('host')}));
  proxy.on('proxyRes',(response,req)=>proxyEvents.push({event:'response',url:req.url,status:response.statusCode,contentType:response.headers['content-type'],allowOrigin:response.headers['access-control-allow-origin']}));
  proxy.on('error',(error,req)=>proxyEvents.push({event:'error',url:req.url,message:error.message,code:error.code}));
 }};
 vite=await createServer({configFile:false,logLevel:'silent',cacheDir:path.join(dir,'vite-cache'),esbuild:{jsx:'automatic'},plugins:[{name:'round35-fixture',enforce:'pre',resolveId(id){if(id.endsWith('/__round35-react.ts'))return id;},load(id){if(id.endsWith('/__round35-react.ts'))return "export {default as React} from 'react';export {createRoot} from 'react-dom/client';";}}],optimizeDeps:{include:['react','react-dom/client','react-dom','react/jsx-runtime','lucide-react']},server:{host:'127.0.0.1',port:0,hmr:false,watch:null,proxy:{'/api':{target:`http://127.0.0.1:${app.port}`,changeOrigin:false},'/assets':assetProxy}}});
 vite.middlewares.use((req,res,next)=>{if(req.url==='/__round35_fixture'){res.setHeader('content-type','text/html');res.end('<!doctype html><div id="root"></div>');}else next();});await vite.listen();
 const browser=`(async()=>{
 const {React,createRoot}=await import('/src/__round35-react.ts');const {StudioContext}=await import('/src/studio.tsx');const {MockupsPage}=await import('/src/pages/Mockups.tsx');const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 Object.defineProperty(window,'devicePixelRatio',{value:1});window.location.hash='#mockups?product=round35-pocket';const root=createRoot(document.getElementById('root'));const notifications=[];let state=await(await fetch('/api/state')).json();
 const studio={state,search:'',view:'grid',setView:()=>{},goto:()=>{},notify:(...args)=>notifications.push(args),ask:()=>{},refresh:async()=>{state=await(await fetch('/api/state')).json();studio.state=state;render();}};const render=()=>root.render(React.createElement(StudioContext.Provider,{value:{...studio}},React.createElement(MockupsPage)));render();
 const wait=()=>new Promise(resolve=>setTimeout(resolve,70));const capture=async()=>{for(let i=0;i<150;i++){if(document.querySelector('.pod-preview-error'))throw Error(document.querySelector('.pod-preview-error').textContent);const canvas=document.querySelector('.mk-template-stage .pod-product-preview');if(canvas&&!document.querySelector('.pod-preview-state'))return canvas.toDataURL();await wait();}throw Error('preview timeout');};await wait();const preview=await capture();const p=state.products.find(p=>p.id==='round35-pocket');
 const expected=(await renderProductMockup(p,{view:'front',surfaceId:'front-pocket',maxDimension:620})).toDataURL(),wrong=(await renderProductMockup(p,{view:'front',surfaceId:'main-panel',maxDimension:620})).toDataURL();
 const warning=[...document.querySelectorAll('.warn-card')].map(n=>n.textContent);const save=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Lưu bản nháp'));if(!save)throw Error('save button absent');save.click();
 for(let i=0;i<150&&!notifications.some(([text,options])=>text.includes('Đã lưu mockup')||options?.error);i++)await wait();
 const saved=(await(await fetch('/api/state')).json()).mockups.find(m=>m.productId===p.id&&m.id!=='round35-history');if(!saved)throw Error('save failed '+JSON.stringify(notifications));
 const openSaved=()=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('Đã lưu ('));if(!button)throw Error('saved tab absent');button.click();};
 openSaved();await wait();const oldCard=document.querySelector('button[aria-label="Mở Approved historical PNG"]');if(!oldCard)throw Error('historical card absent');oldCard.click();await wait();const oldPreview=await capture();
 openSaved();await wait();const newCard=[...document.querySelectorAll('.item-image')].find(b=>b.getAttribute('aria-label')==='Mở '+saved.title);if(!newCard)throw Error('new recipe card absent');newCard.click();await wait();const reopenedPreview=await capture();
 root.unmount();return {preview,expected,wrong,oldPreview,reopenedPreview,warning,saved,notifications};
 })()`;
 const script=path.join(dir,'fixture.cjs'),result=path.join(dir,'result.json'),network=path.join(dir,'network.json');await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');const events=[];const write=error=>fs.writeFile(process.env.POD_ROUND35_NETWORK,JSON.stringify({events,error:error?.message}));app.setPath('userData',${JSON.stringify(path.join(dir,'electron-profile'))});app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});const filter={urls:['http://127.0.0.1:*/assets/*']};w.webContents.session.webRequest.onCompleted(filter,d=>events.push({event:'completed',url:d.url,status:d.statusCode,fromCache:d.fromCache}));w.webContents.session.webRequest.onErrorOccurred(filter,d=>events.push({event:'error',url:d.url,error:d.error}));w.webContents.on('did-fail-load',(_event,code,description,url)=>events.push({event:'did-fail-load',code,description,url}));await w.loadURL(process.env.POD_ROUND35_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_ROUND35_RESULT,JSON.stringify(value));await write();w.destroy();app.exit(0);}catch(e){await write(e);console.error(e);app.exit(1);}});`);
 const require=createRequire(import.meta.url),env={...process.env,NODE_PATH:path.resolve('node_modules'),POD_ROUND35_URL:`http://127.0.0.1:${vite.httpServer.address().port}/__round35_fixture`,POD_ROUND35_RESULT:result,POD_ROUND35_NETWORK:network};delete env.ELECTRON_RUN_AS_NODE;
 try{await promisify(execFile)(require('electron'),[script],{env,timeout:50000,killSignal:'SIGKILL',maxBuffer:1024*1024});}finally{const browserNetwork=JSON.parse(await fs.readFile(network,'utf8').catch(()=>'{"error":"Browser network artifact missing"}'));await fs.writeFile(diagnosticFile,JSON.stringify({url:env.POD_ROUND35_URL,beforeLaunch,beforeCleanup:await assetFacts(),proxyEvents,browserNetwork},null,2));t.diagnostic(`Asset network evidence: ${diagnosticFile}`);}
 const captured=JSON.parse(await fs.readFile(result,'utf8'));
 // Record the real callback outcome before assertions, including the pre-fix failure.
 if(process.env.POD_ROUND35_EVIDENCE)await fs.writeFile(process.env.POD_ROUND35_EVIDENCE,JSON.stringify({preview:digest(captured.preview),expected:digest(captured.expected),wrong:digest(captured.wrong),surfaceId:captured.saved.templateRecipe.surfaceId,warning:captured.warning,notifications:captured.notifications},null,2));
 assert.equal(digest(captured.preview),digest(captured.expected),'actual selected-pocket preview equals explicit authoritative renderer');assert.notEqual(digest(captured.preview),digest(captured.wrong));assert.deepEqual(captured.warning,[]);assert.equal(digest(captured.oldPreview),digest(captured.wrong),'omitted historical recipe keeps first-main rendering authority');assert.equal(digest(captured.reopenedPreview),digest(captured.expected),'new explicit pocket recipe reopens on the pocket');
 assert.equal(captured.saved.templateRecipe.surfaceId,'front-pocket');assert.deepEqual(captured.saved.templateRecipe.product,before);assert.equal(mockupDrawsInk(captured.saved,draft),true);
 const surface=resolvePrintSurface(draft.catalog,'front','front-pocket'),flat=await renderPrintArtworkView(app.store,{product:draft,slots:[]},{},'front','front-pocket');const meta=await sharp(flat).metadata();assert.ok(Math.abs(meta.width/meta.height-120/180)<.01);
 const expectedPng=await renderNativeSnapshotView(draft,'front',[{surface,artwork:flat}]),blankPng=await renderNativeSnapshotView(draft,'front',[]);assert.notEqual(digest(expectedPng),digest(blankPng));
 const approved=await post('mockups',{...captured.saved,status:'approved'});assert.equal(countCurrentApprovedMockups(draft,[approved]),1);assert.deepEqual((await deriveMockupApprovals(draft,[approved],app.store)).mockupIds,[approved.id]);
 let ready;const facts=action('productFacts',{productHasInk,readableCatalog,needsCatalogRepair});await action('changeStatus',{productFacts:facts,needsCatalogRepair,approved:()=>1,STATUS_LABEL:{ready:'Sẵn sàng'},saveRecord:async(collection,value)=>{ready=await post(collection,value);},studio:{refresh:async()=>{},notify:()=>{}}})(draft,'ready');assert.equal(ready?.status,'ready');
 const savedImage=await app.store.assetById(captured.saved.imageUrl.split('/').at(-1));const approvedBytes=await fs.readFile(savedImage.path);
 await app.close();app=await startServer({dataDir:dir});assert.deepEqual(await app.store.get('products',draft.id),ready);assert.deepEqual(await app.store.get('mockups',approved.id),approved);assert.deepEqual(await app.store.get('mockups',historical.id),historical);assert.deepEqual(await fs.readFile(asset.path),bytes);assert.deepEqual(await fs.readFile(savedImage.path),approvedBytes);
});

function mockupExpression(name,bindings) {
 const source=readFileSync(new URL('../src/pages/Mockups.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('Mockups',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let node;
 function visit(item){if(ts.isVariableDeclaration(item)&&item.name.getText(ast)===name)node=item.initializer;ts.forEachChild(item,visit);}visit(ast);assert.ok(node,`actual ${name} initializer`);
 const code=ts.transpileModule(`const expression=${node.getText(ast)};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(bindings),`${code}\nreturn expression;`)(...Object.values(bindings));
}
function selectedState(product,view='front',override) {
 const bindings={templateProduct:product,templateView:view,templateSurfaceId:override,resolvePrintSurface,resolvePrintSurfaces,layoutDrawsInk};
 for(const name of ['templateArtworkUrl','calendar','selectedTemplateSurfaceId','selectedTemplateSurface','requestedTemplateSurfaceId','templateSurface','templateColorId','templateSurfaces','templateHasInk'])bindings[name]=mockupExpression(name,bindings);
 return bindings;
}
test('actual template selection and ink expressions preserve invalid, back, calendar, explicit blank and unselected peer authority',async()=>{
 const p=createCatalogProduct(createProductType('backpack','panel-matrix'),{id:'d',title:'D',imageUrl:'flat'},{id:'matrix'});p.catalog.selectedSurfaceId='front-pocket';p.catalog.layouts=[];
 let state=selectedState(p);assert.equal(state.templateSurface.id,'front-pocket');assert.equal(state.templateHasInk,true);
 p.catalog.layouts=[{surfaceId:'front-pocket',artworkUrl:'',placement:p.placement}];state=selectedState(p);assert.equal(state.templateHasInk,false,'present blank selection suppresses flat fallback and missing peers stay blank');
 p.catalog.layouts.push({surfaceId:'main-panel',artworkUrl:'peer',placement:p.placement});assert.equal(selectedState(p).templateHasInk,true,'authored peer ink remains part of native multi-panel output');
 p.catalog.selectedSurfaceId='missing';state=selectedState(p);assert.equal(state.requestedTemplateSurfaceId,'missing');assert.equal(state.templateSurface,undefined);
 const notices=[],busy=[];await action('exportTemplate',{product:p,templateProduct:p,calendar:false,templateSurface:state.templateSurface,templateView:'front',setBusy:value=>busy.push(value),studio:{notify:(...args)=>notices.push(args)}},'../src/pages/Mockups.tsx')(true);assert.deepEqual(busy,[true,false]);assert.match(notices[0][0],/Vùng in đã chọn/);assert.equal(notices[0][1].error,true);
 const shirt=createCatalogProduct(createProductType('tshirt','back-matrix'),{id:'d',title:'D',imageUrl:'front-flat'},{id:'shirt'});shirt.catalog.selectedSurfaceId='back';shirt.catalog.layouts=[];shirt.backArtworkUrl='back-flat';
 assert.equal(selectedState(shirt,'front').templateSurface.id,'front','other-view selection preserves normal front fallback');assert.equal(selectedState(shirt,'back').templateSurface.id,'back');assert.equal(selectedState(shirt,'back').templateHasInk,true);assert.equal(selectedState(shirt,'front','back').templateSurface,undefined,'explicit wrong-view override rejects');
 const calendar=createCatalogProduct(createProductType('calendar','calendar-matrix'),{id:'d',title:'D',imageUrl:''},{id:'calendar'});calendar.catalog.selectedSurfaceId='month-06';const before=structuredClone(calendar);state=selectedState(calendar);assert.equal(state.templateSurface.id,'month-06');assert.equal(state.templateHasInk,true);assert.deepEqual(calendar,before);
 calendar.catalog.selectedSurfaceId='missing';assert.equal(selectedState(calendar).templateSurface,undefined);calendar.catalog.selectedSurfaceId='month-06';assert.equal(selectedState(calendar,'back').templateSurface,undefined);
 const wrap=createCatalogProduct(createProductType('mug','wrap-matrix'),{id:'d',title:'D',imageUrl:'wrap-flat'},{id:'wrap'});wrap.catalog.layouts[0].mode='opposed';assert.equal(selectedState(wrap).templateHasInk,true);
});
