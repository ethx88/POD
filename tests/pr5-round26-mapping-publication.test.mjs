import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer, catalogSyncFingerprint} from '../server/index.mjs';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {shopifyMappingKey, readShopifyMapping} from '../server/shopify-mapping.mjs';
import {publishRemoteTemplate} from '../server/storefront.mjs';
import {attachShopifyCustomizer} from '../server/shopify.mjs';

const secret = 'publication-fixture-admin-token-32-characters';
const binding = {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pod-publication-'));
  const remote = await startStorefrontServer({dataDir: path.join(root, 'remote'), port: 0, publicBaseUrl: 'https://publication.example', adminToken: secret, encryptionKey: 'ab'.repeat(32)});
  let app = await startServer({dataDir: path.join(root, 'desktop'), encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()});
  const nativeFetch = globalThis.fetch;
  let base = `http://127.0.0.1:${app.port}`, remoteBase = `http://127.0.0.1:${remote.port}`;
  let shopifyMode = '', failMetafield = false, loseActivation = 0, failBeforeActivation = 0, drift = false, legacy = false, metafieldBarrier, activationResponse;
  const operations = [], activationTokens = [], metafieldTokens = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://publication.example/')) {
      const isActivation = String(url).endsWith('/activate-publication');
      if (isActivation) {
        operations.push('activate'); activationTokens.push(JSON.parse(options.body).token);
        if (failBeforeActivation > 0) {failBeforeActivation--; throw new Error('Fixture transport failed before activation reached remote');}
        if (activationResponse) return activationResponse();
      }
      const response = await nativeFetch(String(url).replace('https://publication.example', remoteBase), options);
      if (String(url).endsWith('/import-publish')) {
        operations.push('publish');
        if (drift) {const mapping = await app.store.get('remoteMaps', 'shop:product'); await app.store.upsert('remoteMaps', {...mapping, remoteId: 'gid://shopify/Product/2'});}
        if (legacy) {const value = await response.json(); delete value.activationRequired; return Response.json(value, {status: response.status});}
      }
      if (isActivation && loseActivation > 0) {loseActivation--; throw new Error('Fixture lost activation response');}
      return response;
    }
    if (String(url).startsWith('https://fixture.myshopify.com/')) {
      const {query} = JSON.parse(options.body);
      if (query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: remoteProduct}});
      if (query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
      if (query.includes('PodStudioStorefrontOrigins')) return Response.json({data: {shop: {myshopifyDomain: 'fixture.myshopify.com', primaryDomain: {url: 'https://fixture.example'}}}});
      operations.push('metafield');
      metafieldTokens.push(JSON.parse(JSON.parse(options.body).variables.metafields[0].value).token);
      if (metafieldBarrier) {const barrier = metafieldBarrier; metafieldBarrier = undefined; await barrier();}
      if (shopifyMode === 'malformed-user-errors') return Response.json({data: {metafieldsSet: {userErrors: 'malformed'}}});
      if (shopifyMode === 'missing-metafield-id') return Response.json({data: {metafieldsSet: {metafields: [], userErrors: []}}});
      if (shopifyMode === 'lost-ack') throw new Error('Fixture lost metafield acknowledgement');
      if (shopifyMode === 'http-400') return Response.json({errors: 'Fixture definitive rejection'}, {status: 400});
      return Response.json({data: {metafieldsSet: {metafields: failMetafield ? [] : [{id: 'gid://shopify/Metafield/1'}], userErrors: failMetafield ? [{message: 'Fixture rejected metafield'}] : []}}});
    }
    return nativeFetch(url, options);
  };
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await remote.close(); await rm(root, {recursive: true, force: true});});
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://publication.example', secret}));
  await app.store.upsert('stores', {id: 'shop', domain: 'fixture.myshopify.com', authMode: 'token'});
  await app.store.setSecret('store', 'shop', 'fixture-key');
  const png = await sharp({create: {width: 12, height: 12, channels: 4, background: '#eeddcc'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'art.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt', 'publication-type'), {id: 'design', title: 'Fixture', imageUrl: asset.url}, {id: 'product'});
  Object.assign(product, {status: 'synced', exportWidth: 600, exportHeight: 600, slots: [{id: 'name', label: 'Name', type: 'text', required: false, x: .2, y: .3, width: .5, height: .12, fontSize: 24, color: '#111111', maxLength: 12}]});
  product.mockupIds = ['approved'];
  await app.store.upsert('products', product);
  await app.store.upsert('mockups', {id: 'approved', productId: product.id, imageUrl: asset.url, status: 'approved',
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}});
  await app.store.upsert('remoteMaps', {id: 'shop:product', remoteId: binding.remoteProductId, localProductFingerprint: catalogSyncFingerprint(product), catalogVariantIds: Object.fromEntries(product.catalog.variants.filter(v => v.enabled).map((v, i) => [v.id, `gid://shopify/ProductVariant/${i+1}`]))});
  const remoteProduct = {id: binding.remoteProductId, title: product.title, descriptionHtml: '', tags: [], status: 'DRAFT', handle: 'fixture', updatedAt: '2026-10-08T00:00:00Z', options: [{name: 'Color'}, {name: product.catalog.typeSnapshot.sizeLabel}], variants: {nodes: product.catalog.variants.filter(v => v.enabled).map((v, i) => ({id: `gid://shopify/ProductVariant/${i+1}`, price: String(v.price), selectedOptions: [{name: 'Color', value: v.colorName}, {name: product.catalog.typeSnapshot.sizeLabel, value: v.sizeName}]})), pageInfo: {hasNextPage: false}}};
  const post = (route, body, authorized = true) => fetch(remoteBase + route, {method: 'POST', headers: {'content-type': 'application/json', ...(authorized ? {authorization: `Bearer ${secret}`} : {})}, body: JSON.stringify(body)});
  return {root, get app() {return app;}, remote, product, remoteProduct, get base() {return base;},
    async reopen() {await app.close(); app = await startServer({dataDir: path.join(root, 'desktop'), encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()}); base = `http://127.0.0.1:${app.port}`;}, remoteBase, operations, activationTokens, metafieldTokens, post,
    async publish() {return publishRemoteTemplate(app.store, product, {origin: 'https://publication.example', token: secret}, {storeId: 'shop'});},
    activate: token => post('/api/customize/admin/activate-publication', {token, shopifyBinding: {...binding}}),
    snapshot: (token, attemptId) => post('/api/customize/snapshots', {token, values: [], variantId: '1', ...(attemptId ? {attemptId} : {})}, false),
    attach: (productId = 'product') => fetch(base + '/api/stores/shop/customize', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId})}),
    setShopifyMode: value => {shopifyMode = value;}, setFailure: value => {failMetafield = value;}, loseActivation: (count = 1) => {loseActivation = count;}, failBeforeActivation: (count = 1) => {failBeforeActivation = count;}, driftMapping: () => {drift = true;}, setLegacy: () => {legacy = true;}, pauseMetafield: barrier => {metafieldBarrier = barrier;}, setActivationResponse: response => {activationResponse = response;}};
}
async function expectJson(response, status) {assert.equal(response.status, status, await response.clone().text()); return response.json();}


