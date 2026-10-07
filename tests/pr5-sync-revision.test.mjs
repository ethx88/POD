import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createStorage} from '../server/storage.mjs';
import {completeProductSync} from '../server/index.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-sync-revision-'));
  const store = await createStorage({dataDir: directory});
  t.after(async () => {await store.close(); await fs.rm(directory, {recursive: true, force: true});});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: '/samples/bloom.svg'}, {id: 'product'});
  product.status = 'ready';
  await store.upsert('products', product);
  return {store, product};
}

test('sync completion preserves accepted edits and reports an old remote snapshot', async t => {
  const {store, product} = await fixture(t);
  const edited = {...structuredClone(product), revision: product.revision + 1, title: 'Edited during sync', price: 42};
  edited.catalog.variants[0].price = 42;
  edited.slots = [{id: 'name', label: 'Name', type: 'text', x: .1, y: .1, width: .2, height: .1}];
  edited.catalog.layouts[0].placement.x += .01;
  await store.upsertRevision('products', edited, product.revision);
  await assert.rejects(completeProductSync(store, product), error => error.status === 409 && /đồng bộ lại/.test(error.message));
  assert.deepEqual(await store.get('products', product.id), edited);
});

test('unchanged sync completion increments the catalog revision for status mutation', async t => {
  const {store, product} = await fixture(t);
  const saved = await completeProductSync(store, product);
  assert.deepEqual(saved, {...product, status: 'synced', revision: product.revision + 1});
  assert.deepEqual(await store.get('products', product.id), saved);
});

test('sync compare-and-swap catches an edit after its final read', async t => {
  const {store, product} = await fixture(t);
  const edited = {...product, title: 'Concurrent edit', revision: product.revision + 1};
  const racingStore = {...store, async upsertRevision(collection, record, expected) {
    await store.upsertRevision(collection, edited, expected);
    return store.upsertRevision(collection, record, expected);
  }};
  await assert.rejects(completeProductSync(racingStore, product), error => error.status === 409);
  assert.deepEqual(await store.get('products', product.id), edited);
});

test('sync completion never recreates a product deleted while the remote sync awaited', async t => {
  const {store, product} = await fixture(t);
  await store.delete('products', product.id);
  await assert.rejects(completeProductSync(store, product), error => error.status === 409);
  assert.equal(await store.get('products', product.id), null);
});

for (const mutation of ['edit', 'delete']) {
  test(`legacy sync snapshot CAS preserves a concurrent ${mutation} after the final read`, async t => {
    const {store} = await fixture(t);
    const product = {id: 'legacy', title: 'Legacy', price: 20, status: 'ready'};
    const edited = {...product, title: 'Legacy edited'};
    await store.upsert('products', product);
    const racingStore = {...store, async upsertSnapshot(collection, record, expected) {
      if (mutation === 'edit') await store.upsert(collection, edited);
      else await store.delete(collection, product.id);
      return store.upsertSnapshot(collection, record, expected);
    }};
    await assert.rejects(completeProductSync(racingStore, product), error => error.status === 409);
    assert.deepEqual(await store.get('products', product.id), mutation === 'edit' ? edited : null);
  });
}

test('legacy sync completion updates only an unchanged stored snapshot', async t => {
  const {store} = await fixture(t);
  const product = {id: 'legacy', title: 'Legacy', price: 20, status: 'ready'};
  await store.upsert('products', product);
  assert.deepEqual(await completeProductSync(store, product), {...product, status: 'synced'});
});
