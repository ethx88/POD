import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {execFileSync} from 'node:child_process';
import {createProductType, createCatalogProduct, validateProductType, validateCatalogProduct, migrateCatalog, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {resolveSurfaceZone} from '../shared/print-layout.mjs';
import {isCurrentApprovedMockup} from '../shared/mockup-readiness.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
const zone = [.3, .3, .7, .7];
const quad = [{x: .1, y: .1}, {x: .9, y: .1}, {x: .9, y: .9}, {x: .1, y: .9}];
const design = {id: 'design', title: 'Design', imageUrl: ''};
function catalog(count = 1, id = 'product') {
  const type = createProductType('tshirt', `type-${id}`);
  type.colors = [type.colors[0]];
  type.sizes = Array.from({length: count}, (_, i) => ({id: `size-${i}`, name: `Size ${i}`, price: 29, cost: null}));
  type.combinations = type.sizes.map(size => ({colorId: type.colors[0].id, sizeId: size.id, enabled: true}));
  return createCatalogProduct(type, design, {id});
}
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round23-catalog-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(collection, record) {
    return fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});
  }};
}

test('API rejects an ambiguous quad and zone without changing its saved type, while either projection alone remains valid', async t => {
  const f = await fixture(t), type = createProductType('tshirt', 'projection-type');
  for (const projection of [{quad}, {zone}]) {
    Object.assign(type.surfaces[0], projection);
    assert.doesNotThrow(() => validateProductType(type));
    const response = await f.post('productTypes', type); assert.equal(response.status, 200);
    delete type.surfaces[0].quad; delete type.surfaces[0].zone;
  }
  const saved = await f.app.store.get('productTypes', type.id);
  const invalid = structuredClone(saved); Object.assign(invalid.surfaces[0], {quad, zone});
  assert.deepEqual(resolveSurfaceZone(invalid.surfaces[0], type.kind, 'front'), [Math.min(...quad.map(point => point.x)), Math.min(...quad.map(point => point.y)), Math.max(...quad.map(point => point.x)), Math.max(...quad.map(point => point.y))]);
  assert.notDeepEqual(quad, [{x: zone[0], y: zone[1]}, {x: zone[2], y: zone[1]}, {x: zone[2], y: zone[3]}, {x: zone[0], y: zone[3]}]);
  for (const status of ['draft', 'ready', 'archived']) {
    invalid.status = status;
    const response = await f.post('productTypes', invalid);
    assert.equal(response.status, 400);
    assert.deepEqual(await f.app.store.get('productTypes', type.id), saved);
  }
});

test('embedded catalog snapshots cannot persist an ambiguous projection in any product lifecycle', async t => {
  const f = await fixture(t), p = catalog();
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const response = await f.post('products', p); assert.equal(response.status, 200);
  const saved = await response.json();
  for (const status of ['draft', 'ready', 'synced']) {
    const invalid = structuredClone(saved); invalid.status = status;
    Object.assign(invalid.catalog.typeSnapshot.surfaces[0], {quad, zone});
    assert.throws(() => validateCatalogProduct(invalid), /quad.*zone|zone.*quad/i);
    const rejected = await f.post('products', invalid); assert.equal(rejected.status, 400);
    assert.deepEqual(await f.app.store.get('products', p.id), saved);
  }
});

test('ready and synced catalogs cap enabled variants at 2048; oversized drafts and disabled variants remain editable', () => {
  const p = catalog(2049);
  assert.doesNotThrow(() => validateCatalogProduct(p));
  const before = structuredClone(p);
  for (const status of ['ready', 'synced']) {
    p.status = status;
    assert.throws(() => validateCatalogProduct(p), /2048/);
    p.catalog.variants.at(-1).enabled = false;
    assert.doesNotThrow(() => validateCatalogProduct(p));
    p.catalog.variants.at(-1).enabled = true;
  }
  p.status = 'draft'; assert.deepEqual(p, before);
  const boundary = catalog(2048); boundary.status = 'ready'; assert.doesNotThrow(() => validateCatalogProduct(boundary));
  boundary.status = 'synced'; assert.doesNotThrow(() => validateCatalogProduct(boundary));
});

