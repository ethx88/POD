import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createCatalogProduct,createProductType,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {catalogSyncFingerprint,completeProductSync,startServer} from '../server/index.mjs';
import {renderArtwork} from '../server/storefront.mjs';
const raw = png => sharp(png).ensureAlpha().raw().toBuffer();
function bag(artworkUrl) {
 const product=createCatalogProduct(createProductType('backpack','bag-type'),{id:'design',title:'Design',imageUrl:''},{id:'bag'});
 product.artworkUrl=artworkUrl;product.catalog.selectedSurfaceId='front-pocket';product.catalog.layouts=product.catalog.layouts.filter(layout=>layout.surfaceId!=='front-pocket');return product;
}
test('a missing nonfirst front or back panel retains fallback inputs without hashing preview selection',()=>{
 const product=bag('/assets/red');
 for(const change of [{artworkUrl:'/assets/blue'},{designId:'new-design'},{placement:{...product.placement,x:product.placement.x+.01}}])assert.notEqual(catalogSyncFingerprint({...product,...change}),catalogSyncFingerprint(product));
 assert.equal(catalogSyncFingerprint(product),catalogSyncFingerprint({...product,catalog:{...product.catalog,selectedSurfaceId:'main-panel'}}));
 const type=createProductType('tshirt','back-type');type.surfaces.push({...structuredClone(type.surfaces.find(surface=>surface.id==='back')),id:'extra-back',name:'Extra back'});
 const back=createCatalogProduct(type,{id:'back-design',title:'Back',imageUrl:''},{id:'back'});back.catalog.layouts=back.catalog.layouts.filter(layout=>layout.surfaceId!=='extra-back');back.backArtworkUrl='/assets/back-red';
 assert.notEqual(catalogSyncFingerprint(back),catalogSyncFingerprint({...back,backArtworkUrl:'/assets/back-blue'}));assert.notEqual(catalogSyncFingerprint(back),catalogSyncFingerprint({...back,backPlacement:{...back.backPlacement,x:.3}}));
});
test('actual native PNG fallback change demotes Synced and invalidates mapping after API save and SQLite restart',async t=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-fallback-sync-'));let app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const asset=async color=>app.store.saveAsset({name:'artwork.png',dataUrl:`data:image/png;base64,${(await sharp({create:{width:12,height:12,channels:4,background:color}}).png().toBuffer()).toString('base64')}`});
 const red=await asset('#d52e42'),blue=await asset('#2467cf'),product=bag(red.url),before=structuredClone(product);
 const redPng=await renderArtwork(app.store,{product,slots:[]},{}),changed={...product,artworkUrl:blue.url},bluePng=await renderArtwork(app.store,{product:changed,slots:[]},{});assert.notDeepEqual(await raw(redPng),await raw(bluePng));assert.deepEqual(product,before);
 const proof=async(p,png,id)=>{const image=await app.store.saveAsset({name:`${id}.png`,dataUrl:`data:image/png;base64,${png.toString('base64')}`});const record={id,title:id,productId:p.id,status:'approved',createdAt:'2026-10-08T00:00:00Z',imageUrl:image.url,templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',surfaceId:'front-pocket',product:structuredClone(p)}};await app.store.upsert('mockups',record);return record;};
 const oldProof=await proof(product,redPng,'red-proof');await app.store.upsert('products',{...product,status:'ready'});await app.store.upsert('stores',{id:'shop',name:'Shop',domain:'fixture.myshopify.com'});await app.store.upsert('remoteMaps',{id:'shop:bag',storeId:'shop',productId:'bag',remoteId:'gid://shopify/Product/1',status:'synced'});
 const synced=await completeProductSync(app.store,await app.store.get('products','bag'),'shop'),mapping=await app.store.get('remoteMaps','shop:bag');const next={...synced,artworkUrl:blue.url};await proof(next,bluePng,'blue-proof');
 const response=await fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(next)});assert.equal(response.status,200,await response.clone().text());const saved=await response.json();assert.equal(saved.status,'draft');assert.notEqual(catalogSyncFingerprint(saved,'shop'),mapping.localProductFingerprint);assert.deepEqual(await app.store.get('remoteMaps','shop:bag'),mapping);
 await app.store.setSecret('settings','storefront',JSON.stringify({url:'https://personal.example',secret:'round35-private-admin-token-at-least-32-characters'}));
 const nativeFetch=globalThis.fetch;let external=0;globalThis.fetch=async(input,options)=>{if(String(input).startsWith('https://')){external++;throw Error('Unexpected remote dispatch');}return nativeFetch(input,options);};
 try{const attach=await fetch(`http://127.0.0.1:${app.port}/api/stores/shop/customize`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:'bag'})});assert.equal(attach.status,409);assert.equal(external,0);}finally{globalThis.fetch=nativeFetch;}
 const state=await fetch(`http://127.0.0.1:${app.port}/api/state`).then(response=>response.json());assert.equal(state.listingSummaries.find(item=>item.productId==='bag').status,'outdated');assert.deepEqual(await app.store.get('mockups','red-proof'),oldProof);const bytes=await fs.readFile(red.path);
 await app.close();app=await startServer({dataDir});assert.equal((await app.store.get('products','bag')).status,'draft');assert.deepEqual(await app.store.get('mockups','red-proof'),oldProof);assert.deepEqual(await fs.readFile((await app.store.assetById(red.id)).path),bytes);
 if(process.env.POD_QA_ARTIFACT_DIR){await fs.mkdir(process.env.POD_QA_ARTIFACT_DIR,{recursive:true});await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'fallback-red.png'),redPng);await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'fallback-blue.png'),bluePng);}
});

