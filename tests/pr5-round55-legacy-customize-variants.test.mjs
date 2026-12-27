import assert from 'node:assert/strict';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {legacyVariantDefinitions, captureLegacyVariantIds, assertLegacyVariantMapping, assertLegacyRemoteShape} from '../server/legacy-variants.mjs';
import {createStorage} from '../server/storage.mjs';
const nativeFetch=globalThis.fetch;
const encrypt=value=>Buffer.from(value).reverse(),decrypt=value=>Buffer.from(value).reverse().toString('utf8');
async function fixture(t,{mapped=false,count=501,existingCount=1,noOption=false,failOperation,loseAck,mutate}={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-legacy-size-')),app=await startServer({dataDir:dir,encrypt,decrypt});t.after(async()=>{globalThis.fetch=nativeFetch;await app.close();await fs.rm(dir,{recursive:true,force:true});});await app.store.upsert('stores',{id:'shop',name:'Shop',domain:'fixture.myshopify.com'});await app.store.setSecret('store','shop','fixture-token');
 const bytes=await sharp({create:{width:4,height:4,channels:4,background:'#2468ac'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'proof.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')}),sizes=Array.from({length:count},(_,i)=>'Size '+i),product={id:'legacy',title:'Legacy',kind:'tshirt',color:'#ffffff',price:24,sizes,artworkUrl:asset.url,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},createdAt:'2025-01-01',status:'ready'},proof={id:'proof',productId:'legacy',status:'approved',imageUrl:asset.url};await app.store.upsert('products',product);await app.store.upsert('mockups',proof);const backup={id:'history',products:[product],mockups:[proof]};await app.store.upsert('catalogBackups',backup);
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

async function customizable(t, options = {}) {
 const f = await fixture(t, {mapped:true, count:2, existingCount:2, ...options});
 const product = {...f.product, slots:[{id:'name',label:'Name',type:'text',required:false,maxLength:30,fontSize:20,x:.1,y:.1,width:.3,height:.1}]};
 await f.app.store.upsert('products',product);
 const request = (app, route, body, headers = {}) => nativeFetch(`http://127.0.0.1:${app.port}${route}`, {method:body === undefined?'GET':'POST',headers:{'content-type':'application/json',...headers},...(body === undefined?{}:{body:JSON.stringify(body)})});
 return {...f, product, request};
}

async function remoteService(t, f, {oldCapabilities = false} = {}) {
 const token = 'disposable-legacy-customize-admin-token';
 const dir = await fs.mkdtemp(path.join(os.tmpdir(),'pod-legacy-remote-'));
 const previous = {token:process.env.POD_STOREFRONT_ADMIN_TOKEN, url:process.env.POD_STOREFRONT_PUBLIC_URL};
 process.env.POD_STOREFRONT_ADMIN_TOKEN = token;
 process.env.POD_STOREFRONT_PUBLIC_URL = 'https://customize.example';
 let app;
 try {app = await startServer({dataDir:dir,encrypt,decrypt});} finally {
  for (const [key,value] of [['POD_STOREFRONT_ADMIN_TOKEN',previous.token],['POD_STOREFRONT_PUBLIC_URL',previous.url]]) value === undefined?delete process.env[key]:process.env[key]=value;
 }
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 await f.app.store.setSecret('settings','storefront',JSON.stringify({url:'https://customize.example',secret:token}));
 const priorFetch = globalThis.fetch, calls = [];
 globalThis.fetch = async (input, options={}) => {
  const url = new URL(String(input));
  if (url.hostname === 'customize.example') {
   calls.push({path:url.pathname,method:options.method,authorization:options.headers?.authorization,...(url.pathname==='/api/customize/admin/import-publish'?{body:JSON.parse(options.body)}:{})});
   if (oldCapabilities && url.pathname === '/api/customize/admin/legacy-variant-capabilities') return Response.json({error:'Old backend'}, {status:404});
   return nativeFetch(`http://127.0.0.1:${app.port}${url.pathname}${url.search}`, {...options, headers:{...options.headers,host:'customize.example'}});
  }
  if (url.hostname === 'fixture.myshopify.com') {
   const body = JSON.parse(options.body);
   if (body.query.includes('PodStudioStorefrontOrigins')) return Response.json({data:{shop:{myshopifyDomain:url.hostname,primaryDomain:{url:'https://fixture.example'}}}});
   if (body.query.includes('metafieldsSet')) {calls.push({path:'metafields',body});return Response.json({data:{metafieldsSet:{metafields:[{id:'gid://shopify/Metafield/1'}],userErrors:[]}}});}
  }
  return priorFetch(input,options);
 };
 const request = (route, body, headers = {}) => f.request(app,route,body,{host:'customize.example',...headers});
 return {app,token,calls,request};
}

test('actual legacy Shopify sync captures sizes and remote attachment/public selector/snapshot retain exact immutable binding',async t=>{
 const f=await customizable(t),remote=await remoteService(t,f);
 const response=await f.sync();assert.equal(response.status,200,await response.clone().text());
 const mapping=await f.app.store.get('remoteMaps','shop:legacy');
 assert.deepEqual(mapping.legacyVariantIds,captureLegacyVariantIds(f.product,f.remote));
 assert.equal(mapping.catalogVariantIds,undefined);
 const attached=await f.request(f.app,'/api/stores/shop/customize',{productId:'legacy'});
 assert.equal(attached.status,200,await attached.clone().text());
 assert.equal(remote.calls.filter(c=>c.path==='/api/customize/admin/legacy-variant-capabilities').length,1);
 assert.equal(remote.calls.find(c=>c.path==='/api/customize/admin/legacy-variant-capabilities').authorization,`Bearer ${remote.token}`);
 const published=await attached.json(),token=new URL(published.url).pathname.split('/').pop();
 const publicResponse=await remote.request(`/api/customize/template/${token}`);
 assert.equal(publicResponse.status,200,await publicResponse.clone().text());
 const publicTemplate=await publicResponse.json();
 assert.deepEqual(publicTemplate.variants.map(v=>[v.id,v.sizeName]),[['1','Size 0'],['2','Size 1']]);
 assert.equal(publicTemplate.selectedVariantId,'1');
 let snapshot=await remote.request('/api/customize/snapshots',{token,variantId:'999',values:[{slotId:'name',value:'Ada'}]});
 assert.equal(snapshot.status,400);
 snapshot=await remote.request('/api/customize/snapshots',{token,values:[{slotId:'name',value:'Ada'}]});
 assert.equal(snapshot.status,400);
 snapshot=await remote.request('/api/customize/snapshots',{token,variantId:'2',values:[{slotId:'name',value:'Ada'}]});
 assert.equal(snapshot.status,201,await snapshot.clone().text());
 const result=await snapshot.json();
 const snapshots=(await remote.app.store.list('customizations')).filter(item=>item.kind==='snapshot');
 assert.equal(snapshots.length,1);
 const saved=snapshots[0];assert.equal(saved.template.product.catalog,undefined);
 assert.deepEqual(saved.template.product.sizes,f.product.sizes);
 assert.deepEqual(saved.template.product.placement,f.product.placement);
 assert.equal(saved.template.shopifyVariantId,'2');
 assert.deepEqual(saved.template.shopifyBinding,{storeId:'shop',remoteProductId:f.remote.id});
 assert.equal(saved.template.shopifyVariants['2'],legacyVariantDefinitions(f.product)[1].id);
 const preview=await nativeFetch(result.previewUrl.replace('https://customize.example',`http://127.0.0.1:${remote.app.port}`),{headers:{host:'customize.example'}});
 assert.equal(preview.status,200);assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).format,'png');
 const bindingPath=`/api/customize/admin/snapshot-binding/${encodeURIComponent(result.customizationToken)}`;
 assert.equal((await remote.request(bindingPath)).status,403);
 const binding=await remote.request(bindingPath,undefined,{authorization:`Bearer ${remote.token}`});assert.equal(binding.status,200);
 assert.equal((await binding.json()).template.shopifyVariantId,'2');
 const originalFetch=globalThis.fetch;
 const lines=[['good','2',f.remote.id],['wrong-variant','1',f.remote.id],['wrong-product','2','gid://shopify/Product/9']].map(([id,variantId,productId])=>({id,title:id,quantity:1,product:{id:productId},variant:{id:`gid://shopify/ProductVariant/${variantId}`},customAttributes:[{key:'_pod_customization_token',value:result.customizationToken},{key:'_pod_endpoint',value:'https://untrusted.example'}]}));
 globalThis.fetch=async(input,options)=>String(input).startsWith('https://fixture.myshopify.com/')&&JSON.parse(options.body).query.includes('PodStudioOrders')?Response.json({data:{orders:{nodes:[{id:'gid://shopify/Order/1',name:'#1',lineItems:{nodes:lines,pageInfo:{hasNextPage:false}}}],pageInfo:{hasNextPage:false}}}}):originalFetch(input,options);
 const orders=await f.request(f.app,'/api/stores/shop/orders',{});assert.equal(orders.status,200,await orders.clone().text());
 const orderLines=(await orders.json()).orders[0].lineItems;
 assert.equal(orderLines[0].customizationSnapshotId,saved.id);assert.equal(orderLines[1].customizationReviewReason,'snapshot_variant_mismatch');assert.equal(orderLines[2].customizationReviewReason,'snapshot_product_mismatch');assert.deepEqual(orderLines.map(item=>item.customAttributes),lines.map(item=>item.customAttributes));
 const payload=remote.calls.find(item=>item.path==='/api/customize/admin/import-publish').body;
 const before=(await remote.app.store.list('customizations')).length;
 for(const shopifyVariants of [{}, {'1':'foreign-local'}, undefined]) {
  const invalid=await remote.request('/api/customize/admin/import-publish',{...payload,attemptId:undefined,shopifyVariants},{authorization:`Bearer ${remote.token}`});assert.equal(invalid.status,400);
 }
 assert.equal((await remote.app.store.list('customizations')).length,before);
 const disk=await createStorage({dataDir:f.dir,encrypt,decrypt});assert.deepEqual((await disk.get('remoteMaps','shop:legacy')).legacyVariantIds,mapping.legacyVariantIds);assert.equal(await disk.getSecret('store','shop'),'fixture-token');await disk.close();
 await f.preserved();
});

