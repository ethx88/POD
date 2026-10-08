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
import {countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';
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
function remoteFixture(t,{lostAck=false,holdCreate,releaseCreate,product}={}){
 const remotes=new Map(),operations=[],handles=[];let media,marker;
 globalThis.fetch=async(url,options)=>{
  if(String(url).startsWith('https://storage.googleapis.com/'))return new Response(null,{status:204});
  if(!String(url).startsWith('https://fixture.myshopify.com/'))return nativeFetch(url,options);
  const {query,variables}=JSON.parse(options.body);operations.push(query.match(/(?:query|mutation)\s+(\w+)/)?.[1]);
  if(query.includes('PodStudioShopCurrency'))return Response.json({data:{shop:{currencyCode:'USD'}}});
  if(query.includes('PodStudioRemoteProduct'))return Response.json({data:{product: variables.identifier.id?[...remotes.values()].find(p=>p.id===variables.identifier.id)||null:remotes.get(variables.identifier.handle)||null}});
  if(query.includes('PodStudioProductUpdate')){const remote=[...remotes.values()].find(item=>item.id===variables.product.id);Object.assign(remote,variables.product);return Response.json({data:{productUpdate:{product:remote,userErrors:[]}}});}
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

test('pending create after a local edit can be explicitly recovered after SQLite restart',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{product:f.product}),commit=f.app.store.commitProductMapping;let once=false;
 const edited={...f.product,title:'Edited before first dispatch'};
 f.app.store.commitProductMapping=async(...args)=>{const saved=await commit(...args);if(!once){once=true;await f.app.store.upsert('products',edited);}return saved;};
 assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,409);assert.equal(remote.handles.length,0);
 const pending=await f.app.store.get('remoteMaps','shop:product');assert.ok(pending.createAttempt);await f.restart();
 assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,409);
 const response=await f.request('/api/stores/shop/reconcile',{productId:f.product.id,recoverPendingCreate:true});
 assert.equal(response.status,200,await response.clone().text());
 const next=await f.app.store.get('remoteMaps','shop:product');assert.equal(next.remoteId,undefined);assert.notEqual(next.createAttempt.id,pending.createAttempt.id);
 assert.deepEqual(await f.app.store.get('products',f.product.id),edited);assert.deepEqual(await f.app.store.get('mockups',f.proof.id),f.proof);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});

test('lost create ACK and local edit recover the stored owned listing without another create',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{lostAck:true,product:f.product});assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,500);
 const pending=await f.app.store.get('remoteMaps','shop:product'),edited={...f.product,title:'Edited after uncertain create'};await f.app.store.upsert('products',edited);await f.restart();
 assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,409);
 const response=await f.request('/api/stores/shop/reconcile',{productId:f.product.id,recoverPendingCreate:true});assert.equal(response.status,200,await response.clone().text());
 const adopted=await f.app.store.get('remoteMaps','shop:product');assert.equal(adopted.remoteId,'gid://shopify/Product/1');assert.equal(adopted.handle,pending.handle);assert.deepEqual(adopted.createAttempt,pending.createAttempt);assert.equal(adopted.syncInProgress,true);assert.equal(adopted.needsReconcile,true);assert.equal(remote.handles.length,1);
 assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,409);assert.equal((await f.request('/api/stores/shop/reconcile',{productId:f.product.id,expectedRemoteUpdatedAt:adopted.remoteUpdatedAt})).status,200);assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,200);assert.equal(remote.handles.length,1);await f.restart();assert.equal((await f.app.store.get('remoteMaps','shop:product')).remoteId,adopted.remoteId);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});

for(const mode of ['lookup-error','missing-product','malformed-page','wrong-handle','malformed-owner','concurrent-edit','same-id-recreate'])test(`pending recovery keeps ownership fail closed on ${mode}`,async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{lostAck:true,product:f.product});assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,500);
 let pending=await f.app.store.get('remoteMaps','shop:product');const edited={...f.product,title:'New local content'};await f.app.store.upsert('products',edited);
 if(mode==='malformed-owner'){pending={...pending,createAttempt:{...pending.createAttempt,productFingerprint:'bad'}};await f.app.store.upsert('remoteMaps',pending);}
 const fetch=globalThis.fetch;let reads=0;globalThis.fetch=async(url,options)=>{
  if(String(url).startsWith('https://fixture.myshopify.com/')&&JSON.parse(options.body).query.includes('PodStudioRemoteProduct')){
   reads++;if(mode==='missing-product')return Response.json({data:{}});if(mode==='malformed-page')return Response.json({data:{product:{...remote.remotes.get(pending.handle),variants:{nodes:[]}}}});if(mode==='lookup-error')return Response.json({errors:[{message:'Fixture unavailable'}]});
   if(mode==='concurrent-edit')await f.app.store.upsert('products',{...edited,title:'Concurrent winner'});
   if(mode==='same-id-recreate'){await f.app.store.delete('products',edited.id);await f.app.store.upsert('products',edited);await f.app.store.upsert('remoteMaps',pending);}
   if(mode==='wrong-handle')return Response.json({data:{product:{...remote.remotes.get(pending.handle),handle:'merchant-owned-handle'}}});
  }return fetch(url,options);
 };
 const response=await f.request('/api/stores/shop/reconcile',{productId:f.product.id,recoverPendingCreate:true});assert.notEqual(response.status,200);assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);assert.equal(remote.handles.length,1);if(mode==='malformed-owner')assert.equal(reads,0);
 await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});

