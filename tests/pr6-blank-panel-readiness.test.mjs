import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'vite';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {catalogVisualState, isCurrentApprovedMockup, mockupDrawsInk, countCurrentApprovedMockups, LIFESTYLE_PROJECTION} from '../shared/mockup-readiness.mjs';

const create = kind => createCatalogProduct(createProductType(kind,kind+'-type',kind),{id:'design',title:'Design',imageUrl:'/artwork'},{id:kind+'-product'});
const native = (product,surfaceId,view='front') => ({id:'approved',productId:product.id,imageUrl:'/approved-image',status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view,surfaceId,product:structuredClone(product)}});
const lifestyle = (product,surfaceId) => ({id:'lifestyle',productId:product.id,imageUrl:'/approved-image',status:'approved',lifestyleRecipe:{version:1,compositor:MOCKUP_COMPOSITOR,projection:LIFESTYLE_PROJECTION,view:'front',surfaceId,backgroundUrl:'/photo',quad:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],texture:0,shadow:0,opacity:100,displacement:0,product:structuredClone(product)}});
const state = product => catalogVisualState(product,'native-alpha-v4','front',MOCKUP_COMPOSITOR,MOCKUP_PROJECTION,'main-panel');
function panelFixture() {
  const expanded=create('backpack');const original=structuredClone(expanded);
  original.catalog.typeSnapshot.surfaces=original.catalog.typeSnapshot.surfaces.slice(0,1);
  original.catalog.layouts=original.catalog.layouts.slice(0,1);
  expanded.catalog.layouts[1].artworkUrl='';
  return {original,expanded};
}

test('new blank native peers keep the approved scalar signature and immutable media',()=>{
  const {original,expanded}=panelFixture();const mockup=native(original,'main-panel');const bytes=JSON.stringify(mockup);
  assert.deepEqual(state(expanded),state(original));assert.equal(state(expanded).surface.id,'main-panel');
  assert.ok(isCurrentApprovedMockup(mockup,expanded));assert.equal(countCurrentApprovedMockups(expanded,[mockup]),1);
  for(const layers of [[],[{id:'hidden',type:'image',visible:false,src:'/hidden',x:.2,y:.2,width:.4,height:.2,rotation:0}],[{id:'empty-image',type:'image',src:'',x:.2,y:.2,width:.4,height:.2,rotation:0}],[{id:'blank',type:'text',text:'  ',x:.2,y:.2,width:.4,height:.2,rotation:0,sizePt:18,font:'Be Vietnam Pro',weight:400,color:'#123456'}]] ) {
    const changed=structuredClone(expanded);changed.catalog.layouts[1].layers=layers;
    changed.catalog.typeSnapshot.surfaces[1].widthMm+=50;changed.catalog.typeSnapshot.surfaces[1].quad[0].x+=.05;
    assert.deepEqual(state(changed),state(original));assert.ok(isCurrentApprovedMockup(mockup,changed));
  }
  assert.equal(JSON.stringify(mockup),bytes);
});

test('native peers with ink retain render order and invalidate ink or physical geometry changes',()=>{
  const {expanded}=panelFixture();expanded.catalog.layouts[1].artworkUrl='/pocket';
  const mockup=native(expanded,'main-panel');assert.ok(mockupDrawsInk(mockup,expanded));
  assert.deepEqual(state(expanded).surface.map(s=>s.id),['main-panel','front-pocket']);
  for(const mutate of [p=>{p.catalog.layouts[1].artworkUrl='/new-pocket';},p=>{p.catalog.typeSnapshot.surfaces[1].widthMm+=5;},p=>{p.catalog.typeSnapshot.surfaces[1].quad[0].x+=.05;},p=>{p.catalog.typeSnapshot.surfaces.reverse();}]) {
    const changed=structuredClone(expanded);mutate(changed);assert.equal(isCurrentApprovedMockup(mockup,changed),false);
  }
  const blank=structuredClone(expanded);blank.catalog.layouts[1].artworkUrl='';assert.equal(isCurrentApprovedMockup(mockup,blank),false);
});