test('old remote capability refuses bound legacy before import and catalog bridge version remains unchanged',async t=>{
 const f=await customizable(t),remote=await remoteService(t,f,{oldCapabilities:true});assert.equal((await f.sync()).status,200);
 const response=await f.request(f.app,'/api/stores/shop/customize',{productId:'legacy'});
 assert.equal(response.status,426);assert.match((await response.json()).error,/nâng cấp/);
 assert.equal(remote.calls.some(c=>c.path==='/api/customize/admin/import-publish'||c.path==='metafields'),false);
 const cap=await remote.request('/api/customize/admin/bridge-capabilities',undefined,{authorization:`Bearer ${remote.token}`});assert.deepEqual(await cap.json(),{version:2,topArtworkReferences:true});
 assert.equal((await remote.request('/api/customize/admin/legacy-variant-capabilities')).status,403);
 const legacyCap=await remote.request('/api/customize/admin/legacy-variant-capabilities',undefined,{authorization:`Bearer ${remote.token}`});assert.deepEqual(await legacyCap.json(),{version:1,legacyVariants:true});
 assert.equal((await remote.request('/api/customize/admin/legacy-variant-capabilities',{})).status,405);
 await f.preserved();
});

for(const invalid of ['additional dimension','duplicate Size'])test(`customizable legacy rejects ${invalid} before remote mutations`,async t=>{
 const f=await customizable(t);
 if(invalid==='additional dimension'){f.remote.options.push({name:'Color'});f.remote.variants.nodes[0].selectedOptions.push({name:'Color',value:'Red'});}
 else f.remote.variants.nodes[1].selectedOptions[0].value='Size 0';
 const response=await f.sync();assert.equal(response.status,409,await response.clone().text());
 assert.equal(f.calls.some(c=>/^PodStudio(?:ProductUpdate|VariantPrices|VariantCreate|VariantDelete|Stage)$/.test(c.operation)),false);
 assert.equal((await f.app.store.get('products','legacy')).status,'ready');await f.preserved();
});