test('pending inspection is read only and absent recovery persistence EIO restores the exact checkpoint',async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{lostAck:true,product:f.product});assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,500);
 remote.remotes.clear();const pending=await f.app.store.get('remoteMaps','shop:product'),edited={...f.product,title:'Edited pending'};await f.app.store.upsert('products',edited);
 const check=await f.request('/api/stores/shop/reconcile',{productId:f.product.id});assert.equal(check.status,200);assert.equal((await check.json()).pendingCreate,true);assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);
 const rename=fs.rename;let once=false;fs.rename=async(...args)=>{if(!once&&String(args[1])===path.join(f.dir,'pod-studio.sqlite')){once=true;throw Object.assign(Error('Fixture EIO'),{code:'EIO'});}return rename(...args);};
 try{assert.equal((await f.request('/api/stores/shop/reconcile',{productId:f.product.id,recoverPendingCreate:true})).status,500);}finally{fs.rename=rename;}
 assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);await f.app.store.upsert('designs',{id:'unrelated',title:'ACK'});await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);
 assert.equal((await f.request('/api/stores/shop/reconcile',{productId:f.product.id,recoverPendingCreate:true})).status,200);const next=await f.app.store.get('remoteMaps','shop:product');assert.notEqual(next.handle,pending.handle);assert.equal(remote.handles.length,1);assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,200);assert.equal(remote.handles.length,2);
});

test('actual SyncDraftModal exposes an explicit pending recovery followed by remote confirmation',async t=>{
 const source=await fs.readFile(new URL('../src/pages/Connections.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('Connections',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),names=['approvedCount','productCanSync','productNeedsCatalogRepair','productEligibleForSync','SyncDraftModal'];
 const text=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text)||ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>names.includes(item.name.getText(ast)))).map(node=>node.getText(ast)).join('\n').replace('export function SyncDraftModal','function SyncDraftModal');
 const f=await fixture(t),product=f.product,state={products:[product],mockups:[f.proof]};let slots=[],cursor=0,calls=[],refreshes=0;
 const args={React:{createElement:(type,props,...children)=>({type,props:props||{},children})},useStudio:()=>({state,notify:()=>{},refresh:async()=>{refreshes++;}}),useState:initial=>{const id=cursor++;if(!(id in slots))slots[id]=typeof initial==='function'?initial():initial;return[slots[id],value=>{slots[id]=value;}];},window:{location:{hash:'#stores?product=product'}},hasCatalogSnapshot,countCurrentApprovedMockups,Modal:'Modal',dateTimeLabel:value=>value,api:async(route,body)=>{calls.push(body);return body.recoverPendingCreate?{localTitle:'Local',remoteTitle:'Remote',remoteUpdatedAt:'stamp',requiresRemoteConfirmation:true,pendingCreate:false}:{localTitle:'Local',remoteTitle:'Remote',remoteUpdatedAt:'stamp',pendingCreate:true,recoverable:true};}};
 const code=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText,component=Function(...Object.keys(args),code+';return SyncDraftModal;')(...Object.values(args));
 const all=node=>!node||typeof node!=='object'?[]:[node,...(node.children||[]).flat(Infinity).flatMap(all)];const render=()=>{cursor=0;return all(component({store:{id:'shop',domain:'fixture.myshopify.com'},onClose:()=>{}}));};
 await render().find(node=>node.type==='button'&&JSON.stringify(node.children).includes('Kiểm tra thay đổi')).props.onClick();assert.deepEqual(calls,[{productId:'product'}]);
 await render().find(node=>node.type==='button'&&JSON.stringify(node.children).includes('Khôi phục lần tạo')).props.onClick();assert.deepEqual(calls[1],{productId:'product',recoverPendingCreate:true});
 await render().find(node=>node.type==='button'&&JSON.stringify(node.children).includes('Xác nhận dùng bản local')).props.onClick();assert.deepEqual(calls[2],{productId:'product',expectedRemoteUpdatedAt:'stamp'});assert.equal(refreshes,2);assert.equal(calls.some(body=>Object.hasOwn(body,'publish')),false);
});

for(const mode of ['shape-mismatch','identity-change','pre-entry-aba'])test(`pending recovery preserves raw checkpoint on ${mode}`,async t=>{
 const f=await fixture(t),remote=remoteFixture(t,{lostAck:true,product:f.product});assert.equal((await f.request('/api/stores/shop/sync',{productId:f.product.id})).status,500);
 const pending=await f.app.store.get('remoteMaps','shop:product');
 if(mode==='shape-mismatch')remote.remotes.get(pending.handle).options=[{name:'Foreign option',optionValues:[{name:'Merchant'}]}];
 let restore=()=>{};
 if(mode==='pre-entry-aba'){
  const read=f.app.store.get;let once=false;f.app.store.get=async(...args)=>{const value=await read(...args);if(args[0]==='products'&&!once){once=true;await f.app.store.delete('products',f.product.id);await f.app.store.upsert('products',f.product);await f.app.store.upsert('remoteMaps',pending);}return value;};restore=()=>{f.app.store.get=read;};
 }
 if(mode==='identity-change'){
  const fetch=globalThis.fetch;globalThis.fetch=async(url,options)=>{if(String(url).startsWith('https://fixture.myshopify.com/')&&JSON.parse(options.body).query.includes('PodStudioRemoteProduct'))await f.app.store.upsert('stores',{...f.owner,domain:'different.myshopify.com'});return fetch(url,options);};
 }
 const response=await f.request('/api/stores/shop/reconcile',{productId:f.product.id,recoverPendingCreate:true});restore();assert.equal(response.status,409);assert.equal(remote.handles.length,1);assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps','shop:product'),pending);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