test('current approved native PNG proof cannot promote 2049 enabled variants, while disabling one permits actual API readiness', async t => {
  const f = await fixture(t), p = catalog(2049, 'large-api');
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const artwork = await sharp({create: {width: 40, height: 40, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const artworkAsset = await f.app.store.saveAsset({name: 'design.png', dataUrl: `data:image/png;base64,${artwork.toString('base64')}`});
  p.artworkUrl = artworkAsset.url; p.catalog.layouts[0].artworkUrl = artworkAsset.url;
  const png = await renderNativeSnapshotView(p, 'front', artwork);
  const image = await f.app.store.saveAsset({name: 'proof.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  p.mockupIds = ['native-proof'];
  const mockup = {id: 'native-proof', productId: p.id, status: 'approved', imageUrl: image.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(p)}};
  assert.equal(isCurrentApprovedMockup(mockup, p), true);
  await f.app.store.upsert('mockups', mockup);
  let response = await f.post('products', p); assert.equal(response.status, 200, (await response.clone().text()).slice(0, 200));
  const saved = await response.json();
  assert.deepEqual((await deriveMockupApprovals(saved, [mockup], f.app.store)).mockupIds, [mockup.id]);
  response = await f.post('products', {...saved, status: 'ready'});
  assert.equal(response.status, 400, (await response.clone().text()).slice(0, 200));
  assert.deepEqual(await f.app.store.get('products', p.id), saved);
  // An older release could persist this state. An unchanged Synced write must enforce the same cap.
  const storedSynced = {...saved, status: 'synced'};
  await f.app.store.upsert('products', storedSynced);
  response = await f.post('products', storedSynced);
  assert.equal(response.status, 400, (await response.clone().text()).slice(0, 200));
  assert.deepEqual(await f.app.store.get('products', p.id), storedSynced);
  await f.app.store.upsert('products', saved);
  const allowed = structuredClone(saved); allowed.status = 'ready'; allowed.catalog.variants.at(-1).enabled = false;
  response = await f.post('products', allowed); assert.equal(response.status, 200, (await response.clone().text()).slice(0, 200));
  const ready = await response.json(); assert.equal(ready.status, 'ready');
  const overflow = structuredClone(ready); overflow.catalog.variants.at(-1).enabled = true;
  response = await f.post('products', overflow); assert.equal(response.status, 400);
  assert.deepEqual(await f.app.store.get('products', p.id), ready);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', p.id), ready);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(image.id)).path), png);
  assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup);
});

test('historical oversized ready snapshots and ambiguous surfaces remain unchanged on SQLite restart', async t => {
  const f = await fixture(t), p = catalog(2049, 'historical');
  p.status = 'ready'; Object.assign(p.catalog.typeSnapshot.surfaces[0], {quad, zone});
  const bytes = await sharp({create: {width: 2, height: 2, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const image = await f.app.store.saveAsset({name: 'historical.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const mockup = {id: 'historical-image', productId: p.id, status: 'approved', imageUrl: image.url, templateRecipe: {product: structuredClone(p)}};
  p.mockupIds = [mockup.id];
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot); await f.app.store.upsert('products', p); await f.app.store.upsert('mockups', mockup);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', p.id), p);
  assert.deepEqual(await f.app.store.get('productTypes', p.catalog.typeId), p.catalog.typeSnapshot);
  assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(image.id)).path), bytes);
});

test('ambiguous partial legacy surfaces defer migration with raw records and approved image bytes preserved until explicit repair', async t => {
  const f = await fixture(t);
  const bytes = await sharp({create: {width: 2, height: 2, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const image = await f.app.store.saveAsset({name: 'legacy.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const source = {id: 'legacy-ambiguous', title: 'Legacy', kind: 'tshirt', color: '#ffffff', price: 29, artworkUrl: image.url, sizes: ['S'], placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, createdAt: '2026-01-01T00:00:00Z', status: 'draft', mockupIds: ['legacy-image']};
  const mockup = {id: 'legacy-image', productId: source.id, imageUrl: image.url, status: 'approved', templateRecipe: {product: structuredClone(source)}};
  await f.app.store.upsert('products', source); await f.app.store.upsert('mockups', mockup); await migrateCatalog(f.app.store);
  const migrated = await f.app.store.get('products', source.id), original = await f.app.store.get('productTypes', migrated.catalog.typeId);
  const ambiguous = structuredClone(original); Object.assign(ambiguous.surfaces[0], {quad, zone});
  await f.app.store.upsert('productTypes', ambiguous); await f.app.store.upsert('products', source);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
  for (let restart = 0; restart < 2; restart++) {
    await f.restart();
    assert.deepEqual(await f.app.store.get('products', source.id), source);
    assert.deepEqual(await f.app.store.get('productTypes', ambiguous.id), ambiguous);
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
    assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup);
    assert.deepEqual(await fs.readFile((await f.app.store.assetById(image.id)).path), bytes);
  }
  let response = await f.post('productTypes', ambiguous); assert.equal(response.status, 400);
  const repaired = structuredClone(ambiguous); delete repaired.surfaces[0].quad;
  response = await f.post('productTypes', repaired); assert.equal(response.status, 200, (await response.clone().text()).slice(0, 200));
  await f.restart();
  assert.ok((await f.app.store.get('products', source.id)).catalog);
  assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(image.id)).path), bytes);
});

test('ambiguity deferral cannot hide malformed quads, dimensions or unverified nonprintable back surfaces at startup', async t => {
  for (const [kind, mutate, expected] of [
    ['tshirt', type => type.surfaces[0].quad = [{x: 0, y: 0}], /surface quad/],
    ['tshirt', type => type.surfaces[0].widthMm = 0, /surface widthMm/],
    ['mousepad', type => type.surfaces.push({...type.surfaces[0], id: 'back', views: ['back'], widthMm: 333}), /unverified nonprintable back/],
  ]) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round23-mixed-'));
    t.after(async () => fs.rm(dataDir, {recursive: true, force: true}));
    const store = await createStorage({dataDir});
    const source = {id: 'mixed', title: 'Legacy', kind, color: '#ffffff', price: 29, artworkUrl: '', sizes: ['S'], placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, createdAt: '2026-01-01T00:00:00Z', status: 'draft'};
    await store.upsert('products', source); await migrateCatalog(store);
    const migrated = await store.get('products', source.id), type = await store.get('productTypes', migrated.catalog.typeId);
    Object.assign(type.surfaces[0], {quad, zone}); mutate(type);
    await store.upsert('productTypes', type); await store.upsert('products', source); await store.close();
    const script = `import assert from 'node:assert/strict'; import {startServer} from './server/index.mjs'; await assert.rejects(startServer({dataDir: ${JSON.stringify(dataDir)}}), new RegExp(${JSON.stringify(expected.source)}));`;
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {cwd: new URL('..', import.meta.url), stdio: 'pipe'});
    const reopened = await createStorage({dataDir});
    assert.deepEqual(await reopened.get('products', source.id), source); assert.deepEqual(await reopened.get('productTypes', type.id), type); await reopened.close();
  }
});
