import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, validateProductType, migrateCatalog} from '../shared/catalog.mjs';
import {deriveMockupApprovals, syncShopifyProduct} from '../server/shopify.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
const quad = [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}, {x: 0, y: 1}];
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round24-catalog-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(collection, record) {
    return fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});
  }};
}
function source(id, artworkUrl = '') {
  return {id, title: `Legacy ${id}`, kind: 'tshirt', color: '#ffffff', price: 29, artworkUrl, sizes: ['S'], placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, exportWidth: 1800, exportHeight: 2400, createdAt: '2026-01-01T00:00:00Z', status: 'ready', mockupIds: [`mockup-${id}`]};
}
function lifestyle(product, imageUrl) {
  return {id: `mockup-${product.id}`, productId: product.id, imageUrl, status: 'approved', recipe: {version: 2, backgroundUrl: '/assets/background', quad, productSnapshot: {title: product.title, artworkUrl: product.artworkUrl, placement: structuredClone(product.placement), exportWidth: 1800, exportHeight: 2400}}};
}
async function image(store) {
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  return {bytes, asset};
}

test('API rejects individually finite surface fields whose derived pixel edges overflow, including size overrides and every type status', async t => {
  const f = await fixture(t), type = createProductType('tshirt', 'pixel-type');
  let response = await f.post('productTypes', type); assert.equal(response.status, 200);
  const saved = await response.json();
  const patches = [
    t => t.surfaces[0].widthMm = Number.MAX_VALUE,
    t => t.surfaces[0].heightMm = Number.MAX_VALUE,
    t => t.surfaces[0].dpi = Number.MAX_VALUE,
    t => Object.assign(t.surfaces[0], {widthMm: Number.MIN_VALUE, heightMm: Number.MIN_VALUE, dpi: Number.MIN_VALUE, safeInsetMm: 0}),
    t => Object.assign(t.surfaces[0], {widthMm: 1e300, heightMm: 1e-300, dpi: 1, safeInsetMm: 0}),
    t => {t.surfaces[0].dpi = .001; t.surfaces[0].safeInsetMm = 0; t.sizes[0].surfaceOverrides = {front: {widthMm: Number.MIN_VALUE, heightMm: 400}};},
    t => t.sizes[0].surfaceOverrides = {front: {widthMm: Number.MAX_VALUE, heightMm: 400}},
    t => t.sizes[0].surfaceOverrides = {front: {widthMm: 300, heightMm: Number.MAX_VALUE}},
  ];
  for (const mutate of patches) for (const status of ['ready', 'draft', 'archived']) {
    const invalid = structuredClone(saved); invalid.status = status; mutate(invalid);
    response = await f.post('productTypes', invalid);
    assert.equal(response.status, 400);
    assert.deepEqual(await f.app.store.get('productTypes', saved.id), saved);
  }
});

test('valid physical dimensions and selected-size overrides preserve actual proportional PNG dimensions', async t => {
  const f = await fixture(t), type = createProductType('tshirt', 'render-type');
  type.surfaces[0].widthMm = 25.4; type.surfaces[0].heightMm = 50.8;
  type.sizes[0].surfaceOverrides = {front: {widthMm: 50.8, heightMm: 76.2}};
  assert.doesNotThrow(() => validateProductType(type));
  const p = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: ''}, {id: 'render-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]});
  const png = await renderPrintArtworkView(f.app.store, {product: p, slots: []}, {}, 'front');
  const metadata = await sharp(png).metadata();
  assert.equal(metadata.width, 600); assert.equal(metadata.height, 900);
});

