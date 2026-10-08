import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct,createProductType,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {LIFESTYLE_PROJECTION,isCurrentApprovedMockup} from '../shared/mockup-readiness.mjs';
import {syncShopifyProduct} from '../server/shopify.mjs';
const at='2026-10-08T00:00:00.000Z',quad=[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}];
async function fixture(t){
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round43-approved-visuals-'));let app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const assets=[];for(const color of ['#ff0000','#0000ff']){const bytes=await sharp({create:{width:8,height:8,channels:4,background:color}}).png().toBuffer();const asset=await app.store.saveAsset({name:'pixels.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});assets.push({asset,bytes});}
 const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:assets[0].asset.url},{id:'product'});product.status='ready';product.mockupIds=['proof'];
 const proof={id:'proof',title:'Approved',productId:product.id,status:'approved',imageUrl:assets[0].asset.url,createdAt:at,templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(product)}};
 await app.store.upsert('products',product);await app.store.upsert('mockups',proof);const nativeFetch=globalThis.fetch;
 return {product,proof,assets,get app(){return app;},post:record=>nativeFetch(`http://127.0.0.1:${app.port}/api/records/mockups`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(record)}),request:(route,body)=>nativeFetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),async restart(){await app.close();app=await startServer({dataDir});}};
}
function composition(f,points=quad){return {backgroundUrl:f.assets[0].asset.url,quad:points,texture:0,shadow:0,opacity:100,displacement:0};}
function lifestyle(f,points=quad){return {version:1,projection:LIFESTYLE_PROJECTION,compositor:MOCKUP_COMPOSITOR,view:'front',product:structuredClone(f.product),...composition(f,points)};}
function manual(f,points=quad){return {version:2,...composition(f,points),productSnapshot:{title:'Manual',artworkUrl:f.assets[0].asset.url,placement:structuredClone(f.product.placement),exportWidth:1800,exportHeight:2400}};}
async function snapshot(f){return {products:await f.app.store.list('products'),mockups:await f.app.store.list('mockups'),epoch:f.app.store.mutationVersion(),pixels:await fs.readFile(f.assets[0].asset.path)};}
async function reject(f,body){const before=await snapshot(f),response=await f.post(body);assert.equal(response.status,400,await response.clone().text());assert.deepEqual(await snapshot(f),before);}
test('approved and legacy Ready visual fields cannot be replaced through POST, even together with explicit draft revocation',async t=>{
 const f=await fixture(t);
 for(const status of ['approved','ready']){const frozen={...f.proof,status};await f.app.store.upsert('mockups',frozen);
  for(const patch of [{imageUrl:f.assets[1].asset.url},{productId:'another-product'},{templateRecipe:{...frozen.templateRecipe,view:'back'}},{lifestyleRecipe:lifestyle(f)},{recipe:manual(f)}])for(const revoke of [false,true])await reject(f,{...frozen,...patch,...(revoke?{status:'draft'}:{})});
 }
 await f.restart();assert.deepEqual(await fs.readFile(f.assets[0].asset.path),f.assets[0].bytes);assert.equal((await f.app.store.get('mockups','proof')).imageUrl,f.proof.imageUrl);
});
test('metadata rename and status-only revoke/reapprove preserve approved visuals; explicit separate revocation permits later draft edits and new forks',async t=>{
 const f=await fixture(t);let response=await f.post({id:'proof',title:'Renamed'});assert.equal(response.status,200);let saved=await response.json();assert.deepEqual(saved.templateRecipe,f.proof.templateRecipe);assert.equal((await f.app.store.get('products','product')).status,'ready');
 response=await f.post({id:'proof',status:'draft'});assert.equal(response.status,200);saved=await response.json();assert.equal((await f.app.store.get('products','product')).status,'draft');assert.deepEqual(saved.templateRecipe,f.proof.templateRecipe);
 response=await f.post({id:'proof',status:'approved'});assert.equal(response.status,200);saved=await response.json();assert.ok(isCurrentApprovedMockup(saved,await f.app.store.get('products','product')));
 response=await f.post({...saved,id:'fork',status:'draft',imageUrl:f.assets[1].asset.url});assert.equal(response.status,200);assert.deepEqual((await f.app.store.get('mockups','proof')).templateRecipe,f.proof.templateRecipe);
 assert.equal((await f.post({id:'proof',status:'draft'})).status,200);response=await f.post({id:'proof',imageUrl:f.assets[1].asset.url,templateRecipe:{...f.proof.templateRecipe,view:'back'}});assert.equal(response.status,200);saved=await response.json();assert.equal(saved.status,'draft');await f.restart();assert.deepEqual(await f.app.store.get('mockups','proof'),saved);assert.deepEqual(await fs.readFile(f.assets[0].asset.path),f.assets[0].bytes);
});
const invalidQuads=[Array(4).fill({x:.5,y:.5}),[{x:.1,y:.1},{x:.9,y:.9},{x:.9,y:.1},{x:.1,y:.9}],[{x:.1,y:.1},{x:.9,y:.1},{x:.4,y:.4},{x:.1,y:.9}],[{x:.1,y:.1},{x:.101,y:.1},{x:.101,y:.101},{x:.1,y:.101}],[{x:.1,y:.1},{x:.5,y:.1},{x:.9,y:.1},{x:.1,y:.9}]];
test('new and changed manual/Lifestyle recipes reject collapsed, crossed, concave, tiny and collinear quads; both convex windings remain valid',async t=>{
 const f=await fixture(t);for(const field of ['recipe','lifestyleRecipe']){const build=field==='recipe'?manual:lifestyle;const draft={...f.proof,id:`draft-${field}`,status:'draft',templateRecipe:undefined,[field]:build(f)};assert.equal((await f.post(draft)).status,200);
  for(const points of invalidQuads){await reject(f,{...draft,id:`new-${field}`,[field]:build(f,points)});await reject(f,{id:draft.id,[field]:build(f,points)});}
  for(const points of [quad,[...quad].reverse(),[{x:.1,y:.1},{x:.15,y:.1},{x:.15,y:.15},{x:.1,y:.15}]]){const response=await f.post({...draft,id:`valid-${field}`,[field]:build(f,points)});assert.equal(response.status,200,await response.clone().text());}
 }
});
test('unchanged historical invalid quad metadata and revocation remain readable while proof and sync fail closed before remote HTTP',async t=>{
 const f=await fixture(t),raw={...f.proof,templateRecipe:undefined,lifestyleRecipe:lifestyle(f,invalidQuads[0])};delete raw.templateRecipe;await f.app.store.upsert('mockups',raw);const backup={id:'catalog-v1',mockups:[structuredClone(raw)]};await f.app.store.upsert('catalogBackups',backup);
 const owner={id:'shop',name:'Shop',domain:'fixture.myshopify.com'};await f.app.store.upsert('stores',owner);await f.app.store.setSecret('store','shop','disposable-token');const nativeFetch=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('Unexpected remote transport');};t.after(()=>globalThis.fetch=nativeFetch);
 assert.equal(isCurrentApprovedMockup(raw,f.product),false);await assert.rejects(syncShopifyProduct(owner,f.product,f.app.store),error=>error.status===400);assert.equal(calls,0);
 const ready=await f.request('/api/records/products',f.product);assert.equal(ready.status,400);assert.equal(calls,0);
 for(const patch of [{title:'Historical rename'},{status:'draft'},{status:'approved'}]){const response=await f.post({id:'proof',...patch});assert.equal(response.status,200,await response.clone().text());assert.deepEqual((await response.json()).lifestyleRecipe,raw.lifestyleRecipe);}
 await f.restart();assert.deepEqual((await f.app.store.get('mockups','proof')).lifestyleRecipe,raw.lifestyleRecipe);assert.deepEqual(await f.app.store.get('catalogBackups','catalog-v1'),backup);assert.deepEqual(await fs.readFile(f.assets[0].asset.path),f.assets[0].bytes);
});
