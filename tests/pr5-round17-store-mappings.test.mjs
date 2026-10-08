import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {completeProductSync} from '../server/index.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {attachShopifyCustomizer} from '../server/shopify.mjs';
import {startServer} from '../server/index.mjs';

const original = {id: 'mapped-store', name: 'Mapped', domain: 'old.myshopify.com', authMode: 'token'};
const mapping = {id: 'mapped-store:product', storeId: original.id, productId: 'product', remoteId: 'gid://shopify/Product/123', catalogVariantIds: {one: 'gid://shopify/ProductVariant/456'}, mediaIdsByAsset: {asset: 'gid://shopify/MediaImage/789'}, pendingMedia: {pending: {markerFilename: 'old.webp'}}, localProductFingerprint: 'old'};
async function fixture(t, persistent = false) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-store-mapping-'));
  const controls = {beforeEncrypt: null, failEncrypt: false};
  const secure = persistent ? {
    encrypt: async value => {if (controls.failEncrypt) throw new Error('Encryption failed'); if (controls.beforeEncrypt) await controls.beforeEncrypt(); return Buffer.from(value);},
    decrypt: value => value.toString(),
  } : {};
  let app = await startServer({dataDir, ...secure});
  const api = (route, body) => fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  await api('/api/records/stores', {...original, secret: 'old-fixture'});
  await app.store.upsert('remoteMaps', mapping);
  const unrelated = {...mapping, id: 'other:product', storeId: 'other'};
  await app.store.upsert('remoteMaps', unrelated);
  const history = {id: 'history', storeId: original.id, remoteProductId: mapping.remoteId};
  for (const collection of ['orders', 'customizations', 'catalogBackups']) await app.store.upsert(collection, history);
  await app.store.setSecret('settings', 'old-publication', 'preserved-fixture');
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {controls, api, unrelated, history, get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir, ...secure});}};
}
for (const persistent of [false, true]) for (const change of [
  {domain: 'new.myshopify.com'},
  {authMode: 'client_credentials', clientId: 'new-client'},
]) test(`accepted identity change clears only its mappings (${persistent ? 'encrypted' : 'session'}, ${Object.keys(change)[0]})`, async t => {
  const f = await fixture(t, persistent);
  assert.equal((await f.api('/api/records/stores', {...original, ...change, secret: 'fresh-fixture'})).status, 200);
  assert.equal(await f.app.store.get('remoteMaps', mapping.id), null);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.unrelated.id), f.unrelated);
  for (const collection of ['orders', 'customizations', 'catalogBackups']) assert.deepEqual(await f.app.store.get(collection, 'history'), f.history);
  assert.equal(await f.app.store.getSecret('settings', 'old-publication'), 'preserved-fixture');
  assert.equal(await f.app.store.getSecret('store', original.id), 'fresh-fixture');
  await f.restart();
  assert.equal(await f.app.store.get('remoteMaps', mapping.id), null);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.unrelated.id), f.unrelated);
});

test('normalized same identity, token rotation and unused client ID preserve mappings', async t => {
  const f = await fixture(t, true);
  for (const update of [{domain: 'HTTPS://OLD.MYSHOPIFY.COM/'}, {name: 'Renamed', clientId: 'unused'}, {secret: 'rotated-fixture'}]) {
    assert.equal((await f.api('/api/records/stores', {...original, ...update})).status, 200);
    assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), mapping);
  }
  const client = {...original, authMode: 'client_credentials', clientId: 'client-one'};
  await f.api('/api/records/stores', {...client, secret: 'client-fixture'});
  await f.app.store.upsert('remoteMaps', mapping);
  assert.equal((await f.api('/api/records/stores', {...client, clientId: ' client-one ', secret: 'rotated-client'})).status, 200);
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), mapping);
  assert.equal((await f.api('/api/records/stores', {...client, clientId: 'client-two', secret: 'new-client-fixture'})).status, 200);
  assert.equal(await f.app.store.get('remoteMaps', mapping.id), null);
});