test('default legacy stable mapping and missing/stale/cross-size maps fail closed without raw repair',async t=>{
 const f=await customizable(t,{count:0,existingCount:1,noOption:true});
 f.remote.variants.nodes[0].selectedOptions=[{name:'Title',value:'Default Title'}];
 const response=await f.sync();assert.equal(response.status,200,await response.clone().text());
 const mapping=await f.app.store.get('remoteMaps','shop:legacy');assert.deepEqual(mapping.legacyVariantIds,{'legacy-default':'gid://shopify/ProductVariant/1'});
 assert.throws(()=>assertLegacyVariantMapping(f.product,{...mapping,legacyVariantIds:undefined}),/fresh Shopify sync/);
 assert.throws(()=>assertLegacyVariantMapping({...f.product,sizes:['New']},mapping),/fresh Shopify sync/);
 assert.throws(()=>assertLegacyVariantMapping(f.product,{legacyVariantIds:{'legacy-default':'gid://shopify/ProductVariant/other'}}),/fresh Shopify sync/);
 assert.deepEqual((await f.app.store.get('products','legacy')).sizes,[]);await f.preserved();
});


test('local legacy bound publication requires exact selection and preserves frozen source',async t=>{
 const f=await customizable(t);assert.equal((await f.sync()).status,200);
 const published=await f.request(f.app,'/api/customize/publish',{productId:'legacy',storeId:'shop'});
 assert.equal(published.status,201,await published.clone().text());const value=await published.json();
 const active=await f.request(f.app,'/api/customize/admin/activate-publication',{token:value.token,shopifyBinding:{storeId:'shop',remoteProductId:f.remote.id}});assert.equal(active.status,200);
 const publicTemplate=await(await f.request(f.app,`/api/customize/template/${value.token}`)).json();assert.deepEqual(publicTemplate.variants.map(v=>v.sizeName),['Size 0','Size 1']);
 const snapshot=await f.request(f.app,'/api/customize/snapshots',{token:value.token,variantId:'1',values:[{slotId:'name',value:'Ada'}]});assert.equal(snapshot.status,201,await snapshot.clone().text());
 const saved=(await f.app.store.list('customizations')).find(item=>item.kind==='snapshot');assert.equal(saved.template.shopifyVariantId,'1');assert.equal(saved.template.product.catalog,undefined);assert.deepEqual(saved.template.product.sizes,f.product.sizes);await f.preserved();
});

