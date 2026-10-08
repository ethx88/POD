import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct,createProductType,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION,hasCatalogSnapshot} from '../shared/catalog.mjs';
import {syncShopifyProduct,reconcileShopifyProduct} from '../server/shopify.mjs';
import {createStorage} from '../server/storage.mjs';
const nativeFetch=globalThis.fetch;
const credentialCodec={encrypt:value=>Buffer.from(value).map(byte=>byte^73),decrypt:value=>Buffer.from(value).map(byte=>byte^73).toString('utf8')};
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-sync-owner-'));let app=await startServer({dataDir:dir,...credentialCodec});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const owner={id:'shop',name:'Shop',domain:'fixture.myshopify.com'};await app.store.upsert('stores',owner);await app.store.setSecret('store',owner.id,'disposable-token');
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#2468ac'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'art.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product={...createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'}),status:'ready'};await app.store.upsert('products',product);
 const proof={id:'proof',title:'Historical proof',productId:product.id,imageUrl:asset.url,status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(product)}};await app.store.upsert('mockups',proof);
 return {get app(){return app;},dir,owner,product,proof,asset,bytes,request:(route,body,method='POST')=>nativeFetch(`http://127.0.0.1:${app.port}${route}`,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),async restart(){await app.close();app=await startServer({dataDir:dir,...credentialCodec});}};
}
for(const mutation of ['delete','identical-recreate','edit','mapping-owner'])test(`first Shopify create cannot commit stale mapping after concurrent ${mutation}`,async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),operations=[];globalThis.fetch=async(url,options)=>{
  if(!String(url).startsWith('https://fixture.myshopify.com/'))return nativeFetch(url,options);
  const {query}=JSON.parse(options.body);operations.push(query.match(/(?:query|mutation)\s+(\w+)/)?.[1]);
  if(query.includes('PodStudioShopCurrency'))return Response.json({data:{shop:{currencyCode:'USD'}}});
  if(query.includes('PodStudioProductCreate')){entered.resolve();await release.promise;return Response.json({data:{productCreate:{product:{id:'gid://shopify/Product/1',title:'Remote',status:'DRAFT'},userErrors:[]}}});}
  if(query.includes('PodStudioRemoteProduct'))return Response.json({data:{product:null}});
  throw Error('Unexpected remote operation');
 };t.after(()=>{globalThis.fetch=nativeFetch;release.resolve();});
 const pending=f.request('/api/stores/shop/sync',{productId:f.product.id});await Promise.race([entered.promise,pending.then(async response=>{throw Error('Missing barrier '+response.status+' '+await response.text());})]);
 let winner=null,mapWinner=null;
 if(mutation==='delete'||mutation==='identical-recreate'){assert.equal((await f.request('/api/records/products/product',undefined,'DELETE')).status,200);if(mutation==='identical-recreate'){winner=structuredClone(f.product);await f.app.store.upsert('products',winner);}}
 if(mutation==='edit'){mapWinner=await f.app.store.get('remoteMaps','shop:product');winner={...f.product,title:'Concurrent title',revision:f.product.revision+1};await f.app.store.upsert('products',winner);}
 if(mutation==='mapping-owner'){winner=f.product;mapWinner={id:'shop:product',storeId:'shop',productId:'product',remoteId:'gid://shopify/Product/99',needsReconcile:true};await f.app.store.upsert('remoteMaps',mapWinner);}
 release.resolve();const response=await pending;assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),mapWinner);assert.equal(response.status,409);assert.deepEqual(await f.app.store.get('products',f.product.id),winner);assert.equal(operations.filter(name=>name==='PodStudioProductCreate').length,1);
 await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),mapWinner);assert.deepEqual(await f.app.store.get('products',f.product.id),winner);assert.deepEqual(await f.app.store.get('mockups',f.proof.id), ['delete','identical-recreate'].includes(mutation) ? null : f.proof);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);assert.ok(await f.app.store.assetById(f.asset.id));
});