function deferred() {
  let resolve;
  const promise = new Promise(done => {resolve = done;});
  return {promise, resolve};
}

test('failed encryption and rejected replacement preserve mapping; CAS loser cannot clear winner mappings', async t => {
  const f = await fixture(t, true);
  const current = await f.app.store.get('stores', original.id);
  assert.equal((await f.api('/api/records/stores', {...original, domain: 'new.myshopify.com'})).status, 400);
  f.controls.failEncrypt = true;
  assert.equal((await f.api('/api/records/stores', {...original, domain: 'new.myshopify.com', secret: 'rejected'})).status, 500);
  assert.deepEqual(await f.app.store.get('stores', original.id), current);
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), mapping);
  assert.equal(await f.app.store.getSecret('store', original.id), 'old-fixture');
  f.controls.failEncrypt = false;
  const entered = deferred(), release = deferred();
  f.controls.beforeEncrypt = () => {f.controls.beforeEncrypt = null; entered.resolve(); return release.promise;};
  const delayed = f.api('/api/records/stores', {...original, domain: 'loser.myshopify.com', secret: 'loser'});
  await entered.promise;
  assert.equal((await f.api('/api/records/stores', {...original, domain: 'winner.myshopify.com', secret: 'winner'})).status, 200);
  const winnerMapping = {...mapping, remoteId: 'gid://shopify/Product/900'};
  await f.app.store.upsert('remoteMaps', winnerMapping);
  release.resolve();
  assert.equal((await delayed).status, 409);
  await f.restart();
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), winnerMapping);
  assert.equal(await f.app.store.getSecret('store', original.id), 'winner');
});

test('accepted replacement clears mappings written while encryption awaited, from latest SQLite state', async t => {
  const f = await fixture(t, true);
  const captured = f.app.store.forStoreIdentity(await f.app.store.get('stores', original.id));
  const entered = deferred(), release = deferred();
  f.controls.beforeEncrypt = () => {f.controls.beforeEncrypt = null; entered.resolve(); return release.promise;};
  const delayed = f.api('/api/records/stores', {...original, domain: 'new.myshopify.com', secret: 'fresh'});
  await entered.promise;
  const late = {...mapping, id: `${original.id}:late`, productId: 'late'};
  await captured.upsert('remoteMaps', late);
  await captured.upsert('remoteMaps', {...mapping, pendingMedia: {late: 'late-media'}});
  release.resolve();
  assert.equal((await delayed).status, 200);
  assert.equal(await f.app.store.get('remoteMaps', late.id), null);
  assert.equal(await f.app.store.get('remoteMaps', mapping.id), null);
  assert.throws(() => captured.upsert('remoteMaps', mapping), error => error.status === 409);
  await f.restart();
  assert.equal(await f.app.store.get('remoteMaps', late.id), null);
});

test('scoped storage rejects stale mapping and attachment after identity changes away and back', async t => {
  const f = await fixture(t);
  const record = await f.app.store.get('stores', original.id);
  let captured = f.app.store.forStoreIdentity(record);
  await f.api('/api/records/stores', {...original, name: 'Renamed'});
  await captured.upsert('remoteMaps', mapping);
  await f.api('/api/records/stores', {...original, name: 'Renamed', secret: 'rotated'});
  assert.throws(() => captured.upsert('remoteMaps', mapping), error => error.status === 409);
  captured = f.app.store.forStoreIdentity(await f.app.store.get('stores', original.id));
  await captured.upsert('remoteMaps', mapping);
  await f.api('/api/records/stores', {...original, domain: 'new.myshopify.com', secret: 'fresh'});
  await f.api('/api/records/stores', {...original, secret: 'back'});
  const currentMapping = {...mapping, remoteId: 'gid://shopify/Product/900'};
  await f.app.store.upsert('remoteMaps', currentMapping);
  assert.throws(() => captured.get('remoteMaps', mapping.id), error => error.status === 409);
  assert.throws(() => captured.upsert('remoteMaps', mapping), error => error.status === 409);
  await assert.rejects(attachShopifyCustomizer(record, {id: 'product'}, captured, {endpoint: 'https://fixture.example', token: 'fixture'}), error => error.status === 409);
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), currentMapping);
});