test('legacy missing mapping and changed live size membership reject attachment before publication',async t=>{
 const f=await customizable(t),remote=await remoteService(t,f);assert.equal((await f.sync()).status,200);
 const mapping=await f.app.store.get('remoteMaps','shop:legacy');
 await f.app.store.upsert('remoteMaps',{...mapping,legacyVariantIds:undefined});
 let attached=await f.request(f.app,'/api/stores/shop/customize',{productId:'legacy'});assert.equal(attached.status,409);
 await f.app.store.upsert('remoteMaps',mapping);
 f.remote.variants.nodes[1].selectedOptions[0].value='Foreign size';
 attached=await f.request(f.app,'/api/stores/shop/customize',{productId:'legacy'});assert.equal(attached.status,409);
 assert.equal(remote.calls.some(item=>item.path==='/api/customize/admin/import-publish'||item.path==='metafields'),false);
 assert.deepEqual((await f.app.store.get('remoteMaps','shop:legacy')).legacyVariantIds,mapping.legacyVariantIds);await f.preserved();
});


test('malformed legacy remote/mapping/color shapes fail closed without accidental TypeError or public fabrication',async t=>{
 const f=await customizable(t),valid=structuredClone(f.remote);
 const contradictory=structuredClone(valid);contradictory.options[0].name='Title';assert.throws(()=>assertLegacyRemoteShape(f.product,contradictory),error=>error.status===502);
 const multipleDefaults=structuredClone(valid);multipleDefaults.options=[{name:'Title'}];multipleDefaults.variants.nodes.forEach(variant=>variant.selectedOptions=[{name:'Title',value:'Default Title'}]);assert.throws(()=>assertLegacyRemoteShape(f.product,multipleDefaults),error=>error.status===409);
 const aliased=structuredClone(valid);aliased.variants.nodes[1].id='1';assert.throws(()=>captureLegacyVariantIds(f.product,aliased),error=>error.status===409);
 for(const mutate of [r=>r.options=[null],r=>r.variants.nodes=[null],r=>r.variants.nodes[0].selectedOptions=[null],r=>r.variants.nodes[0].selectedOptions=[{name:'Size',value:42}]]) {
  const remote=structuredClone(valid);mutate(remote);assert.throws(()=>assertLegacyRemoteShape(f.product,remote),error=>error.status===502&&!/TypeError/.test(error.name));
 }
 for(const legacyVariantIds of [[], 'invalid', null]) assert.throws(()=>assertLegacyVariantMapping(f.product,{legacyVariantIds}),error=>error.status===409);
 assert.throws(()=>legacyVariantDefinitions({...f.product,color:{legacy:true}}),error=>error.status===409);
 assert.equal((await f.app.store.get('products','legacy')).color,'#ffffff');await f.preserved();
});