function remoteFixture(t,{lostAck=false,holdCreate,releaseCreate,product}={}){
 const remotes=new Map(),operations=[],handles=[];let media,marker;
 globalThis.fetch=async(url,options)=>{
  if(String(url).startsWith('https://storage.googleapis.com/'))return new Response(null,{status:204});
  if(!String(url).startsWith('https://fixture.myshopify.com/'))return nativeFetch(url,options);
  const {query,variables}=JSON.parse(options.body);operations.push(query.match(/(?:query|mutation)\s+(\w+)/)?.[1]);
  if(query.includes('PodStudioShopCurrency'))return Response.json({data:{shop:{currencyCode:'USD'}}});
  if(query.includes('PodStudioRemoteProduct'))return Response.json({data:{product: variables.identifier.id?[...remotes.values()].find(p=>p.id===variables.identifier.id)||null:remotes.get(variables.identifier.handle)||null}});
  if(query.includes('PodStudioProductCreate')){
   handles.push(variables.product.handle);const remote={id:`gid://shopify/Product/${handles.length}`,title:variables.product.title,status:'DRAFT',handle:variables.product.handle,descriptionHtml:'',tags:[],updatedAt:'2026-10-08T00:00:00Z',options:variables.product.productOptions.map((option,index)=>({id:'gid://shopify/ProductOption/'+index,name:option.name,optionValues:option.values})),variants:{nodes:product.catalog.variants.filter(v=>v.enabled).map((v,index)=>({id:'gid://shopify/ProductVariant/'+index,price:String(v.price),selectedOptions:[{name:'Color',value:v.colorName},{name:product.catalog.typeSnapshot.sizeLabel,value:v.sizeName}]})),pageInfo:{hasNextPage:false}}};remotes.set(remote.handle,remote);
   if(holdCreate){holdCreate.resolve();await releaseCreate.promise;}
   if(lostAck&&handles.length===1)throw Error('Fixture lost create acknowledgement');return Response.json({data:{productCreate:{product:remote,userErrors:[]}}});
  }
  if(query.includes('PodStudioVariantPrices')||query.includes('PodStudioCatalogVariantUpdate')||query.includes('PodStudioCatalogFeaturedMedia'))return Response.json({data:{productVariantsBulkUpdate:{userErrors:[]}}});
  if(query.includes('PodStudioCatalogAppendMedia'))return Response.json({data:{productVariantAppendMedia:{userErrors:[]}}});
  if(query.includes('PodStudioStage')){marker=variables.input[0].filename;return Response.json({data:{stagedUploadsCreate:{stagedTargets:[{url:'https://storage.googleapis.com/upload',resourceUrl:'https://storage.googleapis.com/resource',parameters:[]}],userErrors:[]}}});}
  if(query.includes('PodStudioMedia')){media={id:'gid://shopify/MediaImage/1',status:'READY',originalSource:{url:'https://cdn.shopify.com/'+marker}};return Response.json({data:{productCreateMedia:{media:[media],userErrors:[]}}});}
  if(query.includes('PodStudioProductMedia'))return Response.json({data:{product:{media:{nodes:media?[media]:[],pageInfo:{hasNextPage:false}}}}});
  throw Error('Unexpected operation '+query);
 };t.after(()=>globalThis.fetch=nativeFetch);return {remotes,operations,handles};
}
test('lost first-create acknowledgement retries the durable same-owner handle once across SQLite restart',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{lostAck:true,product:f.product});assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,500);
 const pending=await f.app.store.get('remoteMaps','shop:product');assert.equal(pending.remoteId,undefined);assert.equal(pending.createAttempt.version,1);assert.ok(pending.handle.length<=255);assert.match(pending.handle,/[0-9a-f]{64}$/);await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);
 const response=await f.request('/api/stores/shop/sync',{productId:f.product.id});assert.equal(response.status,200,JSON.stringify({body:await response.clone().text(),map:await f.app.store.get('remoteMaps','shop:product'),operations:remote.operations}));const mapping=await f.app.store.get('remoteMaps','shop:product');assert.equal(remote.handles.length,1);assert.equal(mapping.handle,pending.handle);assert.deepEqual(mapping.createAttempt,pending.createAttempt);assert.equal(mapping.remoteId,'gid://shopify/Product/1');assert.equal((await f.app.store.get('products',f.product.id)).status,'synced');await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),mapping);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('delete and identical recreation retain uncertain remote listing but cannot adopt its owner or handle',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),remote=remoteFixture(t,{holdCreate:entered,releaseCreate:release,product:f.product});t.after(()=>release.resolve());const pending=f.request('/api/stores/shop/sync',{productId:f.product.id});await entered.promise;const first=await f.app.store.get('remoteMaps','shop:product');await f.app.store.delete('products',f.product.id);await f.app.store.upsert('products',f.product);release.resolve();assert.equal((await pending).status,409);assert.equal(await f.app.store.get('remoteMaps','shop:product'),null);assert.equal(await f.app.store.get('mockups',f.proof.id),null);await f.restart();
 await f.app.store.upsert('mockups',{...f.proof,id:'fresh-proof',templateRecipe:{...f.proof.templateRecipe,product:structuredClone(await f.app.store.get('products',f.product.id))}});
 const response=await f.request('/api/stores/shop/sync',{productId:f.product.id});assert.equal(response.status,200,await response.clone().text());const next=await f.app.store.get('remoteMaps','shop:product');assert.equal(remote.handles.length,2);assert.equal(remote.remotes.size,2,'already dispatched listing is retained, not rolled back');assert.notEqual(next.handle,first.handle);assert.notEqual(next.createAttempt.id,first.createAttempt.id);assert.equal(next.remoteId,'gid://shopify/Product/2');assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('pending mapping persist EIO restores disk and memory, with no create dispatch until retry',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{product:f.product}),rename=fs.rename;let failed=false;fs.rename=async(...args)=>{if(!failed&&String(args[1])===path.join(f.dir,'pod-studio.sqlite')){failed=true;throw Object.assign(Error('Fixture EIO'),{code:'EIO'});}return rename(...args);};let response;try{response=await f.request('/api/stores/shop/sync',{productId:f.product.id});}finally{fs.rename=rename;}
 assert.equal(response.status,500);assert.equal(remote.handles.length,0);assert.equal(await f.app.store.get('remoteMaps','shop:product'),null);assert.deepEqual(await f.app.store.get('products',f.product.id),f.product);
 const disk=await createStorage({dataDir:f.dir});assert.equal(await disk.get('remoteMaps','shop:product'),null);assert.deepEqual(await disk.get('products',f.product.id),f.product);await disk.close();
 await f.app.store.upsert('designs',{id:'recovery',title:'Unrelated acknowledged write'});await f.restart();assert.equal(await f.app.store.get('remoteMaps','shop:product'),null);assert.deepEqual(await f.app.store.get('mockups',f.proof.id),f.proof);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
 response=await f.request('/api/stores/shop/sync',{productId:f.product.id});assert.equal(response.status,200,await response.clone().text());assert.equal(remote.handles.length,1);const mapping=await f.app.store.get('remoteMaps','shop:product');assert.ok(mapping.createAttempt);assert.equal(remote.handles[0],mapping.handle);await f.restart();assert.equal((await f.app.store.get('remoteMaps','shop:product')).handle,mapping.handle);
});
test('malformed pending ownership fails closed before external work and preserves the raw checkpoint',async t=>{
 const f=await fixture(t);let calls=0;globalThis.fetch=async()=>{calls++;throw Error('Unexpected transport');};t.after(()=>globalThis.fetch=nativeFetch);
 for(const patch of [{},{createAttempt:{version:1,id:'x'.repeat(36),productFingerprint:'fake'}},{createAttempt:{version:1,id:'00000000-0000-0000-0000-000000000000',productFingerprint:'fake'}}]){const map={id:'shop:product',storeId:'shop',productId:'product',handle:'old-handle',...patch};await f.app.store.upsert('remoteMaps',map);assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,409);assert.deepEqual(await f.app.store.get('remoteMaps',map.id),map);}assert.equal(calls,0);
});
test('checkpoint own epoch captured before persistence cannot absorb a concurrent product edit before dispatch',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{product:f.product}),commit=f.app.store.commitProductMapping;let once=false;const edited={...f.product,title:'Changed while acknowledging checkpoint'};f.app.store.commitProductMapping=async(...args)=>{const saved=await commit(...args);if(!once){once=true;await f.app.store.upsert('products',edited);}return saved;};const response=await f.request('/api/stores/shop/sync',{productId:f.product.id});assert.equal(response.status,409);assert.equal(remote.handles.length,0);assert.deepEqual(await f.app.store.get('products',f.product.id),edited);assert.equal((await f.app.store.get('remoteMaps','shop:product')).remoteId,undefined);
});
test('mapping SQL serialization failure does not mutate the checkpoint or epoch',async t=>{
 const f=await fixture(t),epoch=f.app.store.mutationVersion(),map={id:'shop:product',storeId:'shop',productId:'product'};map.self=map;await assert.rejects(f.app.store.commitProductMapping(map,null,f.product,{expectedMutationVersion:epoch}),/circular/i);assert.equal(f.app.store.mutationVersion(),epoch);assert.equal(await f.app.store.get('remoteMaps',map.id),null);assert.deepEqual(await f.app.store.get('products',f.product.id),f.product);
});
test('malformed truthy catalog gets repair-only API and direct preflight before transport without changing raw history',async t=>{
 const f=await fixture(t),raw=structuredClone(f.product);raw.catalog.typeSnapshot.colors={};await f.app.store.upsert('products',raw);let calls=0;globalThis.fetch=async()=>{calls++;throw Error('Unexpected transport');};t.after(()=>globalThis.fetch=nativeFetch);
 for(const route of ['sync','reconcile']){const response=await f.request(`/api/stores/shop/${route}`,{productId:raw.id});assert.equal(response.status,400);assert.match((await response.json()).error,/catalog.*repair|catalog.*sửa/i);}
 for(const operation of [syncShopifyProduct,reconcileShopifyProduct])await assert.rejects(operation(f.owner,raw,f.app.store),error=>error.status===400&&/catalog/i.test(error.message));assert.equal(calls,0);assert.deepEqual(await f.app.store.get('products',raw.id),raw);await f.restart();assert.deepEqual(await f.app.store.get('products',raw.id),raw);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('actual SyncDraftModal offers malformed Ready catalog only for repair and blocks sync/reconcile callbacks',async()=>{
 const source=await fs.readFile(new URL('../src/pages/Connections.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('Connections',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),names=['approvedCount','productCanSync','productNeedsCatalogRepair','productEligibleForSync','SyncDraftModal'];
 const text=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text)||ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>names.includes(item.name.getText(ast)))).map(node=>node.getText(ast)).join('\n').replace('export function SyncDraftModal','function SyncDraftModal');
 const p={id:'bad',title:'Raw product',price:25,status:'ready',catalog:{typeSnapshot:{colors:{}}}},before=structuredClone(p),state={products:[p],mockups:[{productId:p.id,status:'approved'}]};let calls=0;
 const args={React:{createElement:(type,props,...children)=>({type,props:props||{},children})},useStudio:()=>({state,notify:()=>{},goto:()=>{}}),useState:initial=>[typeof initial==='function'?initial():initial,()=>{}],window:{location:{hash:'#stores?product=bad'}},hasCatalogSnapshot,Modal:'Modal',api:async()=>{calls++;},Submit:'Submit'};
 const code=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText,render=Function(...Object.keys(args),code+';return SyncDraftModal;')(...Object.values(args)),tree=render({store:{id:'shop',domain:'fixture.myshopify.com'},onClose:()=>{}});
 function all(node){return !node||typeof node!=='object'?[]:[node,...(node.children||[]).flat(Infinity).flatMap(all)];}const nodes=all(tree);assert.ok(nodes.some(node=>node.props.role==='alert'));assert.equal(nodes.find(node=>node.type==='option'&&node.props.value==='bad').props.disabled,true);await nodes.find(node=>node.type==='form').props.onSubmit({preventDefault:()=>{}});const reconcile=nodes.find(node=>node.type==='button'&&JSON.stringify(node.children).includes('Kiểm tra thay đổi'));assert.equal(reconcile.props.disabled,true);assert.equal(calls,0);assert.deepEqual(p,before);
});

test('credential await cannot dispatch submitted product after concurrent deletion and identical recreation',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),read=f.app.store.getSecret;let calls=0,once=false;
 f.app.store.getSecret=async(...args)=>{const value=await read(...args);if(!once){once=true;entered.resolve();await release.promise;}return value;};
 globalThis.fetch=async()=>{calls++;throw Error('Unexpected stale dispatch');};t.after(()=>{globalThis.fetch=nativeFetch;release.resolve();});
 const pending=f.request('/api/stores/shop/sync',{productId:f.product.id});await Promise.race([entered.promise,pending.then(async response=>{throw Error('Missing credential barrier '+response.status+' '+await response.text());})]);
 await f.app.store.delete('products',f.product.id);await f.app.store.upsert('products',f.product);release.resolve();assert.equal((await pending).status,409);assert.equal(calls,0);assert.equal(await f.app.store.get('remoteMaps','shop:product'),null);await f.restart();assert.deepEqual(await f.app.store.get('products',f.product.id),f.product);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('route captures mutation epoch before a held product read and cannot absorb the winning edit',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),read=f.app.store.get;let calls=0,once=false;
 f.app.store.get=async(collection,id)=>{const value=await read(collection,id);if(collection==='products'&&id===f.product.id&&!once){once=true;entered.resolve();await release.promise;}return value;};
 globalThis.fetch=async()=>{calls++;throw Error('Unexpected stale dispatch');};t.after(()=>{globalThis.fetch=nativeFetch;release.resolve();});
 const pending=f.request('/api/stores/shop/sync',{productId:f.product.id});await entered.promise;const winner={...f.product,title:'Concurrent first-read winner'};await f.app.store.upsert('products',winner);release.resolve();assert.equal((await pending).status,409);assert.equal(calls,0);assert.deepEqual(await f.app.store.get('products',f.product.id),winner);assert.equal(await f.app.store.get('remoteMaps','shop:product'),null);
});
