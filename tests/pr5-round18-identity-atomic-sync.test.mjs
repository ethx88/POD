import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

const oldStore = {id: 'shop', name: 'Fixture', domain: 'old.myshopify.com', authMode: 'token'};
const adminToken = 'fixture-publication-admin-token-32-characters';
function deferred() {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round18-'));
  let app = await startServer({dataDir: path.join(root, 'local')});
  const remote = await startStorefrontServer({dataDir: path.join(root, 'remote'), port: 0, publicBaseUrl: 'https://publication.example', adminToken, encryptionKey: 'ab'.repeat(32)});
  t.after(async () => {await app.close(); await remote.close(); await fs.rm(root, {recursive: true, force: true});});
  const api = (route, body) => fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  assert.equal((await api('/api/records/stores', {...oldStore, secret: 'old-fixture'})).status, 200);
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://publication.example', secret: adminToken}));
  const bytes = await sharp({create: {width: 12, height: 12, channels: 4, background: '#eeddcc'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'fixture.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Fixture', imageUrl: asset.url}, {id: 'product'});
  product.status = 'synced';
  product.slots = [{id: 'name', label: 'Name', type: 'text', x: .2, y: .3, width: .5, height: .1, fontSize: 24, color: '#111111', maxLength: 12}];
  product.mockupIds = ['approved'];
  await app.store.upsert('products', product);
  await app.store.upsert('mockups', {id: 'approved', productId: product.id, imageUrl: asset.url, status: 'approved',
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}});
  const mapping = {id: 'shop:product', storeId: 'shop', productId: 'product', remoteId: 'gid://shopify/Product/1', localProductFingerprint: catalogSyncFingerprint(product), catalogVariantIds: Object.fromEntries(product.catalog.variants.filter(v => v.enabled).map((v, i) => [v.id, `gid://shopify/ProductVariant/${i+1}`]))};
  await app.store.upsert('remoteMaps', mapping);
  return {root, api, remote, product, mapping, asset, get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir: path.join(root, 'local')});}};
}

for (const stage of ['metafield', 'activation', 'activation-failure']) test(`identity replacement while ${stage} awaits is rejected without stranding attachment`, async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  const nativeFetch = globalThis.fetch, operations = [];
  let failedActivation = false;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://publication.example/')) {
      const activation = String(url).endsWith('/activate-publication');
      if (activation) operations.push('activate');
      const response = await nativeFetch(String(url).replace('https://publication.example', `http://127.0.0.1:${f.remote.port}`), options);
      if (activation && stage.startsWith('activation')) {
        entered.resolve(); await release.promise;
        if (stage === 'activation-failure' && !failedActivation) {failedActivation = true; throw new Error('Fixture lost activation response');}
      }
      return response;
    }
    if (String(url).startsWith('https://old.myshopify.com/')) {
      const {query} = JSON.parse(options.body);
      if (query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {id: f.mapping.remoteId, options: [{name: 'Color'}, {name: f.product.catalog.typeSnapshot.sizeLabel}], variants: {nodes: f.product.catalog.variants.filter(v => v.enabled).map((v, i) => ({id: `gid://shopify/ProductVariant/${i+1}`, selectedOptions: [{name: 'Color', value: v.colorName}, {name: f.product.catalog.typeSnapshot.sizeLabel, value: v.sizeName}]})), pageInfo: {hasNextPage: false}}}}});
      if (query.includes('PodStudioStorefrontOrigins')) return Response.json({data: {shop: {myshopifyDomain: oldStore.domain, primaryDomain: {url: 'https://shop.example'}}}});
      assert.ok(query.includes('PodStudioCustomizer'));
      operations.push('metafield');
      if (stage === 'metafield') {entered.resolve(); await release.promise;}
      return Response.json({data: {metafieldsSet: {metafields: [{id: 'gid://shopify/Metafield/1'}], userErrors: []}}});
    }
    return nativeFetch(url, options);
  };
  try {
    const pending = f.api('/api/stores/shop/customize', {productId: 'product'});
    await Promise.race([entered.promise, pending.then(async response => {throw new Error(`Attachment returned before fixture barrier: ${response.status} ${await response.text()}`);})]);
    assert.equal((await f.api('/api/records/stores', {...oldStore, domain: 'new.myshopify.com', secret: 'new-fixture'})).status, 409);
    release.resolve();
    assert.equal((await pending).status, 200);
    assert.deepEqual(operations, stage === 'activation-failure' ? ['metafield', 'activate', 'activate'] : ['metafield', 'activate']);
    assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), f.mapping);
    assert.equal((await f.app.store.get('stores', 'shop')).domain, oldStore.domain);
    assert.equal(await f.app.store.getSecret('store', 'shop'), 'old-fixture');
    assert.ok(await f.app.store.assetById(f.asset.id));
  } finally {release.resolve(); globalThis.fetch = nativeFetch;}
});

