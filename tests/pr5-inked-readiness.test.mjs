import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createProductType,createCatalogProduct,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {countCurrentApprovedMockups,isCurrentApprovedMockup,mockupDrawsInk} from '../shared/mockup-readiness.mjs';
import {deriveMockupApprovals,syncShopifyProduct} from '../server/shopify.mjs';

async function fixture(t) {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-inked-ready-')),app=await startServer({dataDir:dir});
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#ffffff'}}).png().toBuffer();
 const frontAsset=await app.store.saveAsset({name:'front.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const backAsset=await app.store.saveAsset({name:'back.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const changedBytes=await sharp({create:{width:8,height:8,channels:4,background:'#123456'}}).png().toBuffer();
 const changedAsset=await app.store.saveAsset({name:'changed.png',dataUrl:'data:image/png;base64,'+changedBytes.toString('base64')});
 const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:frontAsset.url},{id:'product'});
 await app.store.upsert('products',product);
 const create=(view,asset)=>({id:view,productId:product.id,imageUrl:asset.url,status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',view,compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(product)}});
 const front=create('front',frontAsset),back=create('back',backAsset);
 const post=body=>fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 return {app,product,front,back,post,changedArtwork:changedAsset.url};
}

test('blank approved backs stay current supplementary media but cannot unlock readiness',async t=>{
 const {app,product,front,back}=await fixture(t);
 assert.ok(isCurrentApprovedMockup(back,product));assert.equal(mockupDrawsInk(back,product),false);
 assert.equal(countCurrentApprovedMockups(product,[back]),0);
 assert.deepEqual((await deriveMockupApprovals(product,[back],app.store)).mockupIds,[]);
 assert.equal(countCurrentApprovedMockups(product,[front,back]),1);
 assert.deepEqual((await deriveMockupApprovals(product,[front,back],app.store)).mockupIds,['front']);
 await app.store.upsert('mockups',back);
 const original=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw new Error('transport reached');};
 t.after(()=>{globalThis.fetch=original;});
 await assert.rejects(syncShopifyProduct({id:'store',domain:'fixture.myshopify.com'},{...product,status:'ready'},app.store),/mockup có thiết kế/);
 assert.equal(calls,0);
 await app.store.upsert('mockups',front);await app.store.upsert('stores',{id:'store',domain:'fixture.myshopify.com'});await app.store.setSecret('store','store','disposable-test-token');
 await assert.rejects(syncShopifyProduct({id:'store',domain:'fixture.myshopify.com'},{...product,status:'ready'},app.store),/transport reached/);
 assert.ok(calls>0,'an inked front permits transport with a blank back supplement');
});

test('generic catalog editor save rejects ready without current inked approval and keeps draft intact',async t=>{
 const {app,product,front,back,post,changedArtwork}=await fixture(t);
 await app.store.upsert('mockups',back);
 let response=await post({...product,status:'ready'});assert.equal(response.status,400);assert.match((await response.json()).error,/mockup có thiết kế/);
 assert.equal((await app.store.get('products',product.id)).status,'draft');
 await app.store.upsert('mockups',front);
 response=await post({...product,status:'ready'});assert.equal(response.status,200);const saved=await response.json();assert.equal(saved.status,'ready');
 const changed=structuredClone(saved);changed.catalog.layouts[0].artworkUrl=changedArtwork;
 response=await post(changed);assert.equal(response.status,400,'stale approved artwork cannot be saved ready');
 assert.deepEqual(await app.store.get('products',product.id),saved);
 response=await post({...changed,status:'draft'});assert.equal(response.status,200,'the editor can still save an unapproved draft');
});

test('ink approval follows the rendered color snapshot regardless of editor selection',async t=>{
 const {app,product,front}=await fixture(t);
 const colors=product.catalog.typeSnapshot.colors;
 const white=colors[0].id,black=colors[1].id;
 const size=product.catalog.selectedSizeId;
 product.catalog.variants.push({...product.catalog.variants[0],id:'black-size',colorId:black,colorHex:colors[1].hex,sizeId:size,enabled:true});
 product.catalog.layouts[0].colorArtworks={[white]:'',[black]:product.artworkUrl};
 product.catalog.selectedColorId=white;
 const blank={...front,id:'blank-white',templateRecipe:{...front.templateRecipe,product:structuredClone(product)}};
 product.catalog.selectedColorId=black;
 assert.ok(isCurrentApprovedMockup(blank,product));
 assert.equal(mockupDrawsInk(blank,product),false);
 assert.equal(countCurrentApprovedMockups(product,[blank]),0);
 assert.deepEqual((await deriveMockupApprovals(product,[blank],app.store)).mockupIds,[]);
 const ink={...front,id:'ink-black',templateRecipe:{...front.templateRecipe,product:structuredClone(product)}};
 product.catalog.selectedColorId=white;
 assert.ok(isCurrentApprovedMockup(ink,product));
 assert.equal(mockupDrawsInk(ink,product),true);
 assert.equal(countCurrentApprovedMockups(product,[ink]),1);
 assert.deepEqual((await deriveMockupApprovals(product,[ink],app.store)).mockupIds,['ink-black']);
});

test('unsupported back with retained historical artwork cannot count as ink',async t=>{
 const {app,post,product:authored,back}=await fixture(t);
 const product=createCatalogProduct(createProductType('mousepad'),{id:'design',title:'Design',imageUrl:authored.artworkUrl},{id:'no-back'});
 product.backArtworkUrl=back.imageUrl;
 const asset=await app.store.saveAsset({name:'blank-back.png',dataUrl:'data:image/png;base64,'+(await sharp({create:{width:8,height:8,channels:4,background:'#ffffff'}}).png().toBuffer()).toString('base64')});
 const blank={id:'unsupported-back',productId:product.id,imageUrl:asset.url,status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'back',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(product)}};
 await app.store.upsert('products',product);await app.store.upsert('mockups',blank);
 assert.ok(isCurrentApprovedMockup(blank,product));
 assert.equal(mockupDrawsInk(blank,product),false);
 assert.equal(countCurrentApprovedMockups(product,[blank]),0);
 assert.deepEqual((await deriveMockupApprovals(product,[blank],app.store)).mockupIds,[]);
 assert.equal((await post({...product,status:'ready'})).status,400);
 assert.equal((await app.store.get('products',product.id)).backArtworkUrl,product.backArtworkUrl);
 const original=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw new Error('transport reached');};t.after(()=>{globalThis.fetch=original;});
 await assert.rejects(syncShopifyProduct({id:'store',domain:'fixture.myshopify.com'},{...product,status:'ready'},app.store),/mockup có thiết kế/);
 assert.equal(calls,0);
});
