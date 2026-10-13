import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {createProductType, createCatalogProduct, migrateCatalog, validateCatalogProduct} from '../shared/catalog.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round25-calendar-'));
  let app = await startServer({dataDir});
  t.after(async () => {if (app) await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, dataDir, async restart() {
    await app.close(); app = null;
    app = await startServer({dataDir});
  }, async post(record) {
    return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});
  }};
}
function source(id) {
  return {id, title: 'Saved calendar', kind: 'calendar', color: '#ffffff', price: 29, artworkUrl: '', sizes: ['A5'], placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, exportWidth: 600, exportHeight: 900, createdAt: '2025-01-01T00:00:00Z', status: 'draft', mockupIds: []};
}
function assertPages(product) {
  const surfaces = product.catalog.typeSnapshot.surfaces;
  assert.equal(surfaces.length, 13);
  assert.equal(surfaces.filter(surface => surface.pageRole === 'cover').length, 1);
  assert.deepEqual(surfaces.filter(surface => surface.pageRole === 'month').map(surface => surface.month).sort((a, b) => a - b), Array.from({length: 12}, (_, i) => i + 1));
  assert.deepEqual(product.catalog.layouts.map(layout => layout.surfaceId), surfaces.map(surface => surface.id));
  assert.equal(product.catalog.selectedSurfaceId, surfaces[0].id);
  assert.doesNotThrow(() => validateCatalogProduct(product));
}

test('actual API catalog-less calendar survives SQLite startup and idempotent restart with thirteen semantic pages', async t => {
  const f = await fixture(t), input = source('plain-calendar');
  const response = await f.post(input);
  assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  await f.restart();
  const migrated = await f.app.store.get('products', input.id);
  assertPages(migrated);
  for (const [key, value] of Object.entries(saved)) assert.deepEqual(migrated[key], value, `saved ${key} is unchanged`);
  assert.equal(migrated.catalog.typeSnapshot.calendarYear, new Date().getUTCFullYear() + 1);
  assert.deepEqual((await f.app.store.get('catalogBackups', 'catalog-v1')).products.find(row => row.id === input.id), saved);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', input.id), migrated);
});

test('migration honors saved calendar year and retains raw user layers, history, immutable backup and actual PNG asset bytes', async t => {
  const f = await fixture(t);
  const bytes = await sharp({create: {width: 12, height: 14, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'calendar-photo.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const userLayer = {id: 'personal-layer', type: 'image', src: asset.url, x: .2, y: .2, width: .3, height: .3, rotation: 17};
  // These extra legacy fields have no catalog schema. Migration retains them verbatim rather than inventing provenance.
  const input = {...source('historic-calendar'), calendarYear: 2032, artworkUrl: asset.url, layers: [userLayer], layouts: [{surfaceId: 'custom-saved-page', layers: [userLayer]}], mockupIds: ['historic-calendar-proof']};
  const response = await f.post(input); assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  const historic = {id: input.mockupIds[0], productId: input.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: structuredClone(saved)}};
  await f.app.store.upsert('mockups', historic);
  await f.restart();
  const product = await f.app.store.get('products', input.id); assertPages(product);
  assert.equal(product.catalog.typeSnapshot.calendarYear, 2032);
  for (const [key, value] of Object.entries(saved)) assert.deepEqual(product[key], value);
  const february = product.catalog.layouts.find(layout => layout.surfaceId === 'month-02');
  assert.equal(february.layers.filter(layer => /^calendar-date-\d+$/.test(layer.id)).length, 29);
  assert.equal(february.layers.find(layer => layer.id === 'calendar-month-title').text, 'THÁNG 2 · 2032');
  assert.equal(february.layers.find(layer => layer.id === 'calendar-photo').src, asset.url);
  const png = await renderPrintArtworkView(f.app.store, {product, slots: []}, {}, 'front', february.surfaceId);
  const metadata = await sharp(png).metadata(); assert.equal(metadata.width, 600); assert.equal(metadata.height, 900);
  const pixels = await sharp(png).ensureAlpha().raw().toBuffer();
  assert.ok(pixels.some((value, i) => i % 4 === 3 && value > 0), 'actual calendar text/photo reaches print PNG');
  assert.deepEqual(await f.app.store.get('mockups', historic.id), historic);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(asset.id)).path), bytes);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
  assert.deepEqual(backup.products.find(row => row.id === input.id), saved);
  assert.deepEqual(backup.mockups.find(row => row.id === historic.id), historic);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', input.id), product);
  assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
});

for (const fault of ['physical', 'semantic']) test(`owned partial legacy calendar with invalid old ${fault} contract remains fatal and unchanged`, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round25-calendar-fatal-'));
  const store = await createStorage({dataDir});
  t.after(async () => {await store.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const product = source('partial-calendar');
  const type = {...createProductType('calendar', `legacy-${product.id}`), legacyProductId: product.id};
  if (fault === 'physical') type.surfaces[0].widthMm = 0;
  else type.surfaces = type.surfaces.slice(0, 12);
  await store.upsert('products', product); await store.upsert('productTypes', type);
  await assert.rejects(migrateCatalog(store), fault === 'physical' ? /surface widthMm/ : /Calendar requires one cover and twelve unique months/);
  assert.deepEqual(await store.get('products', product.id), product);
  assert.deepEqual(await store.get('productTypes', type.id), type);
  assert.deepEqual((await store.get('catalogBackups', 'catalog-v1')).products.find(row => row.id === product.id), product);
});


test('existing authored calendar catalog keeps selected page, year and user layers with identical production pixels across migration restart', async t => {
  const f = await fixture(t), type = createProductType('calendar', 'authored-calendar-type');
  type.calendarYear = 2040;
  const product = createCatalogProduct(type, {id: 'authored-design', title: 'Authored calendar', imageUrl: ''}, {id: 'authored-calendar'});
  product.catalog.selectedSurfaceId = 'month-03';
  const user = {id: 'merchant-message', type: 'text', name: 'Personal message', visible: true, locked: false, x: .1, y: .1, width: .8, height: .1, rotation: 0, text: 'Keep this message', font: 'Be Vietnam Pro', weight: 600, sizePt: 18, color: '#ff0000', align: 'center', tracking: 0};
  product.catalog.layouts.find(layout => layout.surfaceId === 'month-03').layers.push(user);
  await f.app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const response = await f.post(product); assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  const before = await renderPrintArtworkView(f.app.store, {product: saved, slots: []}, {}, 'front', 'month-03');
  const legacyResponse = await f.post(source('adjacent-legacy-calendar')); assert.equal(legacyResponse.status, 200);
  await f.restart();
  const reopened = await f.app.store.get('products', saved.id);
  assert.deepEqual(reopened, saved);
  assert.deepEqual(reopened.catalog.layouts.find(layout => layout.surfaceId === 'month-03').layers.at(-1), user);
  assert.deepEqual(await renderPrintArtworkView(f.app.store, {product: reopened, slots: []}, {}, 'front', 'month-03'), before);
  assertPages(await f.app.store.get('products', 'adjacent-legacy-calendar'));
});
