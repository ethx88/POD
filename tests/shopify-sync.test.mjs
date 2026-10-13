import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { attachShopifyCustomizer, readShopifyOrders, syncShopifyProduct as actualSyncShopifyProduct, testShopifyStore } from '../server/shopify.mjs';

const nativeFetch = globalThis.fetch;
function syncShopifyProduct(owner, product, storage, options) {
  storage.seedProduct(product);
  return actualSyncShopifyProduct(owner, product, storage, options);
}

function fakeStorage(records = {}) {
  const values = new Map(Object.entries(records));
  let epoch = 0;
  const mark = collection => {if (['products', 'mockups', 'remoteMaps'].includes(collection)) epoch++;};
  return {
    mutationVersion: () => epoch,
    seedProduct(product) {const key = `products:${product.id}`;if (JSON.stringify(values.get(key)) !== JSON.stringify(product)) {values.set(key, structuredClone(product));mark('products');}},
    async commitProductMapping(record, expectedMapping, product, {expectedMutationVersion}) {
      if (epoch !== expectedMutationVersion || JSON.stringify(values.get(`products:${product.id}`)) !== JSON.stringify(product)
        || JSON.stringify(values.get(`remoteMaps:${record.id}`) || null) !== JSON.stringify(expectedMapping || null)) throw Object.assign(new Error('Sync checkpoint conflict'), {code: 'REVISION_CONFLICT'});
      const saved = structuredClone(record);values.set(`remoteMaps:${record.id}`, saved);mark('remoteMaps');return {record: structuredClone(saved), mutationVersion: epoch};
    },
    async get(collection, id) { return values.get(`${collection}:${id}`) || null; },
    async list(collection) { return [...values.entries()].filter(([key]) => key.startsWith(`${collection}:`)).map(([, value]) => value); },
    async readOrderRefreshBatch(after = '', limit = 14) {
      if (typeof after !== 'string' || !Number.isInteger(limit) || limit < 1 || limit > 14) throw new Error('Invalid order retry scan');
      return structuredClone([...values.entries()].filter(([key, value]) => key.startsWith('orders:') && value.id > after).map(([, value]) => value).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).slice(0, limit));
    },
    async upsert(collection, value) { values.set(`${collection}:${value.id}`, structuredClone(value));mark(collection);return structuredClone(value); },
    async upsertSnapshot(collection, value, expected) {
      const key = `${collection}:${value.id}`;
      if (JSON.stringify(values.get(key)) !== JSON.stringify(expected)) throw Object.assign(new Error('Snapshot conflict'), {code: 'REVISION_CONFLICT'});
      values.set(key, structuredClone(value));mark(collection);return structuredClone(value);
    },
    async commitOrderRefresh(checkpoint, expectedCheckpoint, order, expectedOrder) {
      const checkpointKey = `orderRefreshes:${checkpoint.id}`;
      assert.equal(JSON.stringify(values.get(checkpointKey) || null), JSON.stringify(expectedCheckpoint || null));
      if (order) assert.equal(JSON.stringify(values.get(`orders:${order.id}`) || null), JSON.stringify(expectedOrder || null));
      const saved = structuredClone(checkpoint);
      if (order) values.set(`orders:${order.id}`, structuredClone(order));
      values.set(checkpointKey, saved);
      return structuredClone(saved);
    },
    async getSecret(kind, id) { return values.get(`secret:${kind}:${id}`) || null; },
    async assetById(id) { return values.get(`asset:${id}`) || null; }
  };
}

