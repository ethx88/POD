import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { createAIManager } from '../server/ai.mjs';
import { startServer } from '../server/index.mjs';

const nativeFetch = globalThis.fetch;

async function tempDir() {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'pod-studio-test-'));
}

async function pngPixelFixture() {
  return (await sharp({ create: { width: 2, height: 2, channels: 4, background: '#ef7c46' } }).png().toBuffer()).toString('base64');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function api(app, pathname, options = {}) {
  return await nativeFetch(`http://127.0.0.1:${app.port}${pathname}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
}

function validProduct(overrides = {}) {
  return {
    id: 'product-1', title: 'Fixture shirt', kind: 'tshirt', color: '#ffffff', price: 24,
    artworkUrl: '', placement: { x: 0.2, y: 0.2, width: 0.6, height: 0.6, rotation: 0 },
    createdAt: '2026-09-12T00:00:00.000Z', status: 'draft', ...overrides
  };
}

test('product validation checks rotated corners in output pixel aspect', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const squareOnlyValid = { x: -.046447, y: .3, width: .8, height: .2, rotation: 45 };
  let response = await api(app, '/api/records/products', {method:'POST', body:JSON.stringify(validProduct({exportWidth:1800,exportHeight:2400,placement:squareOnlyValid}))});
  assert.equal(response.status,400,'the left corner extends outside the portrait output');
  const landscapeValid = { x: .25, y: .1, width: .2, height: .8, rotation: 90 };
  response = await api(app, '/api/records/products', {method:'POST', body:JSON.stringify(validProduct({exportWidth:2400,exportHeight:1800,placement:landscapeValid}))});
  assert.equal(response.status,200,'landscape output accommodates the rotated tall rectangle');
  response = await api(app, '/api/records/products', {method:'POST', body:JSON.stringify(validProduct({exportWidth:0}))});
  assert.equal(response.status,400);
});

test('admin API persists records and assets without persisting plaintext secrets', async t => {
  const dataDir = await tempDir();
  let app = await startServer({ dataDir });
  t.after(async () => { await app.close().catch(() => {}); await fs.rm(dataDir, { recursive: true, force: true }); });

  let response = await api(app, '/api/records/connections', {
    method: 'POST', body: JSON.stringify({ id: 'openai-1', name: 'OpenAI fixture', provider: 'openai', secret: 'fixture-secret', connected: true })
  });
  assert.equal(response.status, 200);
  const savedConnection = await response.json();
  assert.equal(savedConnection.hasSecret, true);
  assert.equal(savedConnection.connected, undefined);
  assert.equal(savedConnection.credentialStorage.persisted, false);

  response = await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct()) });
  assert.equal(response.status, 200);

  const pixel = await pngPixelFixture();
  response = await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: '../pixel.png', dataUrl: `data:image/png;base64,${pixel}` }) });
  assert.equal(response.status, 201);
  const asset = await response.json();
  assert.equal(asset.name, 'pixel.png');
  assert.match(asset.url, /^\/assets\//);
  assert.equal((await api(app, asset.url)).status, 200);

  const dbBytes = await fs.readFile(path.join(dataDir, 'pod-studio.sqlite'));
  assert.equal(dbBytes.includes(Buffer.from('fixture-secret')), false);
  await app.close();
  app = await startServer({ dataDir });
  const state = await (await api(app, '/api/state')).json();
  assert.equal(state.products.length, 1);
  assert.equal(state.connections[0].hasSecret, false);
  assert.equal(JSON.stringify(state).includes('fixture-secret'), false);
});

test('secure storage adapters persist encrypted credentials across restart', async t => {
  const dataDir = await tempDir();
  const key = Buffer.from('fixture-key');
  const encrypt = value => Buffer.from(value).map((byte, index) => byte ^ key[index % key.length]);
  const decrypt = value => Buffer.from(value).map((byte, index) => byte ^ key[index % key.length]).toString('utf8');
  let app = await startServer({ dataDir, encrypt, decrypt });
  t.after(async () => { await app.close().catch(() => {}); await fs.rm(dataDir, { recursive: true, force: true }); });
  let response = await api(app, '/api/records/stores', {
    method: 'POST', body: JSON.stringify({ id: 'secure-store', name: 'Secure fixture', domain: 'secure.myshopify.com', secret: 'fixture-secure-secret' })
  });
  const saved = await response.json();
  assert.equal(saved.credentialStorage.persisted, true);
  assert.equal((await fs.readFile(path.join(dataDir, 'pod-studio.sqlite'))).includes(Buffer.from('fixture-secure-secret')), false);
  await app.close();
  app = await startServer({ dataDir, encrypt, decrypt });
  const state = await (await api(app, '/api/state')).json();
  assert.equal(state.stores[0].hasSecret, true);
  assert.equal(await app.store.getSecret('store', 'secure-store'), 'fixture-secure-secret');
  assert.equal(JSON.stringify(state).includes('fixture-secure-secret'), false);
  await app.close();
  app = await startServer({dataDir, encrypt, decrypt:async()=>{throw new Error('Keychain locked');}});
  const lockedState = await api(app, '/api/state');
  assert.equal(lockedState.status, 200);
  assert.equal((await lockedState.json()).stores[0].hasSecret, true);
  await assert.rejects(()=>app.store.getSecret('store', 'secure-store'), /Keychain locked/);
});

test('admin API rejects invalid collections, placements, origins, and host headers', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  let response = await api(app, '/api/records/customizations', { method: 'POST', body: '{}' });
  assert.equal(response.status, 404);
  response = await api(app, '/api/records/products', {
    method: 'POST', body: JSON.stringify(validProduct({ placement: { x: 0.8, y: 0.8, width: 0.4, height: 0.4, rotation: 45 } }))
  });
  assert.equal(response.status, 400);
  response = await api(app, '/api/state', { headers: { origin: 'https://attacker.example' } });
  assert.equal(response.status, 403);
  response = await api(app, '/api/state', { headers: { origin: 'null' } });
  assert.equal(response.status, 403);
  response = await api(app, '/api/state', { headers: { origin: 'http://127.0.0.1:9999' } });
  assert.equal(response.status, 403);
  response = await nativeFetch(`http://127.0.0.1:${app.port}/api/records/designs`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 415);

  const hostStatus = await new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: app.port, path: '/api/state', headers: { host: 'attacker.example' } }, result => {
      result.resume(); result.on('end', () => resolve(result.statusCode));
    });
    request.on('error', reject); request.end();
  });
  assert.equal(hostStatus, 403);
  const otherDataDir = await tempDir();
  await assert.rejects(() => startServer({ dataDir: otherDataDir, host: '0.0.0.0' }), /loopback/);
  await fs.rm(otherDataDir, { recursive: true, force: true });
});