test('legacy products encountered after the first migration retain approved lifestyle provenance without overwriting original backup entries', async t => {
  const f = await fixture(t), {asset, bytes} = await image(f.app.store);
  const first = source('first', asset.url), firstMockup = lifestyle(first, asset.url);
  await f.app.store.upsert('products', first); await f.app.store.upsert('mockups', firstMockup); await f.restart();
  const originalBackup = await f.app.store.get('catalogBackups', 'catalog-v1');
  const later = {...source('later', asset.url), designId: 'design-later'}, laterMockup = lifestyle(later, asset.url);
  const relatedType = {...createProductType('tshirt', 'related-type-later'), legacyProductId: later.id};
  const relatedDesign = {id: 'design-later', title: 'Saved design', imageUrl: asset.url, createdAt: later.createdAt, tags: [], version: 1};
  const relatedMap = {id: 'related-map-later', productId: later.id, storeId: 'other-store', remoteId: 'remote-later'};
  const relatedCustomization = {id: 'related-customization-later', productId: later.id, kind: 'template', template: {product: structuredClone(later)}};
  for (const [collection, row] of [['productTypes', relatedType], ['designs', relatedDesign], ['remoteMaps', relatedMap], ['customizations', relatedCustomization]]) await f.app.store.upsert(collection, row);
  for (const collection of ['productTypes', 'designs', 'mockups', 'remoteMaps', 'customizations']) await f.app.store.upsert(collection, {id: `unrelated-${collection}`, productId: 'unrelated', title: 'Unrelated'});
  await f.app.store.upsert('products', later); await f.app.store.upsert('mockups', laterMockup);
  // Old rows may have subsequently changed. Their immutable backup entries must retain their original values.
  await f.app.store.upsert('mockups', {...firstMockup, recipe: {...firstMockup.recipe, backgroundUrl: '/assets/changed'}});
  await f.restart();
  const migrated = await f.app.store.get('products', later.id), backup = await f.app.store.get('catalogBackups', 'catalog-v1');
  assert.deepEqual(backup.products.find(p => p.id === later.id), later);
  assert.deepEqual(backup.mockups.find(m => m.id === laterMockup.id), laterMockup);
  assert.equal(backup.createdAt, originalBackup.createdAt);
  for (const [collection, row] of [['productTypes', relatedType], ['designs', relatedDesign], ['remoteMaps', relatedMap], ['customizations', relatedCustomization]]) assert.deepEqual(backup[collection].find(saved => saved.id === row.id), row);
  for (const collection of ['productTypes', 'designs', 'mockups', 'remoteMaps', 'customizations']) assert.equal(backup[collection].some(row => row.id === `unrelated-${collection}`), false);
  for (const collection of ['products', 'productTypes', 'designs', 'mockups', 'remoteMaps', 'customizations']) {
    assert.deepEqual(backup[collection].slice(0, originalBackup[collection].length), originalBackup[collection]);
  }
  assert.deepEqual((await deriveMockupApprovals(migrated, [laterMockup], f.app.store)).mockupIds, [laterMockup.id]);
  const storeRecord = {id: 'store', domain: 'fixture.myshopify.com'};
  await f.app.store.upsert('stores', storeRecord); await f.app.store.setSecret('store', storeRecord.id, 'disposable-fixture-token');
  const nativeFetch = globalThis.fetch, calls = [];
  globalThis.fetch = async (_url, options) => {const {query} = JSON.parse(options.body); calls.push(query); assert.match(query, /PodStudioShopCurrency/); return Response.json({data: {shop: {currencyCode: 'CAD'}}});};
  try {
    await assert.rejects(syncShopifyProduct(storeRecord, migrated, f.app.store), /USD.*CAD|CAD.*USD/);
    assert.equal(calls.length, 1, 'verified lifestyle provenance reaches the currency check before any remote write');
  } finally {globalThis.fetch = nativeFetch;}
  assert.deepEqual(await f.app.store.get('mockups', laterMockup.id), laterMockup);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(asset.id)).path), bytes);
  await f.restart();
  assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  assert.deepEqual(await f.app.store.get('products', later.id), migrated);
});

