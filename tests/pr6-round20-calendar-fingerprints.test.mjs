import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createProductType,createCatalogProduct,validateProductType,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {isCurrentApprovedMockup,catalogVisualState,catalogLifestyleVisualState,LIFESTYLE_PROJECTION,hasValidCalendarMockupPage} from '../shared/mockup-readiness.mjs';
import {layersForColor} from '../shared/print-layout.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
import {startServer} from '../server/index.mjs';

for(const [kind,templateKind] of [['tshirt','calendar'],['calendar','tshirt']]) test(`actual API rejects calendar renderer mismatch ${kind}/${templateKind}`,async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'calendar-mismatch-'));
 const app=await startServer({port:0,dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const type=createProductType(kind,`mismatch-${kind}`);type.templateKind=templateKind;
 const response=await fetch(`http://127.0.0.1:${app.port}/api/records/productTypes`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(type)});
 assert.equal(response.status,400,await response.clone().text());
 assert.equal(await app.store.get('productTypes',type.id),null);
 assert.throws(()=>validateProductType(type),/calendar.*template|template.*calendar/i);
});

test('resolved automatic calendar ink keeps identical pixels, native and Lifestyle approvals after same-color manual selection',async()=>{
 const type=createProductType('calendar','auto-calendar');type.calendarYear=2032;
 const product=createCatalogProduct(type,{id:'calendar-design',title:'Calendar',imageUrl:''},{id:'auto-calendar-product'});
 product.exportWidth=320;product.exportHeight=320;product.catalog.selectedSurfaceId='month-02';
 const page='month-02', layout=product.catalog.layouts.find(item=>item.surfaceId===page);
 const resolved=layersForColor(layout,product.catalog.selectedColorId,product.color);
 const original=structuredClone(product),manual=structuredClone(product);
 const manualLayout=manual.catalog.layouts.find(item=>item.surfaceId===page);
 manualLayout.layers=manualLayout.layers.map((layer,index)=>layer.type==='text'?{...layer,color:resolved[index].color,autoContrast:false}:layer);
 const recipe={version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',surfaceId:page,product:structuredClone(product)};
 const native={id:'calendar-proof',productId:product.id,imageUrl:'/saved.webp',status:'approved',templateRecipe:recipe};
 const lifestyleRecipe={version:1,compositor:MOCKUP_COMPOSITOR,projection:LIFESTYLE_PROJECTION,view:'front',surfaceId:page,product:structuredClone(product),backgroundUrl:'/photo.png',quad:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],texture:0,shadow:0,opacity:100,displacement:0};
 const lifestyle={...native,id:'lifestyle-proof',templateRecipe:undefined,lifestyleRecipe};
 assert.ok(hasValidCalendarMockupPage(recipe,manual));
 const store={assetById:async()=>{throw new Error('blank calendar has no image asset');}};
 const raw=async value=>sharp(value).ensureAlpha().raw().toBuffer();
 assert.deepEqual(await raw(await renderPrintArtworkView(store,{product,slots:[]},{},'front',page)),await raw(await renderPrintArtworkView(store,{product:manual,slots:[]},{},'front',page)));
 assert.deepEqual(catalogVisualState(product,'native-alpha-v4','front',MOCKUP_COMPOSITOR,MOCKUP_PROJECTION,page),catalogVisualState(manual,'native-alpha-v4','front',MOCKUP_COMPOSITOR,MOCKUP_PROJECTION,page));
 assert.ok(isCurrentApprovedMockup(native,manual));
 assert.deepEqual(catalogLifestyleVisualState(product,lifestyleRecipe),catalogLifestyleVisualState(manual,lifestyleRecipe));
 assert.ok(isCurrentApprovedMockup(lifestyle,manual));
 manualLayout.layers.find(layer=>layer.type==='text').color='#ff0000';
 assert.equal(isCurrentApprovedMockup(native,manual),false);
 assert.equal(isCurrentApprovedMockup(lifestyle,manual),false);
 assert.deepEqual(product,original);
 assert.deepEqual(recipe.product,original);
});