test('selected layoutless fallback and opposed secondary-only wraps remain inked and fingerprinted',()=>{
  const {original,expanded}=panelFixture();original.catalog.layouts=[];expanded.catalog.layouts=expanded.catalog.layouts.slice(1);
  const approved=native(original,'main-panel');assert.ok(mockupDrawsInk(approved,expanded));assert.ok(isCurrentApprovedMockup(approved,expanded));
  const changed=structuredClone(expanded);changed.artworkUrl='/different-flat';assert.equal(isCurrentApprovedMockup(approved,changed),false);
  const other=structuredClone(expanded);other.artworkUrl='';other.catalog.typeSnapshot.surfaces.reverse();
  assert.equal(mockupDrawsInk(native(other,'front-pocket'),other),false,'an unselected layoutless peer cannot borrow flat artwork');
  const wrap=create('mug');wrap.catalog.layouts[0].artworkUrl='';wrap.catalog.layouts[0].mode='opposed';wrap.catalog.layouts[0].secondaryArtworkUrl='/secondary';
  assert.ok(mockupDrawsInk(native(wrap),wrap));assert.equal(catalogVisualState(wrap,'native-alpha-v4','front',MOCKUP_COMPOSITOR,MOCKUP_PROJECTION).layouts[0].secondaryArtworkUrl,'/secondary');
});

test('ink uses the frozen recipe color and native peers but only the pinned Lifestyle panel',()=>{
  const product=create('backpack');const color=product.catalog.selectedColorId;
  product.catalog.layouts[0].artworkUrl='';product.catalog.layouts[1].artworkUrl='/pocket';
  const approved=native(product,'main-panel');assert.ok(mockupDrawsInk(approved,product));
  assert.equal(mockupDrawsInk(lifestyle(product,'main-panel'),product),false);assert.ok(mockupDrawsInk(lifestyle(product,'front-pocket'),product));
  const frozenBlank=structuredClone(product);frozenBlank.catalog.layouts[1].colorArtworks={[color]:''};
  const blank=native(frozenBlank,'main-panel');const current=structuredClone(product);current.catalog.selectedColorId='other-color';
  assert.equal(mockupDrawsInk(blank,current),false);assert.ok(mockupDrawsInk(approved,current));
  const missing=structuredClone(product);missing.catalog.typeSnapshot.surfaces=missing.catalog.typeSnapshot.surfaces.slice(0,1);
  assert.equal(mockupDrawsInk(lifestyle(product,'front-pocket'),missing),false);
  const invalid=native(product,'deleted-panel');assert.equal(mockupDrawsInk(invalid,product),false);assert.equal(isCurrentApprovedMockup(invalid,product),false);
});

test('calendar ink is confined to the explicit current front page and unsupported Back never borrows artwork',()=>{
  const product=create('calendar');const page=product.catalog.layouts.find(l=>l.surfaceId==='month-02');page.layers=[];page.artworkUrl='';
  assert.equal(mockupDrawsInk(native(product,'month-02'),product),false);assert.ok(mockupDrawsInk(native(product,'cover'),product));
  for(const id of [undefined,'','deleted-page'])assert.equal(mockupDrawsInk(native(product,id),product),false);
  assert.equal(mockupDrawsInk(native(product,'month-02','back'),product),false);
  const deleted=structuredClone(product);deleted.catalog.typeSnapshot.surfaces=deleted.catalog.typeSnapshot.surfaces.filter(s=>s.id!=='cover');
  assert.equal(mockupDrawsInk(native(product,'cover'),deleted),false);
  const frontOnly=create('backpack');frontOnly.backArtworkUrl='/retained-back';assert.equal(mockupDrawsInk(native(frontOnly,undefined,'back'),frontOnly),false);
});

