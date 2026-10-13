import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import React from 'react';
import sharp from 'sharp';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
import * as layout from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';
import {composeLayers} from '../src/editor/layer-composite.ts';

function load(file,name,bindings) {
 const source=readFileSync(new URL(`../src/pages/${file}.tsx`,import.meta.url),'utf8');
 const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let found;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found=node;ts.forEachChild(node,visit);}visit(ast);
 assert.ok(found,`actual ${name} exists`);
 const compiled=ts.transpileModule(found.getText(ast).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
 return Function(...Object.keys(bindings),`${compiled}\nreturn ${name};`)(...Object.values(bindings));
}
function nodes(tree,predicate,result=[]) {if(!tree||typeof tree!=='object')return result;if(Array.isArray(tree)){tree.forEach(n=>nodes(n,predicate,result));return result;}if(predicate(tree))result.push(tree);nodes(tree.props?.children,predicate,result);return result;}
function modalPreview(type) {
 const Preview=()=>null,empty=()=>null,selected=[];
 const Modal=load('Products','CreateProductModal',{React,useStudio:()=>({state:{productTypes:[type]},applyDesign:(...args)=>selected.push(args)}),ProductPreview:Preview,Modal:empty,Plus:empty,PRODUCT_LABELS:{[type.kind]:type.kind},createCatalogProduct});
 const tree=Modal({onClose:()=>selected.push('closed')});
 const previews=nodes(tree,n=>n.type===Preview);assert.equal(previews.length,1);
 nodes(tree,n=>n.props?.className==='pc-create-card')[0].props.onClick();
 assert.deepEqual(selected,['closed',[undefined,type.id]]);
 return previews[0].props;
}
const customization=load('Customize','customizationArtwork',layout);

test('actual creation card captures first enabled variant, year, selected panel and physical overrides without mutating ready type',()=>{
 for(const kind of ['calendar','pet-bowl','backpack','tshirt']) {
  const type=createProductType(kind,`card-${kind}`);if(kind==='calendar')type.calendarYear=2028;
  const first=type.combinations.find(c=>c.enabled);first.enabled=false;const enabled=type.combinations.find(c=>c.enabled);assert.ok(enabled);type.combinations=[enabled,...type.combinations.filter(c=>c!==enabled)];
  const size=type.sizes.find(s=>s.id===enabled.sizeId);size.surfaceOverrides={[type.surfaces[0].id]:{widthMm:140,heightMm:210}};
  type.sizes[0].surfaceOverrides={[type.surfaces[0].id]:{widthMm:120,heightMm:180}};
  const before=structuredClone(type),preview=modalPreview(type);
  const expected=createCatalogProduct(type,{id:'expected-design',title:'Preview',imageUrl:''},{id:'expected',colorIds:[enabled.colorId],sizeIds:[enabled.sizeId]});
  const authoritative=createCatalogProduct(type,{id:'authority-design',title:'Preview',imageUrl:''},{id:'authority'});
  assert.ok(preview.catalog,'actual creation card must supply a generated catalog');
  assert.equal(preview.catalog.selectedColorId,authoritative.catalog.selectedColorId);assert.equal(preview.catalog.selectedSizeId,authoritative.catalog.selectedSizeId);
  assert.deepEqual(preview.catalog.typeSnapshot,before);assert.equal(preview.catalog.variants.length,1);
  assert.equal(preview.catalog.selectedColorId,expected.catalog.selectedColorId);
  assert.equal(preview.catalog.selectedSizeId,expected.catalog.selectedSizeId);
  assert.equal(preview.surfaceId,expected.catalog.selectedSurfaceId);
  assert.deepEqual(preview.catalog.layouts.map(l=>l.layers),expected.catalog.layouts.map(l=>l.layers));
  assert.equal(preview.color,expected.color);assert.deepEqual(type,before);
 }
 const legacy=createProductType('pet-bowl','legacy-bowl');delete legacy.templateAssetRevision;const before=structuredClone(legacy);const preview=modalPreview(legacy);assert.equal(preview.catalog.typeSnapshot.templateAssetRevision,undefined);assert.deepEqual(legacy,before);
});

