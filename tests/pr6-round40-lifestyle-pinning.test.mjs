import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import ts from 'typescript';
import sharp from 'sharp';
import {createServer} from 'vite';
import {createProductType,createCatalogProduct,MOCKUP_COMPOSITOR} from '../shared/catalog.mjs';
import {LIFESTYLE_PROJECTION,isCurrentApprovedMockup,mockupDrawsInk,countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {startServer} from '../server/index.mjs';
const require=createRequire(import.meta.url);
const quad=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
function product(kind='backpack') {const p=createCatalogProduct(createProductType(kind),{id:'design',title:'Fallback',imageUrl:''},{id:'fallback-product'});p.artworkUrl='/assets/front';p.backArtworkUrl='/assets/back';return p;}
function proof(p,id,view='front') {return {id:'proof',productId:p.id,imageUrl:'/assets/proof',status:'approved',lifestyleRecipe:{version:1,compositor:MOCKUP_COMPOSITOR,projection:LIFESTYLE_PROJECTION,fallbackRasterization:'physical-panel-v1',view,surfaceId:id,product:structuredClone(p),backgroundUrl:'/assets/photo',quad,texture:0,shadow:0,opacity:100,displacement:0}};}
test('Existing Lifestyle fallback belongs to frozen selection, preserves blank and peer suppression and invalidates changed pixels',()=>{
 const p=product();p.catalog.selectedSurfaceId='front-pocket';p.catalog.layouts=[];
 const m=proof(p,'front-pocket');assert.ok(isCurrentApprovedMockup(m,p));assert.ok(mockupDrawsInk(m,p));assert.equal(countCurrentApprovedMockups(p,[m]),1);
 for(const change of [q=>q.artworkUrl='/assets/changed',q=>q.placement.x+=.1]) {const q=structuredClone(p);change(q);assert.equal(isCurrentApprovedMockup(m,q),false);}
 assert.equal(mockupDrawsInk(proof(p,'main-panel'),p),false,'explicit picker cannot transfer fallback ownership');
 const historical=proof(p,undefined);delete historical.lifestyleRecipe.fallbackRasterization;assert.equal(mockupDrawsInk(historical,p),false,'old omitted recipe remains pinned first panel');
 const blank=structuredClone(p);blank.catalog.layouts=[{surfaceId:'front-pocket',artworkUrl:'',placement:structuredClone(p.placement)}];assert.equal(mockupDrawsInk(proof(blank,'front-pocket'),blank),false);
 const invalid=structuredClone(p);invalid.catalog.selectedSurfaceId='unknown';assert.equal(mockupDrawsInk(proof(invalid,'front-pocket'),invalid),false);
 const malformed=structuredClone(p);malformed.catalog={};assert.equal(mockupDrawsInk(proof(malformed,'front-pocket'),malformed),false);
 const shirt=product('tshirt');shirt.catalog.selectedSurfaceId='back';shirt.catalog.layouts=[];
 const front=shirt.catalog.typeSnapshot.surfaces.find(s=>s.views.includes('front')).id,back=shirt.catalog.typeSnapshot.surfaces.find(s=>s.views.includes('back')).id;
 assert.ok(mockupDrawsInk(proof(shirt,front),shirt),'other-view selection falls back first surface of requested view');
 assert.ok(mockupDrawsInk(proof(shirt,back,'back'),shirt));shirt.backArtworkUrl='';assert.equal(mockupDrawsInk(proof(shirt,back,'back'),shirt),false);
});

test('unmarked historical fallback stays immutable and requires an explicit physical proof even at matching canvas aspect',()=>{
 const p=product();p.catalog.selectedSurfaceId='front-pocket';p.catalog.layouts=[];p.exportWidth=1200;p.exportHeight=660;
 const compatible=proof(p,'front-pocket');delete compatible.lifestyleRecipe.fallbackRasterization;const original=structuredClone(compatible);
 assert.equal(isCurrentApprovedMockup(compatible,p),false);assert.deepEqual(compatible,original);
 const mismatch=structuredClone(compatible);mismatch.lifestyleRecipe.product.exportHeight=300;assert.equal(isCurrentApprovedMockup(mismatch,p),false);assert.deepEqual(compatible,original);
});
test('actual authoring callback renders selected layoutless Lifestyle/native PNG and saves approved frozen pixels through API/restart', {timeout:90000},async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round40-pinning-'));let app=await startServer({dataDir:path.join(tmp,'data')}),vite;
 t.after(async()=>{vite?.httpServer?.closeAllConnections();await vite?.close();await app.close();await fs.rm(tmp,{recursive:true,force:true});});
 vite=await createServer({configFile:false,cacheDir:path.join(tmp,'cache'),logLevel:'silent',optimizeDeps:{noDiscovery:true,include:[]},server:{host:'127.0.0.1',port:0,watch:null,hmr:false,preTransformRequests:false,proxy:{'/api':{target:`http://127.0.0.1:${app.port}`,changeOrigin:false},'/assets':{target:`http://127.0.0.1:${app.port}`,changeOrigin:false}}}});
 vite.middlewares.use('/__round40-pinning',(_req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><body>Fixture</body>');});await vite.listen();
 const source=await fs.readFile(new URL('../src/pages/Mockups.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('Mockups.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),methods={};
 function visit(n){if(ts.isFunctionDeclaration(n)&&['prepareLifestyleArtwork','finalCanvas','exportWebp'].includes(n.name?.text))methods[n.name.text]=n;ts.forEachChild(n,visit);}visit(ast);assert.equal(Object.keys(methods).length,3);
 const callback=Object.values(methods).map(n=>ts.transpileModule(n.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText).join('\n');
 const browserCode=`(async()=>{
 const {prepareCatalogLifestyleArtwork,createCatalogLifestyleRecipe,lifestyleSurface}=await import('/src/lib/lifestyle-catalog.ts');
 const {renderMockup,canvasToBlob}=await import('/src/lib/mockup-renderer.ts');
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
 const {api,fileDataUrl,newId,saveRecord}=await import('/src/lib/api.ts');
 const solid=(color)=>{const c=document.createElement('canvas');c.width=c.height=100;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,100,100);return c;};
 const photo=solid('#dddddd'),red=solid('#ff0000');
 const asset=await api('/api/assets',{name:'fallback.png',dataUrl:red.toDataURL()});const photoAsset=await api('/api/assets',{name:'scene.png',dataUrl:photo.toDataURL()});
 const product=createCatalogProduct(createProductType('backpack'),{id:'design',title:'Fallback',imageUrl:''},{id:'fallback-product'});
 product.artworkUrl=asset.url;product.exportWidth=600;product.exportHeight=300;product.catalog.selectedSurfaceId='front-pocket';product.catalog.layouts=product.catalog.layouts.filter(l=>l.surfaceId!=='front-pocket');
 let lifestyleProduct=product;
 const original=structuredClone(product),lifestyleView='front',lifestyleSelection=lifestyleSurface(product,'front'),catalogLifestyle=true;
 const artworkUrl=product.artworkUrl,manualPlacement=product.placement,manualExportWidth=600,manualExportHeight=300,recipeVersion=2,quad=${JSON.stringify(quad)},texture=0,shadow=0,opacity=100,displacement=0,quadError='',maskUrl='',maskImage=undefined;
 const baseImage={image:photo,width:100,height:100},background={url:photoAsset.url,name:'Scene.png',source:'upload'},state={mockups:[]},editingMockupId='',snapshot=null;
 const messages=[],studio={refresh:async()=>{},notify:(...args)=>messages.push(args)},fileTitle=s=>s,isApproved=m=>m.status==='approved';
 const setBusy=()=>{},setEditingMockupId=()=>{},setSnapshot=()=>{},setLifestyleSnapshot=()=>{},setLifestyleSurfaceId=()=>{},setRecipeWarning=()=>{};
 ${callback}
 const prepared=await prepareLifestyleArtwork(2400),lifestylePNG=(await finalCanvas(512)).toDataURL();
 const captured=createCatalogLifestyleRecipe(product,'front',{backgroundUrl:photoAsset.url,quad,texture,shadow,opacity,displacement},'front-pocket');
 const editorSelection=structuredClone(product);editorSelection.catalog.selectedSurfaceId='main-panel';
 lifestyleProduct=captured.product;const reopenedLifestylePNG=(await finalCanvas(512)).toDataURL();
 const nativePNG=(await renderProductMockup(product,{view:'front',surfaceId:'front-pocket',maxDimension:512,strict:true})).toDataURL();
 const blank=structuredClone(product);blank.artworkUrl='';const blankPNG=(await renderProductMockup(blank,{view:'front',surfaceId:'front-pocket',maxDimension:512,strict:true})).toDataURL();
 let peerRejected=false;try{await prepareCatalogLifestyleArtwork(product,'front','main-panel')}catch{peerRejected=true;}
 const blankSelected=structuredClone(product);blankSelected.catalog.layouts.push({surfaceId:'front-pocket',artworkUrl:'',placement:structuredClone(product.placement)});
 let blankRejected=false;try{await prepareCatalogLifestyleArtwork(blankSelected,'front','front-pocket')}catch{blankRejected=true;}
 const invalid=structuredClone(product);invalid.catalog.selectedSurfaceId='unknown';let invalidRejected=false;try{lifestyleSurface(invalid,'front','front-pocket')}catch{invalidRejected=true;}
 const wrapSource=document.createElement('canvas');wrapSource.width=200;wrapSource.height=100;const wx=wrapSource.getContext('2d');wx.fillStyle='#ff0000';wx.fillRect(0,0,100,100);wx.fillStyle='#0000ff';wx.fillRect(100,0,100,100);
 const wrap=createCatalogProduct(createProductType('mug'),{id:'wrap-design',title:'Wrap',imageUrl:''},{id:'wrap-product'});wrap.catalog.layouts=[];wrap.artworkUrl=wrapSource.toDataURL();wrap.backArtworkUrl=wrap.artworkUrl;wrap.exportWidth=600;wrap.exportHeight=300;wrap.placement={x:0,y:0,width:1,height:1,rotation:0};wrap.backPlacement=structuredClone(wrap.placement);
 const wrapFront=await prepareCatalogLifestyleArtwork(wrap,'front'),wrapBack=await prepareCatalogLifestyleArtwork(wrap,'back');
 const wrapPixels={front:[...wrapFront.image.getContext('2d').getImageData(150,150,1,1).data],back:[...wrapBack.image.getContext('2d').getImageData(150,150,1,1).data],width:wrapFront.width,height:wrapFront.height};
 await exportWebp(true);return {product,original,messages,lifestylePNG,reopenedLifestylePNG,editorSelection,captured,nativePNG,blankPNG,peerRejected,blankRejected,invalidRejected,wrapPixels,width:prepared.width,height:prepared.height};
 })()`;
 const script=path.join(tmp,'fixture.cjs'),result=path.join(tmp,'result.json');await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');const network=[];app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});w.webContents.session.webRequest.onCompleted(d=>{if(d.url.includes('/assets/')||d.url.includes('/api/')||d.statusCode>=400)network.push({url:d.url,statusCode:d.statusCode});});w.webContents.session.webRequest.onErrorOccurred(d=>network.push({url:d.url,error:d.error}));await w.loadURL(${JSON.stringify(`http://127.0.0.1:${vite.httpServer.address().port}/__round40-pinning`)});const result=await w.webContents.executeJavaScript(${JSON.stringify(browserCode)});await fs.writeFile(${JSON.stringify(result)},JSON.stringify({...result,network}));app.quit();}catch(e){console.error(JSON.stringify({message:String(e),network}));app.exit(1);}});`);
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;await promisify(execFile)(require('electron'),[script],{env,timeout:65000,maxBuffer:1024*1024});
 const r=JSON.parse(await fs.readFile(result,'utf8'));assert.deepEqual(r.product,r.original);assert.equal(r.width,1200);assert.equal(r.height,660);assert.ok(r.peerRejected);assert.ok(r.blankRejected);assert.ok(r.invalidRejected);assert.deepEqual(r.wrapPixels,{front:[255,0,0,255],back:[0,0,255,255],width:600,height:518});assert.ok(r.messages.length);assert.ok(r.messages.every(m=>!m[1]?.error),JSON.stringify(r.messages));
 const decode=u=>Buffer.from(u.split(',')[1],'base64');
 assert.deepEqual(await sharp(decode(r.reopenedLifestylePNG)).raw().toBuffer(),await sharp(decode(r.lifestylePNG)).raw().toBuffer(),'frozen original-owner recipe renders identical actual Lifestyle pixels after editor selection changes');
 assert.equal(r.editorSelection.catalog.selectedSurfaceId,'main-panel');assert.equal(r.captured.product.catalog.selectedSurfaceId,'front-pocket');
 if(process.env.POD_ROUND40_EVIDENCE_DIR) {const evidenceDir=path.resolve(process.env.POD_ROUND40_EVIDENCE_DIR);await fs.mkdir(evidenceDir,{recursive:true});for(const name of ['nativePNG','blankPNG','lifestylePNG']) await fs.writeFile(path.join(evidenceDir,name+'.png'),decode(r[name]));await fs.writeFile(path.join(evidenceDir,'browser-result.json'),JSON.stringify(r,null,2));}
 assert.notDeepEqual(await sharp(decode(r.nativePNG)).raw().toBuffer(),await sharp(decode(r.blankPNG)).raw().toBuffer());
 const lifestyle=await sharp(decode(r.lifestylePNG)).raw().toBuffer({resolveWithObject:true});assert.ok(lifestyle.data.some((v,i)=>i%lifestyle.info.channels===0&&v>240&&lifestyle.data[i+1]<20),'real Lifestyle PNG contains red artwork');
 const all=await app.store.list('mockups');assert.equal(all.length,1);const saved=all[0];assert.equal(saved.lifestyleRecipe.surfaceId,'front-pocket');assert.deepEqual(saved.lifestyleRecipe.product,r.original);const imageId=saved.imageUrl.split('/').at(-1),image=await app.store.assetById(imageId),imageBefore=await fs.readFile(image.path);
 const post=async(collection,value)=>{const response=await fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});assert.equal(response.status,200,await response.clone().text());return response.json();};
 await app.store.upsert('productTypes', r.product.catalog.typeSnapshot);
  const p=await post('products',{...r.product,mockupIds:[saved.id]});const approved=await post('mockups',{...saved,status:'approved'});assert.ok(isCurrentApprovedMockup(approved,p));assert.ok(mockupDrawsInk(approved,p));assert.deepEqual((await deriveMockupApprovals(p,[approved],app.store)).mockupIds,[saved.id]);
 const ready=await post('products',{...p,status:'ready'});assert.equal(ready.status,'ready');
 const switched=await post('products',{...ready,catalog:{...ready.catalog,selectedSurfaceId:'main-panel'}});assert.equal(switched.status,'ready','selection-only save retains Ready with pinned original-owner proof');
 assert.ok(isCurrentApprovedMockup(approved,switched),'selection-only changes cannot stale the pinned original-owner proof');
 assert.deepEqual((await deriveMockupApprovals(switched,[approved],app.store)).mockupIds,[saved.id]);
 const changedPlacement={...switched,placement:{...switched.placement,x:switched.placement.x+.05}};
 const staleResponse=await fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(changedPlacement)});assert.equal(staleResponse.status,400,'changing flat placement retires Ready proof');assert.deepEqual(await app.store.get('products',switched.id),switched);
 const reapproved=await post('mockups',{...approved,status:'approved'});assert.deepEqual(reapproved.lifestyleRecipe,approved.lifestyleRecipe);assert.deepEqual(await fs.readFile(image.path),imageBefore);
 await app.close();app=await startServer({dataDir:path.join(tmp,'data')});assert.deepEqual(await app.store.get('mockups',saved.id),reapproved);assert.deepEqual(await fs.readFile(image.path),imageBefore);assert.equal(countCurrentApprovedMockups(await app.store.get('products',p.id),[approved]),1);
});


