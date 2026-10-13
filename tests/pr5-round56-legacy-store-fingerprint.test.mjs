import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-legacy-store-proof-'));
  const app = await startServer({dataDir: dir});
  t.after(async () => {await app.close(); await fs.rm(dir, {recursive: true, force: true});});
  const product = {id: 'legacy', title: 'Base', description: 'Base description', kind: 'tshirt', color: '#ffffff', price: 24,
    sizes: ['S'], artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, status: 'ready',
    storeOverrides: {a: {currency: 'USD', prices: {}, title: 'Store A', description: 'A description'}, b: {currency: 'USD', prices: {}, title: 'Store B', descriptionHtml: '<p>B description</p>'}}};
  await app.store.upsert('products', product);
  const backup = {id: 'history', products: [structuredClone(product)]};
  await app.store.upsert('catalogBackups', backup);
  for (const id of ['a', 'b']) {
    await app.store.upsert('stores', {id, name: id, domain: `${id}.myshopify.com`});
    await app.store.upsert('remoteMaps', {id: `${id}:legacy`, storeId: id, productId: product.id, remoteId: 'gid://shopify/Product/123', status: 'synced', updatedAt: '2026-10-01T00:00:00Z'});
  }
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://storefront.example', secret: 'disposable-admin-token-for-local-tests-only'}));
  const base = `http://127.0.0.1:${app.port}`;
  return {app, dir, product, backup, async summaries() {return (await fetch(`${base}/api/state`).then(r => r.json())).listingSummaries;},
    async attach(id) {
      const nativeFetch = globalThis.fetch, externalCalls = [];
      globalThis.fetch = async (input, options) => {
        if (String(input).startsWith('https://')) {externalCalls.push(String(input)); throw new Error('Unexpected external dispatch');}
        return nativeFetch(input, options);
      };
      try {const response = await fetch(`${base}/api/stores/${id}/customize`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId: product.id})}); assert.deepEqual(externalCalls, []); return response;}
      finally {globalThis.fetch = nativeFetch;}
    },
    save(record) {return fetch(`${base}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});}};
}

test('legacy completion stores only its own mapping proof and missing historical proofs stay stale', async t => {
  const f = await fixture(t), beforeB = await f.app.store.get('remoteMaps', 'b:legacy');
  const synced = await completeProductSync(f.app.store, f.product, 'a');
  assert.equal((await f.app.store.get('remoteMaps', 'a:legacy')).localProductFingerprint, catalogSyncFingerprint(synced, 'a'));
  assert.deepEqual(await f.app.store.get('remoteMaps', 'b:legacy'), beforeB);
  assert.deepEqual((await f.summaries()).map(s => [s.storeId, s.status]), [['a', 'synced'], ['b', 'outdated']]);
  const response = await f.attach('b');
  assert.equal(response.status, 409, await response.clone().text()); assert.match((await response.json()).error, /bằng chứng đồng bộ/);
  assert.deepEqual(await f.app.store.get('catalogBackups', 'history'), f.backup);
  const disk = await createStorage({dataDir: f.dir});
  try {assert.equal((await disk.get('remoteMaps', 'a:legacy')).localProductFingerprint, catalogSyncFingerprint(synced, 'a')); assert.deepEqual(await disk.get('remoteMaps', 'b:legacy'), beforeB);}
  finally {await disk.close();}
});

for (const edit of ['shared price', 'store B override']) test(`syncing one legacy store after a ${edit} edit does not make another store current`, async t => {
  const f = await fixture(t);
  let saved = await completeProductSync(f.app.store, f.product, 'a'); saved = await completeProductSync(f.app.store, saved, 'b');
  const originalB = await f.app.store.get('remoteMaps', 'b:legacy');
  const input = edit === 'shared price' ? {...saved, price: 37} : {...saved, storeOverrides: {...saved.storeOverrides, b: {...saved.storeOverrides.b, title: 'Changed B'}}};
  const responseSave = await f.save(input); assert.equal(responseSave.status, 200, await responseSave.clone().text());
  const edited = await responseSave.json(); assert.equal(edited.status, 'draft');
  await completeProductSync(f.app.store, edited, 'a');
  assert.deepEqual((await f.summaries()).map(s => [s.storeId, s.status]), [['a', 'synced'], ['b', 'outdated']]);
  assert.deepEqual(await f.app.store.get('remoteMaps', 'b:legacy'), originalB);
  const response = await f.attach('b'); assert.equal(response.status, 409, await response.clone().text()); assert.match((await response.json()).error, /bằng chứng đồng bộ/);
});

test('legacy mapping fingerprints track effective store content, inheritance and explicit empty descriptions', () => {
  const product = {id: 'legacy', title: 'Base', description: 'Base plain', descriptionHtml: '<p>Base rich</p>', price: 24,
    storeOverrides: {a: {title: 'A', description: 'A plain'}, b: {title: 'B'}}};
  const proof = catalogSyncFingerprint(product, 'a');
  assert.equal(catalogSyncFingerprint({...product, title: 'Changed base', descriptionHtml: '<p>Changed base</p>',
    storeOverrides: {...product.storeOverrides, b: {title: 'Changed B'}}}, 'a'), proof);
  for (const override of [{title: 'Changed A', description: 'A plain'}, {title: 'A', description: ''}, {title: 'A', descriptionHtml: '<p>A rich</p>'}, {title: 'A'}]) {
    assert.notEqual(catalogSyncFingerprint({...product, storeOverrides: {...product.storeOverrides, a: override}}, 'a'), proof);
  }
  const inherited = {...product, storeOverrides: {a: {description: null, descriptionHtml: null}}};
  assert.equal(catalogSyncFingerprint(inherited, 'a'), catalogSyncFingerprint({...product, storeOverrides: {}}, 'a'));
  assert.notEqual(catalogSyncFingerprint({...product, storeOverrides: {...product.storeOverrides, b: {title: 'Changed B'}}}), catalogSyncFingerprint(product));
});