test('sync adds a missing Size option and recovers a lost media response without uploading twice', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-shopify-option-'));
  const assetPath = path.join(directory, 'approved.webp');
  await sharp({ create: { width: 2, height: 2, channels: 4, background: '#223344' } }).webp().toFile(assetPath);
  t.after(async () => { globalThis.fetch = nativeFetch; await fs.rm(directory, { recursive: true, force: true }); });

  const store = { id: 'store-1', domain: 'fixture.myshopify.com' };
  const product = { id: 'local-1', title: 'Shirt', description: '', tags: [], price: 24, sizes: ['S', 'M'], status: 'ready', mockupIds: ['mockup-1'] };
  const storage = fakeStorage({
    'secret:store:store-1': 'token',
    'remoteMaps:store-1:local-1': { id: 'store-1:local-1', storeId: 'store-1', productId: 'local-1', remoteId: 'gid://shopify/Product/1', remoteUpdatedAt: '2026-09-13T00:00:00Z' },
    'mockups:mockup-1': { id: 'mockup-1', productId: 'local-1', imageUrl: '/assets/a11', status: 'approved' },
    'asset:a11': { id: 'a11', name: 'approved.webp', mimeType: 'image/webp', path: assetPath }
  });
  let sizeOptionCreated = false;
  let markerFilename;
  let mediaRegistered = false;
  const operations = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://storage.googleapis.com/')) {
      assert.equal(options.body.get('file').name, markerFilename);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(options.body);
    operations.push(body);
    if (body.query.includes('PodStudioRemoteProduct')) {
      return Response.json({ data: { product: {
        id: 'gid://shopify/Product/1', title: 'Shirt', status: 'DRAFT', updatedAt: '2026-09-13T00:00:00Z',
        options: sizeOptionCreated ? [{ id: 'gid://shopify/ProductOption/1', name: 'Size', optionValues: [
          { id: 'gid://shopify/ProductOptionValue/1', name: 'S' },
          { id: 'gid://shopify/ProductOptionValue/2', name: 'M' }
        ] }] : [],
        variants: { nodes: [{ id: 'gid://shopify/ProductVariant/1', selectedOptions: sizeOptionCreated ? [{ name: 'Size', value: 'S' }] : [] }], pageInfo: { hasNextPage: false } }
      } } });
    }
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({ data: { productUpdate: { product: { id: 'gid://shopify/Product/1', title: 'Shirt', status: 'DRAFT' }, userErrors: [] } } });
    if (body.query.includes('PodStudioOptionCreate')) {
      assert.deepEqual(body.variables.options, [{ name: 'Size', values: [{ name: 'S' }, { name: 'M' }] }]);
      sizeOptionCreated = true;
      return Response.json({ data: { productOptionsCreate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioVariantPrices')) return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    if (body.query.includes('PodStudioVariantCreate')) {
      assert.deepEqual(body.variables.variants, [{ price: '24.00', optionValues: [{ optionName: 'Size', name: 'M' }] }]);
      return Response.json({ data: { productVariantsBulkCreate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioStage')) {
      markerFilename = body.variables.input[0].filename;
      assert.match(markerFilename, /^pod-studio-[0-9a-f]{64}\.webp$/);
      return Response.json({ data: { stagedUploadsCreate: { stagedTargets: [{ url: 'https://storage.googleapis.com/approved.webp', resourceUrl: 'https://storage.googleapis.com/resource-approved.webp', parameters: [] }], userErrors: [] } } });
    }
    if (body.query.includes('PodStudioProductMedia')) {
      assert.equal(mediaRegistered, true);
      return Response.json({ data: { product: { media: {
        nodes: [{ id: 'gid://shopify/MediaImage/1', status: 'READY', image: null, originalSource: { url: `https://cdn.shopify.com/files/${markerFilename}?v=1` } }],
        pageInfo: { hasNextPage: false, endCursor: 'media-cursor' }
      } } } });
    }
    if (body.query.includes('PodStudioMedia')) {
      mediaRegistered = true;
      throw new Error('Connection closed after Shopify registered the media');
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  };

  await assert.rejects(syncShopifyProduct(store, product, storage), /Connection closed/);
  const result = await syncShopifyProduct(store, product, storage);
  assert.equal(result.remoteId, 'gid://shopify/Product/1');
  assert.equal(operations.filter(item => item.query.includes('PodStudioOptionCreate')).length, 1);
  assert.ok(operations.findIndex(item => item.query.includes('PodStudioOptionCreate')) < operations.findIndex(item => item.query.includes('PodStudioVariantCreate')));
  assert.equal(operations.filter(item => item.query.includes('PodStudioStage')).length, 1);
  assert.equal(operations.filter(item => item.query.includes('mutation PodStudioMedia')).length, 1);
  assert.equal(operations.filter(item => item.query.includes('PodStudioProductMedia')).length, 2, 'filename recovery and final live-media verification');
});

test('owned-field fingerprint permits timestamp-only drift and blocks remote title or price edits', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-shopify-fingerprint-'));
  const assetPath = path.join(directory, 'approved.webp');
  await sharp({ create: { width: 2, height: 2, channels: 4, background: '#556677' } }).webp().toFile(assetPath);
  t.after(async () => { globalThis.fetch = nativeFetch; await fs.rm(directory, { recursive: true, force: true }); });

  const store = { id: 'fingerprint-store', domain: 'fixture.myshopify.com' };
  const product = {
    id: 'fingerprint-product', title: 'Fingerprint shirt', description: '<p>Local description</p>',
    tags: ['tag-b', 'tag-a'], price: 24, sizes: ['S'], status: 'ready', mockupIds: ['fingerprint-mockup']
  };
  const mapId = 'fingerprint-store:fingerprint-product';
  const storage = fakeStorage({
    'secret:store:fingerprint-store': 'token',
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'fingerprint-store', productId: 'fingerprint-product',
      remoteId: 'gid://shopify/Product/77', remoteUpdatedAt: '2026-09-13T00:00:00Z',
      mediaAssetIds: ['webp-v1:a77'], mediaIdsByAsset: {'webp-v1:a77': 'gid://shopify/MediaImage/77'}
    },
    'mockups:fingerprint-mockup': { id: 'fingerprint-mockup', productId: 'fingerprint-product', imageUrl: '/assets/a77', status: 'approved' },
    'asset:a77': { id: 'a77', name: 'approved.webp', mimeType: 'image/webp', path: assetPath }
  });
  let remoteUpdatedAt = '2026-09-13T00:00:01Z';
  let remoteTitle = product.title;
  let remotePrice = '24.00';
  let mutations = 0;
  const priceUpdates = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioProductMedia')) return Response.json({data: {product: {media: {nodes: [{id: 'gid://shopify/MediaImage/77', status: 'READY'}], pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('PodStudioRemoteProduct')) {
      return Response.json({ data: { product: {
        id: 'gid://shopify/Product/77', title: remoteTitle, descriptionHtml: product.description,
        tags: ['tag-a', 'tag-b'], status: 'DRAFT', handle: 'pod-studio-fingerprint-product', updatedAt: remoteUpdatedAt,
        options: [{ id: 'gid://shopify/ProductOption/77', name: 'Size', optionValues: [{ id: 'gid://shopify/ProductOptionValue/77', name: 'S' }] }],
        variants: { nodes: [{
          id: 'gid://shopify/ProductVariant/77', price: remotePrice, inventoryPolicy: 'CONTINUE',
          selectedOptions: [{ name: 'Size', value: 'S' }]
        }], pageInfo: { hasNextPage: false } }
      } } });
    }
    if (body.query.includes('PodStudioProductUpdate')) {
      mutations += 1;
      return Response.json({ data: { productUpdate: { product: {
        id: 'gid://shopify/Product/77', title: body.variables.product.title, status: body.variables.product.status
      }, userErrors: [] } } });
    }
    if (body.query.includes('PodStudioVariantPrices')) {
      mutations += 1;
      priceUpdates.push(...body.variables.variants);
      return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  };

  await assert.rejects(syncShopifyProduct(store, product, storage), error => error.status === 409);
  assert.equal(mutations, 0, 'legacy mappings without a fingerprint retain strict timestamp conflicts');

  await storage.upsert('remoteMaps', { ...(await storage.get('remoteMaps', mapId)), remoteUpdatedAt });
  await syncShopifyProduct(store, product, storage);
  assert.match((await storage.get('remoteMaps', mapId)).remoteFingerprint, /^owned-v1:[0-9a-f]{64}$/);
  assert.equal(mutations, 2);

  remoteUpdatedAt = '2026-09-13T00:00:02Z';
  await syncShopifyProduct(store, product, storage);
  assert.equal(mutations, 4, 'timestamp-only drift with the same owned fields may proceed');
  assert.deepEqual(priceUpdates, [
    { id: 'gid://shopify/ProductVariant/77', price: '24.00', inventoryPolicy: 'CONTINUE' },
    { id: 'gid://shopify/ProductVariant/77', price: '24.00', inventoryPolicy: 'CONTINUE' }
  ], 'price updates preserve the inventory policy read from each existing variant');

  remoteUpdatedAt = '2026-09-13T00:00:03Z';
  remoteTitle = 'Merchant title';
  await assert.rejects(syncShopifyProduct(store, product, storage), error => error.status === 409);
  assert.equal(mutations, 4);

  remoteTitle = product.title;
  remotePrice = '29.00';
  await assert.rejects(syncShopifyProduct(store, product, storage), error => error.status === 409);
  assert.equal(mutations, 4);
});

test('orders fetch follows every line-item cursor before persisting the order', async t => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  const storage = fakeStorage({ 'secret:store:store-1': 'token' });
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioOrderLineItems')) {
      assert.deepEqual(body.variables, { id: 'gid://shopify/Order/1', after: 'line-cursor-1' });
      return Response.json({ data: { order: { lineItems: {
        nodes: [{ id: 'gid://shopify/LineItem/2', title: 'Second', quantity: 1, sku: 'SECOND', customAttributes: [] }],
        pageInfo: { hasNextPage: false, endCursor: 'line-cursor-2' }
      } } } });
    }
    return Response.json({ data: { orders: {
      nodes: [{
        id: 'gid://shopify/Order/1', name: '#1', createdAt: '2026-09-13T00:00:00Z',
        displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
        currentTotalPriceSet: { shopMoney: { amount: '24.00', currencyCode: 'USD' } },
        lineItems: {
          nodes: [{ id: 'gid://shopify/LineItem/1', title: 'First', quantity: 1, sku: 'FIRST', customAttributes: [] }],
          pageInfo: { hasNextPage: true, endCursor: 'line-cursor-1' }
        }
      }],
      pageInfo: { hasNextPage: false, endCursor: 'order-cursor-1' }
    } } });
  };

  const orders = await readShopifyOrders({ id: 'store-1', domain: 'fixture.myshopify.com' }, storage);
  assert.deepEqual(orders[0].lineItems.map(item => item.sku), ['FIRST', 'SECOND']);
  assert.equal(orders[0].lineItemsIncomplete, false);
});