test('calendar canonical follows rendered automatic ink and retires selected text or manual ink changes',()=>{
  const product=create('calendar');const mockup=native(product,'month-02');
  const changed=structuredClone(product);const text=changed.catalog.layouts.find(l=>l.surfaceId==='month-02').layers.find(l=>l.id==='calendar-date-1');
  text.color='#ff0000';assert.ok(isCurrentApprovedMockup(mockup,changed),'automatic ink ignores the dormant manual color');
  text.autoContrast=false;assert.equal(isCurrentApprovedMockup(mockup,changed),false,'manual opt-out changes rendered ink');
  const content=structuredClone(product);content.catalog.layouts.find(l=>l.surfaceId==='month-02').layers.find(l=>l.id==='calendar-date-1').text='Changed';
  assert.equal(isCurrentApprovedMockup(mockup,content),false);
  const alternate=structuredClone(product);alternate.catalog.selectedSizeId='editor-only-size';alternate.catalog.selectedColorId='editor-only-color';
  assert.ok(mockupDrawsInk(mockup,alternate),'ink follows the frozen recipe variant, including its size');
});

test('real native Canvas renderer produces identical PNG pixels after blank panel insertion', {timeout:60000},async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'pod-native-panels-'));
  let vite;
  t.after(async()=>{try{await vite?.close();}finally{await fs.rm(tmp,{recursive:true,force:true});}});
  // The renderer imports only repository modules. Avoid app dependency discovery,
  // shared optimizer caches and filesystem watchers in concurrent test processes.
  vite=await createServer({configFile:false,logLevel:'silent',cacheDir:path.join(tmp,'vite-cache'),
    optimizeDeps:{noDiscovery:true,include:[]},server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,watch:null,preTransformRequests:false}});
  vite.middlewares.use((req,res,next)=>{if(req.url==='/__panel_fixture'){res.setHeader('content-type','text/html');res.end('<!doctype html><title>Native panel fixture</title>');}else next();});
  await vite.listen();
  const browser=`(async()=>{
    const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
    const {createCatalogProduct,createProductType}=await import('/shared/catalog.mjs');
    const c=document.createElement('canvas');c.width=c.height=16;const ctx=c.getContext('2d');ctx.fillStyle='#ff0000';ctx.fillRect(0,0,16,16);
    const original=createCatalogProduct(createProductType('backpack','native-panel-fixture','Fixture'),{id:'design',title:'Fixture',imageUrl:c.toDataURL()},{id:'fixture'});
    const expanded=structuredClone(original);original.catalog.typeSnapshot.surfaces=original.catalog.typeSnapshot.surfaces.slice(0,1);original.catalog.layouts=original.catalog.layouts.slice(0,1);expanded.catalog.layouts[1].artworkUrl='';
    const draw=async(p)=>(await renderProductMockup(p,{view:'front',surfaceId:'main-panel',maxDimension:320,strict:true})).toDataURL();
    const before=await draw(original),blank=await draw(expanded);expanded.catalog.typeSnapshot.surfaces[1].quad[0].x+=.07;expanded.catalog.typeSnapshot.surfaces[1].widthMm+=20;
    const blankGeometry=await draw(expanded);expanded.catalog.layouts[1].artworkUrl=c.toDataURL();const ink=await draw(expanded);
    expanded.catalog.typeSnapshot.surfaces[0].quad[0].x+=.07;const inkGeometry=await draw(expanded);
    return {before,blank,blankGeometry,ink,inkGeometry};
  })()`;
  const script=path.join(tmp,'fixture.cjs'),result=path.join(tmp,'result.json');
  // Resolve Electron from the repository while keeping the disposable runner outside it.
  await fs.writeFile(script,`const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_PANEL_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_PANEL_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
  const require=createRequire(import.meta.url);const env={...process.env,NODE_PATH:path.resolve('node_modules'),POD_PANEL_URL:`http://127.0.0.1:${vite.httpServer.address().port}/__panel_fixture`,POD_PANEL_RESULT:result};delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(require('electron'),[script],{env,timeout:45000,killSignal:'SIGKILL',maxBuffer:1024*1024});
  const images=JSON.parse(await fs.readFile(result,'utf8'));
  assert.equal(images.before,images.blank);assert.equal(images.before,images.blankGeometry);assert.notEqual(images.before,images.ink);assert.notEqual(images.ink,images.inkGeometry);
});