test('finite extreme proportional geometry is allowed without an arbitrary physical size cap and still renders bounded PNG pixels', async t => {
  const f = await fixture(t), type = createProductType('tshirt', 'finite-extreme');
  Object.assign(type.surfaces[0], {widthMm: 1e300, heightMm: 1e300, dpi: 1e5});
  const before = structuredClone(type);
  const response = await f.post('productTypes', type); assert.equal(response.status, 200, (await response.clone().text()).slice(0, 200));
  assert.deepEqual(type, before);
  const p = createCatalogProduct(type, {id: 'extreme-design', title: 'Design', imageUrl: ''}, {id: 'extreme-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]});
  const png = await renderPrintArtworkView(f.app.store, {product: p, slots: []}, {}, 'front');
  const metadata = await sharp(png).metadata(); assert.equal(metadata.width, 1200); assert.equal(metadata.height, 1200);
});

test('new derived restrictions defer owned partial legacy migration, preserving raw types and source until explicit repair', async t => {
  const f = await fixture(t);
  for (const [name, mutate] of [
    ['overflow', type => type.surfaces[0].widthMm = Number.MAX_VALUE],
    ['underflow', type => Object.assign(type.surfaces[0], {widthMm: Number.MIN_VALUE, heightMm: Number.MIN_VALUE, dpi: Number.MIN_VALUE})],
    ['override', type => type.sizes[0].surfaceOverrides = {front: {widthMm: Number.MAX_VALUE, heightMm: 200}}],
    ['printable-aspect', type => Object.assign(type.surfaces[0], {widthMm: 1e308, heightMm: 1, dpi: .1, safeInsetMm: .49})],
  ]) {
    const p = {...source(`partial-${name}`), status: 'draft'};
    await f.app.store.upsert('products', p); await migrateCatalog(f.app.store);
    const migrated = await f.app.store.get('products', p.id), original = await f.app.store.get('productTypes', migrated.catalog.typeId);
    const invalid = structuredClone(original); mutate(invalid);
    await f.app.store.upsert('productTypes', invalid); await f.app.store.upsert('products', p);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    for (let restart = 0; restart < 2; restart++) {
      await f.restart();
      assert.deepEqual(await f.app.store.get('products', p.id), p);
      assert.deepEqual(await f.app.store.get('productTypes', invalid.id), invalid);
      assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
    }
    const rejected = await f.post('productTypes', invalid); assert.equal(rejected.status, 400);
    const repaired = await f.post('productTypes', original); assert.equal(repaired.status, 200, (await repaired.clone().text()).slice(0, 200));
    await f.restart(); assert.ok((await f.app.store.get('products', p.id)).catalog);
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  }
});

test('backup ID collisions retain original catalog-only and approved mockup evidence and do not bless changed legacy recipes', async t => {
  const f = await fixture(t), {asset, bytes} = await image(f.app.store);
  const collision = source('collision', asset.url), collisionMockup = lifestyle(collision, asset.url);
  const existingMockup = {...collisionMockup, productId: 'prior-owner', recipe: {...collisionMockup.recipe, backgroundUrl: '/assets/prior'}};
  const backup = {id: 'catalog-v1', createdAt: '2020-01-01T00:00:00Z', products: [{id: collision.id, title: 'Prior catalog record', catalog: {version: 1}}], mockups: [existingMockup], productTypes: [], designs: [], remoteMaps: [], customizations: []};
  await f.app.store.upsert('catalogBackups', backup);
  await f.app.store.upsert('products', collision); await f.app.store.upsert('mockups', collisionMockup); await f.restart();
  const migrated = await f.app.store.get('products', collision.id);
  assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  assert.deepEqual((await deriveMockupApprovals(migrated, [collisionMockup], f.app.store)).mockupIds, []);
  const later = source('new-id', asset.url); later.mockupIds = [existingMockup.id];
  const collidingImage = {...lifestyle(later, asset.url), id: existingMockup.id};
  await f.app.store.upsert('products', later); await f.app.store.upsert('mockups', collidingImage); await f.restart();
  const extended = await f.app.store.get('catalogBackups', 'catalog-v1');
  assert.deepEqual(extended.products, [...backup.products, later]);
  assert.deepEqual(extended.mockups, backup.mockups);
  assert.deepEqual((await deriveMockupApprovals(await f.app.store.get('products', later.id), [collidingImage], f.app.store)).mockupIds, []);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(asset.id)).path), bytes);
  await f.restart(); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), extended);
});