test('customizer metafield requires a mapped product and writes the explicit JSON contract', async t => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  const store = { id: 'store-1', domain: 'fixture.myshopify.com' };
  const product = { id: 'local-1' };
  const unmappedStorage = fakeStorage({ 'secret:store:store-1': 'token' });
  await assert.rejects(
    attachShopifyCustomizer(store, product, unmappedStorage, { endpoint: 'https://custom.example.com/session', token: 'public-token' }),
    error => error.status === 409
  );

  const storage = fakeStorage({
    'secret:store:store-1': 'token',
    'remoteMaps:store-1:local-1': { id: 'store-1:local-1', remoteId: 'gid://shopify/Product/42' }
  });
  let input;
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    input = body.variables.metafields[0];
    return Response.json({ data: { metafieldsSet: { metafields: [{ id: 'gid://shopify/Metafield/7' }], userErrors: [] } } });
  };
  const result = await attachShopifyCustomizer(store, product, storage, { endpoint: 'https://custom.example.com/session', token: 'public-token' });
  assert.deepEqual(result, { id: 'gid://shopify/Metafield/7', productId: 'gid://shopify/Product/42' });
  assert.deepEqual(input, {
    ownerId: 'gid://shopify/Product/42', namespace: 'pod_studio', key: 'customizer', type: 'json',
    value: JSON.stringify({ endpoint: 'https://custom.example.com/session', token: 'public-token' })
  });

  let failedMutationRequests = 0;
  globalThis.fetch = async () => {
    failedMutationRequests += 1;
    return Response.json({ errors: 'temporary' }, { status: 503 });
  };
  await assert.rejects(
    attachShopifyCustomizer(store, product, storage, { endpoint: 'https://custom.example.com/session', token: 'public-token' }),
    /temporary/
  );
  assert.equal(failedMutationRequests, 1, 'ambiguous mutations must never be retried automatically');
});

