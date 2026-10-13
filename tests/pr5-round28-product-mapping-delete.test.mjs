import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import initSqlJs from 'sql.js';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {readShopifyMapping, shopifyMappingKey} from '../server/shopify-mapping.mjs';

async function fixture(t, {persistent = true, productId = 'target'} = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round28-product-delete-'));
  const secure = persistent ? {encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()} : {};
  let app = await startServer({dataDir: root, ...secure});
  t.after(async () => {await app.close(); await fs.rm(root, {recursive: true, force: true});});
  const api = (route, body, method = 'POST') => fetch(`http://127.0.0.1:${app.port}${route}`, {method, ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'historical.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Old product', imageUrl: asset.url}, {id: productId});
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  await app.store.upsert('products', product);
  const otherProduct = {...structuredClone(product), id: 'other-product'};
  await app.store.upsert('products', otherProduct);
  for (const id of ['shop', 'other', 'shop:branch']) assert.equal((await api('/api/records/stores', {id, name: 'Fixture shop', domain: 'fixture.myshopify.com', secret: `credential-${id}`})).status, 200);
  const owned = [
    {id: shopifyMappingKey('shop', productId), storeId: 'shop', productId, remoteId: 'gid://shopify/Product/1'},
    {id: shopifyMappingKey('other', productId), storeId: 'other', productId, remoteId: 'gid://shopify/Product/2'},
    {id: shopifyMappingKey('shop:branch', productId), storeId: 'shop:branch', productId, remoteId: 'gid://shopify/Product/3'},
    {id: `explicit:${productId}`, productId, remoteId: 'gid://shopify/Product/4'},
    ...(!productId.includes(':') ? [
      {id: `legacy:${productId}`, remoteId: 'gid://shopify/Product/5'},
      {id: `partial:${productId}`, storeId: 'partial', remoteId: 'gid://shopify/Product/6'},
    ] : []),
  ];
  const preserved = [
    {id: 'shop:other-product', storeId: 'shop', productId: 'other-product', remoteId: 'gid://shopify/Product/11'},
    {id: `foreign:${productId}`, storeId: 'different-store', remoteId: 'gid://shopify/Product/12'},
    {id: `contradicted:${productId}`, productId: 'other-product', remoteId: 'gid://shopify/Product/13'},
    {id: `null:${productId}`, productId: null, remoteId: 'gid://shopify/Product/14'},
    {id: `unknown:branch:${productId}`, remoteId: 'gid://shopify/Product/15'},
    {id: shopifyMappingKey('shop', `${productId}:child`), storeId: 'shop', productId: `${productId}:child`, remoteId: 'gid://shopify/Product/16'},
    ...(productId.includes(':') ? [{id: `legacy:${productId}`, remoteId: 'gid://shopify/Product/17'}] : []),
  ];
  for (const record of [...owned, ...preserved]) await app.store.upsert('remoteMaps', record);
  const history = {id: 'history', productId, storeId: 'shop', remoteProductId: owned[0].remoteId, imageUrl: asset.url};
  for (const collection of ['orders', 'catalogBackups', 'customizations', 'mockups']) await app.store.upsert(collection, history);
  const preservedMockups = [{...history, id: 'foreign-mockup', productId: 'other-product'}, {...history, id: 'ambiguous-mockup', productId: [productId]}];
  for (const mockup of preservedMockups) await app.store.upsert('mockups', mockup);
  await app.store.setSecret('storefront-publish', 'old-token', 'old-template');
  await app.store.setSecret('storefront-snapshot', 'old-token', 'old-snapshot');
  return {root, api, asset, bytes, product, otherProduct, owned, preserved, preservedMockups, history, persistent, get app() {return app;},
    remove: () => api(`/api/records/products/${encodeURIComponent(productId)}`, undefined, 'DELETE'),
    async reopen(mutator) {await app.close(); if (mutator) await mutator(); app = await startServer({dataDir: root, ...secure});}};
}
async function sqlSnapshot(f, operation) {
  const sql = await initSqlJs();
  const db = new sql.Database(await fs.readFile(path.join(f.root, 'pod-studio.sqlite')));
  try {return await operation(db);} finally {db.close();}
}
async function assertPreserved(f, restarted = false, ownedMockupPresent = false) {
  for (const row of f.preserved) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row);
  assert.deepEqual(await f.app.store.get('products', f.otherProduct.id), f.otherProduct);
  for (const collection of ['orders', 'catalogBackups', 'customizations']) assert.deepEqual(await f.app.store.get(collection, f.history.id), f.history);
  assert.deepEqual(await f.app.store.get('mockups', f.history.id), ownedMockupPresent ? f.history : null);
  for (const mockup of f.preservedMockups) assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path), f.bytes);
  for (const id of ['shop', 'other', 'shop:branch']) assert.equal(await f.app.store.getSecret('store', id), restarted && !f.persistent ? null : `credential-${id}`);
  assert.equal(await f.app.store.getSecret('storefront-publish', 'old-token'), restarted && !f.persistent ? null : 'old-template');
  assert.equal(await f.app.store.getSecret('storefront-snapshot', 'old-token'), restarted && !f.persistent ? null : 'old-snapshot');
}