test('state includes fieldless unambiguous legacy mapping and excludes ambiguous ownership', async t => {
  const f = await fixture(t);
  await f.app.store.upsert('remoteMaps', {id: 'shop:other:product', remoteId: 'gid://shopify/Product/2'});
  const state = await expectJson(await fetch(f.base + '/api/state'), 200);
  assert.equal(state.listingSummaries.length, 1);
  assert.deepEqual([state.listingSummaries[0].storeId, state.listingSummaries[0].productId, state.listingSummaries[0].status], ['shop', 'product', 'synced']);
  assert.equal((await f.app.store.get('remoteMaps', 'shop:product')).storeId, undefined);
});

test('reconcile cannot authorize attachment while merchant remote variants are not covered', async t => {
  const f = await fixture(t);
  const mapping = await f.app.store.get('remoteMaps', 'shop:product');
  mapping.catalogVariantIds = Object.fromEntries(f.product.catalog.variants.filter(v => v.enabled).map((v, i) => [v.id, `gid://shopify/ProductVariant/${i+1}`]));
  await f.app.store.upsert('remoteMaps', mapping);
  const merchant = {id: 'gid://shopify/ProductVariant/999', price: '99.00', selectedOptions: [{name: 'Color', value: 'Merchant Gold'}, {name: f.product.catalog.typeSnapshot.sizeLabel, value: 'Merchant Size'}]};
  f.remoteProduct.variants.nodes.push(merchant);
  const response = await fetch(f.base + '/api/stores/shop/reconcile', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId: 'product', expectedRemoteUpdatedAt: f.remoteProduct.updatedAt})});
  const result = await expectJson(response, 200);
  assert.equal(result.reconciled, false);
  assert.deepEqual(result.unmappedRemoteVariantIds, [merchant.id]);
  await assert.rejects(attachShopifyCustomizer({id: 'shop', domain: 'fixture.myshopify.com'}, f.product, f.app.store, {endpoint: 'https://publication.example', token: 'fixture-public-token'}), error => error.status === 409);
  const sync = await fetch(f.base + '/api/stores/shop/sync', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId: 'product'})});
  const syncValue = await sync.json();
  assert.ok(JSON.stringify(syncValue).includes('no enabled local catalog mapping'), JSON.stringify(syncValue));
  await expectJson(await f.attach(), 409);
  assert.deepEqual(f.operations, []);
  assert.deepEqual(f.remoteProduct.variants.nodes.at(-1), merchant);
  await f.reopen();
  const state = await expectJson(await fetch(f.base + '/api/state'), 200);
  assert.equal(state.listingSummaries[0].status, 'error');
  assert.deepEqual((await f.app.store.get('remoteMaps', 'shop:product')).unmappedRemoteVariantIds, [merchant.id]);
  await expectJson(await f.attach(), 409);
  f.remoteProduct.variants.nodes.pop();
  const resolved = await expectJson(await fetch(f.base + '/api/stores/shop/reconcile', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId: 'product', expectedRemoteUpdatedAt: f.remoteProduct.updatedAt})}), 200);
  assert.equal(resolved.reconciled, true);
  await expectJson(await f.attach(), 200);
});

