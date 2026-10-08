import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createProductType,createCatalogProduct,validateCatalogProduct,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
const nativeFetch=globalThis.fetch;
const codec={encrypt:value=>Buffer.from(value).map(byte=>byte^73),decrypt:value=>Buffer.from(value).map(byte=>byte^73).toString('utf8')};
async function fixture(t,{failBatch=0,loseAck=false,mutate,axis='color',credentialMutation}={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-option-batch-'));let app=await startServer({dataDir:dir,...codec});
 t.after(async()=>{globalThis.fetch=nativeFetch;await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const owner={id:'shop',name:'Shop',domain:'fixture.myshopify.com'};await app.store.upsert('stores',owner);await app.store.setSecret('store','shop','disposable-token');
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#2468ac'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'art.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const type=createProductType('tshirt','large-type','Large');type.colors=Array.from({length:502},(_,i)=>({id:'color-'+i,code:'C'+i,name:'Color '+i,hex:'#ffffff',enabled:true}));type.sizes=type.sizes.slice(0,1);if(axis==='size'){type.colors=type.colors.slice(0,1);type.sizes=Array.from({length:502},(_,i)=>({...structuredClone(type.sizes[0]),id:'size-'+i,name:'Size '+i,code:'S'+i}));}type.combinations=type.colors.flatMap(color=>type.sizes.map(size=>({colorId:color.id,sizeId:size.id,enabled:true})));
 const product={...createCatalogProduct(type,{id:'design',title:'Design',imageUrl:asset.url},{id:'product'}),status:'ready'};validateCatalogProduct(product);await app.store.upsert('products',product);
 const proof={id:'proof',productId:product.id,title:'Proof',imageUrl:asset.url,status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(product)}};await app.store.upsert('mockups',proof);
 const first=product.catalog.variants[0],stamp='2026-10-08T00:00:00Z';const remote={id:'gid://shopify/Product/1',handle:'owned-handle',title:'Remote',status:'DRAFT',updatedAt:stamp,options:[{id:'gid://shopify/ProductOption/1',name:'Color',optionValues:[{name:first.colorName}]},{id:'gid://shopify/ProductOption/2',name:type.sizeLabel,optionValues:[{name:first.sizeName}]}],variants:{nodes:[{id:'gid://shopify/ProductVariant/1',selectedOptions:[{name:'Color',value:first.colorName},{name:type.sizeLabel,value:first.sizeName}],price:'24'}],pageInfo:{hasNextPage:false}}};
 await app.store.upsert('remoteMaps',{id:'shop:product',storeId:'shop',productId:'product',remoteId:remote.id,handle:remote.handle,remoteUpdatedAt:stamp,catalogVariantIds:{[first.id]:remote.variants.nodes[0].id}});
 const batches=[],variantBatches=[],operations=[];let attempts=0,media,marker;const getSecret=app.store.getSecret;app.store.getSecret=async(...args)=>{const token=await getSecret(...args);if(credentialMutation&&batches.length===1)await credentialMutation({app,product});return token;};
 globalThis.fetch=async(url,options)=>{
  if(String(url).startsWith('https://storage.googleapis.com/'))return new Response(null,{status:204});
  if(!String(url).startsWith('https://fixture.myshopify.com/'))return nativeFetch(url,options);
  const {query,variables}=JSON.parse(options.body);operations.push(query.match(/(?:query|mutation)\s+(\w+)/)?.[1]);
  if(query.includes('PodStudioShopCurrency'))return Response.json({data:{shop:{currencyCode:'USD'}}});
  if(query.includes('PodStudioRemoteProduct'))return Response.json({data:{product:structuredClone(remote)}});
  if(query.includes('PodStudioProductUpdate'))return Response.json({data:{productUpdate:{product:remote,userErrors:[]}}});
  if(query.includes('PodStudioCatalogOptionValues')){
   attempts++;batches.push(structuredClone(variables));
   if(variables.valuesToAdd.length>250)return Response.json({errors:[{message:'Input arrays must contain at most 250 entries'}]});
   if(failBatch===attempts)return Response.json({data:{productOptionUpdate:{userErrors:[{field:['optionValuesToAdd'],message:'Fixture rejected batch'}]}}});
   const option=remote.options.find(item=>item.id===variables.option.id);option.optionValues.push(...variables.valuesToAdd);
   if(mutate)await mutate({app,product,attempts});
   if(loseAck&&attempts===2)throw Error('Fixture lost option acknowledgement');
   return Response.json({data:{productOptionUpdate:{userErrors:[]}}});
  }
  if(query.includes('PodStudioCatalogVariantCreate')){variantBatches.push(variables.variants);const created=variables.variants.map(input=>({id:'gid://shopify/ProductVariant/'+(remote.variants.nodes.length+1),selectedOptions:input.optionValues.map(value=>({name:value.optionName,value:value.name})),price:input.price}));for(let i=0;i<created.length;i++)created[i].id='gid://shopify/ProductVariant/'+(remote.variants.nodes.length+i+1);remote.variants.nodes.push(...created);return Response.json({data:{productVariantsBulkCreate:{productVariants:created,userErrors:[]}}});}
  if(query.includes('PodStudioCatalogVariantUpdate')||query.includes('PodStudioCatalogFeaturedMedia'))return Response.json({data:{productVariantsBulkUpdate:{userErrors:[]}}});
  if(query.includes('PodStudioCatalogAppendMedia'))return Response.json({data:{productVariantAppendMedia:{userErrors:[]}}});
  if(query.includes('PodStudioStage')){marker=variables.input[0].filename;return Response.json({data:{stagedUploadsCreate:{stagedTargets:[{url:'https://storage.googleapis.com/upload',resourceUrl:'https://storage.googleapis.com/resource',parameters:[]}],userErrors:[]}}});}
  if(query.includes('PodStudioMedia')){media={id:'gid://shopify/MediaImage/1',status:'READY',originalSource:{url:'https://cdn.shopify.com/'+marker}};return Response.json({data:{productCreateMedia:{media:[media],userErrors:[]}}});}
  if(query.includes('PodStudioProductMedia'))return Response.json({data:{product:{media:{nodes:media?[media]:[],pageInfo:{hasNextPage:false}}}}});
  throw Error('Unexpected operation '+query);
 };
 return {get app(){return app;},product,remote,batches,variantBatches,operations,bytes,asset,async sync(){return nativeFetch(`http://127.0.0.1:${app.port}/api/stores/shop/sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:'product'})});},async restart(){await app.close();app=await startServer({dataDir:dir,...codec});}};
}
for(const axis of ['color','size'])test(`actual API sync adds 501 ${axis} option labels in ordered batches of at most 250 and preserves option/variant identities across SQLite restart`,async t=>{
 const f=await fixture(t,{axis}),response=await f.sync();assert.equal(response.status,200,JSON.stringify({body:await response.clone().text(),batches:f.batches.map(batch=>batch.valuesToAdd.length),operations:f.operations,map:await f.app.store.get('remoteMaps','shop:product')}));assert.deepEqual(f.batches.map(batch=>batch.valuesToAdd.length),[250,250,1]);assert.deepEqual(f.batches.flatMap(batch=>batch.valuesToAdd.map(value=>value.name)),f.product.catalog.typeSnapshot[axis==='color'?'colors':'sizes'].slice(1).map(item=>item.name));assert.ok(f.batches.every(batch=>batch.option.id==='gid://shopify/ProductOption/'+(axis==='color'?1:2)&&batch.productId===f.remote.id));assert.ok(f.variantBatches.every(batch=>batch.length<=250));const map=await f.app.store.get('remoteMaps','shop:product');assert.equal(Object.keys(map.catalogVariantIds).length,502);assert.equal(map.catalogVariantIds[f.product.catalog.variants[0].id],'gid://shopify/ProductVariant/1');assert.equal(map.handle,'owned-handle');await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps',map.id),map);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
for(const lost of [false,true])test(`partial option ${lost?'lost acknowledgement':'user error'} keeps incomplete checkpoint and retries only missing labels after SQLite restart`,async t=>{
 const f=await fixture(t,lost?{loseAck:true}:{failBatch:2});let response=await f.sync();assert.equal(response.status,500);assert.deepEqual(f.batches.map(batch=>batch.valuesToAdd.length),[250,250]);assert.equal(f.variantBatches.length,0);const map=await f.app.store.get('remoteMaps','shop:product');assert.equal(map.needsReconcile,true);assert.equal(map.syncInProgress,false);assert.equal(Object.keys(map.catalogVariantIds).length,1);assert.equal((await f.app.store.get('products','product')).status,'ready');assert.equal(f.remote.options[0].optionValues.length,lost?501:251);await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),map);
 response=await f.sync();assert.equal(response.status,200,await response.clone().text());assert.deepEqual(f.batches.slice(2).map(batch=>batch.valuesToAdd.length),lost?[1]:[250,1]);assert.equal(f.remote.options[0].optionValues.length,502);assert.equal(new Set(f.remote.options[0].optionValues.map(value=>value.name)).size,502);assert.equal(Object.keys((await f.app.store.get('remoteMaps','shop:product')).catalogVariantIds).length,502);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
for(const change of ['edit','delete','identity'])test(`concurrent ${change} after first option batch prevents later batch and downstream variants`,async t=>{
 let winner;const f=await fixture(t,{mutate:async({app,product,attempts})=>{if(attempts!==1)return;if(change==='edit'){winner={...product,title:'Concurrent winner',revision:product.revision+1};await app.store.upsert('products',winner);}if(change==='delete')await app.store.delete('products',product.id);if(change==='identity')await app.store.upsert('stores',{id:'shop',name:'New owner',domain:'other.myshopify.com'});}});const response=await f.sync();assert.equal(response.status,409);assert.deepEqual(f.batches.map(batch=>batch.valuesToAdd.length),[250]);assert.equal(f.variantBatches.length,0);assert.equal(f.remote.options[0].optionValues.length,251);if(change==='edit')assert.deepEqual(await f.app.store.get('products','product'),winner);if(change==='delete')assert.equal(await f.app.store.get('remoteMaps','shop:product'),null);await f.restart();if(change==='edit')assert.deepEqual(await f.app.store.get('products','product'),winner);if(change==='delete')assert.equal(await f.app.store.get('products','product'),null);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('product change during next chunk credential await is checked immediately before transport',async t=>{
 let winner;const f=await fixture(t,{credentialMutation:async({app,product})=>{winner={...product,title:'Credential-await winner',revision:product.revision+1};await app.store.upsert('products',winner);}});const response=await f.sync();assert.equal(response.status,409);assert.equal(f.batches.length,1);assert.equal(f.variantBatches.length,0);assert.deepEqual(await f.app.store.get('products','product'),winner);await f.restart();assert.deepEqual(await f.app.store.get('products','product'),winner);
});
