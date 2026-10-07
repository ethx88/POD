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

test('actual type preview components use captured revision and original physical quad with effect refresh', {timeout:60000},async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'type-preview-catalog-'));let vite;
 t.after(async()=>{try{await vite?.close();}finally{await fs.rm(tmp,{recursive:true,force:true});}});
 vite=await createServer({configFile:false,logLevel:'silent',cacheDir:path.join(tmp,'vite-cache'),esbuild:{jsx:'automatic'},plugins:[{name:'preview-test-exports',enforce:'pre',resolveId(id){if(id.endsWith('/__type-react-fixture.ts'))return id;},load(id){if(id.endsWith('/__type-react-fixture.ts'))return "export {default as React} from 'react';export {createRoot} from 'react-dom/client';";},transform(code,id){if(id.split('?')[0].endsWith('/src/pages/ProductTypes.tsx'))return code+'\nexport {ProductTypeCard,ProductTypeRow,MockupsTab,ZoneStage,typePreviewCatalog,SAMPLE_ARTWORK,SAMPLE_PLACEMENT};';}}],optimizeDeps:{include:['react','react-dom/client','react-dom','react/jsx-runtime','lucide-react']},server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,watch:null}});
 vite.middlewares.use((req,res,next)=>{if(req.url==='/__type_fixture'){res.setHeader('content-type','text/html');res.end('<!doctype html><div id="root"></div>');}else next();});await vite.listen();
 const browser=`(async()=>{
 const {React,createRoot}=await import('/src/__type-react-fixture.ts');
 const {ProductTypeCard,ProductTypeRow,MockupsTab,ZoneStage,typePreviewCatalog,SAMPLE_ARTWORK,SAMPLE_PLACEMENT}=await import('/src/pages/ProductTypes.tsx');
 const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 Object.defineProperty(window,'devicePixelRatio',{value:1});
 const root=createRoot(document.getElementById('root'));
 const actions={usage:0,onOpen:()=>{},duplicate:async()=>{},toggleArchive:async()=>{},remove:()=>{}};
 const wait=()=>new Promise(resolve=>setTimeout(resolve,70));
 const capture=async element=>{root.render(element);await wait();for(let i=0;i<150;i++){if(document.querySelector('.pod-preview-error'))throw Error(document.querySelector('.pod-preview-error').textContent);const canvas=document.querySelector('.pod-product-preview');if(canvas&&!document.querySelector('.pod-preview-state'))return canvas.toDataURL();await wait();}throw Error('preview timeout');};
 const expected=async(type,artwork,size,colorIndex=0,surfaceIndex=0)=>{const product=createCatalogProduct(type,{id:'sample',title:'Sample',imageUrl:artwork},{id:'expected',colorIds:[type.colors[colorIndex].id],sizeIds:[type.sizes[0].id]});product.catalog.selectedSurfaceId=type.surfaces[surfaceIndex].id;product.catalog.layouts.forEach(layout=>{layout.artworkUrl=layout.surfaceId===product.catalog.selectedSurfaceId?artwork:'';layout.placement=SAMPLE_PLACEMENT;delete layout.layers;});return(await renderProductMockup(product,{view:type.surfaces[surfaceIndex].views.includes('front')?'front':'back',surfaceId:type.surfaces[surfaceIndex].id,maxDimension:size})).toDataURL();};
 const bowl=createProductType('pet-bowl','bowl-preview');bowl.surfaces[0].views=['back'];const old=structuredClone(bowl);delete old.templateAssetRevision;
 const card=await capture(React.createElement(ProductTypeCard,{...actions,type:bowl}));const cardExpected=await expected(bowl,'',620);
 const oldCard=await capture(React.createElement(ProductTypeCard,{...actions,type:old}));const oldCardExpected=await expected(old,'',620);
 const refreshedCard=await capture(React.createElement(ProductTypeCard,{...actions,type:bowl}));
 const row=await capture(React.createElement('table',null,React.createElement('tbody',null,React.createElement(ProductTypeRow,{...actions,type:bowl}))));const rowExpected=await expected(bowl,'',320);
 const type=createProductType('tshirt','quad-preview');type.surfaces=type.surfaces.slice(0,1);type.surfaces[0].quad=[{x:.30,y:.29},{x:.70,y:.34},{x:.65,y:.73},{x:.35,y:.68}];
 const before=JSON.stringify(type);const quad=await capture(React.createElement(MockupsTab,{draft:type,key:'quad'}));const quadExpected=await expected(type,SAMPLE_ARTWORK,620);
 const next=structuredClone(type);next.surfaces[0].quad[0].x+=.06;const quadRefresh=await capture(React.createElement(MockupsTab,{draft:next,key:'quad'}));const quadRefreshExpected=await expected(next,SAMPLE_ARTWORK,620);
 const backpack=createProductType('backpack','panel-preview');
 const backpackElement=React.createElement(MockupsTab,{draft:backpack,key:'backpack'});
 await capture(backpackElement);document.querySelectorAll('.pt-surface-chips button')[1].click();
 const pocket=await capture(backpackElement),pocketExpected=await expected(backpack,SAMPLE_ARTWORK,620,0,1);
 const otherColor=document.querySelectorAll('.pod-product-preview')[1].toDataURL(),otherColorExpected=await expected(backpack,SAMPLE_ARTWORK,620,1,1);
 const zone=await capture(React.createElement(ZoneStage,{catalog:typePreviewCatalog(bowl),surfaceId:bowl.surfaces[0].id,kind:bowl.templateKind,view:'back',color:bowl.colors[0].hex,background:bowl.defaultBackground,name:'Bowl',widthMm:400,heightMm:70,zone:[.2,.4,.8,.6],onChange:()=>{}}));
 const incomplete=structuredClone(bowl);incomplete.colors=[];incomplete.sizes=[];
 const incompleteBefore=JSON.stringify(incomplete);await capture(React.createElement(ProductTypeCard,{...actions,type:incomplete}));
 const draftSafe=JSON.stringify(incomplete)===incompleteBefore;
 root.unmount();return{pocket,pocketExpected,otherColor,otherColorExpected,zone,draftSafe,card,cardExpected,oldCard,oldCardExpected,refreshedCard,row,rowExpected,quad,quadExpected,quadRefresh,quadRefreshExpected,unchanged:JSON.stringify(type)===before};
 })()`;
 const script=path.join(tmp,'fixture.cjs'),result=path.join(tmp,'result.json');
 await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_TYPE_PREVIEW_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_TYPE_PREVIEW_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
 const require=createRequire(import.meta.url),env={...process.env,NODE_PATH:path.resolve('node_modules'),POD_TYPE_PREVIEW_URL:`http://127.0.0.1:${vite.httpServer.address().port}/__type_fixture`,POD_TYPE_PREVIEW_RESULT:result};delete env.ELECTRON_RUN_AS_NODE;
 await promisify(execFile)(require('electron'),[script],{env,timeout:50000,killSignal:'SIGKILL',maxBuffer:1024*1024});
 const captured=JSON.parse(await fs.readFile(result,'utf8'));
 const images=Object.fromEntries(Object.entries(captured).map(([key,value])=>[key,typeof value==='string'?createHash('sha256').update(value).digest('hex'):value]));
 await t.test('r2 card and list pixels match captured catalog asset selection',()=>{assert.equal(images.card,images.cardExpected,'card');assert.equal(images.row,images.rowExpected,'list');assert.notEqual(images.cardExpected,images.oldCardExpected);});
 await t.test('missing revision keeps legacy and effect refresh renders opt-in r2',()=>{assert.equal(images.oldCard,images.oldCardExpected);assert.equal(images.refreshedCard,images.cardExpected);});
 await t.test('selected same-view peer, per-color physical rendering, zone source and unfinished draft',()=>{assert.equal(images.pocket,images.pocketExpected);assert.equal(images.otherColor,images.otherColorExpected);assert.equal(images.zone,images.cardExpected);assert.equal(images.draftSafe,true);});
 await t.test('nonrectangular quad and edited quad match physical catalog rendering',()=>{assert.equal(images.quad,images.quadExpected);assert.equal(images.quadRefresh,images.quadRefreshExpected);assert.notEqual(images.quadExpected,images.quadRefreshExpected);assert.equal(images.unchanged,true);});
});

// Canvas/component assertions above supply rendering evidence; this checks coverage of every remaining call site.
test('all Product Type preview paths use a catalog and preserve the catalog effect dependency',async()=>{
 const ts=(await import('typescript')).default;
 const text=await fs.readFile(new URL('../src/pages/ProductTypes.tsx',import.meta.url),'utf8');
 const ast=ts.createSourceFile('ProductTypes.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let count=0;
 function visit(node){if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='ProductPreview'){count++;const attrs=node.attributes.properties.filter(ts.isJsxAttribute).map(attr=>attr.name.getText(ast));assert.ok(attrs.includes('catalog'));assert.ok(!attrs.includes('zone'));}ts.forEachChild(node,visit);}
 visit(ast);assert.equal(count,6);
 assert.match(text,/typePreviewCatalog\(createProductType\(kind/);
 const preview=await fs.readFile(new URL('../src/editor/ProductPreview.tsx',import.meta.url),'utf8');
 assert.match(preview,/\}, \[catalog,/);
 assert.match(preview,/setStatus\('loading'\)/);
});