test('OpenAI fixture job succeeds and cancelled jobs never become successful', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  await api(app, '/api/records/connections', {
    method: 'POST', body: JSON.stringify({ id: 'openai-1', name: 'OpenAI fixture', provider: 'openai', secret: 'fixture-secret' })
  });
  let mode = 'success';
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return nativeFetch(url, options);
    if (mode === 'success') return new Response(JSON.stringify({ output_text: 'Fixture response', output: [] }), { status: 200 });
    return await new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
    });
  };

  let response = await api(app, '/api/ai/run', { method: 'POST', body: JSON.stringify({ connectionId: 'openai-1', prompt: 'fixture prompt', kind: 'chat' }) });
  assert.equal(response.status, 202);
  const first = await response.json();
  await new Promise(resolve => setTimeout(resolve, 20));
  let state = await (await api(app, '/api/state')).json();
  assert.equal(state.jobs.find(job => job.id === first.id).status, 'succeeded');
  assert.equal(state.jobs.find(job => job.id === first.id).output, 'Fixture response');

  mode = 'hang';
  response = await api(app, '/api/ai/run', { method: 'POST', body: JSON.stringify({ connectionId: 'openai-1', prompt: 'cancel fixture', kind: 'chat' }) });
  const second = await response.json();
  response = await api(app, `/api/ai/cancel/${second.id}`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  await new Promise(resolve => setTimeout(resolve, 20));
  state = await (await api(app, '/api/state')).json();
  assert.equal(state.jobs.find(job => job.id === second.id).status, 'cancelled');

  mode = 'success';
  response = await api(app, '/api/ai/run', { method: 'POST', body: JSON.stringify({ connectionId: 'openai-1', prompt: 'image fixture', kind: 'image' }) });
  const imageJob = await response.json();
  await new Promise(resolve => setTimeout(resolve, 20));
  state = await (await api(app, '/api/state')).json();
  assert.equal(state.jobs.find(job => job.id === imageJob.id).status, 'failed');
  assert.match(state.jobs.find(job => job.id === imageJob.id).error, /image artifact/);
});