test('sync fingerprint completion cannot mutate product or mapping after identity replacement before atomic commit', async t => {
  const f = await fixture(t);
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: '/samples/bloom.svg'}, {id: 'product'});
  product.status = 'ready';
  await f.app.store.upsert('products', product);
  const captured = f.app.store.forStoreIdentity(await f.app.store.get('stores', original.id));
  const winnerMapping = {...mapping, remoteId: 'gid://shopify/Product/900', localProductFingerprint: 'winner'};
  const delayedStore = {...captured, async commitProductSync(...args) {
    await f.api('/api/records/stores', {...original, domain: 'new.myshopify.com', secret: 'fresh'});
    await f.app.store.upsert('remoteMaps', winnerMapping);
    return captured.commitProductSync(...args);
  }};
  await assert.rejects(completeProductSync(delayedStore, product, original.id), error => error.status === 409);
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), winnerMapping);
});

for (const operation of ['sync', 'reconcile']) test(`delayed ${operation} API cannot restore old mapping into the replacement store`, async t => {
  const f = await fixture(t);
  const bytes = await sharp({create: {width: 2, height: 2, channels: 4, background: '#445566'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'fixture.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = {id: 'product', title: 'Fixture', price: 20, sizes: [], status: 'ready', mockupIds: ['approved']};
  await f.app.store.upsert('products', product);
  await f.app.store.upsert('mockups', {id: 'approved', productId: product.id, imageUrl: asset.url, status: 'approved'});
  const entered = deferred(), release = deferred(), nativeFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, options);
    assert.equal(new URL(url).hostname, 'old.myshopify.com');
    const body = JSON.parse(options.body);
    requests.push(body);
    assert.ok(body.query.includes('PodStudioRemoteProduct'));
    entered.resolve(); await release.promise;
    return Response.json({data: {product: {id: mapping.remoteId, title: product.title, status: 'DRAFT', updatedAt: '2026-10-07T00:00:00Z', options: [], variants: {nodes: [], pageInfo: {hasNextPage: false}}}}});
  };
  try {
    const pending = f.api(`/api/stores/${original.id}/${operation}`, {productId: product.id, ...(operation === 'reconcile' ? {expectedRemoteUpdatedAt: '2026-10-07T00:00:00Z'} : {})});
    await entered.promise;
    await f.api('/api/records/stores', {...original, domain: 'new.myshopify.com', secret: 'fresh'});
    const winnerMapping = {...mapping, remoteId: 'gid://shopify/Product/900'};
    await f.app.store.upsert('remoteMaps', winnerMapping);
    release.resolve();
    assert.equal((await pending).status, 409);
    assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), winnerMapping);
    assert.equal(requests.length, 1, 'no old identity mutation dispatches after its delayed query');
    assert.deepEqual(await f.app.store.get('products', product.id), product);
    assert.ok(await f.app.store.assetById(asset.id));
  } finally {release.resolve(); globalThis.fetch = nativeFetch;}
});

