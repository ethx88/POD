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

test('actual Home pet-bowl tile uses the destination ready type asset revision', {timeout:60000},async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'type-preview-catalog-'));let vite;
 t.after(async()=>{try{await vite?.close();}finally{await fs.rm(tmp,{recursive:true,force:true});}});
 vite=await createServer({configFile:false,logLevel:'silent',cacheDir:path.join(tmp,'vite-cache'),esbuild:{jsx:'automatic'},plugins:[{name:'preview-test-exports',enforce:'pre',resolveId(id){if(id.endsWith('/__type-react-fixture.ts'))return id;},load(id){if(id.endsWith('/__type-react-fixture.ts'))return "export {default as React} from 'react';export {createRoot} from 'react-dom/client';";},transform(code,id){if(id.split('?')[0].endsWith('/src/pages/ProductTypes.tsx'))return code+'\nexport {ProductTypeCard,ProductTypeRow,MockupsTab,ZoneStage,typePreviewCatalog,SAMPLE_ARTWORK,SAMPLE_PLACEMENT};';}}],optimizeDeps:{include:['react','react-dom/client','react-dom','react/jsx-runtime','lucide-react']},server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,watch:null}});
 vite.middlewares.use((req,res,next)=>{if(req.url==='/__type_fixture'){res.setHeader('content-type','text/html');res.end('<!doctype html><div id="root"></div>');}else next();});await vite.listen();
 const browser=`(async()=>{
 const {React,createRoot}=await import('/src/__type-react-fixture.ts');
 const {HomePage}=await import('/src/pages/Home.tsx');
 const {StudioContext}=await import('/src/studio.tsx');
 const {PRODUCT_LABELS}=await import('/shared/types.ts');
 const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 const {blankColor}=await import('/src/pages/Products.tsx');
 Object.defineProperty(window,'devicePixelRatio',{value:1});
 const root=createRoot(document.getElementById('root')),calls=[];
 const studio={state:{productTypes:[],designs:[],products:[],mockups:[],orders:[],jobs:[],stores:[],connections:[],templates:[]},goto(){},createProduct:kind=>calls.push(kind)};
 const wait=()=>new Promise(resolve=>setTimeout(resolve,70));
 const tile=()=>Array.from(document.querySelectorAll('.tile-card')).find(node=>node.textContent.includes(PRODUCT_LABELS['pet-bowl']));
 async function capture(types){studio.state={...studio.state,productTypes:types};root.render(React.createElement(StudioContext.Provider,{value:studio},React.createElement(HomePage)));await wait();for(let i=0;i<150;i++){const node=tile(),canvas=node.querySelector('.pod-product-preview');if(node.querySelector('.pod-preview-error'))throw Error(node.textContent);if(canvas&&!node.querySelector('.pod-preview-state'))return canvas.toDataURL();await wait();}throw Error('preview timeout');}
 async function expected(type){const product=type?createCatalogProduct(type,{id:'preview-design',title:'Preview',imageUrl:''},{id:'expected'}):{id:'expected',kind:'pet-bowl',color:blankColor('pet-bowl'),artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},status:'draft'};return (await renderProductMockup(product,{view:type&&!type.surfaces[0].views.includes('front')?'back':'front',surfaceId:type?.surfaces[0].id,maxDimension:620})).toDataURL();}
 const r2=createProductType('pet-bowl','r2'),legacy=structuredClone(r2);legacy.id='legacy';delete legacy.templateAssetRevision;
 const before=JSON.stringify([r2,legacy]);
 performance.clearResourceTimings();const fresh=await capture([r2]);const freshURLs=performance.getEntriesByType('resource').map(entry=>entry.name);tile().click();const freshExpected=await expected(r2);
 const old=await capture([legacy,r2]);tile().click();const oldExpected=await expected(legacy);
 const archived=await capture([{...r2,status:'archived'},legacy]);const missing=await capture([]),missingExpected=await expected();
 const backR2=structuredClone(r2),backLegacy=structuredClone(legacy);backR2.surfaces[0].views=['back'];backLegacy.surfaces[0].views=['back'];const r2Back=await capture([backR2]),r2BackExpected=await expected(backR2),legacyBack=await capture([backLegacy]),legacyBackExpected=await expected(backLegacy);
 root.unmount();return {fresh,freshExpected,old,oldExpected,archived,missing,missingExpected,freshURLs,r2Back,r2BackExpected,legacyBack,legacyBackExpected,calls,unchanged:JSON.stringify([r2,legacy])===before};
 })()`;
 const script=path.join(tmp,'fixture.cjs'),result=path.join(tmp,'result.json');
 await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_TYPE_PREVIEW_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_TYPE_PREVIEW_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
 const require=createRequire(import.meta.url),env={...process.env,NODE_PATH:path.resolve('node_modules'),POD_TYPE_PREVIEW_URL:`http://127.0.0.1:${vite.httpServer.address().port}/__type_fixture`,POD_TYPE_PREVIEW_RESULT:result};delete env.ELECTRON_RUN_AS_NODE;
 await promisify(execFile)(require('electron'),[script],{env,timeout:50000,killSignal:'SIGKILL',maxBuffer:1024*1024});
 const captured=JSON.parse(await fs.readFile(result,'utf8'));
 const hash=value=>createHash('sha256').update(Buffer.from(value.split(',')[1],'base64')).digest('hex');
 await t.test('fresh ready r2 tile matches its captured catalog PNG',()=>{assert.equal(hash(captured.fresh),hash(captured.freshExpected));assert.ok(captured.freshURLs.some(url=>url.includes('/revisions/pet-bowl-r2/')));});
 await t.test('first ready legacy type and missing type retain legacy assets',()=>{assert.equal(hash(captured.old),hash(captured.oldExpected));assert.equal(hash(captured.archived),hash(captured.oldExpected));assert.equal(hash(captured.missing),hash(captured.missingExpected));});
 await t.test('captured sole back revision changes native geometry and matches selected catalog',()=>{assert.equal(hash(captured.r2Back),hash(captured.r2BackExpected));assert.equal(hash(captured.legacyBack),hash(captured.legacyBackExpected));assert.notEqual(hash(captured.r2Back),hash(captured.legacyBack));});
 await t.test('actual tile callbacks preserve kind routing and immutable types',()=>{assert.deepEqual(captured.calls,['pet-bowl','pet-bowl']);assert.equal(captured.unchanged,true);});
 t.diagnostic('front PNG SHA256 '+hash(captured.fresh)+' r2 back PNG SHA256 '+hash(captured.r2Back)+' legacy back PNG SHA256 '+hash(captured.legacyBack));
});