test('mixed creation modal keeps valid cards usable and isolates invalid historical Ready records after SQLite restart',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round33-historical-card-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#cc22dd'}}).png().toBuffer();const asset=await app.store.saveAsset({name:'historic-proof.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const valid=createProductType('calendar','valid-card');valid.calendarYear=2028;
 const bad=[];
 for(const mode of ['no-enabled','overflow-year','zero-price','duplicate-option']) {
  const type=createProductType('calendar',`historic-${mode}`);type.calendarYear=2028;
  if(mode==='no-enabled')type.combinations.forEach(pair=>pair.enabled=false);
  if(mode==='overflow-year')type.calendarYear=10000;
  if(mode==='zero-price')type.sizes.forEach(size=>size.price=0);
  if(mode==='duplicate-option')type.colors[1].name=type.colors[0].name;
  bad.push(type);
 }
 const history={id:'historic-approved',productId:'historic-product',status:'approved',imageUrl:asset.url,templateRecipe:{version:2,product:createCatalogProduct(valid,{id:'d',title:'D',imageUrl:asset.url},{id:'historic-product'})}};
 for(const type of [valid,...bad])await app.store.upsert('productTypes',type);await app.store.upsert('mockups',history);
 await app.close();app=await startServer({dataDir:dir});
 const before=await app.store.list('productTypes'),types=before.filter(type=>[valid.id,...bad.map(item=>item.id)].includes(type.id)),selected=[];
 const Preview=()=>null,empty=()=>null;
 const Modal=load('Products','CreateProductModal',{React,useStudio:()=>({state:{productTypes:types},applyDesign:(...args)=>selected.push(args)}),ProductPreview:Preview,Modal:empty,Plus:empty,AlertTriangle:empty,PRODUCT_LABELS:{calendar:'Calendar'},createCatalogProduct});
 const tree=Modal({onClose:()=>selected.push('closed')});const cards=nodes(tree,n=>n.props?.className==='pc-create-card');assert.equal(cards.length,5);
 const good=cards.find(card=>card.key===valid.id);assert.equal(good.props.disabled,undefined);good.props.onClick();assert.deepEqual(selected,['closed',[undefined,valid.id]]);
 const previews=nodes(tree,n=>n.type===Preview);assert.equal(previews.length,1,'invalid records never receive a fabricated preview');assert.equal(previews[0].props.catalog.typeSnapshot.calendarYear,2028);
 for(const type of bad){const card=cards.find(card=>card.key===type.id);assert.equal(card.props.disabled,true);assert.equal(card.props.onClick,undefined);assert.match(card.props.title,/cập nhật/);assert.equal(nodes(card,n=>n.type===Preview).length,0);}
 assert.deepEqual(await app.store.list('productTypes'),before);assert.deepEqual(await app.store.get('mockups',history.id),history);assert.deepEqual(await fs.readFile(asset.path),bytes);
 await app.close();app=await startServer({dataDir:dir});assert.deepEqual(await app.store.list('productTypes'),before);assert.deepEqual(await app.store.get('mockups',history.id),history);assert.deepEqual(await fs.readFile(asset.path),bytes);
});

test('actual customization selection paints flat fallback only for the authoritative panel, preserving explicit blank and invalid calendar rejection',async()=>{
 const type=createProductType('backpack','panels');const product=createCatalogProduct(type,{id:'design',title:'D',imageUrl:'top-artwork'},{id:'bag'});
 const panel=type.surfaces[1];product.catalog.selectedSurfaceId=panel.id;product.catalog.layouts=[];
 product.catalog.typeSnapshot.sizes[0].surfaceOverrides={[panel.id]:{widthMm:120,heightMm:180}};
 const before=structuredClone(product),resolved=customization(product);
 assert.equal(resolved.layers[0]?.src,'top-artwork');assert.equal(resolved.zoneHeightMm,180);assert.deepEqual(product,before);
 const draws=[];const oldCanvas=globalThis.OffscreenCanvas,oldImage=globalThis.Image;
 globalThis.OffscreenCanvas=class{getContext(){return {clearRect(){},save(){},restore(){},translate(){},rotate(){},beginPath(){},rect(){},clip(){},scale(){},drawImage(image){draws.push(image.src);}};}};
 globalThis.Image=class{naturalWidth=16;naturalHeight=16;set src(value){this._src=value;this.onload();}get src(){return this._src;}};
 try{await composeLayers(resolved.layers,{width:resolved.width,height:resolved.height,zoneHeightMm:resolved.zoneHeightMm,imageFit:resolved.imageFit,strict:true});}finally{globalThis.OffscreenCanvas=oldCanvas;globalThis.Image=oldImage;}
 assert.deepEqual(draws,['top-artwork']);
 const soleBackType=createProductType('tshirt','sole-back');soleBackType.surfaces=soleBackType.surfaces.filter(s=>s.views.includes('back'));
 const soleBack=createCatalogProduct(soleBackType,{id:'back-d',title:'Back',imageUrl:'initial'},{id:'sole-back-product'});soleBack.backArtworkUrl='back-top';soleBack.backPlacement={...soleBack.placement,x:.12};soleBack.catalog.layouts=[];
 let back=customization(soleBack);assert.equal(back.view,'back');assert.equal(back.layers[0]?.src,'back-top');assert.equal(back.layers[0]?.x,.12);
 soleBack.catalog.selectedSurfaceId=soleBackType.surfaces[0].id;back=customization(soleBack);assert.equal(back.layers[0]?.src,'back-top');
 soleBack.catalog.layouts=[{surfaceId:soleBackType.surfaces[0].id,artworkUrl:'',placement:soleBack.placement}];assert.deepEqual(customization(soleBack).layers,[]);
 product.catalog.layouts=[{surfaceId:panel.id,artworkUrl:'',placement:product.placement}];assert.deepEqual(customization(product).layers,[]);
 const twoViews=createCatalogProduct(createProductType('tshirt','two-views'),{id:'d2',title:'D',imageUrl:'front-top'},{id:'shirt'});twoViews.catalog.selectedSurfaceId='back';twoViews.catalog.layouts=[];
 assert.deepEqual(customization(twoViews).layers,[],'unselected front peer must stay blank when the back owns the top-level fallback');
 const calendar=createCatalogProduct(createProductType('calendar'),{id:'d',title:'D',imageUrl:''},{id:'calendar'});calendar.catalog.selectedSurfaceId='missing';assert.throws(()=>customization(calendar),/trang lịch hợp lệ/);
});

