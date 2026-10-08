import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {catalogMockupVariants,countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';

test('migrated historical selections do not exclude newly approved current canonical proof through API and SQLite restart',async t=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round50-approval-'));let app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#d73344'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'proof.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const raw={id:'legacy',title:'Legacy',kind:'tshirt',color:'#ffffff',price:29,artworkUrl:asset.url,sizes:['S'],placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:2400,createdAt:'2026-01-01T00:00:00Z',status:'draft',mockupIds:['historical']};
 const history={id:'historical',productId:raw.id,title:'Historical',status:'draft',imageUrl:asset.url,createdAt:'2020-01-01T00:00:00Z'};await app.store.upsert('mockups',history);
 await app.store.upsert('products',raw);await app.close();app=await startServer({dataDir});const product=await app.store.get('products',raw.id),backup=await app.store.get('catalogBackups','catalog-v1');assert.ok(product.catalog);assert.deepEqual(product.mockupIds,['historical']);
 const proof={id:'new-proof',title:'New proof',productId:product.id,status:'approved',imageUrl:asset.url,source:'product-template',createdAt:'2026-10-08T00:00:00Z',templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(product)}};
 assert.ok(catalogMockupVariants(proof,product).variantIds.length,'new proof matches current enabled variant and frozen snapshot');
 const response=await fetch(`http://127.0.0.1:${app.port}/api/records/mockups`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(proof)});assert.equal(response.status,200,await response.clone().text());
 const state=await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();assert.deepEqual(state.mockupApprovals.find(a=>a.productId===product.id).mockupIds,['new-proof']);assert.equal(countCurrentApprovedMockups(product,state.mockups,state.mockupApprovals),1);
 const lifestyle={...proof,id:'new-lifestyle',lifestyleRecipe:{version:1,view:'front',projection:'lifestyle-quad-v1',compositor:MOCKUP_COMPOSITOR,product:structuredClone(product),backgroundUrl:asset.url,quad:[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}],texture:0,shadow:0,opacity:100,displacement:0}};delete lifestyle.templateRecipe;assert.deepEqual((await deriveMockupApprovals(product,[lifestyle],app.store)).mockupIds,[lifestyle.id]);assert.equal(countCurrentApprovedMockups(product,[lifestyle]),1);
 for(const mutate of [m=>m.status='draft',m=>m.productId='foreign',m=>m.imageUrl='/assets/missing',m=>m.templateRecipe.product.catalog.layouts[0].placement.x+=.1,m=>{m.templateRecipe.product.catalog.layouts[0].artworkUrl='';m.templateRecipe.product.artworkUrl='';}]){const invalid=structuredClone(proof);mutate(invalid);assert.deepEqual((await deriveMockupApprovals(product,[invalid],app.store)).mockupIds,[]);}
 assert.deepEqual(await app.store.get('mockups',history.id),history);assert.deepEqual(await app.store.get('products',product.id),product);assert.deepEqual(await app.store.get('catalogBackups','catalog-v1'),backup);assert.deepEqual(await fs.readFile(asset.path),bytes);
 await app.close();app=await startServer({dataDir});const reopened=await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();assert.deepEqual(reopened.mockupApprovals.find(a=>a.productId===product.id).mockupIds,['new-proof']);assert.deepEqual(await app.store.get('products',product.id),product);assert.deepEqual(await app.store.get('catalogBackups','catalog-v1'),backup);assert.deepEqual(await fs.readFile(asset.path),bytes);
});

test('catalogless explicit selected IDs retain the legacy approval contract',async t=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round50-legacy-selection-')),app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#d73344'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'legacy.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product={id:'catalogless',artworkUrl:asset.url,mockupIds:['selected'],revision:1},selected={id:'selected',productId:product.id,imageUrl:asset.url,status:'ready'},other={...selected,id:'other'};
 assert.deepEqual((await deriveMockupApprovals(product,[selected,other],app.store)).mockupIds,['selected']);assert.equal(countCurrentApprovedMockups(product,[selected,other]),1);product.mockupIds=[];assert.deepEqual((await deriveMockupApprovals(product,[selected,other],app.store)).mockupIds,[]);assert.equal(countCurrentApprovedMockups(product,[selected,other]),0);
});

