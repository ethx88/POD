import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {storeCredentialIdentity} from '../server/shopify.mjs';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

async function fixture(t, persisted = false) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-customize-sync-'));
  const secure=persisted ? {encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()} : {};
  let app=await startServer({dataDir:dir,...secure});
  t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
  const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#19c8e5'}}).png().toBuffer();
  const artwork=await app.store.saveAsset({name:'design.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:artwork.url},{id:'product'});
  product.slots=[{id:'name',label:'Name',type:'text',required:false,maxLength:30,fontSize:20,x:.1,y:.1,width:.3,height:.1}];
  product.mockupIds=['approved'];
  await app.store.upsert('products',product);
  await app.store.upsert('mockups',{id:'approved',title:'Approved proof',createdAt:'2026-10-07T00:00:00.000Z',productId:product.id,status:'approved',imageUrl:artwork.url,
    templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(product)}});
  for(const id of ['a','b']) {
    await app.store.upsert('stores',{id,name:id,kind:'shopify',domain:`${id}.myshopify.com`});
    await app.store.setSecret('store',id,'disposable-shopify-test-token');
    await app.store.upsert('remoteMaps',{id:`${id}:product`,storeId:id,productId:product.id,remoteId:'gid://shopify/Product/123',status:'synced',catalogVariantIds:Object.fromEntries(product.catalog.variants.map((v,i)=>[v.id,`gid://shopify/ProductVariant/${100+i}`]))});
  }
  let synced=await completeProductSync(app.store,product,'a');synced=await completeProductSync(app.store,synced,'b');
  await app.store.setSecret('settings','storefront',JSON.stringify({url:'https://storefront.example',secret:'disposable-admin-token-for-local-tests-only'}));
  const original=globalThis.fetch, calls=[]; let readHook, publishHook, responseHook;
  const remoteProduct={id:'gid://shopify/Product/123',updatedAt:'2026-10-08T00:00:00Z', options:[{name:'Color'},{name:synced.catalog.typeSnapshot.sizeLabel}],variants:{nodes:synced.catalog.variants.filter(v=>v.enabled).map(v=>({id:'gid://shopify/ProductVariant/'+(100+synced.catalog.variants.indexOf(v)),selectedOptions:[{name:'Color',value:v.colorName},{name:synced.catalog.typeSnapshot.sizeLabel,value:v.sizeName}]})),pageInfo:{hasNextPage:false}}};
  const templateId = '00000000-0000-4000-8000-000000000026';
  globalThis.fetch=async(input,options)=>{
    const u=new URL(String(input));
    if(u.hostname==='storefront.example') {
      if(['/api/customize/admin/bridge-capabilities', '/api/customize/admin/import-attempt-capabilities'].includes(u.pathname)) {
        assert.equal(options.method, 'GET');
        assert.equal(options.headers.authorization, 'Bearer disposable-admin-token-for-local-tests-only');
        assert.equal(options.body, undefined);
        return Response.json(u.pathname.endsWith('/import-attempt-capabilities') ? {version:1,idempotentImport:true} : {version:2,topArtworkReferences:true});
      }
      const body=JSON.parse(options.body);
      if(u.pathname==='/api/customize/admin/activate-publication') {
        calls.push({kind:'activate',body});
        assert.equal(body.token,'a'.repeat(40));
        assert.equal(body.shopifyBinding.remoteProductId,'gid://shopify/Product/123');
        return Response.json({ok:true,version:1,shopifyBinding:body.shopifyBinding});
      }
      if(u.pathname==='/api/customize/admin/abandon-publication') {
        assert.equal(options.headers.authorization, 'Bearer disposable-admin-token-for-local-tests-only');
        assert.equal(body.templateId, templateId);
        assert.equal(body.token, 'a'.repeat(40));
        assert.equal(body.shopifyBinding.remoteProductId, 'gid://shopify/Product/123');
        assert.ok(['a', 'b'].includes(body.shopifyBinding.storeId));
        calls.push({kind:'abandon',body});
        return Response.json({ok:true,discarded:true,templateId});
      }
      calls.push({kind:'publish',body}); await publishHook?.();
      const token='a'.repeat(40);return Response.json({templateId,token,url:`https://storefront.example/customize/${token}`,registeredOrigins:body.storefrontOrigins,activationRequired:true,shopifyBinding:body.shopifyBinding});
    }
    if(u.hostname.endsWith('.myshopify.com')) {
      const body=JSON.parse(options.body);
      if(body.query.includes('PodStudioRemoteProduct')) {calls.push({kind:'read',body}); await readHook?.(); return responseHook ? responseHook(body) : Response.json({data:{product:remoteProduct}});}
      if(body.query.includes('PodStudioStorefrontOrigins')) {
        calls.push({kind:'origins',body});
        return Response.json({data:{shop:{myshopifyDomain:u.hostname,primaryDomain:{url:`https://${u.hostname.replace('.myshopify.com','.example')}`}}}});
      }
      calls.push({kind:'attach',body});
      return Response.json({data:{metafieldsSet:{metafields:[{id:'gid://shopify/Metafield/1'}],userErrors:[]}}});
    }
    return original(input,options);
  };
  t.after(()=>{globalThis.fetch=original;});
  const post=(route,body)=>fetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  return {get app(){return app;},async restart(){await app.close();app=await startServer({dataDir:dir,...secure});},synced,post,calls,remoteProduct,artwork,bytes, onRead: hook=>{readHook=hook;}, onPublish: hook=>{publishHook=hook;}, onResponse: hook=>{responseHook=hook;}};
}

