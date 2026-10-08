import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, duplicateCatalogProduct, validateCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round27-sku-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, post(collection, value) {return fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});}, batch(value) {return fetch(`http://127.0.0.1:${app.port}/api/catalog/batch`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});}};
}
function longType(code = 'WH', tail = 'A') {
  const type = createProductType('tshirt', 'T'.repeat(128));
  type.colors = [{...type.colors[0], code}];
  type.sizes = [{...type.sizes[0], id: 'S'.repeat(127) + tail}];
  type.combinations = [{colorId: type.colors[0].id, sizeId: type.sizes[0].id, enabled: true}];
  return type;
}
function generated(type = longType(), id = 'P'.repeat(128)) {return createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: ''}, {id});}

test('actual catalog batch and duplicate create bounded SKUs for maximum-length IDs without changing merchant source or IDs', async t => {
  const f = await fixture(t), type = longType(), design = {id: 'design', title: 'Design', imageUrl: '', tags: [], createdAt: '2026-01-01T00:00:00Z'};
  assert.equal((await f.post('productTypes', type)).status, 200);
  assert.equal((await f.post('designs', design)).status, 200);
  const id = 'P'.repeat(128), response = await f.batch({batchId: 'sku-batch', designId: design.id, items: [{typeId: type.id, productId: id}]});
  assert.equal(response.status, 200); const result = await response.json(); assert.deepEqual(result.errors, []);
  const product = result.products[0]; assert.ok(product.catalog.variants[0].sku.length <= 255, `SKU length ${product.catalog.variants[0].sku.length}`);
  assert.equal(product.id, id); assert.deepEqual(product.catalog.typeSnapshot.sizes, type.sizes); assert.deepEqual(product.catalog.typeSnapshot.colors, type.colors);
  const before = structuredClone(product), duplicate = duplicateCatalogProduct(product, {id: 'D'.repeat(128)});
  assert.ok(duplicate.catalog.variants[0].sku.length <= 255); assert.notEqual(duplicate.catalog.variants[0].sku, product.catalog.variants[0].sku);
  assert.equal((await f.post('products', duplicate)).status, 200); assert.deepEqual(product, before);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.equal((await f.app.store.get('products', duplicate.id)).catalog.variants[0].sku, duplicate.catalog.variants[0].sku);
});

test('long generated SKU digest matches canonical UTF-8 SHA256 across Unicode/multi-block values and distinguishes hidden tails and sanitization collisions', () => {
  const codes = ['WH', 'Lụa 🧵', 'Ink A', 'Ink/A', '雪'.repeat(300), '\ud800'];
  const skus = [];
  for (const code of codes) {
    const type = longType(code), product = generated(type), sku = product.catalog.variants[0].sku;
    assert.equal(sku.length, 255);
    const digest = createHash('sha256').update(JSON.stringify([product.id, type.id, code, type.sizes[0].id])).digest('hex').toUpperCase();
    assert.equal(sku.slice(-64), digest); skus.push(sku);
  }
  assert.notEqual(skus[2], skus[3]); assert.equal(skus[2].slice(0, 190), skus[3].slice(0, 190));
  const a = generated(longType('WH', 'A')), b = generated(longType('WH', 'B'));
  assert.equal(a.catalog.variants[0].sku.slice(0, 190), b.catalog.variants[0].sku.slice(0, 190));
  assert.notEqual(a.catalog.variants[0].sku, b.catalog.variants[0].sku);
  assert.equal(generated().catalog.variants[0].sku, a.catalog.variants[0].sku, 'stable across repeated generation');
  const short = createCatalogProduct(createProductType('tshirt', 'type'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'product'});
  assert.equal(short.catalog.variants[0].sku, 'PRODUCT-TYPE-WH-S', 'short existing SKU convention stays exact');
  const exact = longType(); exact.id = 'T'.repeat(64); exact.sizes[0].id = 'S'.repeat(122); exact.combinations[0].sizeId = exact.sizes[0].id;
  assert.equal(generated(exact, 'P'.repeat(64)).catalog.variants[0].sku, `${'P'.repeat(64)}-${'T'.repeat(64)}-WH-${'S'.repeat(122)}`, 'exact 255-character legacy candidate is not rewritten');
});

test('Ready/Synced constrain only enabled SKUs to 255 UTF-16 units; Draft, disabled variants and exact Unicode boundary remain editable', () => {
  const product = generated();
  for (const status of ['ready', 'synced']) for (const sku of ['X'.repeat(256), '🧵'.repeat(128)]) {
    const invalid = structuredClone(product); invalid.status = status; invalid.catalog.variants[0].sku = sku;
    assert.throws(() => validateCatalogProduct(invalid), /sku.*255/i);
  }
  for (const status of ['draft', 'ready', 'synced']) {
    const boundary = structuredClone(product); boundary.status = status; boundary.catalog.variants[0].sku = '🧵'.repeat(127) + 'X';
    assert.doesNotThrow(() => validateCatalogProduct(boundary));
  }
  const draft = structuredClone(product); draft.catalog.variants[0].sku = 'X'.repeat(300); assert.doesNotThrow(() => validateCatalogProduct(draft));
  const disabled = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'disabled'});
  disabled.status = 'ready'; disabled.catalog.variants[1].enabled = false; disabled.catalog.variants[1].sku = 'X'.repeat(300);
  assert.doesNotThrow(() => validateCatalogProduct(disabled));
});

test('actual current native approval cannot promote oversized SKU; Draft and historical Ready records/history/PNG survive SQLite restart unchanged', async t => {
  const f = await fixture(t), product = generated(); product.catalog.variants[0].sku = 'X'.repeat(256);
  const bytes = await sharp({create: {width: 12, height: 12, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'artwork.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  product.artworkUrl = asset.url; product.catalog.layouts[0].artworkUrl = asset.url;
  const png = await renderNativeSnapshotView(product, 'front', bytes);
  const image = await f.app.store.saveAsset({name: 'proof.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  product.mockupIds = ['sku-proof'];
  const mockup = {id: 'sku-proof', productId: product.id, status: 'approved', imageUrl: image.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(product)}};
  await f.app.store.upsert('mockups', mockup);
  await f.app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const response = await f.post('products', product); assert.equal(response.status, 200); const saved = await response.json();
  assert.deepEqual((await deriveMockupApprovals(saved, [mockup], f.app.store)).mockupIds, [mockup.id]);
  const rejected = await f.post('products', {...saved, status: 'ready'}); assert.equal(rejected.status, 400, await rejected.clone().text());
  assert.deepEqual(await f.app.store.get('products', product.id), saved);
  const historical = {...saved, id: 'historical-ready', status: 'ready'}; await f.app.store.upsert('products', historical);
  const historicalSynced = {...saved, id: 'historical-synced', status: 'synced'}; await f.app.store.upsert('products', historicalSynced);
  await f.restart();
  for (const row of [saved, historical, historicalSynced]) assert.deepEqual(await f.app.store.get('products', row.id), row);
  assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup); assert.deepEqual(await fs.readFile((await f.app.store.assetById(image.id)).path), png);
  const syncedReject = await f.post('products', historicalSynced); assert.equal(syncedReject.status, 400, await syncedReject.clone().text());
  assert.deepEqual(await f.app.store.get('products', historicalSynced.id), historicalSynced);
});
