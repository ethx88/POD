import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-customize-sync-'));
  const app=await startServer({dataDir:dir});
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
  const original=globalThis.fetch, calls=[];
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
      calls.push({kind:'publish',body});
      const token='a'.repeat(40);return Response.json({templateId,token,url:`https://storefront.example/customize/${token}`,registeredOrigins:body.storefrontOrigins,activationRequired:true,shopifyBinding:body.shopifyBinding});
    }
    if(u.hostname.endsWith('.myshopify.com')) {
      const body=JSON.parse(options.body);
      if(body.query.includes('PodStudioRemoteProduct')) return Response.json({data:{product:{id:'gid://shopify/Product/123',options:[{name:'Color'},{name:synced.catalog.typeSnapshot.sizeLabel}],variants:{nodes:synced.catalog.variants.filter(v=>v.enabled).map(v=>({id:'gid://shopify/ProductVariant/'+(100+synced.catalog.variants.indexOf(v)),selectedOptions:[{name:'Color',value:v.colorName},{name:synced.catalog.typeSnapshot.sizeLabel,value:v.sizeName}]})),pageInfo:{hasNextPage:false}}}}});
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
  return {app,synced,post,calls};
}

test('unchanged and slot-only Customize saves retain synced listing proof and attach successfully',async t=>{
  const {app,synced,post,calls}=await fixture(t);
  let product=synced;
  for(const slots of [product.slots,[{...product.slots[0],label:'Tên người nhận',x:.2}]]) {
    const response=await post('/api/records/products',{...product,slots});
    assert.equal(response.status,200);product=await response.json();
    assert.equal(product.status,'synced');assert.equal(catalogSyncFingerprint(product),catalogSyncFingerprint(synced));
    for(const store of ['a','b']) {
      const attached=await post(`/api/stores/${store}/customize`,{productId:product.id});
      assert.equal(attached.status,200,await attached.clone().text());
    }
  }
  assert.equal(calls.filter(c=>c.kind==='publish').length,4);
  assert.equal(calls.filter(c=>c.kind==='origins').length,4);
  assert.equal(calls.filter(c=>c.kind==='attach').length,4);
  assert.equal(calls.filter(c=>c.kind==='activate').length,4);
  assert.deepEqual(calls.map(c=>c.kind),Array(4).fill(['origins','publish','attach','activate']).flat());
  assert.deepEqual(calls.findLast(c=>c.kind==='publish').body.product.slots,product.slots);
  const mapping=await app.store.get('remoteMaps','a:product');assert.equal(mapping.localProductFingerprint,catalogSyncFingerprint(product));
  const stale=await post('/api/records/products',synced);assert.equal(stale.status,409,'slot saves still use revision CAS');
});

test('Customize slots cannot preserve sync when any listing content changes or status is forged',async t=>{
  const {app,synced,post,calls}=await fixture(t);
  const changed={...synced,title:'Listing changed',slots:[{...synced.slots[0],label:'Changed slot'}]};
  const saved=await (await post('/api/records/products',changed)).json();assert.equal(saved.status,'draft');
  assert.equal((await post('/api/stores/a/customize',{productId:saved.id})).status,409);assert.equal(calls.length,0);
  const forged=await (await post('/api/records/products',{...saved,status:'synced'})).json();assert.equal(forged.status,'draft');
  assert.equal((await app.store.get('products',saved.id)).status,'draft');
});

for (const phase of ['origins', 'publish', 'attach', 'activate']) {
  test(`customizer attachment fails closed when the last proof is revoked during ${phase}`, async t => {
    const {app, synced, post, calls} = await fixture(t);
    const transport = globalThis.fetch;
    let revoked = false;
    globalThis.fetch = async (input, options) => {
      const url = new URL(String(input));
      const body = options?.body ? JSON.parse(options.body) : {};
      const currentPhase = url.hostname === 'storefront.example'
        ? (url.pathname.includes('activate-publication') ? 'activate' : url.pathname === '/api/customize/admin/import-publish' && options?.method === 'POST' && options.headers.authorization === 'Bearer disposable-admin-token-for-local-tests-only' ? 'publish' : '')
        : url.hostname.endsWith('.myshopify.com') ? (body.query?.includes('PodStudioStorefrontOrigins') ? 'origins' : body.query?.includes('mutation PodStudioCustomizer') ? 'attach' : '') : '';
      if (!revoked && currentPhase === phase) {
        revoked = true;
        const mockup = await app.store.get('mockups', 'approved');
        const response = await post('/api/records/mockups', {...mockup, status: 'draft'});
        assert.equal(response.status, 200);
      }
      return transport(input, options);
    };
    const response = await post('/api/stores/a/customize', {productId: synced.id});
    assert.equal(response.status, 409, await response.clone().text());
    assert.equal(revoked, true);
    assert.equal((await app.store.get('mockups', 'approved')).status, 'draft');
    const expected = ['origins', 'publish', 'attach', 'activate'].slice(0, ['origins', 'publish', 'attach', 'activate'].indexOf(phase) + 1);
    if (phase === 'publish') expected.push('abandon');
    assert.deepEqual(calls.map(call => call.kind), expected, 'no subsequent remote operation or retry may claim success after losing proof');
    const demoted = await app.store.get('products', synced.id);
    assert.equal(demoted.status, 'draft');
    assert.equal(demoted.revision, synced.revision + 1, 'proof revocation atomically demotes the product before attachment continues');
  });
}