test('cancelling before ACP registration does not spawn the provider', async () => {
  const dataDir = await tempDir();
  const marker = path.join(dataDir, 'spawned');
  const records = new Map();
  const store = {
    dataDir,
    async upsert(collection, record) { records.set(`${collection}:${record.id}`, structuredClone(record)); return structuredClone(record); },
    async get(collection, id) { return structuredClone(records.get(`${collection}:${id}`) || null); },
    async list(collection) { return [...records.entries()].filter(([key]) => key.startsWith(`${collection}:`)).map(([, value]) => structuredClone(value)); },
    async getSecret() { await new Promise(resolve => setTimeout(resolve, 40)); return null; }
  };
  const manager = createAIManager(store);
  const job = { id: 'cancel-before-register', kind: 'chat', status: 'queued', prompt: 'fixture', createdAt: new Date().toISOString(), connectionId: 'acp' };
  await manager.run(job, { id: 'acp', provider: 'codex-acp', command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'spawned')`] });
  await manager.cancel(job.id);
  await manager.close();
  await assert.rejects(() => fs.access(marker), /ENOENT/);
  assert.equal((await store.get('jobs', job.id)).status, 'cancelled');
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('Shopify fixture sync is idempotent, draft by default, and paginates orders', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  await api(app, '/api/records/stores', {
    method: 'POST', body: JSON.stringify({ id: 'store-1', name: 'Shop fixture', domain: 'fixture.myshopify.com', authMode: 'token', secret: 'fixture-token' })
  });
  const pixel = await pngPixelFixture();
  const syncAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'sync.png', dataUrl: `data:image/png;base64,${pixel}` }) })).json();
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'sync-mockup', title: 'Sync', productId: 'product-1', imageUrl: syncAsset.url, createdAt: new Date().toISOString(), status: 'approved' }) });
  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ sizes: ['S', 'M'], mockupIds: ['sync-mockup'], status: 'ready' })) });
  const operations = [];
  let remoteExists = false;
  let remoteUpdatedAt = '2026-09-12T01:00:00Z';
  let remoteTitle = 'Fixture shirt';
  let remoteStatus = 'DRAFT';
  let remoteDescriptionHtml = '';
  let remoteTags = [];
  let remoteHandle = 'pod-studio-product-1';
  let remotePrice = '24.00';
  const remoteInventoryPolicy = 'CONTINUE';
  let remoteSizes = [];
  let remoteSizeValues = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return nativeFetch(url, options);
    if (String(url).startsWith('https://storage.googleapis.com/')) return new Response(null, { status: 204 });
    const body = JSON.parse(options.body);
    operations.push(body);
    if (body.query.includes('PodStudioShop')) return Response.json({ data: { shop: { id: 'gid://shopify/Shop/1', name: 'Fixture shop', myshopifyDomain: 'fixture.myshopify.com' } } });
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({ data: { product: remoteExists ? {
      id: 'gid://shopify/Product/1', title: remoteTitle, descriptionHtml: remoteDescriptionHtml, tags: remoteTags,
      status: remoteStatus, handle: remoteHandle, updatedAt: remoteUpdatedAt,
      options: remoteSizeValues.length ? [{ id: 'gid://shopify/ProductOption/size', name: 'Size', optionValues: remoteSizeValues.map(size => ({ id: `gid://shopify/ProductOptionValue/${size}`, name: size })) }] : [],
      variants: { nodes: remoteSizes.length ? remoteSizes.map(size => ({ id: `gid://shopify/ProductVariant/${size}`, price: remotePrice, inventoryPolicy: remoteInventoryPolicy, selectedOptions: [{ name: 'Size', value: size }] })) : [{ id: 'gid://shopify/ProductVariant/default', price: remotePrice, inventoryPolicy: remoteInventoryPolicy, selectedOptions: [] }], pageInfo: { hasNextPage: false } }
    } : null } });
    if (body.query.includes('PodStudioProductCreate')) {
      remoteExists = true;
      remoteTitle = body.variables.product.title;
      remoteStatus = body.variables.product.status;
      remoteDescriptionHtml = body.variables.product.descriptionHtml;
      remoteTags = body.variables.product.tags;
      remoteHandle = body.variables.product.handle;
      remoteSizeValues = (body.variables.product.productOptions?.[0]?.values || []).map(value => value.name);
      remoteSizes = remoteSizeValues.slice(0, 1);
      return Response.json({ data: { productCreate: { product: { id: 'gid://shopify/Product/1', title: body.variables.product.title, status: body.variables.product.status, updatedAt: '2026-09-12T01:00:00Z' }, userErrors: [] } } });
    }
    if (body.query.includes('PodStudioProductUpdate')) {
      remoteTitle = body.variables.product.title;
      remoteStatus = body.variables.product.status;
      remoteDescriptionHtml = body.variables.product.descriptionHtml;
      remoteTags = body.variables.product.tags;
      remoteHandle = body.variables.product.handle;
      return Response.json({ data: { productUpdate: { product: { id: body.variables.product.id, title: remoteTitle, status: remoteStatus }, userErrors: [] } } });
    }
    if (body.query.includes('PodStudioVariantPrices')) {
      remotePrice = body.variables.variants[0].price;
      return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioVariantCreate')) { remoteSizes.push(...body.variables.variants.map(variant => variant.optionValues[0].name)); return Response.json({ data: { productVariantsBulkCreate: { userErrors: [] } } }); }
    if (body.query.includes('PodStudioVariantDelete')) {
      const deletesMissingStandalone = remoteSizes.length > 0 && body.variables.variantIds.includes('gid://shopify/ProductVariant/default');
      remoteSizes = remoteSizes.filter(size => !body.variables.variantIds.includes(`gid://shopify/ProductVariant/${size}`));
      return Response.json({ data: { productVariantsBulkDelete: { userErrors: deletesMissingStandalone ? [{ field: ['variantsIds'], message: 'Variant does not exist' }] : [] } } });
    }
    if (body.query.includes('PodStudioOptionCreate')) {
      remoteSizeValues = body.variables.options[0].values.map(value => value.name);
      remoteSizes = remoteSizeValues.slice(0, 1);
      return Response.json({ data: { productOptionsCreate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioOptionValues')) {
      remoteSizeValues.push(...body.variables.valuesToAdd.map(value => value.name));
      return Response.json({ data: { productOptionUpdate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioOptionValueDelete')) {
      remoteSizeValues = remoteSizeValues.filter(size => !body.variables.valueIdsToDelete.includes(`gid://shopify/ProductOptionValue/${size}`));
      return Response.json({ data: { productOptionUpdate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioOptionDelete')) { remoteSizes = []; remoteSizeValues = []; return Response.json({ data: { productOptionsDelete: { userErrors: [] } } }); }
    if (body.query.includes('PodStudioStage')) return Response.json({ data: { stagedUploadsCreate: { stagedTargets: [{ url: 'https://storage.googleapis.com/sync.webp', resourceUrl: 'https://storage.googleapis.com/resource-sync.webp', parameters: [] }], userErrors: [] } } });
    if (body.query.includes('PodStudioMedia')) return Response.json({ data: { productCreateMedia: { media: [{ id: 'gid://shopify/MediaImage/1', status: 'READY' }], mediaUserErrors: [] } } });
    if (body.query.includes('PodStudioOrders')) {
      const secondPage = body.variables.after != null;
      return Response.json({ data: { orders: {
        nodes: [{ id: `gid://shopify/Order/${secondPage ? 2 : 1}`, name: secondPage ? '#2' : '#1', createdAt: '2026-09-12T00:00:00Z', currentTotalPriceSet: { shopMoney: { amount: '24.00', currencyCode: 'USD' } }, lineItems: { nodes: [] } }],
        pageInfo: { hasNextPage: !secondPage, endCursor: secondPage ? null : 'fixture-cursor' }
      } } });
    }
    throw new Error(`Unexpected fixture operation: ${body.query}`);
  };

  let response = await api(app, '/api/stores/test/store-1', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.deepEqual(remoteSizes, ['S', 'M']);
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1', publish: true }) });
  assert.equal(response.status, 200);
  assert.equal(operations.filter(item => item.query.includes('PodStudioProductCreate')).length, 1);
  assert.equal(operations.filter(item => item.query.includes('PodStudioProductUpdate')).length, 1);
  assert.equal(operations.find(item => item.query.includes('PodStudioProductCreate')).variables.product.status, 'DRAFT');
  assert.equal(operations.find(item => item.query.includes('PodStudioProductUpdate')).variables.product.status, 'ACTIVE');
  const variantCreate = operations.find(item => item.query.includes('PodStudioVariantCreate'));
  assert.deepEqual(variantCreate.variables.variants.map(variant => [variant.optionValues[0].name, variant.price]), [['M', '24.00']]);
  assert.equal(Object.hasOwn(variantCreate.variables.variants[0], 'inventoryPolicy'), false, 'new variants retain Shopify default inventory behavior');
  assert.equal(operations.filter(item => item.query.includes('PodStudioVariantPrices'))
    .every(item => item.variables.variants.every(variant => variant.inventoryPolicy === 'CONTINUE')), true);
  assert.equal(variantCreate.query.includes('REMOVE_STANDALONE_VARIANT'), false);
  assert.equal(operations.some(item => item.query.includes('PodStudioVariantDelete') && item.variables.variantIds.includes('gid://shopify/ProductVariant/default')), false);

  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ sizes: [], mockupIds: ['sync-mockup'], status: 'ready' })) });
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.equal(operations.filter(item => item.query.includes('PodStudioVariantPrices')).at(-1)
    .variables.variants[0].inventoryPolicy, 'CONTINUE');
  assert.deepEqual(operations.filter(item => item.query.includes('PodStudioVariantDelete')).at(-1).variables.variantIds, ['gid://shopify/ProductVariant/M']);
  assert.equal(operations.filter(item => item.query.includes('PodStudioOptionDelete')).length, 1);

  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ sizes: ['S', 'M'], mockupIds: ['sync-mockup'], status: 'ready' })) });
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ sizes: ['S'], mockupIds: ['sync-mockup'], status: 'ready' })) });
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.deepEqual(operations.filter(item => item.query.includes('PodStudioVariantDelete')).at(-1).variables.variantIds, ['gid://shopify/ProductVariant/M']);

  remoteUpdatedAt = '2026-09-12T02:00:00Z';
  remoteTitle = 'Merchant title';
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 409);

  const interruptedMapping = await app.store.get('remoteMaps', 'store-1:product-1');
  await app.store.upsert('remoteMaps', { ...interruptedMapping, syncInProgress: true });
  const mutationCount = operations.filter(item => /\bmutation\b/.test(item.query)).length;
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 409);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  const reviewedRemote = await response.json();
  assert.deepEqual(reviewedRemote, {
    remoteId: 'gid://shopify/Product/1', remoteTitle: 'Merchant title', remoteUpdatedAt: '2026-09-12T02:00:00Z', status: 'DRAFT', localTitle: 'Fixture shirt'
  });
  assert.equal((await app.store.get('remoteMaps', 'store-1:product-1')).syncInProgress, true);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  remoteUpdatedAt = '2026-09-12T03:00:00Z';
  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1', expectedRemoteUpdatedAt: reviewedRemote.remoteUpdatedAt }) });
  assert.equal(response.status, 409);
  assert.equal((await app.store.get('remoteMaps', 'store-1:product-1')).syncInProgress, true);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  const latestRemote = await response.json();
  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1', expectedRemoteUpdatedAt: latestRemote.remoteUpdatedAt }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reconciled, true);
  assert.equal((await app.store.get('remoteMaps', 'store-1:product-1')).syncInProgress, false);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length > mutationCount, true);

  await api(app, '/api/records/orders', { method: 'POST', body: JSON.stringify({ id: 'store-1:1', name: '#1', storeId: 'store-1', createdAt: '2026-09-12T00:00:00Z', reviewStatus: 'reviewed' }) });
  response = await api(app, '/api/stores/store-1/orders', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  const orders = (await response.json()).orders;
  assert.equal(orders.length, 2);
  assert.equal(orders[0].id, 'store-1:1');
  assert.equal(orders[0].remoteId, 'gid://shopify/Order/1');
  assert.equal(orders[0].reviewStatus, 'reviewed');
});

