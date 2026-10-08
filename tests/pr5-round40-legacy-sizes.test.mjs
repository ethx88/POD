import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {startServer} from '../server/index.mjs';
import {createProductType, validateCatalogProduct, validateProductType} from '../shared/catalog.mjs';
const at = '2026-10-08T00:00:00Z';
function legacy(id, sizes) {return {id, title: `Legacy ${id}`, kind: 'mug', color: '#ffffff', price: 19,
  ...(sizes === undefined ? {} : {sizes}), artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0},
  exportWidth: 1800, exportHeight: 2400, status: 'draft', createdAt: at, mockupIds: [`proof-${id}`]};}
async function fixture(t, source, type) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round40-sizes-')); let app;
  const store = await createStorage({dataDir});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff3355'}}).png().toBuffer();
  const asset = await store.saveAsset({name: 'history.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  source.artworkUrl = asset.url;
  const history = {id: source.mockupIds[0], title: 'Saved history', productId: source.id, imageUrl: asset.url, createdAt: at, status: 'approved', templateRecipe: {product: structuredClone(source)}};
  await store.upsert('products', source); await store.upsert('mockups', history); if (type) await store.upsert('productTypes', type); await store.close();
  t.after(async () => {if (app) await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {dataDir, source, type, history, asset, bytes, get app() {return app;},
    async start() {app = await startServer({dataDir});}, async restart() {await app.close(); app = undefined; await this.start();},
    async state() {const r = await fetch(`http://127.0.0.1:${app.port}/api/state`); assert.equal(r.status, 200); return r.json();},
    async post(value) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});},
    async historyUnchanged() {assert.deepEqual(await app.store.get('mockups', history.id), history); assert.deepEqual(await fs.readFile(asset.path), bytes);}};
}

test('blank array labels defer actual SQLite startup without altering source, backup or approved PNG and resume after explicit API repair', async t => {
  for (const [index, sizes] of [[''], ['  \t\n'], ['S', ''], [42], ['S', null]].entries()) {
    const f = await fixture(t, legacy(`blank-${index}`, sizes)); await f.start();
    assert.deepEqual((await f.state()).products.find(p => p.id === f.source.id), f.source);
    assert.equal(await f.app.store.get('productTypes', `legacy-${f.source.id}`), null);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); assert.deepEqual(backup.products.find(p => p.id === f.source.id), f.source);
    await f.restart(); assert.deepEqual(await f.app.store.get('products', f.source.id), f.source); await f.historyUnchanged();
    const r = await f.post({...f.source, sizes: ['Merchant repaired size']}); assert.equal(r.status, 200, await r.clone().text());
    await f.restart(); const migrated = await f.app.store.get('products', f.source.id); validateCatalogProduct(migrated);
    assert.equal(migrated.catalog.typeSnapshot.sizes[0].name, 'Merchant repaired size');
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup); await f.historyUnchanged();
  }
});

test('truthy nonarray legacy sizes remain raw instead of silently becoming Default, including an owned partial type', async t => {
  for (const [index, sizes] of ['XL', {name: 'XL'}, 42, true].entries()) {
    const source = legacy(`shape-${index}`, sizes), type = index === 1 ? createProductType('mug', `legacy-${source.id}`) : undefined;
    if (type) type.legacyProductId = source.id;
    const f = await fixture(t, source, type); await f.start(); await f.state();
    assert.deepEqual(await f.app.store.get('products', source.id), source);
    assert.deepEqual(await f.app.store.get('productTypes', `legacy-${source.id}`), type || null);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    await f.restart(); assert.deepEqual(await f.app.store.get('products', source.id), source); await f.historyUnchanged();
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
    if (!type) {
      const repaired = await f.post({...source, sizes: ['Explicit XL']}); assert.equal(repaired.status, 200);
      await f.restart(); const migrated = await f.app.store.get('products', source.id); validateCatalogProduct(migrated);
      assert.equal(migrated.catalog.typeSnapshot.sizes[0].name, 'Explicit XL');
      assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup); await f.historyUnchanged();
    }
  }
});

test('missing, empty and historical falsy sizes retain Default migration compatibility', async t => {
  for (const [index, sizes] of [undefined, null, false, 0, '', []].entries()) {
    const f = await fixture(t, legacy(`default-${index}`, sizes)); await f.start(); const p = await f.app.store.get('products', f.source.id);
    validateCatalogProduct(p); assert.equal(p.catalog.typeSnapshot.sizes[0].name, 'Default');
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); assert.deepEqual(backup.products.find(p => p.id === f.source.id), f.source);
    await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), p); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup); await f.historyUnchanged();
  }
});

test('new size deferral cannot conceal fatal source geometry, partial owned geometry/quad or unproven nonprintable back', async t => {
  for (const fault of ['source', 'source-metadata', 'width', 'quad', 'back']) {
    const source = legacy(`fatal-${fault}`, fault === 'back' ? [''] : 'XL');
    if (fault === 'source' || fault === 'source-metadata') source.exportWidth = -1;
    if (fault === 'back') source.kind = 'mousepad';
    const type = fault === 'source' ? undefined : createProductType(source.kind, `legacy-${source.id}`);
    if (type) {type.legacyProductId = source.id; if (fault === 'source-metadata') type.description = {}; if (fault === 'width') type.surfaces[0].widthMm = 0;
      if (fault === 'quad') type.surfaces[0].quad = [{x: 0, y: 0}];
      if (fault === 'back') type.surfaces.push({...type.surfaces[0], id: 'back', views: ['back']});}
    const f = await fixture(t, source, type);
    await assert.rejects(f.start(), fault === 'quad' ? /quad/i : fault === 'back' ? /unverified nonprintable back/i : /surface widthMm/i);
    const store = await createStorage({dataDir: f.dataDir});
    try {assert.deepEqual(await store.get('products', source.id), source); if (type) assert.deepEqual(await store.get('productTypes', type.id), type);
      assert.deepEqual(await store.get('mockups', f.history.id), f.history); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
    } finally {await store.close();}
  }
});

test('current authored size labels remain strict without any migration compatibility bypass', () => {
  for (const name of ['', '  \t', 42, null]) {const type = createProductType('mug', 'authored'); type.sizes[0].name = name; assert.throws(() => validateProductType(type), /size name/);}
});
