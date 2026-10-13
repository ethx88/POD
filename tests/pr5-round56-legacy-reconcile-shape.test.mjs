import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
const nativeFetch=globalThis.fetch;
async function fixture(t,{mapped=false,count=501,existingCount=1,noOption=false,failOperation,loseAck,mutate}={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-legacy-size-')),app=await startServer({dataDir:dir});t.after(async()=>{globalThis.fetch=nativeFetch;await app.close();await fs.rm(dir,{recursive:true,force:true});});await app.store.upsert('stores',{id:'shop',name:'Shop',domain:'fixture.myshopify.com'});await app.store.setSecret('store','shop','fixture-token');
 const bytes=await sharp({create:{width:4,height:4,channels:4,background:'#2468ac'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'proof.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')}),sizes=Array.from({length:count},(_,i)=>'Size '+i),product={id:'legacy',title:'Legacy',kind:'tshirt',color:'#ffffff',price:24,sizes,artworkUrl:asset.url,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},createdAt:'2025-01-01',status:'ready',slots:[{id:'name',kind:'text',label:'Name',x:.3,y:.3,width:.4,height:.1,fontSize:24,maxLength:40}]},proof={id:'proof',productId:'legacy',status:'approved',imageUrl:asset.url};await app.store.upsert('products',product);await app.store.upsert('mockups',proof);const backup={id:'history',products:[product],mockups:[proof]};await app.store.upsert('catalogBackups',backup);
 const remoteSizes=Array.from({length:existingCount},(_,i)=>'Size '+i);const variant=(name,index)=>({id:'gid://shopify/ProductVariant/'+(index+1),price:'24',selectedOptions:[{name:'Size',value:name}]}),remote={id:'gid://shopify/Product/1',handle:'owned-legacy',updatedAt:'2026-10-08T00:00:00Z',options:noOption?[]:[{id:'gid://shopify/ProductOption/1',name:'Size',optionValues:remoteSizes.map((name,i)=>({id:'gid://shopify/ProductOptionValue/'+(i+1),name}))}],variants:{nodes:remoteSizes.map(variant),pageInfo:{hasNextPage:false}}};if(mapped)await app.store.upsert('remoteMaps',{id:'shop:legacy',storeId:'shop',productId:'legacy',remoteId:remote.id,handle:remote.handle,remoteUpdatedAt:remote.updatedAt});let exists=mapped,media,marker;const calls=[],inputs=[],attempts={};
 globalThis.fetch=async(url,options)=>{if(String(url).startsWith('https://storage.googleapis.com/'))return new Response(null,{status:204});if(!String(url).startsWith('https://fixture.myshopify.com/'))return nativeFetch(url,options);const {query,variables}=JSON.parse(options.body),operation=query.match(/(?:query|mutation)\s+(\w+)/)?.[1];calls.push({operation,variables:structuredClone(variables)});attempts[operation]=(attempts[operation]||0)+1;
 const limit=values=>{if(values.length>250)throw Object.assign(Error('Input arrays contain more than 250 entries'),{status:400});};
 if(operation==='PodStudioRemoteProduct'){if(!exists||(variables.identifier.handle&&variables.identifier.handle!==remote.handle))return Response.json({data:{product:null}});const start=Number(variables.variantsAfter||0),n=query.includes('variants(first: 250')?250:100,nodes=remote.variants.nodes.slice(start,start+n);return Response.json({data:{product:{...remote,variants:{nodes,pageInfo:{hasNextPage:start+n<remote.variants.nodes.length,endCursor:String(start+n)}}}}});}
 if(operation==='PodStudioProductCreate'||operation==='PodStudioProductUpdate'){inputs.push(structuredClone(variables.product));if(operation==='PodStudioProductCreate'){for(const option of variables.product.productOptions||[])limit(option.values);exists=true;remote.handle=variables.product.handle;remote.options=(variables.product.productOptions||[]).map(option=>({...option,id:'gid://shopify/ProductOption/1',optionValues:option.values}));remote.variants.nodes=[variant(sizes[0],0)];if(loseAck===operation&&attempts[operation]===1)throw Error('Fixture lost create acknowledgement');}return Response.json({data:{[operation==='PodStudioProductCreate'?'productCreate':'productUpdate']:{product:remote,userErrors:[]}}});}
 let result;
 if(operation==='PodStudioOptionCreate'){limit(variables.options[0].values);remote.options=[{id:'gid://shopify/ProductOption/1',name:'Size',optionValues:variables.options[0].values}];result='productOptionsCreate';}
 if(operation==='PodStudioOptionValues'){limit(variables.valuesToAdd);result='productOptionUpdate';if(failOperation===operation&&attempts[operation]===2)return Response.json({data:{[result]:{userErrors:[{message:'Fixture rejection'}]}}});remote.options[0].optionValues.push(...variables.valuesToAdd);}
 if(operation==='PodStudioVariantPrices'){limit(variables.variants);result='productVariantsBulkUpdate';}
 if(operation==='PodStudioVariantCreate'){limit(variables.variants);result='productVariantsBulkCreate';for(const v of variables.variants)remote.variants.nodes.push(variant(v.optionValues[0].name,remote.variants.nodes.length));}
 if(operation==='PodStudioVariantDelete'){limit(variables.variantIds);result='productVariantsBulkDelete';remote.variants.nodes=remote.variants.nodes.filter(v=>!variables.variantIds.includes(v.id));}
 if(operation==='PodStudioOptionDelete'){result='productOptionsDelete';remote.options=[];}
 if(operation==='PodStudioOptionValueDelete'){limit(variables.valueIdsToDelete);result='productOptionUpdate';remote.options[0].optionValues=remote.options[0].optionValues.filter(v=>!variables.valueIdsToDelete.includes(v.id));}
 if(result){if(mutate)await mutate({app,product,operation,attempt:attempts[operation]});if(loseAck===operation&&attempts[operation]===1)throw Error('Fixture lost acknowledgement');return Response.json({data:{[result]:{userErrors:[]}}});}
 if(operation==='PodStudioStage'){marker=variables.input[0].filename;return Response.json({data:{stagedUploadsCreate:{stagedTargets:[{url:'https://storage.googleapis.com/upload',resourceUrl:'https://storage.googleapis.com/resource',parameters:[]}],userErrors:[]}}});}
 if(operation==='PodStudioMedia'){media={id:'gid://shopify/MediaImage/1',status:'READY',originalSource:{url:'https://cdn.shopify.com/'+marker}};return Response.json({data:{productCreateMedia:{media:[media],userErrors:[]}}});}
 if(operation==='PodStudioProductMedia')return Response.json({data:{product:{media:{nodes:media?[media]:[],pageInfo:{hasNextPage:false}}}}});throw Error('Unexpected operation '+operation);
 };
 return{app,dir,product,proof,backup,asset,bytes,remote,calls,inputs,attempts,sync:()=>nativeFetch(`http://127.0.0.1:${app.port}/api/stores/shop/sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:product.id})}),async preserved(){assert.deepEqual(await app.store.get('mockups','proof'),proof);assert.deepEqual(await app.store.get('catalogBackups','history'),backup);assert.deepEqual(await fs.readFile(asset.path),bytes);}};
}


async function prepare(t,options={}){
 const f=await fixture(t,{mapped:true,count:2,existingCount:2,...options}),mapping={...(await f.app.store.get('remoteMaps','shop:legacy')),needsReconcile:true,syncInProgress:true,lastError:'Interrupted sync',pendingMedia:{old:{unresolved:true},owned:{filename:'history.webp'}}};await f.app.store.upsert('remoteMaps',mapping);
 return {...f,mapping,reconcile:(confirm=true)=>nativeFetch(`http://127.0.0.1:${f.app.port}/api/stores/shop/reconcile`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:f.product.id,...(confirm?{expectedRemoteUpdatedAt:f.remote.updatedAt}:{})})}),async reopened(expected){const disk=await createStorage({dataDir:f.dir});assert.deepEqual(await disk.get('remoteMaps',mapping.id),expected);assert.deepEqual(await disk.get('products',f.product.id),f.product);assert.deepEqual(await disk.get('mockups','proof'),f.proof);assert.deepEqual(await disk.get('catalogBackups','history'),f.backup);await disk.close();await f.preserved();}};
}
for(const mutation of ['rename','additional-dimension','reordered-dimensions','contradiction','duplicate-size','duplicate-id'])test(`legacy reconcile rejects ${mutation} without changing checkpoint/history`,async t=>{
 const f=await prepare(t);
 if(mutation==='rename'){f.remote.options[0].name='Color';for(const v of f.remote.variants.nodes)v.selectedOptions[0].name='Color';}
 if(mutation==='additional-dimension'||mutation==='reordered-dimensions'){f.remote.options.push({name:'Color'});for(const v of f.remote.variants.nodes)v.selectedOptions.push({name:'Color',value:'Red'});if(mutation==='reordered-dimensions'){f.remote.options.reverse();for(const v of f.remote.variants.nodes)v.selectedOptions.reverse();}}
 if(mutation==='contradiction')f.remote.variants.nodes[0].selectedOptions[0].name='Title';
 if(mutation==='duplicate-size')f.remote.variants.nodes[1].selectedOptions[0].value='Size 0';
 if(mutation==='duplicate-id')f.remote.variants.nodes[1].id=f.remote.variants.nodes[0].id;
 assert.equal((await f.reconcile(false)).status,200);assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);
 const response=await f.reconcile();assert.equal(response.status,mutation==='contradiction'?502:409,await response.clone().text());assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);assert.equal(f.calls.every(c=>c.operation==='PodStudioRemoteProduct'),true);await f.reopened(f.mapping);
});