for (const change of ['product-slots', 'mapping-product', 'mapping-variants']) {
  test(`customizer attachment rechecks ${change} after awaited origins without publishing a stale snapshot`, async t => {
    const {app, synced, post, calls} = await fixture(t);
    const transport = globalThis.fetch;
    let changed = false;
    globalThis.fetch = async (input, options) => {
      const url = new URL(String(input));
      const body = options?.body ? JSON.parse(options.body) : {};
      if (!changed && url.hostname === 'a.myshopify.com' && body.query?.includes('PodStudioStorefrontOrigins')) {
        changed = true;
        if (change === 'product-slots') {
          const response = await post('/api/records/products', {...synced, slots: [{...synced.slots[0], label: 'Newer slot'}]});
          assert.equal(response.status, 200);
          assert.equal((await response.json()).status, 'synced', 'a slots-only edit preserves listing sync but supersedes the captured publication');
        } else {
          const mapping = await app.store.get('remoteMaps', 'a:product');
          if (change === 'mapping-product') mapping.remoteId = 'gid://shopify/Product/456';
          else mapping.catalogVariantIds = {...mapping.catalogVariantIds, [synced.catalog.variants[0].id]: 'gid://shopify/ProductVariant/999'};
          await app.store.upsert('remoteMaps', mapping);
        }
      }
      return transport(input, options);
    };
    const response = await post('/api/stores/a/customize', {productId: synced.id});
    assert.equal(response.status, 409, await response.clone().text());
    assert.equal(changed, true);
    assert.deepEqual(calls.map(call => call.kind), ['origins']);
  });
}

test('internal approval await rechecks proof captured before revocation and never dispatches activation', async t => {
  const {app, synced, post, calls} = await fixture(t);
  const list = app.store.list.bind(app.store);
  let revoked = false, postAttachReads = 0;
  app.store.list = async collection => {
    const captured = await list(collection);
    if (!revoked && collection === 'mockups' && calls.at(-1)?.kind === 'attach' && ++postAttachReads === 2) {
      revoked = true;
      const proof = await app.store.get('mockups', 'approved');
      await app.store.upsert('mockups', {...proof, status: 'draft'});
    }
    return captured;
  };
  const response = await post('/api/stores/a/customize', {productId: synced.id});
  assert.equal(response.status, 409);
  assert.equal(revoked, true);
  assert.deepEqual(calls.map(call => call.kind), ['origins', 'publish', 'attach']);
});

test('internal approval asset await rechecks product revision before publishing captured slots', async t => {
  const {app, synced, post, calls} = await fixture(t);
  const assetById = app.store.assetById.bind(app.store);
  let changed = false;
  app.store.assetById = async id => {
    if (!changed && calls.at(-1)?.kind === 'origins') {
      changed = true;
      const response = await post('/api/records/products', {...synced, slots: [{...synced.slots[0], label: 'Changed during approval guard'}]});
      assert.equal(response.status, 200);
    }
    return assetById(id);
  };
  const response = await post('/api/stores/a/customize', {productId: synced.id});
  assert.equal(response.status, 409);
  assert.equal(changed, true);
  assert.deepEqual(calls.map(call => call.kind), ['origins']);
});

test('publication dispatch checks proof mutation after its internal artwork bridge await', async t => {
  const {app, synced, post, calls} = await fixture(t);
  const assetById = app.store.assetById.bind(app.store);
  let reads = 0, revoked = false;
  app.store.assetById = async id => {
    const asset = await assetById(id);
    if (++reads === 3) {
      const proof = await app.store.get('mockups', 'approved');
      await app.store.upsert('mockups', {...proof, status: 'draft'});
      revoked = true;
    }
    return asset;
  };
  const response = await post('/api/stores/a/customize', {productId: synced.id});
  assert.equal(response.status, 409);
  assert.equal(revoked, true);
  assert.deepEqual(calls.map(call => call.kind), ['origins']);
});

test('Shopify dispatch checks proof mutation after its internal credential await', async t => {
  const {app, synced, post, calls} = await fixture(t);
  const getSecret = app.store.getSecret.bind(app.store);
  let revoked = false;
  app.store.getSecret = async (scope, id) => {
    const secret = await getSecret(scope, id);
    if (!revoked && scope === 'store' && id === 'a' && calls.at(-1)?.kind === 'publish') {
      const proof = await app.store.get('mockups', 'approved');
      await app.store.upsert('mockups', {...proof, status: 'draft'});
      revoked = true;
    }
    return secret;
  };
  const response = await post('/api/stores/a/customize', {productId: synced.id});
  assert.equal(response.status, 409);
  assert.equal(revoked, true);
  assert.deepEqual(calls.map(call => call.kind), ['origins', 'publish', 'abandon']);
  assert.equal(calls.filter(call => call.kind === 'attach').length, 0, 'the rejected dispatch creates no Shopify metafield reference');
});