for(const changed of ['added','removed','recreated'])test(`actual attachment rejects merchant ${changed} variant before publication or mutation`,async t=>{
 const f=await fixture(t),before=await f.app.store.get('products',f.synced.id),mapping=await f.app.store.get('remoteMaps','a:product');
 const historical={id:'prior-snapshot',kind:'snapshot',templateId:'prior-template',previewAssetId:f.artwork.id,template:{version:'old',product:structuredClone(before)}};await f.app.store.upsert('customizations',historical);
 if(changed==='added')f.remoteProduct.variants.nodes.push({id:'gid://shopify/ProductVariant/9999',selectedOptions:[{name:'Color',value:'Foreign'},{name:f.synced.catalog.typeSnapshot.sizeLabel,value:'Foreign'}]});
 if(changed==='removed')f.remoteProduct.variants.nodes.pop();
 if(changed==='recreated')f.remoteProduct.variants.nodes[0].id='gid://shopify/ProductVariant/9998';
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});
 assert.equal(response.status,409,await response.clone().text());
 assert.equal(f.calls.some(call=>['publish','attach','activate'].includes(call.kind)),false);
 assert.deepEqual(await f.app.store.get('products',before.id),before);assert.deepEqual(await f.app.store.get('remoteMaps',mapping.id),mapping);
 assert.deepEqual(await f.app.store.get('customizations',historical.id),historical);assert.deepEqual(await fs.readFile(f.artwork.path),f.bytes);
});
test('unchanged live variant IDs/options permit attachment even when remoteUpdatedAt alone changes',async t=>{
 const f=await fixture(t);f.remoteProduct.updatedAt='2026-10-08T12:00:00Z';f.remoteProduct.title='Merchant-only title';f.remoteProduct.variants.nodes[0].price='17.00';
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,200,await response.clone().text());
 assert.equal(f.calls.filter(call=>call.kind==='attach').length,1);
});

