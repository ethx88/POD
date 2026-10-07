import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import crypto from 'node:crypto';
import {startServer, catalogSyncFingerprint} from '../server/index.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round27-media-'));
  const secure = {encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()};
  let app = await startServer({dataDir: root, ...secure});
  const nativeFetch = globalThis.fetch, calls = [], media = [];
  const bytes = await sharp({create: {width: 12, height: 12, channels: 4, background: '#abcdef'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Fixture', imageUrl: asset.url}, {id: 'product'});
  product.status = 'synced'; product.mockupIds = ['approved'];
  await app.store.upsert('products', product);
  await app.store.upsert('mockups', {id: 'approved', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}});
  await app.store.upsert('stores', {id: 'shop', domain: 'fixture.myshopify.com'});
  await app.store.setSecret('store', 'shop', 'fixture-token');
  const checkpointKey = `webp-v1:${asset.id}`, oldMediaId = 'gid://shopify/MediaImage/deleted';
  const variantIds = Object.fromEntries(product.catalog.variants.filter(v => v.enabled).map((v, i) => [v.id, `gid://shopify/ProductVariant/${i+1}`]));
  const mapping = {id: 'shop:product', storeId: 'shop', productId: product.id, remoteId: 'gid://shopify/Product/1', localProductFingerprint: catalogSyncFingerprint(product, 'shop'), mediaAssetIds: [checkpointKey], mediaIdsByAsset: {[checkpointKey]: oldMediaId}, catalogVariantIds: variantIds, catalogMediaAssignments: {[checkpointKey]: {mediaId: oldMediaId, colorId: product.catalog.selectedColorId, variantIds: Object.values(variantIds)}}};
  await app.store.upsert('remoteMaps', mapping);
  const remoteProduct = {id: mapping.remoteId, title: product.title, status: 'DRAFT', updatedAt: '2026-10-08T00:00:00Z', handle: 'fixture', options: [{id: 'color', name: 'Color', optionValues: [...new Set(product.catalog.variants.map(v => v.colorName))].map(name => ({name}))}, {id: 'size', name: product.catalog.typeSnapshot.sizeLabel, optionValues: [...new Set(product.catalog.variants.map(v => v.sizeName))].map(name => ({name}))}], variants: {nodes: product.catalog.variants.filter(v => v.enabled).map(v => ({id: variantIds[v.id], price: String(v.price), inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: v.colorName}, {name: product.catalog.typeSnapshot.sizeLabel, value: v.sizeName}]})), pageInfo: {hasNextPage: false}}};
  const normalized = await sharp(bytes).autoOrient().resize({width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true}).webp({quality: 95, alphaQuality: 100}).toBuffer();
  const ownedFilename = `pod-studio-${crypto.createHash('sha256').update(normalized).digest('hex')}.webp`;
  let loseMediaAck = false, removeAtFinal = false, markerFilename, queryError = false, readyOnPoll = false, paginate = false, beforeMediaRead;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://upload.googleapis.com/')) {calls.push('upload'); return new Response('', {status: 200});}
    if (!String(url).startsWith('https://fixture.myshopify.com/')) return nativeFetch(url, options);
    const {query, variables} = JSON.parse(options.body);
    calls.push(query.match(/(?:query|mutation)\s+(\w+)/)?.[1]);
    if (query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: remoteProduct}});
    if (query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: remoteProduct, userErrors: []}}});
    if (query.includes('PodStudioCatalogVariantUpdate') || query.includes('PodStudioCatalogFeaturedMedia')) return Response.json({data: {productVariantsBulkUpdate: {productVariants: remoteProduct.variants.nodes, userErrors: []}}});
    if (query.includes('PodStudioProductMedia') || query.includes('PodStudioOwnedMedia')) {
      if (beforeMediaRead) {const hook = beforeMediaRead; beforeMediaRead = undefined; await hook();}
      if (queryError) return Response.json({errors: [{message: 'Fixture media query unavailable'}]});
      if (removeAtFinal && calls.includes('PodStudioCatalogAppendMedia')) media.splice(0);
      const firstPage = paginate && !variables.after;
      return Response.json({data: {product: {media: {nodes: paginate ? (firstPage ? media.slice(0, 1) : media.slice(1)) : media, pageInfo: {hasNextPage: firstPage, endCursor: firstPage ? 'next-media-page' : null}}}}});
    }
    if (query.includes('PodStudioMediaStatus')) {const item = media.find(m => m.id === variables.id); if (item && readyOnPoll) item.status = 'READY'; return Response.json({data: {node: item || null}});}
    if (query.includes('PodStudioStage')) {
      markerFilename = variables.input[0].filename;
      return Response.json({data: {stagedUploadsCreate: {stagedTargets: [{url: 'https://upload.googleapis.com/staged', resourceUrl: `https://upload.googleapis.com/${markerFilename}`, parameters: []}], userErrors: []}}});
    }
    if (query.includes('mutation PodStudioMedia')) {
      const created = {id: 'gid://shopify/MediaImage/replacement', status: 'READY', originalSource: {url: variables.media[0].originalSource}};
      media.push(created);
      if (loseMediaAck) {loseMediaAck = false; throw new Error('Fixture lost media registration acknowledgement');}
      return Response.json({data: {productCreateMedia: {media: [created], mediaUserErrors: []}}});
    }
    if (query.includes('PodStudioCatalogAppendMedia')) {
      for (const assignment of variables.variantMedia) assert.ok(assignment.mediaIds.every(id => media.some(m => m.id === id)), 'only live product media can be assigned');
      return Response.json({data: {productVariantAppendMedia: {userErrors: []}}});
    }
    if (query.includes('PodStudioCatalogDetachMedia')) return Response.json({data: {productVariantDetachMedia: {userErrors: []}}});
    throw new Error(`Unexpected fixture query: ${query}`);
  };
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await fs.rm(root, {recursive: true, force: true});});
  const post = (route, body) => fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  return {get app() {return app;}, asset, originalBytes: bytes, product, checkpointKey, oldMediaId, mapping, media, calls, post, ownedFilename,
    queryError: () => {queryError = true;}, readyOnPoll: () => {readyOnPoll = true; app.store.shopifyMediaStatusWait = async () => {};}, paginate: () => {paginate = true;}, beforeMediaRead: hook => {beforeMediaRead = hook;},
    sync: () => post('/api/stores/shop/sync', {productId: product.id}),
    reconcile: () => post('/api/stores/shop/reconcile', {productId: product.id, expectedRemoteUpdatedAt: remoteProduct.updatedAt}),
    loseMediaAck: () => {loseMediaAck = true;}, removeAtFinal: () => {removeAtFinal = true;},
    async reopen() {await app.close(); app = await startServer({dataDir: root, ...secure});}};
}
async function expectJson(response, status) {assert.equal(response.status, status, await response.clone().text()); return response.json();}

