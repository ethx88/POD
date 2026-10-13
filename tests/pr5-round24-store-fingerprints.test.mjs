import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {publishRemoteTemplate} from '../server/storefront.mjs';
import sharp from 'sharp';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round24-store-fingerprint-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ffffff'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'approved.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
  product.status = 'ready';
  await app.store.upsert('products', product);
  await app.store.upsert('mockups', {id: 'approved', productId: product.id, status: 'approved', imageUrl: asset.url,
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}});
  for (const id of ['a', 'b']) {
    await app.store.upsert('stores', {id, name: id, kind: 'shopify', domain: `${id}.myshopify.com`});
    await app.store.upsert('remoteMaps', {id: `${id}:product`, storeId: id, productId: product.id, remoteId: 'gid://shopify/Product/123', status: 'synced'});
  }
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://storefront.example', secret: 'disposable-admin-token-for-local-tests-only'}));
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route, body) => fetch(base + route, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  return {app, product, post, state: () => fetch(base + '/api/state').then(response => response.json())};
}


test('editing only store B override preserves store A current evidence and global synced readiness', async t => {
  const f=await fixture(t);
  f.product.storeOverrides={a:{currency:'USD',title:'A title',prices:{}},b:{currency:'USD',title:'B title',prices:{}}};
  await f.app.store.upsert('products',f.product);
  let synced=await completeProductSync(f.app.store,f.product,'a');synced=await completeProductSync(f.app.store,synced,'b');
  const beforeA=await f.app.store.get('remoteMaps','a:product');
  const edit=structuredClone(synced);edit.storeOverrides.b.title='B changed';edit.storeOverrides.b.prices[edit.catalog.variants[0].id]=32;
  const response=await f.post('/api/records/products',edit);assert.equal(response.status,200);const saved=await response.json();
  const summaries=(await f.state()).listingSummaries;
  assert.equal(summaries.find(s=>s.storeId==='a').status,'synced');
  assert.equal(summaries.find(s=>s.storeId==='b').status,'outdated');
  assert.equal(saved.status,'synced');assert.deepEqual(await f.app.store.get('remoteMaps','a:product'),beforeA);
  assert.equal(catalogSyncFingerprint(saved,'a'),catalogSyncFingerprint(synced,'a'));
  assert.notEqual(catalogSyncFingerprint(saved,'b'),catalogSyncFingerprint(synced,'b'));
});