for (const changed of ['pair', 'options', 'duplicate-id', 'duplicate-options']) test(`actual attachment rejects merchant ${changed} shape with unchanged mapping records`, async t=>{
 const f=await fixture(t),before=await f.app.store.get('remoteMaps','a:product');
 if(changed==='pair')f.remoteProduct.variants.nodes[0].selectedOptions[0].value='Foreign';
 if(changed==='options')f.remoteProduct.options[0].name='Foreign';
 if(changed==='duplicate-id')f.remoteProduct.variants.nodes[1].id=f.remoteProduct.variants.nodes[0].id;
 if(changed==='duplicate-options')f.remoteProduct.variants.nodes[0].selectedOptions.push({...f.remoteProduct.variants.nodes[0].selectedOptions[0]});
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,409,await response.clone().text());
 assert.equal(f.calls.some(call=>['publish','attach','activate'].includes(call.kind)),false);assert.deepEqual(await f.app.store.get('remoteMaps',before.id),before);
});
for (const changed of ['proof','mapping','legacy-map','product','credential','persisted-credential','identity']) test(`held live remote read rejects concurrent ${changed} change before publication`,async t=>{
 const f=await fixture(t,changed==='persisted-credential');let once=false;
 f.onRead(async()=>{if(once)return;once=true;
  if(changed==='proof'){const proof=await f.app.store.get('mockups','approved');await f.app.store.upsert('mockups',{...proof,status:'draft'});}
  if(changed==='legacy-map'){const map=await f.app.store.get('remoteMaps','a:product');await f.app.store.upsert('remoteMaps',{...map,legacyVariantIds:{old:'gid://shopify/ProductVariant/9999'}});}
  if(changed==='mapping'){const map=await f.app.store.get('remoteMaps','a:product');await f.app.store.upsert('remoteMaps',{...map,remoteUpdatedAt:'2026-10-08T23:00:00Z'});}
  if(changed==='product'){const product=await f.app.store.get('products','product');await f.app.store.upsert('products',{...product,slots:[{...product.slots[0],label:'Changed'}]});}
  if(changed==='credential'||changed==='persisted-credential'){const store=await f.app.store.get('stores','a');const saved=await f.post('/api/records/stores',{...store,secret:'replacement-disposable-token'});assert.equal(saved.status,200,await saved.clone().text());}
  if(changed==='identity'){const store=await f.app.store.get('stores','a');await f.app.store.upsert('stores',{...store,domain:'replacement.myshopify.com'});}
 });
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,409,await response.clone().text());
 assert.equal(f.calls.some(call=>['publish','attach','activate'].includes(call.kind)),false);
});
test('merchant remote shape change during publication rejects before metafield and discards only staged token',async t=>{
 const f=await fixture(t);f.onPublish(()=>{f.remoteProduct.variants.nodes[0].id='gid://shopify/ProductVariant/9998';});
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,409,await response.clone().text());
 assert.equal(f.calls.filter(call=>call.kind==='publish').length,1);assert.equal(f.calls.some(call=>call.kind==='attach'),false);assert.equal(f.calls.some(call=>call.kind==='activate'),false);assert.equal(f.calls.filter(call=>call.kind==='abandon').length,1);
});

test('remote variant and selected-option ordering changes preserve exact identity mapping',async t=>{
 const f=await fixture(t);f.remoteProduct.variants.nodes.reverse();for(const variant of f.remoteProduct.variants.nodes)variant.selectedOptions.reverse();
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,200,await response.clone().text());
 assert.equal(f.calls.filter(call=>call.kind==='attach').length,1);assert.deepEqual(await fs.readFile(f.artwork.path),f.bytes);
});
test('attachment entry epoch rejects identical product and mapping ABA before any external request',async t=>{
 const f=await fixture(t),get=f.app.store.get;let held=false,enteredResolve,releaseResolve;
 const entered=new Promise(resolve=>enteredResolve=resolve),release=new Promise(resolve=>releaseResolve=resolve);
 f.app.store.get=async(collection,id)=>{const captured=await get(collection,id);if(!held&&collection==='products'&&id===f.synced.id){held=true;enteredResolve();await release;}return captured;};
 const pending=f.post('/api/stores/a/customize',{productId:f.synced.id});await entered;
 const old=await get('products',f.synced.id),mapping=await get('remoteMaps','a:product');
 await f.app.store.delete('products',old.id);await f.app.store.upsert('products',old);await f.app.store.upsert('remoteMaps',mapping);
 releaseResolve();const response=await pending;assert.equal(response.status,409,await response.clone().text());assert.equal(f.calls.length,0);
 assert.deepEqual(await get('products',old.id),old);assert.deepEqual(await get('remoteMaps',mapping.id),mapping);assert.deepEqual(await fs.readFile(f.artwork.path),f.bytes);
});