const nativeFetch=globalThis.fetch;
function remote(f){const operations=[],staged=[],media=[];let remoteProduct;globalThis.fetch=async(url,options)=>{
 if(String(url).startsWith('https://storage.googleapis.com/'))return new Response(null,{status:204});if(!String(url).startsWith('https://fixture.myshopify.com/'))return nativeFetch(url,options);
 const {query,variables}=JSON.parse(options.body);operations.push({query,variables});
 if(query.includes('PodStudioShopCurrency'))return Response.json({data:{shop:{currencyCode:'USD'}}});
 if(query.includes('PodStudioRemoteProduct'))return Response.json({data:{product:remoteProduct??null}});
 if(query.includes('PodStudioProductCreate')){const response=Response.json({data:{productCreate:{userErrors:[],product:{id:'gid://shopify/Product/1',title:f.product.title,status:'DRAFT',options:variables.product.productOptions.map((option,index)=>({id:'gid://shopify/ProductOption/'+index,name:option.name,optionValues:option.values})),variants:{nodes:f.product.catalog.variants.filter(v=>v.enabled).map((v,index)=>({id:'gid://shopify/ProductVariant/'+index,price:String(v.price),selectedOptions:[{name:'Color',value:v.colorName},{name:f.product.catalog.typeSnapshot.sizeLabel,value:v.sizeName}]})),pageInfo:{hasNextPage:false}}}}}});remoteProduct=(await response.clone().json()).data.productCreate.product;return response;}
 if(query.includes('PodStudioCatalogVariantUpdate')||query.includes('PodStudioCatalogFeaturedMedia'))return Response.json({data:{productVariantsBulkUpdate:{userErrors:[]}}});
 if(query.includes('PodStudioCatalogAppendMedia'))return Response.json({data:{productVariantAppendMedia:{userErrors:[]}}});
 if(query.includes('PodStudioStage')){staged.push(variables.input[0].filename);return Response.json({data:{stagedUploadsCreate:{stagedTargets:[{url:'https://storage.googleapis.com/upload',resourceUrl:'https://storage.googleapis.com/resource',parameters:[]}],userErrors:[]}}});}
 if(query.includes('mutation PodStudioMedia')){const item={id:'gid://shopify/MediaImage/'+(media.length+1),status:'READY',originalSource:{url:'https://cdn.shopify.com/'+staged.at(-1)}};media.push(item);return Response.json({data:{productCreateMedia:{media:[item],userErrors:[]}}});}
 if(query.includes('PodStudioProductMedia'))return Response.json({data:{product:{media:{nodes:media,pageInfo:{hasNextPage:false}}}}});throw Error('Unexpected remote operation '+query);
 };return {operations,staged,media};}

test('actual migrated API edit and replacement approval reaches Ready and sync without rewriting historical selection or old proof',async t=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round50-sync-'));let app=await startServer({dataDir});t.after(async()=>{globalThis.fetch=nativeFetch;await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const assets=[];for(const color of ['#aa3322','#2233aa']){const bytes=await sharp({create:{width:8,height:8,channels:4,background:color}}).png().toBuffer();assets.push({...await app.store.saveAsset({name:'proof.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')}),bytes});}
 const raw={id:'replace',title:'Replace',kind:'tshirt',color:'#ffffff',price:29,artworkUrl:assets[0].url,sizes:['S'],placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:2400,createdAt:'2026-01-01T00:00:00Z',status:'draft',mockupIds:['old']};await app.store.upsert('products',raw);await app.close();app=await startServer({dataDir});const migrated=await app.store.get('products',raw.id),backup=await app.store.get('catalogBackups','catalog-v1');
 const old={id:'old',title:'Old',createdAt:'2026-10-08T00:00:00Z',productId:raw.id,status:'approved',imageUrl:assets[0].url,templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(migrated)}};await app.store.upsert('mockups',old);
 const post=async(collection,record)=>{const response=await nativeFetch(`http://127.0.0.1:${app.port}/api/records/${collection}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(record)});assert.equal(response.status,200,await response.clone().text());return response.json();};
 const edited=structuredClone(migrated);edited.catalog.layouts[0].placement.x=.1;let product=await post('products',edited);const proof={...old,id:'replacement',imageUrl:assets[1].url,templateRecipe:{...old.templateRecipe,product:structuredClone(product)}};await post('mockups',proof);product=await post('products',{...product,status:'ready'});assert.deepEqual(product.mockupIds,['old']);
 await app.store.upsert('stores',{id:'shop',domain:'fixture.myshopify.com'});await app.store.setSecret('store','shop','fixture-key');const transport=remote({product});const response=await nativeFetch(`http://127.0.0.1:${app.port}/api/stores/shop/sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:product.id})});assert.equal(response.status,200,await response.clone().text());assert.equal(transport.staged.length,1);const mapping=await app.store.get('remoteMaps','shop:'+product.id);assert.deepEqual(mapping.mediaAssetIds,['webp-v1:'+assets[1].id]);
 assert.deepEqual(await app.store.get('mockups',old.id),old);assert.deepEqual(await app.store.get('mockups',proof.id),proof);assert.deepEqual(await app.store.get('catalogBackups','catalog-v1'),backup);for(const asset of assets)assert.deepEqual(await fs.readFile(asset.path),asset.bytes);globalThis.fetch=nativeFetch;await app.close();app=await startServer({dataDir});assert.deepEqual((await app.store.get('products',product.id)).mockupIds,['old']);assert.deepEqual(await app.store.get('mockups',old.id),old);assert.deepEqual(await app.store.get('catalogBackups','catalog-v1'),backup);for(const asset of assets)assert.deepEqual(await fs.readFile(asset.path),asset.bytes);
});
