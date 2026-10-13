import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {completeProductSync, startServer} from '../server/index.mjs';
import {shopifyMappingKey, readShopifyMapping, attachShopifyCustomizer, reconcileShopifyProduct} from '../server/shopify.mjs';

const shop = {id: 'shop', name: 'Fixture', domain: 'old.myshopify.com', authMode: 'token'};
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round19-'));
  let app = await startServer({dataDir: root});
  const api = (route, body, method = 'POST') => fetch(`http://127.0.0.1:${app.port}${route}`, {method, ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})});
  assert.equal((await api('/api/records/stores', {...shop, secret: 'fixture-key'})).status, 200);
  const bytes = await sharp({create: {width: 2, height: 2, channels: 4, background: '#334455'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  t.after(async () => {await app.close(); await fs.rm(root, {recursive: true, force: true});});
  return {api, root, asset, get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir: root});}, async product(id) {
    const product = {id, kind: 'tshirt', color: '#ffffff', title: id, price: 20, sizes: [], status: 'ready', mockupIds: [`mockup-${id}`]};
    await app.store.upsert('products', product);
    await app.store.upsert('mockups', {id: `mockup-${id}`, productId: id, imageUrl: asset.url, status: 'approved'});
    return product;
  }};
}

function mockShopify(f) {
  const nativeFetch = globalThis.fetch, products = new Map(), byHandle = new Map(), galleries = new Map(), operations = [];
  let serial = 100, loseCreate = false;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, options);
    if (String(url).startsWith('https://storage.googleapis.com/')) return new Response(null, {status: 204});
    assert.equal(new URL(url).hostname, shop.domain);
    const body = JSON.parse(options.body);
    operations.push(body);
    if (body.query.includes('PodStudioRemoteProduct')) {
      const id = body.variables.identifier.id || byHandle.get(body.variables.identifier.handle);
      return Response.json({data: {product: products.get(id) || null}});
    }
    if (body.query.includes('PodStudioProductCreate')) {
      const input = body.variables.product, id = `gid://shopify/Product/${serial++}`;
      const product = {id, title: input.title, handle: input.handle, status: 'DRAFT', updatedAt: '2026-10-07T00:00:00Z', options: [], variants: {nodes: [{id: `gid://shopify/ProductVariant/${serial++}`, price: '20.00', inventoryPolicy: 'CONTINUE', selectedOptions: []}], pageInfo: {hasNextPage: false}}};
      products.set(id, product); byHandle.set(product.handle, id);
      if (loseCreate) {loseCreate = false; throw new Error('Fixture lost create response');}
      return Response.json({data: {productCreate: {product, userErrors: []}}});
    }
    if (body.query.includes('PodStudioProductUpdate')) {
      const product = products.get(body.variables.product.id);
      Object.assign(product, body.variables.product);
      return Response.json({data: {productUpdate: {product, userErrors: []}}});
    }
    if (body.query.includes('PodStudioVariantPrices')) return Response.json({data: {productVariantsBulkUpdate: {userErrors: []}}});
    if (body.query.includes('PodStudioStage')) return Response.json({data: {stagedUploadsCreate: {stagedTargets: [{url: 'https://storage.googleapis.com/fixture.webp', resourceUrl: 'https://storage.googleapis.com/resource.webp', parameters: []}], userErrors: []}}});
    if (body.query.includes('PodStudioProductMedia')) return Response.json({data: {product: products.has(body.variables.id) ? {media: {nodes: galleries.get(body.variables.id) || [], pageInfo: {hasNextPage: false}}} : null}});
    if (body.query.includes('mutation PodStudioMedia')) {
      const media = {id: `gid://shopify/MediaImage/${serial++}`, status: 'READY'};
      const gallery = galleries.get(body.variables.productId) || [];
      gallery.push(media); galleries.set(body.variables.productId, gallery);
      return Response.json({data: {productCreateMedia: {media: [media], mediaUserErrors: []}}});
    }
    throw new Error('Unexpected fixture Shopify operation');
  };
  return {products, byHandle, operations, loseCreate() {loseCreate = true;}, restore() {globalThis.fetch = nativeFetch;}};
}