test('deleted Shopify checkpoint media is reuploaded and mapped before actual API sync can become current', async t => {
  const f = await fixture(t);
  const merchant = {id: 'gid://shopify/MediaImage/merchant', status: 'READY', originalSource: {url: 'https://merchant.example/manual.webp'}};
  f.media.push(merchant);
  await expectJson(await f.sync(), 200);
  const mapping = await f.app.store.get('remoteMaps', f.mapping.id);
  assert.equal(mapping.mediaIdsByAsset[f.checkpointKey], 'gid://shopify/MediaImage/replacement');
  assert.equal(mapping.catalogMediaAssignments[f.checkpointKey].mediaId, 'gid://shopify/MediaImage/replacement');
  assert.ok(f.calls.includes('PodStudioCatalogAppendMedia'));
  assert.equal(f.calls.filter(name => name === 'PodStudioMedia').length, 1);
  assert.deepEqual(f.media.find(m => m.id === merchant.id), merchant);
  assert.equal(f.calls.some(name => /Delete/.test(name)), false);
  const originalMockup = await f.app.store.get('mockups', 'approved');
  assert.equal(originalMockup.status, 'approved');
  assert.deepEqual(originalMockup.templateRecipe.product, f.product);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path), f.originalBytes);
  await f.reopen();
  await expectJson(await f.sync(), 200);
  assert.equal(f.calls.filter(name => name === 'PodStudioMedia').length, 1, 'retry of a live checkpoint does not upload twice');
});

test('oversized enabled SKU rejects actual API sync before any Shopify transport', async t => {
  const f = await fixture(t);
  f.product.catalog.variants.find(v => v.enabled).sku = 'x'.repeat(256);
  await f.app.store.upsert('products', f.product);
  await expectJson(await f.sync(), 400);
  assert.deepEqual(f.calls, []);
});