test('Shopify media checkpoints reconcile processing media without duplicate uploads', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  app.store.shopifyMediaStatusWait = async () => {};
  await api(app, '/api/records/stores', { method: 'POST', body: JSON.stringify({ id: 'media-store', name: 'Media fixture', domain: 'media.myshopify.com', secret: 'fixture-token' }) });
  const pixel = await pngPixelFixture();
  const jpegPixel = (await sharp({ create: { width: 2, height: 2, channels: 3, background: '#2463eb' } }).jpeg().toBuffer()).toString('base64');
  const webpPixel = (await sharp({ create: { width: 2, height: 2, channels: 4, background: '#22c55e' } }).webp().toBuffer()).toString('base64');
  const firstAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'first.png', dataUrl: `data:image/png;base64,${pixel}` }) })).json();
  const secondAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'second.jpg', dataUrl: `data:image/jpeg;base64,${jpegPixel}` }) })).json();
  const thirdAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'third.webp', dataUrl: `data:image/webp;base64,${webpPixel}` }) })).json();
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'mockup-1', title: 'First', productId: 'media-product', imageUrl: firstAsset.url, createdAt: new Date().toISOString(), status: 'approved' }) });
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'mockup-2', title: 'Second', productId: 'media-product', imageUrl: secondAsset.url, createdAt: new Date().toISOString(), status: 'approved' }) });
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'mockup-3', title: 'Third', productId: 'media-product', imageUrl: thirdAsset.url, createdAt: new Date().toISOString(), status: 'ready' }) });
  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ id: 'media-product', mockupIds: ['mockup-1', 'mockup-2', 'mockup-3'], status: 'ready' })) });

  let remoteExists = true;
  const mediaAttempts = new Map();
  const mediaStatusChecks = new Map();
  const uploadAttempts = new Map();
  const uploadedFiles = new Map();
  const logicalByMarker = new Map();
  const stagedAssets = ['first', 'second', 'third', 'third'];
  let stagedAssetIndex = 0;
  await app.store.upsert('remoteMaps', {
    id: 'media-store:media-product', storeId: 'media-store', productId: 'media-product',
    remoteId: 'gid://shopify/Product/9', remoteUpdatedAt: '2026-09-12T03:00:00Z',
    mediaAssetIds: [firstAsset.id], syncInProgress: false
  });
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return nativeFetch(url, options);
    if (String(url).startsWith('https://storage.googleapis.com/')) {
      const file = options.body.get('file');
      const bytes = Buffer.from(await file.arrayBuffer());
      const logicalName = logicalByMarker.get(file.name);
      assert.ok(logicalName);
      assert.equal(file.type, 'image/webp');
      assert.match(file.name, /^pod-studio-[0-9a-f]{64}\.webp$/);
      assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WEBP');
      uploadedFiles.set(`${logicalName}.webp`, bytes);
      uploadAttempts.set(`${logicalName}.webp`, (uploadAttempts.get(`${logicalName}.webp`) || 0) + 1);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({ data: { product: remoteExists ? { id: 'gid://shopify/Product/9', title: 'Media fixture', status: 'DRAFT', updatedAt: '2026-09-12T03:00:00Z', options: [], variants: { nodes: [{ id: 'gid://shopify/ProductVariant/9', selectedOptions: [] }], pageInfo: { hasNextPage: false } } } : null } });
    if (body.query.includes('PodStudioProductCreate')) { remoteExists = true; return Response.json({ data: { productCreate: { product: { id: 'gid://shopify/Product/9', title: 'Media fixture', status: 'DRAFT' }, userErrors: [] } } }); }
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({ data: { productUpdate: { product: { id: 'gid://shopify/Product/9', title: 'Media fixture', status: 'DRAFT' }, userErrors: [] } } });
    if (body.query.includes('PodStudioVariantPrices')) return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    if (body.query.includes('PodStudioStage')) {
      const name = body.variables.input[0].filename;
      const logicalName = stagedAssets[stagedAssetIndex++];
      assert.ok(logicalName);
      logicalByMarker.set(name, logicalName);
      assert.equal(body.variables.input[0].mimeType, 'image/webp');
      assert.equal(Object.hasOwn(body.variables.input[0], 'model'), false);
      return Response.json({ data: { stagedUploadsCreate: { stagedTargets: [{ url: `https://storage.googleapis.com/${name}`, resourceUrl: `https://storage.googleapis.com/resource-${logicalName}.webp`, parameters: [] }], userErrors: [] } } });
    }
    if (body.query.includes('mutation PodStudioMedia')) {
      assert.equal(JSON.stringify(body.variables).includes('model'), false);
      const source = body.variables.media[0].originalSource;
      const count = (mediaAttempts.get(source) || 0) + 1;
      mediaAttempts.set(source, count);
      const name = /resource-([^.]+)\.webp$/.exec(source)?.[1];
      const status = name === 'third' && count > 1 ? 'READY' : 'PROCESSING';
      return Response.json({ data: { productCreateMedia: { media: [{ id: `media-${name}-${count}`, status }], mediaUserErrors: [] } } });
    }
    if (body.query.includes('PodStudioMediaStatus')) {
      const mediaId = body.variables.id;
      const count = (mediaStatusChecks.get(mediaId) || 0) + 1;
      mediaStatusChecks.set(mediaId, count);
      const status = mediaId === 'media-first-1'
        ? 'READY'
        : mediaId === 'media-second-1'
          ? (count <= 4 ? 'PROCESSING' : 'READY')
          : mediaId === 'media-third-1'
            ? 'FAILED'
            : 'READY';
      return Response.json({ data: { node: { id: mediaId, status } } });
    }
    throw new Error(`Unexpected media fixture operation: ${body.query}`);
  };

  let response = await api(app, '/api/stores/media-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'media-product' }) });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /bấm đồng bộ lại/);
  let checkpoint = await app.store.get('remoteMaps', 'media-store:media-product');
  assert.equal(checkpoint.pendingMedia[`webp-v1:${secondAsset.id}`], 'media-second-1');
  response = await api(app, '/api/stores/media-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'media-product' }) });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /không thể xử lý/);
  checkpoint = await app.store.get('remoteMaps', 'media-store:media-product');
  assert.equal(checkpoint.pendingMedia[`webp-v1:${thirdAsset.id}`], undefined);
  response = await api(app, '/api/stores/media-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'media-product' }) });
  assert.equal(response.status, 200);
  assert.equal(mediaAttempts.get('https://storage.googleapis.com/resource-first.webp'), 1);
  assert.equal(mediaAttempts.get('https://storage.googleapis.com/resource-second.webp'), 1);
  assert.equal(mediaAttempts.get('https://storage.googleapis.com/resource-third.webp'), 2);
  assert.equal(uploadAttempts.get('first.webp'), 1);
  assert.equal(uploadAttempts.get('second.webp'), 1);
  assert.equal(uploadAttempts.get('third.webp'), 2);
  assert.equal(uploadedFiles.has('first.webp'), true);
  assert.equal(uploadedFiles.has('second.webp'), true);
  assert.equal(uploadedFiles.has('third.webp'), true);
  assert.equal(sha256(uploadedFiles.get('third.webp')), sha256(Buffer.from(webpPixel, 'base64')), 'approved WebP bytes must pass through unchanged');
  assert.equal([...logicalByMarker].find(([, logicalName]) => logicalName === 'third')?.[0], `pod-studio-${sha256(Buffer.from(webpPixel, 'base64'))}.webp`);
  assert.deepEqual((await app.store.get('remoteMaps', 'media-store:media-product')).mediaAssetIds, [
    firstAsset.id, `webp-v1:${firstAsset.id}`, `webp-v1:${secondAsset.id}`, `webp-v1:${thirdAsset.id}`
  ]);
});

test('Shopify mockup preflight rejects draft products and invalid media before remote writes', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  await api(app, '/api/records/stores', { method: 'POST', body: JSON.stringify({ id: 'preflight-store', name: 'Preflight fixture', domain: 'preflight.myshopify.com', secret: 'fixture-token' }) });
  const pixel = await pngPixelFixture();
  const asset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'preview.png', dataUrl: `data:image/png;base64,${pixel}` }) })).json();
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'preflight-mockup', title: 'Preflight', productId: 'preflight-product', imageUrl: asset.url, createdAt: new Date().toISOString(), status: 'approved' }) });
  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ id: 'preflight-product', mockupIds: ['preflight-mockup'] })) });

  let remoteRequests = 0;
  globalThis.fetch = async () => { remoteRequests += 1; throw new Error('Remote request must not run during preflight failure'); };
  let response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /trạng thái sẵn sàng/);
  assert.equal(remoteRequests, 0);

  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ id: 'preflight-product', mockupIds: ['preflight-mockup'], status: 'ready' })) });
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'preflight-mockup', title: 'Preflight', productId: 'preflight-product', imageUrl: asset.url, createdAt: new Date().toISOString(), status: 'draft' }) });
  response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /chưa được duyệt/);
  assert.equal(remoteRequests, 0);

  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'preflight-mockup', title: 'Preflight', productId: 'preflight-product', imageUrl: asset.url, createdAt: new Date().toISOString(), status: 'approved' }) });
  const storedAsset = await app.store.assetById(asset.id);
  await fs.writeFile(storedAsset.path, Buffer.from('glTF\x02\x00\x00\x00fixture'));
  response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /PNG, JPEG hoặc WebP/);
  assert.equal(remoteRequests, 0);

  await fs.writeFile(storedAsset.path, Buffer.from(pixel, 'base64'));
  const assetById = app.store.assetById;
  app.store.assetById = async id => ({ ...(await assetById(id)), mimeType: 'model/gltf-binary' });
  response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /PNG, JPEG hoặc WebP/);
  assert.equal(remoteRequests, 0);
  assert.equal(await app.store.get('remoteMaps', 'preflight-store:preflight-product'), null);
});