test('authored blank suppresses fallback, while an unselected layoutless peer stays visually blank under conservative hashing',async t=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-blank-fallback-')),app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const asset=async color=>app.store.saveAsset({name:'fallback.png',dataUrl:`data:image/png;base64,${(await sharp({create:{width:8,height:8,channels:4,background:color}}).png().toBuffer()).toString('base64')}`});const red=await asset('#cc2244'),blue=await asset('#2266cc');
 const unselected=bag(red.url);unselected.catalog.selectedSurfaceId='main-panel';const changed={...unselected,artworkUrl:blue.url};assert.deepEqual(await raw(await renderArtwork(app.store,{product:unselected,slots:[]},{})),await raw(await renderArtwork(app.store,{product:changed,slots:[]},{})),'unselected layoutless pocket consumes no fallback pixels');assert.notEqual(catalogSyncFingerprint(unselected),catalogSyncFingerprint(changed),'potential selection still protects fallback content');
 const blank=createCatalogProduct(createProductType('backpack'),{id:'design',title:'Blank',imageUrl:''},{id:'blank'});blank.artworkUrl=red.url;blank.catalog.selectedSurfaceId='front-pocket';const other={...blank,artworkUrl:blue.url,designId:'other',placement:{...blank.placement,x:.3}};assert.equal(catalogSyncFingerprint(blank),catalogSyncFingerprint(other));assert.deepEqual(await raw(await renderArtwork(app.store,{product:blank,slots:[]},{})),await raw(await renderArtwork(app.store,{product:other,slots:[]},{})));
});
test('complete calendar and captured r2 layouts ignore flat fallback but retain asset revision and authoritative layout changes',()=>{
 for(const kind of ['calendar','pet-bowl']){const type=createProductType(kind,`${kind}-type`),product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:kind});const changed={...product,artworkUrl:'/assets/unused',designId:'unused',placement:{...product.placement,x:.3}};assert.equal(catalogSyncFingerprint(product),catalogSyncFingerprint(changed));const selected=structuredClone(product);selected.catalog.selectedSurfaceId=type.surfaces.at(-1).id;assert.equal(catalogSyncFingerprint(product),catalogSyncFingerprint(selected));const revised=structuredClone(product);revised.catalog.typeSnapshot.revision++;assert.notEqual(catalogSyncFingerprint(product),catalogSyncFingerprint(revised));}
});
