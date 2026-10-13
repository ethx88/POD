import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.mjs';
import {readShopifyMapping, shopifyMappingKey} from '../server/shopify-mapping.mjs';

const shop = {id: 'shop', name: 'Fixture', domain: 'old.myshopify.com', authMode: 'token'};
async function fixture(t, persistent) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round25-mapping-'));
  const secure = persistent ? {encrypt: async value => Buffer.from(value), decrypt: value => value.toString()} : {};
  let app = await startServer({dataDir, ...secure});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const api = (route, record, method = 'POST') => fetch(`http://127.0.0.1:${app.port}${route}`, {method, ...(record === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(record)})});
  assert.equal((await api('/api/records/stores', {...shop, secret: 'fixture-old'})).status, 200);
  const owned = [
    {id: 'shop:product', remoteId: 'gid://shopify/Product/1', handle: 'old-handle', mediaIdsByAsset: {asset: 'old-media'}},
    {id: 'shop:partial', productId: 'partial', remoteId: 'gid://shopify/Product/2'},
    {id: shopifyMappingKey('shop', 'colon:product'), storeId: 'shop', productId: 'colon:product', remoteId: 'gid://shopify/Product/3'},
  ];
  const preserved = [
    {id: 'shop:product:child', remoteId: 'gid://shopify/Product/4'},
    {id: 'shop:foreign', storeId: 'other', productId: 'foreign', remoteId: 'gid://shopify/Product/5'},
    {id: 'shop:contradiction', productId: 'different', remoteId: 'gid://shopify/Product/6'},
    {id: 'other:product', remoteId: 'gid://shopify/Product/7'},
    {id: 'shop:null-owner', storeId: null, remoteId: 'gid://shopify/Product/8'},
  ];
  for (const row of [...owned, ...preserved]) await app.store.upsert('remoteMaps', row);
  const history = {id: 'mapping-history', storeId: shop.id, remoteProductId: owned[0].remoteId};
  for (const collection of ['orders', 'catalogBackups', 'customizations']) await app.store.upsert(collection, history);
  return {api, owned, preserved, history, get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir, ...secure});}};
}
async function assertClean(f) {
  for (const row of f.owned) assert.equal(await f.app.store.get('remoteMaps', row.id), null, `cleared owned ${row.id}`);
  assert.equal(await readShopifyMapping(f.app.store, shop.id, 'product'), null, 'old GID cannot be adopted');
  assert.equal(await readShopifyMapping(f.app.store, shop.id, 'partial'), null);
  for (const row of f.preserved) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row, `preserved ${row.id}`);
  assert.equal(await readShopifyMapping(f.app.store, 'shop', 'product:child'), null, 'ambiguous retained key is not evidence of ownership');
  assert.equal(await readShopifyMapping(f.app.store, 'shop:product', 'child'), null);
  for (const collection of ['orders', 'catalogBackups', 'customizations']) assert.deepEqual(await f.app.store.get(collection, f.history.id), f.history);
}

for (const persistent of [false, true]) {
  test(`API delete/recreate cannot adopt fieldless legacy remote IDs (${persistent ? 'encrypted' : 'session'})`, async t => {
    const f = await fixture(t, persistent);
    assert.deepEqual(await readShopifyMapping(f.app.store, shop.id, 'product'), f.owned[0], 'baseline legacy mapping is readable');
    assert.equal((await f.api('/api/records/stores/shop', undefined, 'DELETE')).status, 200);
    assert.equal(await f.app.store.getSecret('store', shop.id), null);
    assert.equal((await f.api('/api/records/stores', {...shop, domain: 'replacement.myshopify.com', secret: 'fixture-new'})).status, 200);
    await assertClean(f);
    await f.restart(); await assertClean(f);
  });
  for (const change of [{domain: 'replacement.myshopify.com'}, {authMode: 'client_credentials', clientId: 'replacement-client'}]) {
    test(`API identity replacement clears adopted legacy mappings (${persistent ? 'encrypted' : 'session'}, ${Object.keys(change)[0]})`, async t => {
      const f = await fixture(t, persistent);
      assert.equal((await f.api('/api/records/stores', {...shop, ...change, secret: 'fixture-new'})).status, 200);
      await assertClean(f);
      assert.equal(await f.app.store.getSecret('store', shop.id), 'fixture-new');
      await f.restart(); await assertClean(f);
    });
  }
}

test('same identity edits and token rotation retain readable fieldless mappings and handles', async t => {
  const f = await fixture(t, true);
  assert.equal((await f.api('/api/records/stores', {...shop, name: 'Renamed', domain: 'HTTPS://OLD.MYSHOPIFY.COM/', secret: 'fixture-rotated'})).status, 200);
  for (const row of [...f.owned, ...f.preserved]) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row);
  assert.deepEqual(await readShopifyMapping(f.app.store, shop.id, 'product'), f.owned[0]);
  await f.restart();
  assert.deepEqual(await readShopifyMapping(f.app.store, shop.id, 'product'), f.owned[0]);
});


test('deleting a colon-containing store clears explicit owned mappings but retains ambiguous fieldless legacy evidence', async t => {
  const f = await fixture(t, true), colonShop = {...shop, id: 'shop:branch'};
  assert.equal((await f.api('/api/records/stores', {...colonShop, secret: 'fixture-colon'})).status, 200);
  const ambiguous = {id: 'shop:branch:product', remoteId: 'gid://shopify/Product/9'};
  const explicit = {id: shopifyMappingKey(colonShop.id, 'product'), storeId: colonShop.id, productId: 'product', remoteId: 'gid://shopify/Product/10'};
  for (const row of [ambiguous, explicit]) await f.app.store.upsert('remoteMaps', row);
  assert.deepEqual(await readShopifyMapping(f.app.store, colonShop.id, 'product'), explicit);
  assert.equal((await f.api('/api/records/stores/shop%3Abranch', undefined, 'DELETE')).status, 200);
  assert.equal(await f.app.store.get('remoteMaps', explicit.id), null);
  assert.deepEqual(await f.app.store.get('remoteMaps', ambiguous.id), ambiguous);
  assert.equal(await readShopifyMapping(f.app.store, colonShop.id, 'product'), null);
  for (const row of [...f.owned, ...f.preserved]) assert.deepEqual(await f.app.store.get('remoteMaps', row.id), row, 'another store remains untouched');
  await f.restart();
  assert.deepEqual(await f.app.store.get('remoteMaps', ambiguous.id), ambiguous);
  assert.equal(await readShopifyMapping(f.app.store, colonShop.id, 'product'), null);
});