test('historical authored catalog overflow and approved recipe/image bytes remain unchanged on restart', async t => {
  const f = await fixture(t), {asset, bytes} = await image(f.app.store), type = createProductType('tshirt', 'historical-resolution');
  const p = createCatalogProduct(type, {id: 'historical-design', title: 'Design', imageUrl: asset.url}, {id: 'historical-resolution-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]});
  p.catalog.typeSnapshot.surfaces[0].widthMm = Number.MAX_VALUE;
  const mockup = {id: 'historical-image', productId: p.id, status: 'approved', imageUrl: asset.url, templateRecipe: {product: structuredClone(p)}};
  p.mockupIds = [mockup.id];
  await f.app.store.upsert('products', p); await f.app.store.upsert('productTypes', p.catalog.typeSnapshot); await f.app.store.upsert('mockups', mockup);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', p.id), p);
  assert.deepEqual(await f.app.store.get('productTypes', p.catalog.typeId), p.catalog.typeSnapshot);
  assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(asset.id)).path), bytes);
  const rejected = await f.post('products', p); assert.equal(rejected.status, 400);
  assert.deepEqual(await f.app.store.get('products', p.id), p);
});

test('derived-resolution deferral cannot conceal old invalid raw dimensions, malformed quads or unverified backs during startup', async t => {
  for (const [kind, mutate, expected] of [
    ['tshirt', type => {type.surfaces[0].dpi = Number.MAX_VALUE; type.surfaces[0].widthMm = 0;}, /surface widthMm/],
    ['tshirt', type => {type.surfaces[0].widthMm = Number.MAX_VALUE; type.surfaces[0].quad = [{x: 0, y: 0}];}, /surface quad/],
    ['mousepad', type => {type.surfaces[0].widthMm = Number.MAX_VALUE; type.surfaces.push({...type.surfaces[0], id: 'back', views: ['back']});}, /unverified nonprintable back/],
  ]) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-resolution-mixed-'));
    t.after(async () => fs.rm(dataDir, {recursive: true, force: true}));
    const store = await createStorage({dataDir}), p = {...source('mixed-resolution'), kind, status: 'draft'};
    await store.upsert('products', p); await migrateCatalog(store);
    const migrated = await store.get('products', p.id), type = await store.get('productTypes', migrated.catalog.typeId);
    mutate(type); await store.upsert('productTypes', type); await store.upsert('products', p); await store.close();
    const script = `import assert from 'node:assert/strict'; import {startServer} from './server/index.mjs'; await assert.rejects(startServer({dataDir: ${JSON.stringify(dataDir)}}), new RegExp(${JSON.stringify(expected.source)}));`;
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {cwd: new URL('..', import.meta.url), stdio: 'pipe'});
    const reopened = await createStorage({dataDir});
    assert.deepEqual(await reopened.get('products', p.id), p); assert.deepEqual(await reopened.get('productTypes', type.id), type); await reopened.close();
  }
});

test('printable aspect after insets must remain finite before create or API persistence, including effective overrides', async t => {
  const f = await fixture(t), type = createProductType('tshirt', 'printable-aspect');
  Object.assign(type.surfaces[0], {widthMm: 1e308, heightMm: 1, dpi: .1, safeInsetMm: .49});
  const options = {id: 'aspect-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]};
  const design = {id: 'aspect-design', title: 'Design', imageUrl: ''};
  assert.throws(() => createCatalogProduct(type, design, options), /resolution|printable aspect/);
  let response = await f.post('productTypes', type); assert.equal(response.status, 400);
  assert.equal(await f.app.store.get('productTypes', type.id), null);
  type.surfaces[0].widthMm = 1e305;
  const p = createCatalogProduct(type, design, options);
  for (const layout of p.catalog.layouts) assert.ok(Object.values(layout.placement).every(Number.isFinite));
  response = await f.post('productTypes', type); assert.equal(response.status, 200);
  const savedType = await response.json();
  response = await f.post('products', p); assert.equal(response.status, 200, (await response.clone().text()).slice(0, 200));
  const png = await renderPrintArtworkView(f.app.store, {product: p, slots: []}, {}, 'front');
  const metadata = await sharp(png).metadata(); assert.equal(metadata.width, 1200); assert.equal(metadata.height, 1);
  const invalidOverride = structuredClone(savedType);
  invalidOverride.sizes[0].surfaceOverrides = {front: {widthMm: 1e308, heightMm: 1}};
  response = await f.post('productTypes', invalidOverride); assert.equal(response.status, 400);
  assert.deepEqual(await f.app.store.get('productTypes', savedType.id), savedType);
});