test('original-owner pinned approval ignores editor selection while nonowner pins stay blank and content changes stale',()=>{
 const original=product();original.catalog.selectedSurfaceId='front-pocket';original.catalog.layouts=[];
 const owner=proof(original,'front-pocket'),nonowner=proof(original,'main-panel');const switched=structuredClone(original);switched.catalog.selectedSurfaceId='main-panel';
 assert.ok(isCurrentApprovedMockup(owner,original));assert.ok(isCurrentApprovedMockup(owner,switched));assert.ok(mockupDrawsInk(owner,switched));assert.equal(countCurrentApprovedMockups(switched,[owner]),1);
 assert.equal(mockupDrawsInk(nonowner,original),false);assert.equal(mockupDrawsInk(nonowner,switched),false,'a picker pin cannot adopt the flat URL merely because editor selection changes');
 assert.equal(countCurrentApprovedMockups(switched,[nonowner]),0);
 for(const change of [p=>p.artworkUrl='/assets/changed',p=>p.placement.x+=.1,p=>p.catalog.layouts.push({surfaceId:'front-pocket',artworkUrl:'',placement:structuredClone(p.placement)})]){const next=structuredClone(switched);change(next);assert.equal(isCurrentApprovedMockup(owner,next),false);}
 const invalid=structuredClone(switched);invalid.catalog.selectedSurfaceId='unknown';assert.equal(isCurrentApprovedMockup(owner,invalid),false);
 assert.equal(owner.lifestyleRecipe.product.catalog.selectedSurfaceId,'front-pocket');assert.deepEqual(owner.lifestyleRecipe.product,original);
});
