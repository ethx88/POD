import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';
import {createProductType} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-batch-overrides-'));
  const secure = {encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()};
  let app = await startServer({dataDir, ...secure});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const post = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
    return {status: response.status, body: await response.json()};
  };
  const type = {...createProductType('tshirt', 'batch-type'), status: 'ready'};
  assert.equal((await post('/api/records/productTypes', type)).status, 200);
  assert.equal((await post('/api/records/designs', {id: 'batch-design', title: 'Design', imageUrl: ''})).status, 200);
  for (const id of ['store-a', 'store-b']) {
    assert.equal((await post('/api/records/stores', {id, name: id, domain: `${id}.myshopify.com`, authMode: 'token', secret: `fixture-${id}`})).status, 200);
  }
  const item = {typeId: type.id, productId: 'batch-product', colorIds: type.colors.slice(0, 2).map(color => color.id), sizeIds: type.sizes.slice(0, 2).map(size => size.id)};
  const batch = items => post('/api/catalog/batch', {batchId: 'batch-retry', designId: 'batch-design', items});
  const initial = await batch([item]);
  assert.deepEqual(initial.body.errors, []);
  let product = initial.body.products[0];
  product.catalog.variants[0].price = 0;
  product.catalog.variants[0].sku = 'manual-sku';
  product.catalog.variants[0].enabled = false;
  product.catalog.selectedColorId = product.catalog.variants[1].colorId;
  product.catalog.selectedSizeId = product.catalog.variants[1].sizeId;
  product.storeOverrides = Object.fromEntries(['store-a', 'store-b'].map((id, index) => [id, {
    title: `Listing ${id}`, description: `Description ${id}`, currency: index ? 'EUR' : 'USD',
    customizerOptions: {enabled: false, color: '#112233'},
    prices: Object.fromEntries(product.catalog.variants.map((variant, i) => [variant.id, i ? 42.75 + index : 0])),
  }]));
  product = (await post('/api/records/products', product)).body;
  assert.ok(product.catalog, JSON.stringify(product));
  const history = {id: 'completed-history', productId: product.id, product: structuredClone(product), completed: [product.id], customizerOptions: {keep: true}};
  for (const collection of ['catalogBackups', 'customizations', 'orders']) await app.store.upsert(collection, history);
  async function rawHistory() {
    const SQL = await initSqlJs();
    const db = new SQL.Database(await fs.readFile(path.join(dataDir, 'pod-studio.sqlite')));
    try {return db.exec("SELECT collection,id,data,updated_at FROM records WHERE collection IN ('catalogBackups','customizations','orders') ORDER BY collection,id")[0].values;}
    finally {db.close();}
  }
  return {post, batch, type, item, product, rawHistory, get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir, ...secure});}};
}

for (const axis of ['colorIds', 'sizeIds']) test(`batch narrows ${axis} and only prunes deselected store prices across API retry and restart`, async t => {
  const f = await fixture(t), before = await f.rawHistory();
  const selected = {...f.item, [axis]: [f.item[axis][0]]};
  const result = await f.batch([selected]);
  assert.deepEqual(result.body.errors, []);
  const saved = result.body.products[0];
  assert.equal(saved.id, f.product.id);
  assert.equal(saved.status, 'draft');
  assert.equal(saved.catalog.batchId, f.product.catalog.batchId);
  assert.equal(saved.revision, f.product.revision + 1);
  const retained = new Set(saved.catalog.variants.map(variant => variant.id));
  for (const variant of saved.catalog.variants) assert.deepEqual(variant, f.product.catalog.variants.find(old => old.id === variant.id));
  for (const [id, override] of Object.entries(f.product.storeOverrides)) {
    assert.deepEqual(saved.storeOverrides[id], {...override, prices: Object.fromEntries(Object.entries(override.prices).filter(([variantId]) => retained.has(variantId)))});
    assert.equal(saved.storeOverrides[id].prices[f.product.catalog.variants[0].id], 0);
  }
  assert.equal(saved.price, saved.catalog.variants.find(variant => variant.colorId === saved.catalog.selectedColorId && variant.sizeId === saved.catalog.selectedSizeId).price);
  assert.deepEqual((await f.batch([selected])).body.products, [saved], 'same selection retry must not increment revision');
  assert.deepEqual(await f.rawHistory(), before);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', saved.id), saved);
  assert.deepEqual((await f.batch([selected])).body.products, [saved]);
  assert.deepEqual(await f.rawHistory(), before, 'raw historical JSON and timestamps survive restart');
  for (const id of ['store-a', 'store-b']) assert.equal(await f.app.store.getSecret('store', id), `fixture-${id}`);
});

test('unchanged batch selection retains every override and manual variant without revision changes', async t => {
  const f = await fixture(t), before = await f.rawHistory();
  assert.deepEqual((await f.batch([f.item])).body.products, [f.product]);
  await f.restart();
  assert.deepEqual((await f.batch([f.item])).body.products, [f.product]);
  assert.deepEqual(await f.rawHistory(), before);
});

test('batch pruning cannot sanitize unknown variant prices, malformed metadata or unknown stores', async t => {
  const f = await fixture(t), before = await f.rawHistory();
  const mutations = [
    product => {product.storeOverrides['store-a'].prices['unknown-variant'] = 10;},
    product => {product.storeOverrides['store-a'].title = {malformed: true};},
    product => {product.storeOverrides['store-a'].prices = [];},
    product => {product.storeOverrides['missing-store'] = structuredClone(product.storeOverrides['store-a']);},
  ];
  for (const mutate of mutations) {
    const malformed = structuredClone(f.product); mutate(malformed);
    const rejected = await f.post('/api/records/products', malformed);
    assert.equal(rejected.status, 400);
    assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
    await f.app.store.upsert('products', malformed);
    const result = await f.batch([{...f.item, colorIds: [f.item.colorIds[0]]}]);
    assert.equal(result.body.products.length, 0);
    assert.equal(result.body.errors[0].status, 400);
    assert.deepEqual(await f.app.store.get('products', f.product.id), malformed);
    await f.app.store.upsert('products', f.product);
  }
  assert.deepEqual(await f.rawHistory(), before);
});

test('changed batch selection retains draft and type-revision guards without touching persisted history', async t => {
  const f = await fixture(t), before = await f.rawHistory();
  const selected = {...f.item, colorIds: [f.item.colorIds[0]]};
  for (const status of ['ready', 'synced']) {
    const completed = {...f.product, status};
    await f.app.store.upsert('products', completed);
    const result = await f.batch([selected]);
    assert.equal(result.body.products.length, 0);
    assert.equal(result.body.errors[0].status, 409);
    assert.deepEqual(await f.app.store.get('products', completed.id), completed);
    assert.deepEqual((await f.batch([f.item])).body.products, [completed], 'same selection remains idempotent for completed items');
  }
  await f.app.store.upsert('products', f.product);
  const type = await f.app.store.get('productTypes', f.type.id);
  await f.app.store.upsert('productTypes', {...type, revision: type.revision + 1});
  const result = await f.batch([selected]);
  assert.equal(result.body.errors[0].status, 409);
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.deepEqual(await f.rawHistory(), before);
});