test('colon-containing store/product pairs sync distinct listings and survive SQLite restart', async t => {
  const f = await fixture(t), mock = mockShopify(f);
  try {
    for (const id of ['a:b', 'a']) assert.equal((await f.api('/api/records/stores', {...shop, id, secret: 'fixture-key'})).status, 200);
    for (const [storeId, productId] of [['a:b', 'c'], ['a', 'b:c']]) {
      await f.product(productId);
      const response = await f.api(`/api/stores/${encodeURIComponent(storeId)}/sync`, {productId});
      assert.equal(response.status, 200, await response.clone().text());
    }
    const maps = await f.app.store.list('remoteMaps');
    const first = maps.find(m => m.storeId === 'a:b' && m.productId === 'c');
    const second = maps.find(m => m.storeId === 'a' && m.productId === 'b:c');
    assert.ok(first); assert.ok(second);
    assert.notEqual(first.id, second.id); assert.notEqual(first.remoteId, second.remoteId);
    assert.equal(mock.products.get(first.remoteId).title, 'c');
    assert.equal(mock.products.get(second.remoteId).title, 'b:c');
    await f.restart(); assert.deepEqual(await f.app.store.get('remoteMaps', first.id), first); assert.deepEqual(await f.app.store.get('remoteMaps', second.id), second);
  } finally {mock.restore();}
});

test('foreign legacy colon mapping cannot complete another pair or mark it synced', async t => {
  const f = await fixture(t), product = await f.product('b:c');
  const foreign = {id: 'a:b:c', storeId: 'a:b', productId: 'c', remoteId: 'gid://shopify/Product/1'};
  await f.app.store.upsert('remoteMaps', foreign);
  await assert.rejects(completeProductSync(f.app.store, product, 'a'), error => error.status === 409);
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.deepEqual(await f.app.store.get('remoteMaps', foreign.id), foreign);
});


test('mapping key namespace and legacy fallback cannot adopt foreign or ambiguous ownership', async t => {
  const f = await fixture(t);
  const pairs = [['a:b','c'], ['a','b:c'], ['map','v2:abc'], ['a','c'], ['a:b:c','d'], ['a:b','c:d']];
  assert.equal(new Set(pairs.map(pair => shopifyMappingKey(...pair))).size, pairs.length);
  assert.equal(shopifyMappingKey('shop','old'), 'shop:old');
  const legacy = {id:'a:b:c',storeId:'a:b',productId:'c',remoteId:'gid://shopify/Product/17'};
  await f.app.store.upsert('remoteMaps',legacy);
  assert.deepEqual(await readShopifyMapping(f.app.store,'a:b','c'),legacy);
  assert.equal(await readShopifyMapping(f.app.store,'a','b:c'),null);
  await f.app.store.upsert('remoteMaps',{id:legacy.id,remoteId:legacy.remoteId});
  assert.equal(await readShopifyMapping(f.app.store,'a:b','c'),null);
  assert.equal(await readShopifyMapping(f.app.store,'a','b:c'),null);
  await f.app.store.upsert('remoteMaps',{...legacy,id:shopifyMappingKey('a','b:c')});
  await assert.rejects(readShopifyMapping(f.app.store,'a','b:c'),error=>error.status===409);
});

test('owned legacy colon mapping keeps its remote listing and handle through sync, reconcile and completion', async t => {
  const f = await fixture(t), mock = mockShopify(f);
  try {
    await f.api('/api/records/stores',{...shop,id:'a:b',secret:'fixture-key'});await f.product('c');
    const synced=await f.api('/api/stores/a%3Ab/sync',{productId:'c'});assert.equal(synced.status,200);
    const mapping=await readShopifyMapping(f.app.store,'a:b','c');
    await f.app.store.delete('remoteMaps',mapping.id);
    const legacy={...mapping,id:'a:b:c'};await f.app.store.upsert('remoteMaps',legacy);
    const response=await f.api('/api/stores/a%3Ab/sync',{productId:'c'});assert.equal(response.status,200,await response.clone().text());
    assert.equal(mock.products.size,1);assert.equal(await f.app.store.get('remoteMaps',mapping.id),null);
    const reconciled=await reconcileShopifyProduct({...shop,id:'a:b'},await f.app.store.get('products','c'),f.app.store);
    assert.equal(reconciled.remoteId,legacy.remoteId);
    assert.equal((await f.app.store.get('remoteMaps',legacy.id)).handle,legacy.handle);
    assert.equal((await f.app.store.get('products','c')).status,'synced');
  } finally {mock.restore();}
});

test('ambiguous foreign legacy mapping does not route attachment or publication to the other listing', async t => {
  const f=await fixture(t),product=await f.product('b:c');
  await f.app.store.upsert('products', {...product, slots: [{id:'photo',label:'Photo',type:'image',required:false,x:.1,y:.1,width:.3,height:.2,fit:'contain'}], exportWidth: 320, exportHeight: 320});
  await f.app.store.upsert('remoteMaps',{id:'a:b:c',storeId:'a:b',productId:'c',remoteId:'gid://shopify/Product/17'});
  await assert.rejects(attachShopifyCustomizer({...shop,id:'a'},product,f.app.store,{endpoint:'https://custom.example.com',token:'fixture-token'}),error=>error.status===409);
  const published=await f.api('/api/customize/publish',{productId:'b:c',storeId:'a'});assert.equal(published.status,409,await published.clone().text());
});