for (const reason of ['stale-before-dispatch', 'user-errors', 'http-400']) {
  test(`staged publication is discarded after ${reason} with old active history preserved`, async t => {
    const f = await fixture(t), first = await expectJson(await f.attach(), 200);
    const oldToken = new URL(first.url).pathname.split('/').pop();
    const completed = await expectJson(await f.snapshot(oldToken, '00000000-0000-4000-8000-000000000026'), 201);
    const previewPath = new URL(completed.previewUrl).pathname;
    const previewBytes = Buffer.from(await (await fetch(f.remoteBase + previewPath)).arrayBuffer());
    const oldRecords = await f.remote.store.list('customizations');
    const oldAssetIds = await assetIds(f);
    if (reason === 'stale-before-dispatch') f.driftMapping();
    else if (reason === 'user-errors') f.setFailure(true);
    else f.setShopifyMode(reason);
    await expectJson(await f.attach(), reason === 'stale-before-dispatch' ? 409 : 500);
    const currentRecords = await f.remote.store.list('customizations');
    const oldIds = new Set(oldRecords.map(record => record.id));
    assert.deepEqual(currentRecords.filter(record => oldIds.has(record.id)), oldRecords);
    const additions = currentRecords.filter(record => !oldIds.has(record.id));
    assert.equal(additions.length, 1);
    const tombstone = additions[0];
    assert.equal(tombstone.kind, 'bridge-import-attempt');
    assert.equal(tombstone.state, 'abandoned');
    assert.equal(tombstone.cleanupComplete, true);
    assert.equal(tombstone.id, 'bridge-import-attempt-' + tombstone.attemptId);
    assert.equal(tombstone.ownerId, tombstone.receipt.templateId);
    assert.equal(tombstone.token, tombstone.receipt.token);
    assert.deepEqual(tombstone.shopifyBinding, binding);
    assert.equal(tombstone.productId, f.product.id);
    assert.equal(await f.remote.store.get('customizations', tombstone.ownerId), null);
    assert.ok(tombstone.assetIds.length > 0);
    for (const id of tombstone.assetIds) {
      assert.equal(oldAssetIds.includes(id), false);
      assert.equal(await f.remote.store.assetById(id), null);
    }
    assert.equal((await fetch(f.remoteBase + '/api/customize/template/' + tombstone.token)).status, 404);
    assert.deepEqual(await assetIds(f), oldAssetIds);
    assert.equal((await fetch(f.remoteBase + '/api/customize/template/' + oldToken)).status, 200);
    assert.deepEqual(Buffer.from(await (await fetch(f.remoteBase + previewPath)).arrayBuffer()), previewBytes);
    const replay = await expectJson(await f.snapshot(oldToken, '00000000-0000-4000-8000-000000000026'), 201);
    assert.equal(replay.customizationToken, completed.customizationToken);
  });
}