test('actual Home preview and App create callback choose the same first ready type and preserve missing revisions', async () => {
 const ts=(await import('typescript')).default;
 const {createProductType,createCatalogProduct}=await import('../shared/catalog.mjs');
 const extract=async(file,name)=>{
  const text=await fs.readFile(new URL(file,import.meta.url),'utf8'),source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let value;
  function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)value=node.getText(source);if(ts.isVariableDeclaration(node)&&node.name.getText(source)===name)value=node.initializer.arguments[0].getText(source);ts.forEachChild(node,visit);}visit(source);
  assert.ok(value,name);return ts.transpileModule('const result='+value,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return result;';
 };
 const previewCode=await extract('../src/pages/Home.tsx','tilePreview'),createCode=await extract('../src/App.tsx','createProduct');
 const r2=createProductType('pet-bowl','r2'),legacy={...structuredClone(r2),id:'legacy'};delete legacy.templateAssetRevision;
 for(const types of [[r2,legacy],[legacy,r2],[{...r2,status:'archived'},legacy],[]]){
  const state={productTypes:types},before=JSON.stringify(state),calls=[];
  const preview=Function('state','createCatalogProduct','blankColor',previewCode)(state,createCatalogProduct,()=> '#e3ded0')('pet-bowl');
  const create=Function('state','applyDesign','goto',createCode)(state,(designId,typeId)=>calls.push({designId,typeId}),page=>calls.push({page}));
  await create('pet-bowl');
  const expected=types.find(type=>type.status==='ready');
  if(expected){assert.equal(preview.catalog.typeId,expected.id);assert.equal(preview.catalog.typeSnapshot.templateAssetRevision,expected.templateAssetRevision);assert.deepEqual(calls,[{designId:undefined,typeId:expected.id}]);}
  else {assert.equal(preview.catalog,undefined);assert.equal(preview.templateAssetRevision,undefined);assert.deepEqual(calls,[{page:'product-types'}]);}
  assert.equal(JSON.stringify(state),before);
 }
 const malformed={...r2,colors:[]};
 assert.equal(Function('state','createCatalogProduct','blankColor',previewCode)({productTypes:[malformed]},createCatalogProduct,()=> '#e3ded0')('pet-bowl'),undefined,'invalid historical type shows a notice instead of crashing Home');
});