test('legacy reconcile confirms supported Size shape and only clears unresolved recovery state', async t => {
 const f = await prepare(t);
 const response = await f.reconcile();
 assert.equal(response.status, 200, await response.clone().text());
 assert.equal((await response.json()).reconciled, true);
 const next = await f.app.store.get('remoteMaps', f.mapping.id);
 assert.equal(next.needsReconcile, false);
 assert.equal(next.syncInProgress, false);
 assert.deepEqual(next.pendingMedia, {owned: {filename: 'history.webp'}});
 assert.equal(next.remoteId, f.mapping.remoteId);
 await f.reopened(next);
});

test('legacy reconcile reads all remote variants even when local size count is small', async t => {
 const f = await prepare(t, {existingCount: 501});
 f.remote.variants.nodes[500].id = f.remote.variants.nodes[0].id;
 const response = await f.reconcile();
 assert.equal(response.status, 409, await response.clone().text());
 assert.deepEqual(f.calls.map(call => call.variables.variantsAfter), [null, '250', '500']);
 await f.reopened(f.mapping);
});

test('legacy pending creation recovery rejects unsupported options without adopting the listing', async t => {
 const f = await fixture(t, {count: 2, loseAck: 'PodStudioProductCreate'});
 assert.notEqual((await f.sync()).status, 200);
 const checkpoint = await f.app.store.get('remoteMaps', 'shop:legacy');
 assert.equal(checkpoint.remoteId, undefined);
 f.remote.options[0].name = 'Color';
 f.remote.variants.nodes[0].selectedOptions[0].name = 'Color';
 const response = await nativeFetch(`http://127.0.0.1:${f.app.port}/api/stores/shop/reconcile`, {
  method: 'POST', headers: {'content-type': 'application/json'},
  body: JSON.stringify({productId: f.product.id, recoverPendingCreate: true})
 });
 assert.equal(response.status, 409, await response.clone().text());
 assert.deepEqual(await f.app.store.get('remoteMaps', checkpoint.id), checkpoint);
 assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
 await f.preserved();
});