test('live READY checkpoint media is verified across pages without reupload or reappend', async t => {
  const f = await fixture(t);
  f.media.push({id: 'gid://shopify/MediaImage/merchant', status: 'READY'}, {id: f.oldMediaId, status: 'READY'});
  f.paginate();
  await expectJson(await f.sync(), 200);
  assert.equal(f.calls.filter(name => name === 'PodStudioProductMedia').length, 4);
  assert.equal(f.calls.includes('PodStudioStage'), false);
  assert.equal(f.calls.includes('PodStudioCatalogAppendMedia'), false);
});

test('PROCESSING checkpoint media is awaited before reuse and never uploaded twice', async t => {
  const f = await fixture(t); f.media.push({id: f.oldMediaId, status: 'PROCESSING'}); f.readyOnPoll();
  await expectJson(await f.sync(), 200);
  assert.ok(f.calls.includes('PodStudioMediaStatus'));
  assert.equal(f.calls.includes('PodStudioStage'), false);
  assert.equal((await f.app.store.get('remoteMaps', f.mapping.id)).mediaIdsByAsset[f.checkpointKey], f.oldMediaId);
});

test('FAILED checkpoint media blocks current and can retry with a new image without deleting the failed one', async t => {
  const f = await fixture(t); f.media.push({id: f.oldMediaId, status: 'FAILED'});
  await expectJson(await f.sync(), 502);
  const failed = await f.app.store.get('remoteMaps', f.mapping.id);
  assert.equal(failed.needsReconcile, true);
  assert.equal(failed.mediaAssetIds.includes(f.checkpointKey), false);
  assert.equal(f.calls.includes('PodStudioStage'), false);
  await expectJson(await f.reconcile(), 200);
  await expectJson(await f.sync(), 200);
  assert.equal((await f.app.store.get('remoteMaps', f.mapping.id)).mediaIdsByAsset[f.checkpointKey], 'gid://shopify/MediaImage/replacement');
  assert.ok(f.media.some(m => m.id === f.oldMediaId && m.status === 'FAILED'));
});

for (const mode of ['deleted-id', 'legacy-missing-id', 'duplicate-filename']) test(`owned filename recovery ${mode} remaps a READY image without upload`, async t => {
  const f = await fixture(t);
  if (mode === 'legacy-missing-id') {const mapping = await f.app.store.get('remoteMaps', f.mapping.id); delete mapping.mediaIdsByAsset[f.checkpointKey]; await f.app.store.upsert('remoteMaps', mapping);}
  if (mode === 'duplicate-filename') f.media.push({id: 'gid://shopify/MediaImage/failed-duplicate', status: 'FAILED', originalSource: {url: `https://cdn.shopify.com/${f.ownedFilename}`}});
  f.media.push({id: 'gid://shopify/MediaImage/recovered', status: 'READY', originalSource: {url: `https://cdn.shopify.com/${f.ownedFilename}`}});
  await expectJson(await f.sync(), 200);
  assert.equal((await f.app.store.get('remoteMaps', f.mapping.id)).mediaIdsByAsset[f.checkpointKey], 'gid://shopify/MediaImage/recovered');
  assert.equal(f.calls.includes('PodStudioStage'), false);
  assert.equal(f.calls.filter(name => name === 'PodStudioCatalogAppendMedia').length, 1);
});

test('lost registration acknowledgement recovers the filename after restart without duplicate upload or append', async t => {
  const f = await fixture(t); f.loseMediaAck();
  await expectJson(await f.sync(), 500);
  assert.equal((await f.app.store.get('remoteMaps', f.mapping.id)).pendingMedia[f.checkpointKey].markerFilename, f.ownedFilename);
  await f.reopen(); await expectJson(await f.reconcile(), 200); await expectJson(await f.sync(), 200);
  assert.equal(f.calls.filter(name => name === 'PodStudioMedia').length, 1);
  assert.equal(f.calls.filter(name => name === 'upload').length, 1);
  assert.equal(f.calls.filter(name => name === 'PodStudioCatalogAppendMedia').length, 1);
});

test('media query failure preserves checkpoint ownership and cannot report current', async t => {
  const f = await fixture(t); f.queryError();
  await expectJson(await f.sync(), 500);
  const mapping = await f.app.store.get('remoteMaps', f.mapping.id);
  assert.deepEqual(mapping.mediaIdsByAsset, f.mapping.mediaIdsByAsset);
  assert.equal(mapping.needsReconcile, true);
  assert.equal(f.calls.includes('PodStudioStage'), false);
});

