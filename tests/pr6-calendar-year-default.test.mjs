import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {createCatalogProduct, createProductType, createSeedProductTypes, migrateCatalog, validateCatalogProduct} from '../shared/catalog.mjs';
import {createStorage} from '../server/storage.mjs';

const design = {id: 'calendar-year-design', title: 'Calendar', imageUrl: '/assets/calendar-photo'};
function monthLayout(product, month) {
  const surface = product.catalog.typeSnapshot.surfaces.find(surface => surface.month === month);
  return product.catalog.layouts.find(layout => layout.surfaceId === surface.id);
}

test('long-running creation switches upcoming UTC year at midnight and renders the new leap-year dates', t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2030-12-31T23:59:59.999Z')});
  const before = createProductType('calendar', 'before-utc-midnight');
  const beforeProduct = createCatalogProduct(before, design, {id: 'before-calendar'});
  assert.equal(before.calendarYear, 2031);
  assert.equal(before.createdAt, '2030-12-31T23:59:59.999Z');
  assert.ok(monthLayout(beforeProduct, 2).layers.some(layer => layer.text === 'THÁNG 2 · 2031'));
  assert.equal(monthLayout(beforeProduct, 2).layers.filter(layer => layer.id.startsWith('calendar-date-')).length, 28);

  t.mock.timers.setTime(Date.parse('2031-01-01T00:00:00.000Z'));
  const after = createProductType('calendar', 'after-utc-midnight');
  const afterProduct = createCatalogProduct(after, design, {id: 'after-calendar'});
  assert.equal(after.calendarYear, 2032);
  assert.ok(monthLayout(afterProduct, 2).layers.some(layer => layer.text === 'THÁNG 2 · 2032'));
  assert.equal(monthLayout(afterProduct, 2).layers.filter(layer => layer.id.startsWith('calendar-date-')).length, 29);
  assert.equal(createSeedProductTypes().find(type => type.kind === 'calendar').calendarYear, after.calendarYear);
  assert.equal(beforeProduct.catalog.typeSnapshot.calendarYear, 2031, 'existing product keeps its original printed year after rollover');
  assert.equal(validateCatalogProduct(afterProduct), afterProduct);
});

test('October 2026 retains the prior upcoming-year default and an explicit year controls printed dates', t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2026-10-07T12:00:00.000Z')});
  const type = createProductType('calendar', 'explicit-year-calendar');
  assert.equal(type.calendarYear, 2027);
  type.calendarYear = 2040;
  const product = createCatalogProduct(type, design, {id: 'explicit-calendar'});
  assert.equal(product.catalog.typeSnapshot.calendarYear, 2040);
  assert.ok(monthLayout(product, 2).layers.some(layer => layer.text === 'THÁNG 2 · 2040'));
  assert.equal(monthLayout(product, 2).layers.filter(layer => layer.id.startsWith('calendar-date-')).length, 29);
  assert.equal(validateCatalogProduct(product), product);
});

test('migration and SQLite reopen retain saved seed year, product layers, recipes and approved images', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-calendar-year-'));
  let storage = await createStorage({dataDir});
  t.after(async () => {await storage.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const type = createProductType('calendar', 'generic-calendar');
  type.calendarYear = 2028;
  const product = createCatalogProduct(type, design, {id: 'saved-calendar'});
  const imageBytes = await sharp({create: {width: 4, height: 4, channels: 4, background: '#123456'}}).png().toBuffer();
  const image = await storage.saveAsset({name: 'approved-calendar.png', dataUrl: `data:image/png;base64,${imageBytes.toString('base64')}`});
  const mockup = {id: 'saved-approved-calendar', productId: product.id, status: 'approved', imageUrl: image.url,
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', surfaceId: product.catalog.selectedSurfaceId, product: structuredClone(product)}};
  await storage.upsert('productTypes', type);
  await storage.upsert('products', product);
  await storage.upsert('mockups', mockup);
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2070-01-01T00:00:00.000Z')});
  await migrateCatalog(storage);
  assert.equal(createSeedProductTypes().find(type => type.kind === 'calendar').calendarYear, 2071);
  assert.deepEqual(await storage.get('productTypes', type.id), type);
  assert.deepEqual(await storage.get('products', product.id), product);
  assert.deepEqual(await storage.get('mockups', mockup.id), mockup);
  assert.deepEqual(await fs.readFile(image.path), imageBytes);
  await storage.close();
  storage = await createStorage({dataDir});
  await migrateCatalog(storage);
  const reopened = await storage.get('products', product.id);
  assert.equal(reopened.catalog.typeSnapshot.calendarYear, 2028);
  assert.equal(monthLayout(reopened, 2).layers.filter(layer => layer.id.startsWith('calendar-date-')).length, 29);
  assert.deepEqual(await storage.get('productTypes', type.id), type);
  assert.deepEqual(reopened, product);
  assert.deepEqual(await storage.get('mockups', mockup.id), mockup);
  assert.deepEqual(await fs.readFile(image.path), imageBytes);
});
