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

test('actual ApplyDesign card PNG matches physical catalog panels and calibrated quad', {timeout:60000},async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'type-preview-catalog-'));let vite;
 t.after(async()=>{try{await vite?.close();}finally{await fs.rm(tmp,{recursive:true,force:true});}});
 vite=await createServer({configFile:false,logLevel:'silent',cacheDir:path.join(tmp,'vite-cache'),esbuild:{jsx:'automatic'},plugins:[{name:'preview-test-exports',enforce:'pre',resolveId(id){if(id.endsWith('/__type-react-fixture.ts'))return id;},load(id){if(id.endsWith('/__type-react-fixture.ts'))return "export {default as React} from 'react';export {createRoot} from 'react-dom/client';";},transform(code,id){if(id.split('?')[0].endsWith('/src/pages/ProductTypes.tsx'))return code+'\nexport {ProductTypeCard,ProductTypeRow,MockupsTab,ZoneStage,typePreviewCatalog,SAMPLE_ARTWORK,SAMPLE_PLACEMENT};';}}],optimizeDeps:{include:['react','react-dom/client','react-dom','react/jsx-runtime','lucide-react']},server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,watch:null}});
 vite.middlewares.use((req,res,next)=>{if(req.url==='/__type_fixture'){res.setHeader('content-type','text/html');res.end('<!doctype html><div id="root"></div>');}else next();});await vite.listen();
 const browser=`(async()=>{
 const {React,createRoot}=await import('/src/__type-react-fixture.ts');
 const {ApplyDesignPage}=await import('/src/pages/ApplyDesign.tsx');
 const {StudioContext}=await import('/src/studio.tsx');
 const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 Object.defineProperty(window,'devicePixelRatio',{value:1});
 const root=createRoot(document.getElementById('root'));
 const artwork='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#f31555"/><rect width="40" height="100" fill="#1028ff"/></svg>');
 const design={id:'design',title:'Design',imageUrl:artwork,tags:[],createdAt:''};
 const type=createProductType('backpack','panel-preview');
 type.surfaces[0].quad=[{x:.30,y:.28},{x:.68,y:.32},{x:.65,y:.62},{x:.34,y:.60}];
 type.combinations[0].enabled=false;type.sizes[0].surfaceOverrides={'main-panel':{widthMm:135,heightMm:260}};type.defaultBackground='#bed5e1';
 const before=JSON.stringify(type), oldStorage=localStorage.getItem('pod-studio-catalog-batch-v1');
 localStorage.removeItem('pod-studio-catalog-batch-v1');
 const studio={state:{productTypes:[type],designs:[design],products:[]},refresh:async()=>{},notify(){},openEditor(){}};
 const wait=()=>new Promise(resolve=>setTimeout(resolve,70));
 async function capture(){root.render(React.createElement(StudioContext.Provider,{value:studio},React.createElement(ApplyDesignPage,{designId:design.id,onBack(){}})));await wait();for(let i=0;i<150;i++){if(document.querySelector('.pod-preview-error'))throw Error(document.querySelector('.pod-preview-error').textContent);const canvas=document.querySelector('.pod-product-preview');if(canvas&&!document.querySelector('.pod-preview-state'))return canvas.toDataURL();await wait();}throw Error('preview timeout');}
 function expectedProduct(){return createCatalogProduct(type,design,{id:'expected'});}
 const expected=async()=> (await renderProductMockup(expectedProduct(),{view:'front',surfaceId:'main-panel',maxDimension:620})).toDataURL();
 const actual=await capture(),want=await expected();
 const next=structuredClone(type);next.revision+=1;next.surfaces[0].quad[0].x+=.04;studio.state={...studio.state,productTypes:[next]};
 const refreshed=await capture();const changed=expectedProduct();changed.catalog.typeSnapshot=next;
 const wantRefreshed=(await renderProductMockup(changed,{view:'front',surfaceId:'main-panel',maxDimension:620})).toDataURL();
 const additional=[];for(const kind of ['calendar','pet-bowl']){const other=createProductType(kind,'preview-'+kind);if(kind==='pet-bowl')other.surfaces[0].views=['back'];studio.state={...studio.state,productTypes:[other]};const image=await capture();const product=createCatalogProduct(other,design,{id:'expected'});const surface=product.catalog.typeSnapshot.surfaces[0];const expected=(await renderProductMockup(product,{view:surface.views.includes('front')?'front':'back',surfaceId:surface.id,maxDimension:620})).toDataURL();additional.push({kind,image,expected,layouts:product.catalog.layouts.length,revision:product.catalog.typeSnapshot.templateAssetRevision});}
 studio.state={...studio.state,productTypes:[{...type,colors:[]}]};root.render(React.createElement(StudioContext.Provider,{value:studio},React.createElement(ApplyDesignPage,{designId:design.id,onBack(){}})));await wait();const invalidNotice=document.querySelector('.batch-product').textContent.includes('Chưa dựng được mẫu');
 root.unmount();if(oldStorage===null)localStorage.removeItem('pod-studio-catalog-batch-v1');else localStorage.setItem('pod-studio-catalog-batch-v1',oldStorage);
 return {actual,want,refreshed,wantRefreshed,additional,invalidNotice,unchanged:JSON.stringify(type)===before};
 })()`;
 const script=path.join(tmp,'fixture.cjs'),result=path.join(tmp,'result.json');
 await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_TYPE_PREVIEW_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_TYPE_PREVIEW_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
 const require=createRequire(import.meta.url),env={...process.env,NODE_PATH:path.resolve('node_modules'),POD_TYPE_PREVIEW_URL:`http://127.0.0.1:${vite.httpServer.address().port}/__type_fixture`,POD_TYPE_PREVIEW_RESULT:result};delete env.ELECTRON_RUN_AS_NODE;
 await promisify(execFile)(require('electron'),[script],{env,timeout:50000,killSignal:'SIGKILL',maxBuffer:1024*1024});
 const captured=JSON.parse(await fs.readFile(result,'utf8'));
 const images=Object.fromEntries(Object.entries(captured).map(([key,value])=>[key,typeof value==='string'?createHash('sha256').update(value).digest('hex'):value]));
 await t.test('card uses all native panels and calibrated physical main quad',()=>{assert.equal(images.actual,images.want);assert.equal(images.unchanged,true);assert.equal(captured.invalidNotice,true);});
 await t.test('calendar generated pages and sole back revision use factory rendering',()=>{for(const item of captured.additional){assert.equal(item.image,item.expected,item.kind);if(item.kind==='calendar')assert.equal(item.layouts,13);else assert.equal(item.revision,'pet-bowl-r2');}});
 t.diagnostic('actual PNG SHA256 '+createHash('sha256').update(Buffer.from(captured.actual.split(',')[1],'base64')).digest('hex'));
 await t.test('type revision refresh changes the same card to the new calibrated quad',()=>{assert.equal(images.refreshed,images.wantRefreshed);assert.notEqual(images.want,images.wantRefreshed);});
});