for (const delayedCreate of [false, true]) test(`replacement sync uses fresh shop product/variant/media IDs${delayedCreate ? ' and rejects an obsolete delayed create' : ''}`, async t => {
  const f = await fixture(t, true);
  const bytes = await sharp({create: {width: 2, height: 2, channels: 4, background: '#334455'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'fixture.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = {id: 'product', kind: 'tshirt', color: '#ffffff', title: 'Fresh fixture', price: 20, sizes: [], status: 'ready', mockupIds: ['approved']};
  await f.app.store.upsert('products', product);
  await f.app.store.upsert('mockups', {id: 'approved', productId: product.id, imageUrl: asset.url, status: 'approved'});
  await f.api('/api/records/stores', {...original, domain: 'new.myshopify.com', secret: 'fresh-fixture'});
  const freshProduct = {id: 'gid://shopify/Product/900', title: product.title, status: 'DRAFT', updatedAt: '2026-10-07T00:00:00Z', options: [], variants: {nodes: [{id: 'gid://shopify/ProductVariant/901', price: '20.00', inventoryPolicy: 'CONTINUE', selectedOptions: []}], pageInfo: {hasNextPage: false}}};
  const entered = deferred(), release = deferred(), nativeFetch = globalThis.fetch, requests = [], gallery = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, options);
    if (String(url).startsWith('https://storage.googleapis.com/')) return new Response(null, {status: 204});
    assert.equal(new URL(url).hostname, 'new.myshopify.com');
    assert.equal(options.headers['x-shopify-access-token'], 'fresh-fixture');
    const body = JSON.parse(options.body);
    requests.push(body);
    assert.ok(!JSON.stringify(body.variables).includes(mapping.remoteId));
    assert.ok(!JSON.stringify(body.variables).includes(mapping.catalogVariantIds.one));
    assert.ok(!JSON.stringify(body.variables).includes(mapping.mediaIdsByAsset.asset));
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: body.variables.identifier.handle ? null : freshProduct}});
    if (body.query.includes('PodStudioProductCreate')) {
      if (delayedCreate) {entered.resolve(); await release.promise;}
      return Response.json({data: {productCreate: {product: freshProduct, userErrors: []}}});
    }
    if (body.query.includes('PodStudioVariantPrices')) return Response.json({data: {productVariantsBulkUpdate: {userErrors: []}}});
    if (body.query.includes('PodStudioStage')) return Response.json({data: {stagedUploadsCreate: {stagedTargets: [{url: 'https://storage.googleapis.com/fixture.webp', resourceUrl: 'https://storage.googleapis.com/resource.webp', parameters: []}], userErrors: []}}});
    if (body.query.includes('PodStudioProductMedia')) return Response.json({data: {product: {media: {nodes: gallery, pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('mutation PodStudioMedia')) {
      const media = {id: 'gid://shopify/MediaImage/902', status: 'READY'}; gallery.push(media);
      return Response.json({data: {productCreateMedia: {media: [media], mediaUserErrors: []}}});
    }
    throw new Error('Unexpected fixture Shopify operation');
  };
  try {
    const pending = f.api(`/api/stores/${original.id}/sync`, {productId: product.id});
    if (delayedCreate) {
      await entered.promise;
      await f.api('/api/records/stores', {...original, domain: 'third.myshopify.com', secret: 'third'});
      release.resolve();
      assert.equal((await pending).status, 409);
      assert.equal(await f.app.store.get('remoteMaps', mapping.id), null);
      assert.deepEqual(await f.app.store.get('products', product.id), product);
      assert.equal(requests.length, 2);
    } else {
      const response = await pending;
      assert.equal(response.status, 200, JSON.stringify(await response.json()));
      const saved = await f.app.store.get('remoteMaps', mapping.id);
      assert.equal(saved.remoteId, freshProduct.id);
      assert.deepEqual(Object.values(saved.mediaIdsByAsset), ['gid://shopify/MediaImage/902']);
      assert.equal(saved.syncInProgress, false);
      assert.equal(saved.needsReconcile, false);
      assert.equal((await f.app.store.get('products', product.id)).status, 'synced');
      assert.ok(requests[0].variables.identifier.handle, 'first lookup uses the stable handle, not an old GID');
      await f.restart();
      assert.equal((await f.app.store.get('remoteMaps', mapping.id)).remoteId, freshProduct.id);
      assert.deepEqual(await f.app.store.get('remoteMaps', f.unrelated.id), f.unrelated);
    }
  } finally {release.resolve(); globalThis.fetch = nativeFetch;}
});