const secret="publication-fixture-admin-token-32-characters";
const binding={storeId:"shop",remoteProductId:"gid://shopify/Product/1"};
async function publicationFixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pod-publication-'));
  const remote = await startStorefrontServer({dataDir: path.join(root, 'remote'), port: 0, publicBaseUrl: 'https://publication.example', adminToken: secret, encryptionKey: 'ab'.repeat(32)});
  const app = await startServer({dataDir: path.join(root, 'desktop')});
  const nativeFetch = globalThis.fetch;
  const base = `http://127.0.0.1:${app.port}`, remoteBase = `http://127.0.0.1:${remote.port}`;
  let failMetafield = false, loseActivation = 0, failBeforeActivation = 0, drift = false, legacy = false, metafieldBarrier, activationResponse;
  const operations = [], attachmentReads = [], activationTokens = [], metafieldTokens = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://publication.example/')) {
      const isActivation = String(url).endsWith('/activate-publication');
      if (isActivation) {
        operations.push('activate'); activationTokens.push(JSON.parse(options.body).token);
        if (failBeforeActivation > 0) {failBeforeActivation--; throw new Error('Fixture transport failed before activation reached remote');}
        if (activationResponse) return activationResponse();
      }
      const response = await nativeFetch(String(url).replace('https://publication.example', remoteBase), options);
      if (String(url).endsWith('/import-publish')) {
        operations.push('publish');
        if (drift) {const mapping = await app.store.get('remoteMaps', 'shop:product'); await app.store.upsert('remoteMaps', {...mapping, remoteId: 'gid://shopify/Product/2'});}
        if (legacy) {const value = await response.json(); delete value.activationRequired; return Response.json(value, {status: response.status});}
      }
      if (isActivation && loseActivation > 0) {loseActivation--; throw new Error('Fixture lost activation response');}
      return response;
    }
    if (String(url).startsWith('https://fixture.myshopify.com/')) {
      const {query} = JSON.parse(options.body);
      if (query.includes('PodStudioStorefrontOrigins')) return Response.json({data: {shop: {myshopifyDomain: 'fixture.myshopify.com', primaryDomain: {url: 'https://fixture.example'}}}});
      if (query.includes('PodStudioRemoteProduct')) {
        attachmentReads.push(query);
        const variants = product.catalog.variants.filter(variant => variant.enabled);
        return Response.json({data: {product: {id: binding.remoteProductId, options: [{name: 'Color'}, {name: product.catalog.typeSnapshot.sizeLabel}], variants: {nodes: variants.map((variant, index) => ({id: `gid://shopify/ProductVariant/${index + 1}`, selectedOptions: [{name: 'Color', value: variant.colorName}, {name: product.catalog.typeSnapshot.sizeLabel, value: variant.sizeName}]})), pageInfo: {hasNextPage: false}}}}});
      }
      operations.push('metafield');
      metafieldTokens.push(JSON.parse(JSON.parse(options.body).variables.metafields[0].value).token);
      if (metafieldBarrier) {const barrier = metafieldBarrier; metafieldBarrier = undefined; await barrier();}
      return Response.json({data: {metafieldsSet: {metafields: failMetafield ? [] : [{id: 'gid://shopify/Metafield/1'}], userErrors: failMetafield ? [{message: 'Fixture rejected metafield'}] : []}}});
    }
    return nativeFetch(url, options);
  };
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await remote.close(); await rm(root, {recursive: true, force: true});});
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://publication.example', secret}));
  await app.store.upsert('stores', {id: 'shop', domain: 'fixture.myshopify.com', authMode: 'token'});
  await app.store.setSecret('store', 'shop', 'fixture-key');
  const png = await sharp({create: {width: 12, height: 12, channels: 4, background: '#eeddcc'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'art.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt', 'publication-type'), {id: 'design', title: 'Fixture', imageUrl: asset.url}, {id: 'product'});
  Object.assign(product, {status: 'synced', exportWidth: 600, exportHeight: 600, slots: [{id: 'name', label: 'Name', type: 'text', required: false, x: .2, y: .3, width: .5, height: .12, fontSize: 24, color: '#111111', maxLength: 12}]});
  product.mockupIds = ['approved'];
  await app.store.upsert('products', product);
  await app.store.upsert('mockups', {id: 'approved', productId: product.id, imageUrl: asset.url, status: 'approved',
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}});
  await app.store.upsert('remoteMaps', {id: 'shop:product', remoteId: binding.remoteProductId, localProductFingerprint: catalogSyncFingerprint(product), catalogVariantIds: Object.fromEntries(product.catalog.variants.filter(variant => variant.enabled).map((variant, index) => [variant.id, `gid://shopify/ProductVariant/${index + 1}`]))});
  const post = (route, body, authorized = true) => fetch(remoteBase + route, {method: 'POST', headers: {'content-type': 'application/json', ...(authorized ? {authorization: `Bearer ${secret}`} : {})}, body: JSON.stringify(body)});
  return {root, app, remote, product, remoteBase, operations, attachmentReads, activationTokens, metafieldTokens, post,
    async publish() {return publishRemoteTemplate(app.store, product, {origin: 'https://publication.example', token: secret}, {storeId: 'shop'});},
    activate: token => post('/api/customize/admin/activate-publication', {token, shopifyBinding: {...binding}}),
    snapshot: (token, attemptId) => post('/api/customize/snapshots', {token, values: [], variantId: '1', ...(attemptId ? {attemptId} : {})}, false),
    attach: (productId = 'product') => fetch(base + '/api/stores/shop/customize', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId})}),
    setFailure: value => {failMetafield = value;}, loseActivation: (count = 1) => {loseActivation = count;}, failBeforeActivation: (count = 1) => {failBeforeActivation = count;}, driftMapping: () => {drift = true;}, setLegacy: () => {legacy = true;}, pauseMetafield: barrier => {metafieldBarrier = barrier;}, setActivationResponse: response => {activationResponse = response;}};
}