for (const persistent of [true, false]) for (const productId of ['target', 'target:branch']) test(`API product delete and same-ID recreation purge only owned mappings (${persistent ? 'encrypted' : 'session'}, ${productId})`, async t => {
  const f = await fixture(t, {persistent, productId});
  assert.deepEqual(await readShopifyMapping(f.app.store, 'shop', productId), f.owned[0]);
  assert.equal((await f.remove()).status, 200);
  assert.equal(await f.app.store.get('products', productId), null);
  for (const row of f.owned) assert.equal(await f.app.store.get('remoteMaps', row.id), null, row.id);
  await assertPreserved(f);
  const recreated = {...structuredClone(f.product), title: 'New local product', revision: 1};
  const response = await f.api('/api/records/products', recreated);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(await readShopifyMapping(f.app.store, 'shop', productId), null);
  if (!productId.includes(':')) assert.equal(await readShopifyMapping(f.app.store, 'legacy', productId), null);
  await f.reopen();
  for (const row of f.owned) assert.equal(await f.app.store.get('remoteMaps', row.id), null, row.id);
  assert.equal(await readShopifyMapping(f.app.store, 'shop', productId), null);
  await assertPreserved(f, true);
});

test('SQLite deletion failure rolls back product and every owned mapping together before persistence', async t => {
  const f = await fixture(t);
  await f.reopen(async () => sqlSnapshot(f, db => {
    db.run("CREATE TRIGGER reject_mapping_delete BEFORE DELETE ON records WHEN OLD.collection = 'remoteMaps' AND OLD.id = 'shop:target' BEGIN SELECT RAISE(ABORT, 'Injected mapping deletion failure'); END;");
    return fs.writeFile(path.join(f.root, 'pod-studio.sqlite'), Buffer.from(db.export()));
  }));
  const product = await f.app.store.get('products', f.product.id), stamp = f.app.store.mutationVersion();
  assert.equal((await f.remove()).status, 500);
  assert.deepEqual(await f.app.store.get('products', f.product.id), product);
  for (const row of [...f.owned, ...f.preserved]) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row);
  assert.equal(f.app.store.mutationVersion(), stamp);
  await assertPreserved(f, false, true);
  await f.reopen();
  assert.deepEqual(await f.app.store.get('products', f.product.id), product);
  for (const row of f.owned) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row);
  await assertPreserved(f, true, true);
});

test('persist EIO restores product and mappings in memory and disk without leaking through another acknowledgement', async t => {
  const f = await fixture(t), product = await f.app.store.get('products', f.product.id);
  const rename = fs.rename;
  let injected = false;
  fs.rename = async (source, destination) => {
    if (!injected && destination === path.join(f.root, 'pod-studio.sqlite')) {injected = true; throw Object.assign(new Error('Injected persist EIO'), {code: 'EIO'});}
    return rename(source, destination);
  };
  try {
    assert.equal((await f.remove()).status, 500);
    assert.equal(injected, true);
    assert.deepEqual(await f.app.store.get('products', f.product.id), product);
    for (const row of f.owned) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row);
    await assertPreserved(f, false, true);
    await sqlSnapshot(f, db => {
      const get = (collection, id) => {const s = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?'); s.bind([collection, id]); try {return s.step() ? JSON.parse(s.getAsObject().data) : null;} finally {s.free();}};
      assert.deepEqual(get('products', f.product.id), product);
      assert.deepEqual(get('mockups', f.history.id), f.history);
      for (const mockup of f.preservedMockups) assert.deepEqual(get('mockups', mockup.id), mockup);
      for (const row of f.owned) assert.deepEqual(get('remoteMaps', row.id), row);
    });
  } finally {fs.rename = rename;}
  await f.app.store.upsert('designs', {id: 'recovery', title: 'Unrelated acknowledgement'});
  await f.reopen();
  assert.deepEqual(await f.app.store.get('products', f.product.id), product);
  for (const row of f.owned) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row);
  await assertPreserved(f, true, true);
  assert.equal((await f.remove()).status, 200, 'an explicit retry acknowledges persistence after EIO');
  await f.reopen();
  assert.equal(await f.app.store.get('products', f.product.id), null);
  for (const row of f.owned) assert.equal(await f.app.store.get('remoteMaps', row.id), null);
  await assertPreserved(f, true);
});

test('repeated product deletion stays scoped and cannot purge a colon suffix or another product mapping', async t => {
  const f = await fixture(t);
  assert.equal((await f.remove()).status, 200);
  assert.equal((await f.remove()).status, 200);
  await assertPreserved(f);
  assert.equal(await readShopifyMapping(f.app.store, 'shop', f.product.id), null);
  await f.reopen(); await assertPreserved(f, true);
});