test('actual kind-change callback saves through API SQLite reopen, clears omitted old-kind metadata and preserves history bytes',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round33-kind-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const post=body=>fetch(`http://127.0.0.1:${app.port}/api/records/productTypes`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const png=await sharp({create:{width:8,height:8,channels:4,background:'#19c8e5'}}).png().toBuffer();const asset=await app.store.saveAsset({name:'approved.png',dataUrl:'data:image/png;base64,'+png.toString('base64')});
 for(const kind of ['calendar','pet-bowl']) {
  let source=createProductType(kind,`transition-${kind}`);if(kind==='calendar')source.calendarYear=2028;
  let response=await post(source);assert.equal(response.status,200,await response.clone().text());source=await response.json();
  const history={id:`history-${kind}`,productId:'historic-product',status:'approved',imageUrl:asset.url,templateRecipe:{version:2,product:createCatalogProduct(source,{id:'d',title:'D',imageUrl:asset.url},{id:'historic-product'})}};
  await app.store.upsert('mockups',history);
  let draft=source;
  const Info=load('ProductTypes','InfoTab',{React,createProductType,clone:structuredClone,PRODUCT_LABELS:{backpack:'Backpack'},SectionHeading:()=>null,ColorField:()=>null,KINDS:['backpack'],metadataText:v=>v??''});
  const tree=Info({draft,issues:[],notify:()=>{},update:fn=>{draft=fn(draft);}});
  nodes(tree,n=>n.type==='select'&&n.props.value===kind)[0].props.onChange({target:{value:'backpack'}});
  const wire=JSON.parse(JSON.stringify(draft));assert.equal(Object.hasOwn(wire,'calendarYear'),false);assert.equal(Object.hasOwn(wire,'templateAssetRevision'),false);
  response=await post(wire);assert.equal(response.status,200,await response.clone().text());const saved=await response.json();
  assert.equal(Object.hasOwn(saved,'calendarYear'),false);assert.equal(Object.hasOwn(saved,'templateAssetRevision'),false);
  await app.close();app=await startServer({dataDir:dir});assert.deepEqual(await app.store.get('productTypes',saved.id),saved);
  assert.deepEqual(await app.store.get('mockups',history.id),history);assert.deepEqual(await fs.readFile(asset.path),png);
 }
 const calendar=createProductType('calendar','partial-calendar');calendar.calendarYear=2028;let response=await post(calendar);let saved=await response.json();
 response=await post({id:saved.id,revision:saved.revision,title:'Partial same kind'});assert.equal(response.status,200);saved=await response.json();assert.equal(saved.calendarYear,2028);
 for(const invalid of [null,2028,'2028']) {response=await post({...saved,kind:'backpack',templateKind:'backpack',surfaces:createProductType('backpack').surfaces,calendarYear:invalid});assert.equal(response.status,400,`explicit calendarYear=${invalid} must reject`);assert.deepEqual(await app.store.get('productTypes',saved.id),saved);}
 const bowl=createProductType('pet-bowl','partial-bowl');response=await post(bowl);saved=await response.json();response=await post({id:saved.id,revision:saved.revision,title:'Same bowl'});assert.equal(response.status,200);saved=await response.json();assert.equal(saved.templateAssetRevision,'pet-bowl-r2');
 for(const invalid of [null,'pet-bowl-r2']) {response=await post({...saved,kind:'backpack',templateKind:'backpack',surfaces:createProductType('backpack').surfaces,templateAssetRevision:invalid});assert.equal(response.status,400);}
});