test('media removed after assignment is rejected by the final live checkpoint gate', async t => {
  const f = await fixture(t); f.removeAtFinal();
  await expectJson(await f.sync(), 409);
  const mapping = await f.app.store.get('remoteMaps', f.mapping.id);
  assert.equal(mapping.needsReconcile, true);
  assert.match(mapping.lastError, /disappeared|not ready/);
});

test('identity replacement during media query cannot restore a mapping for the old shop', async t => {
  const f = await fixture(t);
  f.beforeMediaRead(async () => {await expectJson(await f.post('/api/records/stores', {id: 'shop', name: 'Replacement shop', domain: 'replacement.myshopify.com', authMode: 'token', secret: 'replacement-token'}), 200);});
  await expectJson(await f.sync(), 409);
  assert.equal(await f.app.store.get('remoteMaps', f.mapping.id), null);
  assert.equal(f.calls.includes('PodStudioStage'), false);
});

for (const phase of ['initial', 'final']) test(`mapping replacement during ${phase} media read rejects the stale checkpoint without overwriting the winner`, async t => {
  const f = await fixture(t);
  let winner;
  const replace = async () => {
    const current = await f.app.store.get('remoteMaps', f.mapping.id);
    winner = {...current, remoteId: 'gid://shopify/Product/999', lastError: 'newer-owner'};
    await f.app.store.upsert('remoteMaps', winner);
  };
  if (phase === 'initial') f.beforeMediaRead(replace);
  else {
    const forward = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const query = typeof options?.body === 'string' ? JSON.parse(options.body).query : '';
      if (query?.includes('PodStudioProductMedia') && f.calls.includes('PodStudioCatalogAppendMedia') && !winner) await replace();
      return forward(url, options);
    };
  }
  await expectJson(await f.sync(), 409);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), winner);
});

for (const [label, sku, status] of [['boundary', 'x'.repeat(255), 200], ['unicode-boundary', '😀'.repeat(127) + 'x', 200], ['unicode-overflow', '😀'.repeat(128), 400], ['raw-whitespace-overflow', ' '.repeat(255) + 'x', 400]]) {
  test(`SKU ${label} uses raw UTF-16 length before Shopify transport`, async t => {
    const f = await fixture(t);
    f.product.catalog.variants.find(v => v.enabled).sku = sku;
    await f.app.store.upsert('products', f.product);
    f.media.push({id: f.oldMediaId, status: 'READY'});
    await expectJson(await f.sync(), status);
    if (status === 400) assert.deepEqual(f.calls, []);
  });
}

for (const malformed of ['missing-pagination-flag', 'invalid-node', 'foreign-product']) test(`unverifiable product media ${malformed} fails closed without replacing checkpoint ownership`, async t => {
  const f = await fixture(t), forward = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const query = typeof options?.body === 'string' ? JSON.parse(options.body).query : '';
    if (query?.includes('PodStudioProductMedia')) return Response.json({data: {product: malformed === 'foreign-product' ? null : {media: malformed === 'invalid-node' ? {nodes: [{}], pageInfo: {hasNextPage: false}} : {nodes: [], pageInfo: {}}}}});
    return forward(url, options);
  };
  await expectJson(await f.sync(), 500);
  const mapping = await f.app.store.get('remoteMaps', f.mapping.id);
  assert.deepEqual(mapping.mediaIdsByAsset, f.mapping.mediaIdsByAsset);
  assert.equal(mapping.needsReconcile, true);
  assert.equal(f.calls.includes('PodStudioStage'), false);
});

for (const differentRemoteId of [true, false]) test(`media query failure cannot mark an arbitrary newer mapping with ${differentRemoteId ? 'different' : 'same'} remote identity`, async t => {
  const f = await fixture(t);
  let winner;
  f.beforeMediaRead(async () => {
    const current = await f.app.store.get('remoteMaps', f.mapping.id);
    winner = {...current, ...(differentRemoteId ? {remoteId: 'gid://shopify/Product/999'} : {}), lastError: 'newer-owner', needsReconcile: false};
    await f.app.store.upsert('remoteMaps', winner);
  });
  f.queryError();
  await expectJson(await f.sync(), 500);
  assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), winner);
});
