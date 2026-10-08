import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';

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

for (const domain of [shop.domain, 'new.myshopify.com']) test(`store deletion and same-ID recreation purge only old mappings (${domain})`, async t => {
  const f = await fixture(t);
  const mapping = {id: 'shop:old', storeId: 'shop', productId: 'old', remoteId: 'gid://shopify/Product/123', pendingMedia: {old: 'gid://shopify/MediaImage/456'}};
  const unrelated = {...mapping, id: 'other:old', storeId: 'other'};
  await f.app.store.upsert('remoteMaps', mapping);
  await f.app.store.upsert('remoteMaps', unrelated);
  const history = {id: 'history', storeId: 'shop', remoteProductId: mapping.remoteId};
  for (const collection of ['orders', 'customizations', 'catalogBackups']) await f.app.store.upsert(collection, history);
  await f.app.store.setSecret('storefront-snapshot', 'historical-token', 'snapshot-fixture');
  const captured = f.app.store.forStoreIdentity(await f.app.store.get('stores', 'shop'));
  assert.equal((await f.api('/api/records/stores/shop', undefined, 'DELETE')).status, 200);
  assert.equal(await f.app.store.get('remoteMaps', mapping.id), null);
  assert.equal(await f.app.store.getSecret('store', 'shop'), null);
  assert.equal(await f.app.store.getSecret('storefront-snapshot', 'historical-token'), 'snapshot-fixture');
  assert.equal((await f.api('/api/records/stores', {...shop, domain, secret: 'fresh-key'})).status, 200);
  assert.throws(() => captured.upsert('remoteMaps', mapping), error => error.status === 409);
  await f.restart();
  assert.equal(await f.app.store.get('remoteMaps', mapping.id), null);
  assert.deepEqual(await f.app.store.get('remoteMaps', unrelated.id), unrelated);
  for (const collection of ['orders', 'customizations', 'catalogBackups']) assert.deepEqual(await f.app.store.get(collection, history.id), history);
  assert.equal(await f.app.store.getSecret('storefront-snapshot', 'historical-token'), null, 'session secret expires on restart');
  assert.ok(await f.app.store.assetById(f.asset.id));
});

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

test('distinct original IDs that normalize to the same slug never adopt the other product listing', async t => {
  const f = await fixture(t), mock = mockShopify(f);
  try {
    for (const id of ['shirt.red', 'shirt-red']) {
      await f.product(id);
      const response = await f.api('/api/stores/shop/sync', {productId: id});
      assert.equal(response.status, 200, await response.clone().text());
    }
    const first = await f.app.store.get('remoteMaps', 'shop:shirt.red'), second = await f.app.store.get('remoteMaps', 'shop:shirt-red');
    assert.notEqual(first.remoteId, second.remoteId);
    assert.notEqual(first.handle, second.handle);
    assert.equal(mock.products.size, 2);
    assert.equal(mock.products.get(first.remoteId).title, 'shirt.red');
    assert.equal(mock.products.get(second.remoteId).title, 'shirt-red');
  } finally {mock.restore();}
});

test('lost create response recovers the same original ID without duplicate creation', async t => {
  const f = await fixture(t), mock = mockShopify(f);
  try {
    await f.product('shirt.red'); mock.loseCreate();
    assert.equal((await f.api('/api/stores/shop/sync', {productId: 'shirt.red'})).status, 500);
    const pending = await f.app.store.get('remoteMaps', 'shop:shirt.red');
    assert.equal(pending.remoteId, undefined);
    assert.equal(pending.createAttempt.version, 1);
    assert.match(pending.createAttempt.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.equal(pending.storeId, 'shop');
    assert.equal(pending.productId, 'shirt.red');
    const response = await f.api('/api/stores/shop/sync', {productId: 'shirt.red'});
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(mock.products.size, 1);
    assert.equal(mock.operations.filter(operation => operation.query.includes('PodStudioProductCreate')).length, 1);
    const completed = await f.app.store.get('remoteMaps', 'shop:shirt.red');
    assert.equal(completed.remoteId, [...mock.products.keys()][0]);
    assert.equal(completed.handle, pending.handle);
    assert.deepEqual(completed.createAttempt, pending.createAttempt);
    assert.equal(mock.products.get(completed.remoteId).handle, pending.handle);
  } finally {mock.restore();}
});

test('legacy mapped listings preserve their established handles and remote IDs when updated', async t => {
  const f = await fixture(t), mock = mockShopify(f);
  try {
    await f.product('shirt.red');
    const first = await f.api('/api/stores/shop/sync', {productId: 'shirt.red'});
    assert.equal(first.status, 200, await first.clone().text());
    const mapping = await f.app.store.get('remoteMaps', 'shop:shirt.red');
    const remote = mock.products.get(mapping.remoteId);
    remote.handle = 'pod-studio-shirt-red';
    await f.app.store.upsert('remoteMaps', {...mapping, handle: remote.handle, remoteFingerprint: undefined});
    const response = await f.api('/api/stores/shop/sync', {productId: 'shirt.red'});
    assert.equal(response.status, 200, await response.clone().text());
    const update = mock.operations.find(operation => operation.query.includes('PodStudioProductUpdate'));
    assert.equal(update.variables.product.id, mapping.remoteId);
    assert.equal(update.variables.product.handle, 'pod-studio-shirt-red');
    assert.equal(mock.products.size, 1);
    assert.equal((await f.app.store.get('remoteMaps', mapping.id)).remoteId, mapping.remoteId);
  } finally {mock.restore();}
});

test('store deletion clears unambiguous legacy ownership and preserves ambiguous keys and stores with colon IDs', async t => {
  const f = await fixture(t);
  const legacy = {id: 'shop:legacy', remoteId: 'gid://shopify/Product/123'};
  const ambiguous = {id: 'shop:legacy:product', remoteId: 'gid://shopify/Product/789'};
  assert.equal((await f.api('/api/records/stores', {...shop, id: 'shop:two', secret: 'other-key'})).status, 200);
  const similar = {id: 'shop:two:legacy:product', storeId: 'shop:two', productId: 'legacy:product', remoteId: 'gid://shopify/Product/456'};
  await f.app.store.upsert('remoteMaps', legacy);
  await f.app.store.upsert('remoteMaps', ambiguous);
  await f.app.store.upsert('remoteMaps', similar);
  assert.equal((await f.api('/api/records/stores/shop', undefined, 'DELETE')).status, 200);
  assert.equal(await f.app.store.get('remoteMaps', legacy.id), null);
  assert.deepEqual(await f.app.store.get('remoteMaps', ambiguous.id), ambiguous);
  assert.deepEqual(await f.app.store.get('remoteMaps', similar.id), similar);
});

test('rejected referenced-store deletion preserves mappings, credential and identity guard', async t => {
  const f = await fixture(t);
  const product = await f.product('referencing');
  await f.app.store.upsert('products', {...product, storeOverrides: {shop: {currency: 'USD', prices: {}}}});
  const mapping = {id: 'shop:referencing', storeId: 'shop', productId: product.id, remoteId: 'gid://shopify/Product/123'};
  await f.app.store.upsert('remoteMaps', mapping);
  const captured = f.app.store.forStoreIdentity(await f.app.store.get('stores', 'shop'));
  assert.equal((await f.api('/api/records/stores/shop', undefined, 'DELETE')).status, 409);
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), mapping);
  assert.equal(await f.app.store.getSecret('store', 'shop'), 'fixture-key');
  assert.deepEqual(await captured.get('remoteMaps', mapping.id), mapping);
});
