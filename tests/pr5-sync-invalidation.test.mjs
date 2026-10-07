import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-sync-invalidation-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: '/samples/bloom.svg'}, {id: 'product'});
  product.status = 'ready';
  await app.store.upsert('products', product);
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ffffff'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'approved.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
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

test('editing synced variants demotes the product and blocks attaching a stale store mapping', async t => {
  const {app, product, post, state} = await fixture(t);
  const synced = await completeProductSync(app.store, product, 'a');
  assert.equal(synced.status, 'synced');
  assert.equal((await state()).listingSummaries.find(item => item.storeId === 'a').status, 'synced');
  const edit = structuredClone(synced);
  edit.catalog.variants.at(-1).enabled = false;
  const response = await post('/api/records/products', edit);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.status, 'draft');
  assert.equal(saved.revision, synced.revision + 1);
  assert.deepEqual(saved.catalog.variants, edit.catalog.variants);
  assert.equal((await state()).listingSummaries.find(item => item.storeId === 'a').status, 'outdated');
  const rejected = await post('/api/stores/a/customize', {productId: saved.id});
  assert.equal(rejected.status, 409, await rejected.clone().text());
  assert.match((await rejected.json()).error, /đồng bộ lại/);
  const ready = await post('/api/records/products', {...saved, status: 'ready'}).then(response => response.json());
  assert.equal((await post('/api/stores/a/customize', {productId: ready.id})).status, 409, 'manually marking ready does not substitute for sync');
  const forged = await post('/api/records/products', {...ready, status: 'synced'}).then(response => response.json());
  assert.equal(forged.status, 'draft', 'the records endpoint cannot forge a sync completion');
});

test('sync evidence follows each store content snapshot rather than status-only revision increments', async t => {
  const {app, product, post, state} = await fixture(t);
  const first = await completeProductSync(app.store, product, 'a');
  const second = await completeProductSync(app.store, first, 'b');
  assert.equal(catalogSyncFingerprint(first), catalogSyncFingerprint(second));
  assert.deepEqual((await state()).listingSummaries.map(item => item.status), ['synced', 'synced']);
  const edited = await post('/api/records/products', {...second, title: 'Changed listing title', price: 30}).then(response => response.json());
  assert.equal(edited.status, 'draft');
  const ready = await post('/api/records/products', {...edited, status: 'ready'}).then(response => response.json());
  const current = await completeProductSync(app.store, ready, 'a');
  assert.equal(current.status, 'synced');
  const listings = (await state()).listingSummaries;
  assert.equal(listings.find(item => item.storeId === 'a').status, 'synced');
  assert.equal(listings.find(item => item.storeId === 'b').status, 'outdated');
  const denied = await post('/api/stores/b/customize', {productId: current.id});
  assert.equal(denied.status, 409, await denied.clone().text());
  const mapping = await app.store.get('remoteMaps', 'a:product');
  assert.equal(mapping.localProductFingerprint, catalogSyncFingerprint(current));
  const reordered = Object.fromEntries(Object.entries(current).reverse());
  assert.equal(catalogSyncFingerprint(reordered), mapping.localProductFingerprint);
});

test('old mappings without a local content fingerprint require sync and failed CAS cannot record current evidence', async t => {
  const {app, product, post, state} = await fixture(t);
  await app.store.upsert('products', {...product, status: 'synced'});
  assert.equal((await state()).listingSummaries.find(item => item.storeId === 'a').status, 'outdated');
  assert.equal((await post('/api/stores/a/customize', {productId: product.id})).status, 409);
  const changed = {...product, title: 'Concurrent change', revision: product.revision + 1, status: 'draft'};
  await app.store.upsertRevision('products', changed, product.revision);
  await assert.rejects(completeProductSync(app.store, product, 'a'), error => error.status === 409);
  assert.equal((await app.store.get('remoteMaps', 'a:product')).localProductFingerprint, undefined);
  assert.deepEqual(await app.store.get('products', product.id), changed);
});


test('matching sync content cannot authorize attachment while a store sync is incomplete or failed', async t => {
  const {app, product, post} = await fixture(t);
  const current = await completeProductSync(app.store, product, 'a');
  const mapping = await app.store.get('remoteMaps', 'a:product');
  assert.equal(mapping.localProductFingerprint, catalogSyncFingerprint(current));
  for (const errorState of [{syncInProgress: true}, {needsReconcile: true}, {lastError: 'Partial remote mutation'}, {status: 'failed'}, {status: 'error'}]) {
    await app.store.upsert('remoteMaps', {...mapping, ...errorState});
    const response = await post('/api/stores/a/customize', {productId: current.id});
    assert.equal(response.status, 409, JSON.stringify(errorState));
    assert.equal((await app.store.get('products', current.id)).status, 'synced', 'an incomplete store mapping cannot masquerade as a new sync');
  }
});