for (const reason of ['lost-ack', 'malformed-user-errors', 'missing-metafield-id', 'stale-after-dispatch', 'activation-unknown']) {
  test(`possible remote reference is retained after ${reason}`, async t => {
    const f = await fixture(t);
    if (['lost-ack', 'malformed-user-errors', 'missing-metafield-id'].includes(reason)) f.setShopifyMode(reason);
    if (reason === 'stale-after-dispatch') f.pauseMetafield(async () => {const map = await f.app.store.get('remoteMaps', 'shop:product'); await f.app.store.upsert('remoteMaps', {...map, remoteId: 'gid://shopify/Product/2'});});
    if (reason === 'activation-unknown') f.failBeforeActivation(3);
    await expectJson(await f.attach(), ['lost-ack', 'malformed-user-errors', 'missing-metafield-id'].includes(reason) ? 500 : 409);
    const token = f.metafieldTokens.at(-1);
    assert.ok(await f.remote.store.getSecret('storefront-publish', hash(token)));
    assert.ok((await f.remote.store.list('customizations')).some(record => record.kind === 'template'));
  });
}

async function assetIds(f) {const SQL = (await import('sql.js')).default; const sql = await SQL(); const db = new sql.Database(await readFile(path.join(f.root, 'remote', 'pod-studio.sqlite'))); try {return db.exec('SELECT id FROM assets ORDER BY id')[0]?.values.map(row => row[0]) || [];} finally {db.close();}}

test('state distinguishes canonical colon pairs and retains ambiguous legacy records without inferring an owner', async t => {
  const f = await fixture(t);
  await f.app.store.upsert('stores', {id: 'shop:x', domain: 'other.myshopify.com'});
  await f.app.store.upsert('products', {...structuredClone(f.product), id: 'x:product'});
  const ambiguous = {id: 'shop:x:product', remoteId: 'gid://shopify/Product/88'};
  await f.app.store.upsert('remoteMaps', ambiguous);
  assert.equal(await readShopifyMapping(f.app.store, 'shop:x', 'product'), null);
  assert.equal(await readShopifyMapping(f.app.store, 'shop', 'x:product'), null);
  for (const [storeId, productId] of [['shop:x', 'product'], ['shop', 'x:product']]) await f.app.store.upsert('remoteMaps', {id: shopifyMappingKey(storeId, productId), storeId, productId, remoteId: 'gid://shopify/Product/99'});
  await f.reopen();
  const state = await expectJson(await fetch(f.base + '/api/state'), 200);
  assert.deepEqual(state.listingSummaries.map(row => [row.storeId, row.productId]).sort(), [['shop', 'product'], ['shop', 'x:product'], ['shop:x', 'product']].sort());
  assert.deepEqual(await f.app.store.get('remoteMaps', ambiguous.id), ambiguous);
});

for (const kind of ['disabled-local', 'unknown-green', 'duplicate-option-pair', 'recoverable-unmapped']) {
  test(`reconcile retains and blocks ${kind} remote variant before attachment`, async t => {
    const f = await fixture(t);
    const mapping = await f.app.store.get('remoteMaps', 'shop:product');
    mapping.catalogVariantIds = Object.fromEntries(f.product.catalog.variants.filter(v => v.enabled).map((v, i) => [v.id, `gid://shopify/ProductVariant/${i+1}`]));
    if (kind === 'disabled-local') {
      f.product.catalog.variants[0].enabled = false;
      await f.app.store.upsert('products', f.product);
    } else if (kind === 'recoverable-unmapped') {
      delete mapping.catalogVariantIds[f.product.catalog.variants[0].id];
    } else {
      const extra = structuredClone(f.remoteProduct.variants.nodes[0]); extra.id = 'gid://shopify/ProductVariant/999';
      if (kind === 'unknown-green') extra.selectedOptions[0].value = 'Green';
      f.remoteProduct.variants.nodes.push(extra);
    }
    await f.app.store.upsert('remoteMaps', mapping);
    const before = structuredClone(f.remoteProduct);
    const result = await expectJson(await fetch(f.base + '/api/stores/shop/reconcile', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId: 'product', expectedRemoteUpdatedAt: f.remoteProduct.updatedAt})}), 200);
    assert.equal(result.reconciled, false);
    await expectJson(await f.attach(), 409);
    assert.deepEqual(f.operations, []);
    assert.deepEqual(f.remoteProduct, before);
  });
}

test('caller reports cleanup outage and keeps publication for durable remote recovery', async t => {
  const f = await fixture(t);
  f.setFailure(true);
  const forward = globalThis.fetch;
  globalThis.fetch = async (url, options) => String(url).endsWith('/abandon-publication') ? Response.json({error: 'Recovery pending'}, {status: 503}) : forward(url, options);
  const value = await expectJson(await f.attach(), 503);
  assert.match(value.error, /cleanup publication staging/);
  const token = f.metafieldTokens.at(-1);
  assert.ok(await f.remote.store.getSecret('storefront-publish', hash(token)));
});