test('target-store fingerprints keep A customizer active after B edit and B sync, while A and shared changes invalidate correctly',async t=>{
 const f=await publicationFixture(t),app=f.app;
 const base=`http://127.0.0.1:${app.port}`,post=(route,body)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),state=()=>fetch(base+'/api/state').then(r=>r.json());
 await app.store.upsert('stores',{id:'b',domain:'fixture.myshopify.com',authMode:'token'});await app.store.setSecret('store','b','fixture-key');
 await app.store.upsert('remoteMaps',{...await app.store.get('remoteMaps','shop:product'),storeId:'shop',productId:'product'});
 const p={...f.product,storeOverrides:{shop:{currency:'USD',title:'A effective',prices:{}},b:{currency:'USD',title:'B effective',prices:{}}}};
 await app.store.upsert('products',p);await app.store.upsert('remoteMaps',{id:'b:product',storeId:'b',productId:'product',remoteId:'gid://shopify/Product/2'});
 let synced=await completeProductSync(app.store,p,'shop');synced=await completeProductSync(app.store,synced,'b');
 const beforeA=await app.store.get('remoteMaps','shop:product');
 const changed=structuredClone(synced);changed.storeOverrides.b.title='B edited';changed.storeOverrides.b.prices[changed.catalog.variants[0].id]=42;
 const edit=await post('/api/records/products',changed);assert.equal(edit.status,200);let saved=await edit.json();assert.equal(saved.status,'synced');
 assert.equal((await state()).listingSummaries.find(s=>s.storeId==='shop').status,'synced');assert.equal((await state()).listingSummaries.find(s=>s.storeId==='b').status,'outdated');
 const attached=await f.attach();assert.equal(attached.status,200,await attached.clone().text());assert.ok(f.operations.includes('metafield'));assert.ok(f.operations.includes('activate'));
 const deniedB=await post('/api/stores/b/customize',{productId:'product'});assert.equal(deniedB.status,409);
 assert.deepEqual(await app.store.get('remoteMaps','shop:product'),beforeA);
 saved=await completeProductSync(app.store,saved,'b');assert.ok((await state()).listingSummaries.every(s=>s.status==='synced'));
 const a=structuredClone(saved);a.storeOverrides.shop.title='A edited';const editedA=await post('/api/records/products',a);assert.equal(editedA.status,200);saved=await editedA.json();
 assert.equal((await state()).listingSummaries.find(s=>s.storeId==='shop').status,'outdated');assert.equal((await state()).listingSummaries.find(s=>s.storeId==='b').status,'synced');assert.equal((await f.attach()).status,409);
 const shared={...saved,mockupBackgroundColor:'#123456'};const response=await post('/api/records/products',shared);assert.equal(response.status,200);assert.equal((await response.json()).status,'draft');assert.ok((await state()).listingSummaries.every(s=>s.status==='outdated'));
});

test('effective default overrides and disabled override prices do not change listing content hashes',()=>{
 const p=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});
 const explicit={...p,storeOverrides:{a:{currency:p.catalog.typeSnapshot.currency,title:p.title,prices:{}}}};
 assert.equal(catalogSyncFingerprint(p,'a'),catalogSyncFingerprint(explicit,'a'));
 const disabled=structuredClone(explicit);disabled.catalog.variants[0].enabled=false;const before=catalogSyncFingerprint(disabled,'a');disabled.storeOverrides.a.prices[disabled.catalog.variants[0].id]=123;assert.equal(catalogSyncFingerprint(disabled,'a'),before);
 const other=structuredClone(explicit);other.storeOverrides.b={currency:'USD',title:'Other shop',prices:{}};assert.equal(catalogSyncFingerprint(other,'a'),catalogSyncFingerprint(explicit,'a'));
});