for (const malformed of ['missing','options','nodes']) test(`malformed remote ${malformed} response fails closed before publication`,async t=>{
 const f=await fixture(t);
 if(malformed==='missing')f.onResponse(()=>Response.json({data:{}}));
 if(malformed==='options')f.remoteProduct.options={name:'Color'};
 if(malformed==='nodes')f.remoteProduct.variants.nodes[0].selectedOptions=null;
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,502,await response.clone().text());assert.equal(f.calls.some(call=>['publish','attach','activate'].includes(call.kind)),false);
});
test('deleted mapped remote product fails closed before publication',async t=>{
 const f=await fixture(t);f.onResponse(()=>Response.json({data:{product:null}}));
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,409,await response.clone().text());assert.equal(f.calls.some(call=>['publish','attach','activate'].includes(call.kind)),false);
});
test('fully paginated live read rejects an added variant outside the first page before publication',async t=>{
 const f=await fixture(t);const nodes=structuredClone(f.remoteProduct.variants.nodes);
 f.onResponse(body=>Response.json({data:{product:{...f.remoteProduct,variants:body.variables.variantsAfter?{nodes:[{id:'gid://shopify/ProductVariant/9999',selectedOptions:[{name:'Color',value:'Foreign'},{name:f.synced.catalog.typeSnapshot.sizeLabel,value:'Foreign'}]}],pageInfo:{hasNextPage:false}}:{nodes,pageInfo:{hasNextPage:true,endCursor:'next-page'}}}}}));
 const response=await f.post('/api/stores/a/customize',{productId:f.synced.id});assert.equal(response.status,409,await response.clone().text());assert.equal(f.calls.filter(call=>call.kind==='read').length,2);assert.equal(f.calls.some(call=>['publish','attach','activate'].includes(call.kind)),false);
});

for (const persisted of [false,true]) test(`same-identity credential rotation fences captured work, preserves mapping and supports explicit clear (${persisted?'persisted':'session'})`,async t=>{
 const f=await fixture(t,persisted),store=await f.app.store.get('stores','a'),mapping=await f.app.store.get('remoteMaps','a:product'),product=await f.app.store.get('products','product');
 const captured=f.app.store.forStoreIdentity(store),version=f.app.store.mutationVersion();
 const rotated=await f.post('/api/records/stores',{...store,secret:'replacement-disposable-token'});assert.equal(rotated.status,200,await rotated.clone().text());
 assert.equal(f.app.store.mutationVersion(),version+1);assert.throws(()=>captured.assertStoreIdentity(),error=>error.status===409);
 assert.deepEqual(await f.app.store.get('remoteMaps',mapping.id),mapping);assert.deepEqual(await f.app.store.get('products',product.id),product);
 assert.equal(await f.app.store.getSecret('store','a'),'replacement-disposable-token');
 await f.restart();assert.deepEqual(await f.app.store.get('remoteMaps',mapping.id),mapping);assert.deepEqual(await f.app.store.get('products',product.id),product);assert.deepEqual(await fs.readFile(f.artwork.path),f.bytes);
 if(persisted)assert.equal(await f.app.store.getSecret('store','a'),'replacement-disposable-token');
 const afterRestart=await f.app.store.get('stores','a'),displayFence=f.app.store.forStoreIdentity(afterRestart),displayVersion=f.app.store.mutationVersion();
 const display=await f.post('/api/records/stores',{...afterRestart,name:'Display-only rename'});assert.equal(display.status,200,await display.clone().text());
 await f.app.store.updateCredentialStatus('stores','a',storeCredentialIdentity(afterRestart),{connected:true});assert.equal(f.app.store.mutationVersion(),displayVersion);displayFence.assertStoreIdentity();
 const beforeClear=await f.app.store.get('stores','a'),clearFence=f.app.store.forStoreIdentity(beforeClear);
 await f.app.store.upsertCredential('stores',beforeClear,{clearSecret:true,expectedRecord:beforeClear});
 assert.equal(f.app.store.mutationVersion(),displayVersion+1);assert.throws(()=>clearFence.assertStoreIdentity(),error=>error.status===409);assert.equal(await f.app.store.hasSecret('store','a'),false);assert.deepEqual(await f.app.store.get('remoteMaps',mapping.id),mapping);
});