test('identity race before completion leaves product status and revision unchanged with no false synced checkpoint', async t => {
  const f = await fixture(t);
  const product = {...f.product, status: 'ready'};
  await f.app.store.upsert('products', product);
  const scoped = f.app.store.forStoreIdentity(await f.app.store.get('stores', 'shop'));
  async function replace() {await f.api('/api/records/stores', {...oldStore, domain: 'new.myshopify.com', secret: 'new-fixture'});}
  const racingStore = {...scoped,
    async upsertRevision(...args) {const saved = await scoped.upsertRevision(...args); await replace(); return saved;},
    async commitProductSync(...args) {await replace(); return scoped.commitProductSync(...args);},
  };
  await assert.rejects(completeProductSync(racingStore, product, 'shop'), error => error.status === 409);
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.equal(await f.app.store.get('remoteMaps', f.mapping.id), null);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.equal(await f.app.store.get('remoteMaps', f.mapping.id), null);
});

for (const legacy of [false, true]) for (const mutation of ['edit', 'delete', 'mapping']) test(`atomic completion preserves concurrent ${mutation} after final read (${legacy ? 'legacy' : 'catalog'})`, async t => {
  const f = await fixture(t);
  const product = legacy ? {id: 'product', kind: 'tshirt', title: 'Legacy', price: 20, status: 'ready'} : {...f.product, status: 'ready'};
  await f.app.store.upsert('products', product);
  const edited = {...product, title: 'Concurrent edit', ...(legacy ? {} : {revision: product.revision + 1})};
  const changedMapping = {...f.mapping, remoteId: 'gid://shopify/Product/2'};
  const scoped = f.app.store.forStoreIdentity(await f.app.store.get('stores', 'shop'));
  const racingStore = {...scoped, async commitProductSync(...args) {
    if (mutation === 'delete') await f.app.store.delete('products', product.id);
    else if (mutation === 'edit') await f.app.store.upsert('products', edited);
    else await f.app.store.upsert('remoteMaps', changedMapping);
    return scoped.commitProductSync(...args);
  }};
  await assert.rejects(completeProductSync(racingStore, product, 'shop'), error => error.status === 409);
  assert.deepEqual(await f.app.store.get('products', product.id), mutation === 'delete' ? null : mutation === 'edit' ? edited : product);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), mutation === 'delete' ? null : mutation === 'mapping' ? changedMapping : f.mapping);
  if (mutation === 'delete') {
    await f.restart();
    assert.equal(await f.app.store.get('products', product.id), null);
    assert.equal(await f.app.store.get('remoteMaps', f.mapping.id), null);
  }
});

test('missing mapping prevents syncing or increasing the product revision', async t => {
  const f = await fixture(t);
  const product = {...f.product, status: 'ready'};
  await f.app.store.upsert('products', product);
  await f.app.store.delete('remoteMaps', f.mapping.id);
  await assert.rejects(completeProductSync(f.app.store, product, 'shop'), error => error.status === 409);
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', product.id), product);
});

test('atomic SQL rollback preserves product if mapping checkpoint serialization fails', async t => {
  const f = await fixture(t);
  const product = {...f.product, status: 'ready'};
  await f.app.store.upsert('products', product);
  const scoped = f.app.store.forStoreIdentity(await f.app.store.get('stores', 'shop'));
  const next = {...product, status: 'synced', revision: product.revision + 1};
  await assert.rejects(scoped.commitProductSync(next, product, {storeId: 'shop', expectedMapping: f.mapping, fingerprint: 1n}), /BigInt/);
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), f.mapping);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), f.mapping);
});

test('successful atomic completion durably saves status, one revision and matching fingerprint together', async t => {
  const f = await fixture(t);
  const product = {...f.product, status: 'ready'};
  await f.app.store.upsert('products', product);
  const unrelated = {...f.mapping, id: 'other:product', storeId: 'other'};
  await f.app.store.upsert('remoteMaps', unrelated);
  const scoped = f.app.store.forStoreIdentity(await f.app.store.get('stores', 'shop'));
  const saved = await completeProductSync(scoped, product, 'shop');
  assert.deepEqual(saved, {...product, status: 'synced', revision: product.revision + 1});
  const expectedMapping = {...f.mapping, localProductFingerprint: catalogSyncFingerprint(product)};
  assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), expectedMapping);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', product.id), saved);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), expectedMapping);
  assert.deepEqual(await f.app.store.get('remoteMaps', unrelated.id), unrelated);
  assert.ok(await f.app.store.assetById(f.asset.id));
});