test('colliding legacy pairs use independent sync locks while requests overlap', async t => {
  const f=await fixture(t),mock=mockShopify(f);
  let release,enter;const held=new Promise(resolve=>{release=resolve;}),entered=new Promise(resolve=>{enter=resolve;});
  const wrappedFetch=globalThis.fetch;let paused=false,first;
  globalThis.fetch=async (url,options)=>{
    if(String(url).startsWith('https://old.myshopify.com/')&&!paused){paused=true;enter();await held;}
    return wrappedFetch(url,options);
  };
  try {
    for(const id of ['a:b','a'])await f.api('/api/records/stores',{...shop,id,secret:'fixture-key'});
    await f.product('c');await f.product('b:c');
    first=f.api('/api/stores/a%3Ab/sync',{productId:'c'});await entered;
    const pendingOwner = await readShopifyMapping(f.app.store, 'a:b', 'c');
    assert.equal(pendingOwner.remoteId, undefined);assert.equal(pendingOwner.createAttempt.version, 1);
    const second=await Promise.race([f.api('/api/stores/a/sync',{productId:'b:c'}),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Distinct pair blocked by foreign sync lock')),500))]);
    assert.equal(second.status,200,await second.clone().text());
    const winner = await readShopifyMapping(f.app.store, 'a', 'b:c');
    assert.equal(winner.storeId, 'a');assert.equal(winner.productId, 'b:c');assert.ok(winner.remoteId);
    release();assert.equal((await first).status,409);
    assert.deepEqual(await readShopifyMapping(f.app.store, 'a:b', 'c'), pendingOwner);
    assert.deepEqual(await readShopifyMapping(f.app.store, 'a', 'b:c'), winner);
    const retry = await f.api('/api/stores/a%3Ab/sync', {productId:'c'});
    assert.equal(retry.status,200,await retry.clone().text());
    const completed = await readShopifyMapping(f.app.store, 'a:b', 'c');
    assert.equal(completed.storeId,'a:b');assert.equal(completed.productId,'c');
    assert.notEqual(completed.remoteId,winner.remoteId);
    assert.equal(completed.handle,pendingOwner.handle);assert.deepEqual(completed.createAttempt,pendingOwner.createAttempt);
    assert.deepEqual(await readShopifyMapping(f.app.store, 'a', 'b:c'), winner);
    assert.equal(mock.products.size,2);
    assert.equal(mock.operations.filter(operation=>operation.query.includes('PodStudioProductCreate')).length,2);
  } finally {release();if(first)await first;mock.restore();}
});

test('colon pair lost create response recovers its own mapping without duplicate listing', async t => {
  const f=await fixture(t),mock=mockShopify(f);
  try {
    await f.api('/api/records/stores',{...shop,id:'a:b',secret:'fixture-key'});await f.product('c');mock.loseCreate();
    assert.equal((await f.api('/api/stores/a%3Ab/sync',{productId:'c'})).status,500);
    assert.equal((await f.api('/api/stores/a%3Ab/sync',{productId:'c'})).status,200);
    assert.equal(mock.products.size,1);assert.ok((await readShopifyMapping(f.app.store,'a:b','c')).remoteId);
  } finally {mock.restore();}
});

test('atomic completion rejects an encoded replacement appearing after legacy mapping read', async t => {
  const f=await fixture(t),product=await f.product('c');
  const legacy={id:'a:b:c',storeId:'a:b',productId:'c',remoteId:'gid://shopify/Product/17'};
  await f.app.store.upsert('remoteMaps',legacy);
  const expected=await readShopifyMapping(f.app.store,'a:b','c');
  const replacement={...legacy,id:shopifyMappingKey('a:b','c'),remoteId:'gid://shopify/Product/18'};
  await f.app.store.upsert('remoteMaps',replacement);
  await assert.rejects(f.app.store.commitProductSync({...product,status:'synced'},product,{storeId:'a:b',expectedMapping:expected}),error=>error.status===409);
  assert.deepEqual(await f.app.store.get('products',product.id),product);
  assert.deepEqual(await f.app.store.get('remoteMaps',legacy.id),legacy);
  assert.deepEqual(await f.app.store.get('remoteMaps',replacement.id),replacement);
});