test('client credentials reuse the expiring access token instead of exchanging per query', async t => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  const storage = fakeStorage({ 'secret:store:client-store': 'client-secret' });
  const waits = [];
  storage.shopifyRequestWait = async milliseconds => { waits.push(milliseconds); };
  const store = { id: 'client-store', domain: 'fixture.myshopify.com', authMode: 'client_credentials', clientId: 'client-id' };
  let tokenRequests = 0;
  let graphRequests = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith('/admin/oauth/access_token')) {
      tokenRequests += 1;
      assert.equal(options.body.get('grant_type'), 'client_credentials');
      if (tokenRequests === 1) return Response.json({ errors: 'temporary' }, { status: 503, headers: { 'retry-after': '60' } });
      return Response.json({ access_token: 'short-lived-access-token', expires_in: 86399 });
    }
    graphRequests += 1;
    assert.equal(options.headers['x-shopify-access-token'], 'short-lived-access-token');
    if (graphRequests === 1) return Response.json({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] });
    return Response.json({ data: { shop: { id: 'gid://shopify/Shop/1', name: 'Fixture', myshopifyDomain: 'fixture.myshopify.com' } } });
  };

  await testShopifyStore(store, storage);
  await testShopifyStore(store, storage);
  assert.equal(tokenRequests, 2);
  assert.equal(graphRequests, 3);
  assert.deepEqual(waits, [5000, 250]);
});

