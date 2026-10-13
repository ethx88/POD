import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {readShopifyOrders, syncShopifyProduct} from '../server/shopify.mjs';
const shop = {id: 'shop', domain: 'fixture.myshopify.com'};
async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pod-round12-shopify-'));
  const store = await createStorage({dataDir: dir});
  const native = globalThis.fetch;
  t.after(async () => {globalThis.fetch = native; await store.close(); await rm(dir, {recursive: true, force: true});});
  await store.upsert('stores', shop);
  await store.setSecret('store', shop.id, 'fixture-shop-key');
  return {store, dir};
}
const token = 'fixture-personalization-token-with-at-least32';
const line = (id, productId = '1', variantId = '101') => ({id, title: 'Fixture', quantity: 1, product: productId ? {id: `gid://shopify/Product/${productId}`} : null, variant: variantId ? {id: `gid://shopify/ProductVariant/${variantId}`} : null, customAttributes: [{key: '_pod_customization_token', value: token}]});

test('orders bind snapshot to immutable shop/product/variant identity on first and paginated lines', async t => {
  const {store} = await fixture(t);
  const snapshot = {id: 'snapshot', kind: 'snapshot', productId: 'product', previewAssetId: 'preview', template: {product: {id: 'product'}, shopifyBinding: {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'}, shopifyVariantId: '101', shopifyVariants: {'101': 'catalog-variant'}}};
  await store.upsert('customizations', snapshot);
  await store.setSecret('storefront-snapshot', crypto.createHash('sha256').update(token).digest('hex'), snapshot.id);
  const queries = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body); queries.push(body.query);
    if (body.query.includes('PodStudioOrderLineItems')) return Response.json({data: {order: {lineItems: {nodes: [line('copied-product', '2'), line('copied-variant', '1', '102'), line('deleted-product', null), line('deleted-variant', '1', null)], pageInfo: {hasNextPage: false}}}}});
    return Response.json({data: {orders: {nodes: [{id: 'gid://shopify/Order/1', lineItems: {nodes: [line('valid')], pageInfo: {hasNextPage: true, endCursor: 'next'}}}], pageInfo: {hasNextPage: false}}}});
  };
  const orders = await readShopifyOrders(shop, store);
  assert.equal(orders[0].lineItems[0].customizationSnapshotId, 'snapshot');
  for (const item of orders[0].lineItems.slice(1)) {assert.equal(item.customizationSnapshotId, undefined); assert.ok(item.customizationReviewReason); assert.equal(item.customAttributes[0].value, token);}
  assert.ok(queries.every(query => query.includes('product { id }') && query.includes('variant { id }')));
  assert.deepEqual(await store.get('customizations', snapshot.id), snapshot, 'history and preview asset binding remain unchanged');
  await store.upsert('stores', {...shop, id: 'other-shop'});
  await store.setSecret('store', 'other-shop', 'fixture-other-key');
  const other = await readShopifyOrders({...shop, id: 'other-shop'}, store);
  assert.equal(other[0].lineItems[0].customizationSnapshotId, undefined);
  assert.equal(other[0].lineItems[0].customizationReviewReason, 'snapshot_store_mismatch');
  await store.upsert('customizations', {...snapshot, template: {...snapshot.template, shopifyBinding: undefined}});
  const legacy = await readShopifyOrders(shop, store);
  assert.equal(legacy[0].lineItems[0].customizationSnapshotId, undefined);
  assert.equal(legacy[0].lineItems[0].customizationReviewReason, 'snapshot_binding_missing');
});

async function mediaFixture(t) {
  const {store, dir} = await fixture(t);
  const assetPath = path.join(dir, 'approved.webp');
  await sharp({create: {width: 2, height: 2, channels: 4, background: '#abcdef'}}).webp().toFile(assetPath);
  store.assetById = async id => id === 'a11' ? {id, name: 'approved.webp', mimeType: 'image/webp', path: assetPath} : null;
  const product = {id: 'product', title: 'Fixture', price: 24, status: 'ready', sizes: ['S'], mockupIds: ['approved']};
  await store.upsert('products', structuredClone(product));
  assert.deepEqual(await store.get('products', product.id), product);
  await store.upsert('mockups', {id: 'approved', productId: product.id, status: 'approved', imageUrl: '/assets/a11'});
  await store.upsert('remoteMaps', {id: 'shop:product', productId: product.id, storeId: shop.id, remoteId: 'gid://shopify/Product/1', remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a11', 'webp-v1:old'], mediaIdsByAsset: {'webp-v1:a11': 'gid://shopify/MediaImage/11', 'webp-v1:old': 'gid://shopify/MediaImage/22'}, pendingMedia: {}});
  const gallery = new Set(['gid://shopify/MediaImage/11', 'gid://shopify/MediaImage/22', 'gid://shopify/MediaImage/merchant']);
  const operations = [];
  let loseDelete = false;
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body); operations.push(body);
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {id: 'gid://shopify/Product/1', title: product.title, status: 'DRAFT', updatedAt: '2026-09-13T00:00:00Z', options: [{id: 'option', name: 'Size', optionValues: [{id: 'size', name: 'S'}]}], variants: {nodes: [{id: 'gid://shopify/ProductVariant/101', price: '24.00', selectedOptions: [{name: 'Size', value: 'S'}]}], pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: product.title, status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioVariantPrices')) return Response.json({data: {productVariantsBulkUpdate: {userErrors: []}}});
    if (body.query.includes('PodStudioProductMedia')) return Response.json({data: {product: {media: {nodes: [...gallery].map(id => ({id, status: 'READY'})), pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('PodStudioOwnedMedia')) return Response.json({data: {product: {media: {nodes: [...gallery].map(id => ({id})), pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('PodStudioDeleteOwnedMedia')) {for (const id of body.variables.mediaIds) gallery.delete(id); if (loseDelete) {loseDelete = false; throw new Error('Fixture lost delete response');} return Response.json({data: {productDeleteMedia: {deletedMediaIds: body.variables.mediaIds, mediaUserErrors: []}}});}
    throw new Error('Unexpected fixture operation');
  };
  return {store, product, gallery, operations, loseNextDelete() {loseDelete = true;}};
}

test('sync removes only obsolete app-owned gallery media and prunes checkpoints without reuploading current media', async t => {
  const f = await mediaFixture(t);
  await syncShopifyProduct(shop, f.product, f.store);
  assert.deepEqual([...f.gallery], ['gid://shopify/MediaImage/11', 'gid://shopify/MediaImage/merchant']);
  const deletes = f.operations.filter(op => op.query.includes('PodStudioDeleteOwnedMedia'));
  assert.deepEqual(deletes.map(op => op.variables), [{productId: 'gid://shopify/Product/1', mediaIds: ['gid://shopify/MediaImage/22']}]);
  const mapping = await f.store.get('remoteMaps', 'shop:product');
  assert.deepEqual(mapping.mediaAssetIds, ['webp-v1:a11']);
  assert.deepEqual(mapping.mediaIdsByAsset, {'webp-v1:a11': 'gid://shopify/MediaImage/11'});
  f.operations.length = 0;
  await syncShopifyProduct(shop, f.product, f.store);
  assert.equal(f.operations.some(op => /(?:DeleteOwnedMedia|Stage|PodStudioMedia)/.test(op.query)), false);
});

test('lost deletion response retries by checking remaining gallery media without broad deletion', async t => {
  const f = await mediaFixture(t); f.loseNextDelete();
  await assert.rejects(syncShopifyProduct(shop, f.product, f.store), /lost delete response/);
  assert.equal((await f.store.get('remoteMaps', 'shop:product')).mediaIdsByAsset['webp-v1:old'], 'gid://shopify/MediaImage/22');
  await syncShopifyProduct(shop, f.product, f.store);
  assert.deepEqual([...f.gallery], ['gid://shopify/MediaImage/11', 'gid://shopify/MediaImage/merchant']);
  assert.equal(f.operations.filter(op => op.query.includes('PodStudioDeleteOwnedMedia')).length, 1);
  assert.deepEqual((await f.store.get('remoteMaps', 'shop:product')).mediaAssetIds, ['webp-v1:a11']);
});

test('published binding is frozen from the listing and survives remote import without public exposure', async t => {
  const {store} = await fixture(t);
  const http = await import('node:http');
  const {createStorefrontHandler} = await import('../server/storefront.mjs');
  const {createCatalogProduct, createProductType} = await import('../shared/catalog.mjs');
  const adminToken = 'fixture-round12-admin-token-at-least32';
  const handler = createStorefrontHandler({store, adminToken, remoteUrl: '', remoteToken: ''});
  const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const product = createCatalogProduct(createProductType('tshirt', 'type'), {id: 'design', title: 'Fixture', imageUrl: ''}, {id: 'product'});
  product.slots = [{id: 'name', label: 'Name', type: 'text', required: false, x: .1, y: .1, width: .4, height: .2, fontSize: 24, maxLength: 20}];
  await store.upsert('products', product);
  await store.upsert('remoteMaps', {id: 'shop:product', remoteId: 'gid://shopify/Product/1', catalogVariantIds: {[product.catalog.variants[0].id]: 'gid://shopify/ProductVariant/101'}});
  const post = (route, body) => fetch(base + route, {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${adminToken}`}, body: JSON.stringify(body)});
  const response = await post('/api/customize/publish', {productId: 'product', storeId: 'shop'});
  assert.equal(response.status, 201);
  const published = await response.json();
  const frozen = (await store.list('customizations')).find(record => record.kind === 'template');
  assert.deepEqual(frozen.template.shopifyBinding, {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'});
  await store.upsert('remoteMaps', {id: 'shop:product', remoteId: 'gid://shopify/Product/2'});
  assert.deepEqual((await store.get('customizations', frozen.id)).template.shopifyBinding, frozen.template.shopifyBinding);
  const publicResponse = await fetch(`${base}/api/customize/template/${published.token}`).then(value => value.json());
  assert.equal(publicResponse.shopifyBinding, undefined);
  const imported = await post('/api/customize/admin/import-publish', {product: frozen.template.product, assets: {}, shopifyVariants: frozen.template.shopifyVariants, shopifyBinding: frozen.template.shopifyBinding});
  assert.equal(imported.status, 201);
  const templates = (await store.list('customizations')).filter(record => record.kind === 'template');
  assert.ok(templates.every(record => record.template.shopifyBinding.remoteProductId === 'gid://shopify/Product/1'));
  const invalid = await post('/api/customize/admin/import-publish', {product: frozen.template.product, assets: {}, shopifyBinding: {storeId: 'shop', remoteProductId: 'https://invalid.example'}});
  assert.equal(invalid.status, 400);
});

test('remote binding-only lookup authorizes legitimate remote orders, memoizes tokens and never mints preview grants', async t => {
  const {store} = await fixture(t);
  const remoteDir = await mkdtemp(path.join(os.tmpdir(), 'pod-round12-remote-'));
  const remote = await createStorage({dataDir: remoteDir});
  t.after(async () => {await remote.close(); await rm(remoteDir, {recursive: true, force: true});});
  const remoteToken = 'r'.repeat(40), adminToken = 'fixture-remote-binding-admin-token-32plus';
  const snapshot = {id: 'remote-snapshot', kind: 'snapshot', productId: 'product', template: {shopifyBinding: {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'}, shopifyVariantId: '101', shopifyVariants: {'101': 'local-variant'}}, values: {name: {value: 'Private text'}}, previewAssetId: 'private-asset'};
  await remote.upsert('customizations', snapshot);
  await remote.setSecret('storefront-snapshot', crypto.createHash('sha256').update(remoteToken).digest('hex'), snapshot.id);
  const originalSet = remote.setSecret;
  remote.setSecret = async (...args) => {assert.notEqual(args[0], 'storefront-asset-access'); return originalSet(...args);};
  remote.assetById = async () => {throw new Error('Binding lookup must not read assets');};
  const http = await import('node:http');
  const {createStorefrontHandler} = await import('../server/storefront.mjs');
  const handler = createStorefrontHandler({store: remote, adminToken, remoteUrl: '', remoteToken: ''});
  const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const route = `${base}/api/customize/admin/snapshot-binding/${remoteToken}`;
  assert.equal((await fetch(route)).status, 403);
  const response = await fetch(route, {headers: {authorization: `Bearer ${adminToken}`}});
  assert.equal(response.status, 200);
  const binding = await response.json();
  assert.deepEqual(Object.keys(binding).sort(), ['id', 'kind', 'productId', 'template']);
  assert.deepEqual(binding.template, snapshot.template);
  assert.equal(JSON.stringify(binding).includes('Private text'), false);
  const native = globalThis.fetch;
  const remoteLine = (id, productId = '1') => ({...line(id, productId), customAttributes: [{key: '_pod_customization_token', value: remoteToken}]});
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith(base)) return native(url, options);
    const query = JSON.parse(options.body).query;
    if (query.includes('PodStudioOrderLineItems')) return Response.json({data: {order: {lineItems: {nodes: [remoteLine('copied', '2')], pageInfo: {hasNextPage: false}}}}});
    return Response.json({data: {orders: {nodes: [{id: 'gid://shopify/Order/1', lineItems: {nodes: [remoteLine('valid')], pageInfo: {hasNextPage: true, endCursor: 'next'}}}], pageInfo: {hasNextPage: false}}}});
  };
  let lookups = 0;
  const orders = await readShopifyOrders(shop, store, undefined, {resolveSnapshot: async value => {lookups++; const result = await fetch(`${base}/api/customize/admin/snapshot-binding/${value}`, {headers: {authorization: `Bearer ${adminToken}`}}); return result.json();}});
  assert.equal(lookups, 1);
  assert.equal(orders[0].lineItems[0].customizationSnapshotId, 'remote-snapshot');
  assert.equal(orders[0].lineItems[1].customizationReviewReason, 'snapshot_product_mismatch');
  assert.deepEqual(await remote.get('customizations', snapshot.id), snapshot);
  lookups = 0;
  const failed = await readShopifyOrders(shop, store, undefined, {resolveSnapshot: async () => {lookups++; throw new Error('Fixture remote unavailable');}});
  assert.equal(lookups, 1);
  assert.ok(failed[0].lineItems.every(item => item.customizationReviewReason === 'snapshot_resolution_failed' && !item.customizationSnapshotId));
  const malicious = [...remoteToken].join('/') + '?query=private';
  globalThis.fetch = async () => Response.json({data: {orders: {nodes: [{id: 'gid://shopify/Order/1', lineItems: {nodes: [{...remoteLine('invalid'), customAttributes: [{key: '_pod_customization_token', value: malicious}]}], pageInfo: {hasNextPage: false}}}], pageInfo: {hasNextPage: false}}}});
  await readShopifyOrders(shop, store, undefined, {resolveSnapshot: async () => {throw new Error('Invalid tokens must not reach remote resolver');}});
  assert.equal((await store.get('orders', 'shop:1')).lineItems[0].customizationReviewReason, 'snapshot_not_found');
});

test('obsolete pending uploads retain ownership until verified and only confirmed app IDs are deleted', async t => {
  const f = await mediaFixture(t);
  const mapping = await f.store.get('remoteMaps', 'shop:product');
  const markerFilename = `pod-studio-${'a'.repeat(64)}.webp`;
  await f.store.upsert('remoteMaps', {...mapping, pendingMedia: {'webp-v1:pending': {markerFilename}}});
  f.gallery.add('gid://shopify/MediaImage/33');
  const transport = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (JSON.parse(options.body).query.includes('PodStudioProductMedia')) return Response.json({data: {product: {media: {nodes: [...f.gallery].map(id => ({id, status: 'READY', ...(id === 'gid://shopify/MediaImage/33' ? {originalSource: {url: `https://cdn.shopify.com/${markerFilename}`}} : {})})), pageInfo: {hasNextPage: false}}}}});
    return transport(url, options);
  };
  f.loseNextDelete();
  await assert.rejects(syncShopifyProduct(shop, f.product, f.store), /lost delete response/);
  assert.equal((await f.store.get('remoteMaps', 'shop:product')).pendingMedia['webp-v1:pending'].mediaId, 'gid://shopify/MediaImage/33', 'recovered ownership is checkpointed before deletion');
  await syncShopifyProduct(shop, f.product, f.store);
  assert.deepEqual(f.operations.find(op => op.query.includes('PodStudioDeleteOwnedMedia')).variables.mediaIds, ['gid://shopify/MediaImage/22', 'gid://shopify/MediaImage/33']);
  assert.deepEqual((await f.store.get('remoteMaps', 'shop:product')).pendingMedia, {});
  const current = await f.store.get('remoteMaps', 'shop:product');
  await f.store.upsert('remoteMaps', {...current, pendingMedia: {'webp-v1:unknown': {unresolved: true}}});
  await assert.rejects(syncShopifyProduct(shop, f.product, f.store), error => error.status === 409 && /Cannot verify obsolete pending media/.test(error.message));
  assert.deepEqual((await f.store.get('remoteMaps', 'shop:product')).pendingMedia, {'webp-v1:unknown': {unresolved: true}});
  assert.ok(f.gallery.has('gid://shopify/MediaImage/merchant'));
});


test('legacy obsolete media checkpoints without remote IDs fail closed without losing ownership evidence', async t => {
  const f = await mediaFixture(t);
  const mapping = await f.store.get('remoteMaps', 'shop:product');
  delete mapping.mediaIdsByAsset['webp-v1:old'];
  await f.store.upsert('remoteMaps', mapping);
  await assert.rejects(syncShopifyProduct(shop, f.product, f.store), error => error.status === 409 && /lack verified ownership IDs/.test(error.message));
  assert.deepEqual((await f.store.get('remoteMaps', 'shop:product')).mediaAssetIds, ['webp-v1:a11', 'webp-v1:old']);
  assert.deepEqual([...f.gallery], ['gid://shopify/MediaImage/11', 'gid://shopify/MediaImage/22', 'gid://shopify/MediaImage/merchant']);
  assert.equal(f.operations.some(op => op.query.includes('PodStudioDeleteOwnedMedia')), false);
});
