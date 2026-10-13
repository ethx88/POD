import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {createCalendarLayers} from '../shared/calendar.mjs';
import {constrainSurfacePlacement, fitLayerToSurfaces} from '../shared/print-layout.mjs';
import {catalogSyncFingerprint, completeProductSync, startServer} from '../server/index.mjs';
function componentFunction(file, name, bindings = {}) {
 const text=readFileSync(new URL(file,import.meta.url),'utf8');
 const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found;
 function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found=node;ts.forEachChild(node,visit);}visit(ast);assert.ok(found,name);
 const code=ts.transpileModule('const result='+found.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return Function(...Object.keys(bindings),code+';return result;')(...Object.values(bindings));
}
const getLayout=componentFunction('../src/editor/ProductEditor.tsx','getSurfaceLayout',{createCalendarLayers,constrainSurfacePlacement,FULL_PLACEMENT:{x:0,y:0,width:1,height:1,rotation:0}});
const preview=componentFunction('../src/pages/ProductTypes.tsx','typePreviewCatalog',{createCalendarLayers,fitLayerToSurfaces,SAMPLE_PLACEMENT:{x:.12,y:.12,width:.76,height:.76,rotation:0}});
test('layoutless same-view panels use front authority while explicit blank and back survive',()=>{
 const product=createCatalogProduct(createProductType('backpack'),{id:'art',title:'Art',imageUrl:'/front.png'},{id:'bag'});
 product.backArtworkUrl='/back.png';product.backPlacement={...product.placement,x:.2};product.catalog.layouts=[];
 const before=structuredClone(product);
 for(const surface of product.catalog.typeSnapshot.surfaces){const result=getLayout(product.catalog,surface.id,product);const back=surface.views.includes('back')&&!surface.views.includes('front');assert.equal(result.artworkUrl,back?'/back.png':'/front.png');assert.deepEqual(result.placement,back?product.backPlacement:product.placement);assert.equal(result.designId,back?undefined:'art');}
 assert.deepEqual(product,before);
 const blank={surfaceId:product.catalog.typeSnapshot.surfaces[1].id,artworkUrl:'',placement:product.placement,layers:[]};product.catalog.layouts=[blank];assert.equal(getLayout(product.catalog,blank.surfaceId,product),blank);
});
test('disposable calendar previews generate genuine selected-year dates without changing physical draft',()=>{
 const type=createProductType('calendar');type.calendarYear=2028;type.status='draft';type.surfaces[2].quad=[{x:.2,y:.2},{x:.7,y:.25},{x:.75,y:.8},{x:.25,y:.75}];const before=structuredClone(type);
 for(const color of type.colors){const catalog=preview(type,type.surfaces[2],color.hex,'/photo.png');assert.equal(catalog.typeSnapshot,type);assert.equal(catalog.selectedSurfaceId,type.surfaces[2].id);assert.equal(catalog.variants[0].colorHex,color.hex);
 for(const surface of type.surfaces){const layout=catalog.layouts.find(l=>l.surfaceId===surface.id);assert.deepEqual(layout.layers,createCalendarLayers(surface,2028,surface.id===type.surfaces[2].id?'/photo.png':'').map(layer=>fitLayerToSurfaces(layer,[{...surface,...type.sizes[0].surfaceOverrides?.[surface.id]}])));}
 const feb=catalog.layouts[2].layers;assert.equal(feb.find(l=>l.id==='calendar-month-title').text,'THÁNG 2 · 2028');assert.ok(feb.some(l=>l.id==='calendar-date-29'));assert.equal(feb.filter(l=>l.id.startsWith('calendar-weekday')).length,7);}
 assert.deepEqual(type,before);
});
test('surface-only API save preserves SQLite synced mappings and pinned recipe; content still invalidates',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'round32-surface-'));const app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#abcdef'}}).png().toBuffer();const asset=await app.store.saveAsset({name:'art.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product=createCatalogProduct(createProductType('backpack'),{id:'art',title:'Art',imageUrl:asset.url},{id:'bag'});product.mockupIds=['proof'];
 await app.store.upsert('products',product);const proof={id:'proof',productId:'bag',title:'Proof',status:'approved',imageUrl:asset.url,templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',surfaceId:product.catalog.selectedSurfaceId,product:structuredClone(product)}};await app.store.upsert('mockups',proof);
 await app.store.upsert('stores',{id:'shop',kind:'shopify',name:'Shop',domain:'shop.myshopify.com'});await app.store.upsert('remoteMaps',{id:'shop:bag',storeId:'shop',productId:'bag',remoteId:'gid://shopify/Product/123',status:'synced'});const synced=await completeProductSync(app.store,product,'shop');const mapping=await app.store.get('remoteMaps','shop:bag');const originalProof=await app.store.get('mockups','proof');
 const post=p=>fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)});
 const response=await post({...synced,catalog:{...synced.catalog,selectedSurfaceId:synced.catalog.typeSnapshot.surfaces[1].id}});assert.equal(response.status,200,await response.clone().text());const saved=await response.json();assert.equal(saved.status,'synced');assert.equal(saved.revision,synced.revision+1);assert.equal(catalogSyncFingerprint(saved,'shop'),mapping.localProductFingerprint);assert.deepEqual(await app.store.get('remoteMaps','shop:bag'),mapping);assert.deepEqual(await app.store.get('mockups','proof'),originalProof);
 const state=await fetch(`http://127.0.0.1:${app.port}/api/state`).then(r=>r.json());assert.equal(state.products.find(p=>p.id==='bag').status,'synced');assert.equal(state.listingSummaries.find(p=>p.productId==='bag').status,'synced');
 for(const change of [p=>p.catalog.layouts[0].artworkUrl='/changed.png',p=>p.catalog.typeSnapshot.calendarYear=2032,p=>p.catalog.typeRevision++,p=>p.catalog.typeSnapshot.surfaces[0].widthMm++,p=>p.storeOverrides={shop:{title:'Changed',currency:'USD'}}]){const changed=structuredClone(saved);change(changed);assert.notEqual(catalogSyncFingerprint(changed,'shop'),mapping.localProductFingerprint);}
 const changed=structuredClone(saved);changed.catalog.layouts[0].placement.x+=.001;const edited=await post(changed);assert.equal(edited.status,200,await edited.clone().text());assert.equal((await edited.json()).status,'draft');const staleState=await fetch(`http://127.0.0.1:${app.port}/api/state`).then(r=>r.json());assert.equal(staleState.listingSummaries.find(p=>p.productId==='bag').status,'outdated');
});