test('prepared compiled handler includes legacy helper and serves authenticated import/public/snapshot with native PNG',async t=>{
 const f=await customizable(t),repo=fileURLToPath(new URL('..',import.meta.url)),sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'legacy-container-'));
 t.after(()=>fs.rm(sandbox,{recursive:true,force:true}));
 for(const directory of ['server','shared','src/lib','public/storefront','public/samples','public/mockup-templates/v4','assets/storefront-fonts'])await fs.cp(path.join(repo,directory),path.join(sandbox,directory),{recursive:true});
 await fs.mkdir(path.join(sandbox,'deploy/cloudflare/scripts'),{recursive:true});const script=path.join(sandbox,'deploy/cloudflare/scripts/prepare-container.mjs');await fs.copyFile(path.join(repo,'deploy/cloudflare/scripts/prepare-container.mjs'),script);execFileSync(process.execPath,[script]);await fs.symlink(path.join(repo,'node_modules'),path.join(sandbox,'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
 const container=path.join(sandbox,'deploy/cloudflare/container');assert.deepEqual(await fs.readFile(path.join(container,'server/legacy-variants.mjs')),await fs.readFile(path.join(repo,'server/legacy-variants.mjs')));
 const {createStorefrontHandler}=await import(pathToFileURL(path.join(container,'server/storefront.mjs')).href);
 const admin='compiled-legacy-admin-disposable-token',handler=createStorefrontHandler({store:f.app.store,adminToken:admin,publicBaseUrl:'https://compiled.example'});
 const server=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost'))){res.statusCode=404;res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const request=(route,body,authenticated=true)=>nativeFetch(`http://127.0.0.1:${server.address().port}${route}`,{method:body===undefined?'GET':'POST',headers:{host:'compiled.example','content-type':'application/json',...(authenticated?{authorization:`Bearer ${admin}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal((await request('/api/customize/admin/legacy-variant-capabilities',undefined,false)).status,403);assert.deepEqual(await(await request('/api/customize/admin/legacy-variant-capabilities')).json(),{version:1,legacyVariants:true});
 const definitions=legacyVariantDefinitions(f.product),binding={storeId:'shop',remoteProductId:f.remote.id};
 const response=await request('/api/customize/admin/import-publish',{product:{...f.product,artworkUrl:'/assets/catalog-0'},assets:{'catalog-0':{name:'source.png',dataUrl:'data:image/png;base64,'+f.bytes.toString('base64')}},shopifyVariants:{'1':definitions[0].id,'2':definitions[1].id},shopifyBinding:binding,storefrontOrigins:[]});assert.equal(response.status,201,await response.clone().text());const published=await response.json();
 assert.equal((await request('/api/customize/admin/activate-publication',{token:published.token,shopifyBinding:binding})).status,200);
 const template=await(await request(`/api/customize/template/${published.token}`,undefined,false)).json();assert.deepEqual(template.variants.map(item=>item.id),['1','2']);
 const snapshot=await request('/api/customize/snapshots',{token:published.token,variantId:'1',values:[{slotId:'name',value:'Ada'}]},false);assert.equal(snapshot.status,201,await snapshot.clone().text());const result=await snapshot.json();
 const preview=await request(new URL(result.previewUrl).pathname+new URL(result.previewUrl).search,undefined,false);assert.equal(preview.status,200);assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).format,'png');await f.preserved();
});


test('contradictory declared legacy option rejects before any Shopify mutation or checkpoint rewrite',async t=>{
 const f=await customizable(t),before=await f.app.store.get('remoteMaps','shop:legacy');f.remote.options[0].name='Title';
 const response=await f.sync();assert.equal(response.status,502,await response.clone().text());
 assert.equal(f.calls.some(call=>/PodStudio(ProductUpdate|VariantPrices|VariantCreate|Media|Stage)/.test(call.operation)),false);
 assert.deepEqual(await f.app.store.get('remoteMaps','shop:legacy'),before);await f.preserved();
});

test('actual startup migration retains captured legacy mapping/history/PNG but cannot adopt it as catalog variant proof',async t=>{
 const f=await customizable(t);assert.equal((await f.sync()).status,200);
 const mapping=await f.app.store.get('remoteMaps','shop:legacy'),raw=await f.app.store.get('products','legacy');
 const close=f.app.close;let closed=false;f.app.close=async()=>{if(!closed){await close();closed=true;}};await f.app.close();
 const restarted=await startServer({dataDir:f.dir,encrypt,decrypt});
 try {
  const migrated=await restarted.store.get('products','legacy');assert.ok(migrated.catalog,'startup retains the established legacy migration contract');
  assert.deepEqual((await restarted.store.get('remoteMaps','shop:legacy')).legacyVariantIds,mapping.legacyVariantIds);
  assert.deepEqual(await restarted.store.get('catalogBackups','history'),f.backup);
  const original=(await restarted.store.get('catalogBackups','catalog-v1')).products.find(item=>item.id==='legacy');assert.deepEqual(original,raw);
  assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);assert.deepEqual(await restarted.store.get('mockups','proof'),f.proof);
  assert.equal(await restarted.store.getSecret('store','shop'),'fixture-token');
  const publication=await f.request(restarted,'/api/customize/publish',{productId:'legacy',storeId:'shop'});assert.equal(publication.status,409,'catalog migration requires its own catalog variant sync, never legacy-ID adoption');
 } finally {await restarted.close();}
});