test('request timeout aborts a hanging sync and releases its product lock', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-shopify-timeout-'));
  const assetPath = path.join(directory, 'approved.webp');
  await sharp({ create: { width: 2, height: 2, channels: 4, background: '#334455' } }).webp().toFile(assetPath);
  t.after(async () => { globalThis.fetch = nativeFetch; await fs.rm(directory, { recursive: true, force: true }); });
  const storage = fakeStorage({
    'secret:store:timeout-store': 'token',
    'remoteMaps:timeout-store:timeout-product': {
      id: 'timeout-store:timeout-product', storeId: 'timeout-store', productId: 'timeout-product',
      remoteId: 'gid://shopify/Product/99', remoteUpdatedAt: '2026-09-13T00:00:00Z'
    },
    'mockups:timeout-mockup': { id: 'timeout-mockup', productId: 'timeout-product', imageUrl: '/assets/a22', status: 'approved' },
    'asset:a22': { id: 'a22', name: 'approved.webp', mimeType: 'image/webp', path: assetPath }
  });
  storage.shopifyRequestTimeoutMs = 1000;
  const store = { id: 'timeout-store', domain: 'fixture.myshopify.com' };
  const product = { id: 'timeout-product', title: 'Timeout', price: 24, sizes: ['S'], status: 'ready', mockupIds: ['timeout-mockup'] };
  globalThis.fetch = async (_url, options) => {
    if (options.signal.aborted) throw options.signal.reason || new Error('aborted');
    return await new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason || new Error('aborted')), { once: true });
    });
  };

  const caller = new AbortController();
  const callerAbortedSync = syncShopifyProduct(store, product, storage, { signal: caller.signal });
  caller.abort(new Error('caller aborted sync'));
  await assert.rejects(callerAbortedSync, /caller aborted sync/);

  storage.shopifyRequestTimeoutMs = 15;
  let stagedUploadAborted = false;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://storage.googleapis.com/')) {
      return await new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          stagedUploadAborted = true;
          reject(options.signal.reason || new Error('aborted'));
        }, { once: true });
      });
    }
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioRemoteProduct')) {
      return Response.json({ data: { product: {
        id: 'gid://shopify/Product/99', title: 'Timeout', status: 'DRAFT', updatedAt: '2026-09-13T00:00:00Z',
        options: [{ id: 'gid://shopify/ProductOption/99', name: 'Size', optionValues: [{ id: 'gid://shopify/ProductOptionValue/99', name: 'S' }] }],
        variants: { nodes: [{ id: 'gid://shopify/ProductVariant/99', selectedOptions: [{ name: 'Size', value: 'S' }] }], pageInfo: { hasNextPage: false } }
      } } });
    }
    if (body.query.includes('PodStudioProductUpdate')) {
      return Response.json({ data: { productUpdate: { product: { id: 'gid://shopify/Product/99', title: 'Timeout', status: 'DRAFT' }, userErrors: [] } } });
    }
    if (body.query.includes('PodStudioVariantPrices')) {
      return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioStage')) {
      return Response.json({ data: { stagedUploadsCreate: { stagedTargets: [{
        url: 'https://storage.googleapis.com/timeout.webp',
        resourceUrl: 'https://storage.googleapis.com/resource-timeout.webp',
        parameters: []
      }], userErrors: [] } } });
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  };

  await assert.rejects(syncShopifyProduct(store, product, storage), error => error.status === 504 && /timed out/.test(error.message));
  assert.equal(stagedUploadAborted, true);
  globalThis.fetch = async () => { throw new Error('subsequent sync reached transport'); };
  await assert.rejects(syncShopifyProduct(store, product, storage), /subsequent sync reached transport/);
});
