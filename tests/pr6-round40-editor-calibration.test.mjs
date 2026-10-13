import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import React from 'react';
import {renderToString} from 'react-dom/server';
import {createServer} from 'vite';
import {createCatalogProduct,createProductType,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {defaultPrintZone,resolvePrintSurface} from '../shared/print-layout.mjs';
import {PRODUCT_SURFACES} from '../src/lib/product-surfaces.mjs';
import {catalogVisualState,isCurrentApprovedMockup} from '../shared/mockup-readiness.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {startServer} from '../server/index.mjs';
import {renderArtwork} from '../server/storefront.mjs';
const sourcePath=new URL('../src/pages/ProductTypes.tsx',import.meta.url);
async function reset(type,surface=type.surfaces[0],source) {
 source ??= await fs.readFile(sourcePath,'utf8');
 const ast=ts.createSourceFile('ProductTypes.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let node;
 function visit(n){if(ts.isFunctionDeclaration(n)&&n.name?.text==='resetCalibration')node=n;ts.forEachChild(n,visit);}visit(ast);assert.ok(node);
 let change;const code=ts.transpileModule(node.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 Function('surface','draft','view','createProductType','PRODUCT_SURFACES','defaultPrintZone','patch',code+';resetCalibration();')(surface,type,surface.views[0],createProductType,PRODUCT_SURFACES,defaultPrintZone,p=>{change=p;});
 return {...type,surfaces:type.surfaces.map(s=>s.id===surface.id?{...s,...change}:s)};
}
function create(kind='tshirt') {return createCatalogProduct(createProductType(kind),{id:'design',title:'Design',imageUrl:''},{id:'product'});}

test('actual whole React ProductEditor shows repair notice for stale selection without save or raw changes',async t=>{
 const vite=await createServer({configFile:false,logLevel:'silent',server:{watch:null},ssr:{noExternal:[]}});t.after(()=>vite.close());await vite.listen();
 // Initialize the SSR CSS plugin lifecycle before loading the whole component.
 await vite.environments.ssr.pluginContainer.buildStart({});
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round40-editor-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const {ProductEditor}=await vite.ssrLoadModule('/src/editor/ProductEditor.tsx');
 for(const kind of ['tshirt','backpack','calendar']) {
  const product=create(kind);product.catalog.selectedSurfaceId='deleted-surface';const before=structuredClone(product);let writes=0;await app.store.upsert('products',product);const stateResponse=await fetch(`http://127.0.0.1:${app.port}/api/state`);assert.equal(stateResponse.status,200);assert.deepEqual((await stateResponse.json()).products.find(p=>p.id===product.id),before);
  const html=renderToString(React.createElement(ProductEditor,{product,designs:[],onBack(){},onSave(){writes++;},onExport(){writes++;},onNotify(){},onDuplicate(){writes++;},onDelete(){writes++;}}));
  assert.match(html,/role="alert"/);assert.match(html,/Vùng in đã chọn không còn tồn tại/);assert.doesNotMatch(html,/pod-editor-stage|pod-title-input/);assert.equal(writes,0);assert.deepEqual(product,before);assert.deepEqual(await app.store.get('products',product.id),before);await app.close();app=await startServer({dataDir:dir});assert.deepEqual(await app.store.get('products',product.id),before);
 }
 const p=create('backpack');p.catalog.selectedSurfaceId='front-pocket';assert.equal(resolvePrintSurface(p.catalog,'front',p.catalog.selectedSurfaceId).id,'front-pocket');
});

test('reset keeps stock omitted quad and authored factory quad representations',async()=>{
 for(const kind of ['tshirt','mug','poster','calendar','backpack']) {
  const factory=createProductType(kind);const before=structuredClone(factory);
  for(const panel of factory.surfaces) {
   const changed=structuredClone(factory);const s=changed.surfaces.find(s=>s.id===panel.id);s.zone=[.1,.1,.8,.8];s.quad=undefined;
   const restored=await reset(changed,s);assert.deepEqual(JSON.parse(JSON.stringify(restored.surfaces)),before.surfaces,kind+'/'+panel.id);assert.deepEqual(factory,before);
  }
 }
 const type=createProductType('tshirt'),custom={...type.surfaces[0],id:'custom-panel',quad:undefined,zone:[.1,.1,.8,.8]};type.surfaces=[custom];
 const restored=await reset(type,custom);assert.deepEqual(restored.surfaces[0].quad,PRODUCT_SURFACES.tshirt.front.quad);assert.equal(restored.surfaces[0].zone,undefined);
});

test('unchanged stock reset retains native pixels and Ready approval after actual type/product API refresh and restart',async t=>{
 for(const kind of ['tshirt','poster','calendar']) await t.test(kind,async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round40-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:20,height:20,channels:4,background:'#cf2636'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'ink.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const type=createProductType(kind),p=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:asset.url},{id:'product'});p.status='ready';p.mockupIds=['proof'];
 const png=await renderArtwork(app.store,{product:p,slots:[]},{}),proofAsset=await app.store.saveAsset({name:'proof.png',dataUrl:'data:image/png;base64,'+png.toString('base64')});
 const proof={id:'proof',title:'Proof',createdAt:'2026-01-01T00:00:00Z',status:'approved',productId:p.id,imageUrl:proofAsset.url,templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',surfaceId:p.catalog.selectedSurfaceId ?? p.catalog.typeSnapshot.surfaces[0].id,product:structuredClone(p)}};
 await app.store.upsert('productTypes',type);await app.store.upsert('products',p);await app.store.upsert('mockups',proof);
 const resetType=await reset(type);assert.equal(resetType.surfaces[0].quad,undefined);assert.deepEqual(JSON.parse(JSON.stringify(resetType.surfaces)),type.surfaces);
 const post=async(collection,value)=>{const r=await fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});assert.equal(r.status,200,await r.clone().text());return r.json();};
 const savedType=await post('productTypes',resetType),updated={...p,catalog:{...p.catalog,typeRevision:savedType.revision,typeSnapshot:savedType}};
 assert.deepEqual(catalogVisualState(updated,'native-alpha-v4','front',MOCKUP_COMPOSITOR,MOCKUP_PROJECTION),catalogVisualState(p,'native-alpha-v4','front',MOCKUP_COMPOSITOR,MOCKUP_PROJECTION));assert.ok(isCurrentApprovedMockup(proof,updated));
 const saved=await post('products',updated);assert.equal(saved.status,'ready');assert.deepEqual((await deriveMockupApprovals(saved,[proof],app.store)).mockupIds,[proof.id]);assert.deepEqual(await renderArtwork(app.store,{product:saved,slots:[]},{}),png);
 await app.close();app=await startServer({dataDir:dir});assert.deepEqual(await app.store.get('products',p.id),saved);assert.deepEqual(await app.store.get('mockups',proof.id),proof);assert.deepEqual(await fs.readFile(proofAsset.path),png);
});
});
