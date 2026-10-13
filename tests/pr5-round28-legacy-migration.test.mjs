import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createProductType, migrateCatalog, validateProductType} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round28-legacy-'));
  let app = await startServer({dataDir}), running = true;
  t.after(async () => {if (running) await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); running = false; app = await startServer({dataDir}); running = true;}, async post(collection, value) {
    return fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
  }};
}
function legacy(id, sizes = ['One size']) {
  return {id, title: `Legacy ${id}`, kind: 'mug', color: '#ffffff', price: 19, sizes, artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, exportWidth: 1800, exportHeight: 2400, status: 'draft', createdAt: '2026-01-01T00:00:00Z', mockupIds: []};
}
async function history(f, product) {
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'saved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  product.artworkUrl = asset.url; product.mockupIds = [`proof-${product.id}`];
  const mockup = {id: product.mockupIds[0], productId: product.id, status: 'approved', imageUrl: asset.url, templateRecipe: {version: 2, product: structuredClone(product)}};
  await f.app.store.upsert('mockups', mockup);
  return {asset, bytes, mockup};
}

test('API-created colliding unrelated Ready/Draft type IDs defer legacy conversion instead of adopting foreign snapshot; explicit collision removal resumes', async t => {
  for (const status of ['ready', 'draft']) {
    const f = await fixture(t), source = legacy(`collision-${status}`), foreign = createProductType('tshirt', `legacy-${source.id}`);
    foreign.status = status;
    if (status === 'draft') foreign.legacyProductId = 'another-product';
    assert.equal((await f.post('productTypes', foreign)).status, 200);
    const savedType = await f.app.store.get('productTypes', foreign.id);
    const h = await history(f, source);
    const response = await f.post('products', source); assert.equal(response.status, 200); const saved = await response.json();
    await f.restart();
    assert.deepEqual(await f.app.store.get('products', saved.id), saved);
    assert.deepEqual(await f.app.store.get('productTypes', foreign.id), savedType);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(row => row.id === saved.id), saved);
    assert.deepEqual(backup.productTypes.find(row => row.id === foreign.id), savedType);
    await f.restart(); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
    assert.deepEqual(await f.app.store.get('mockups', h.mockup.id), h.mockup);
    assert.deepEqual(await fs.readFile((await f.app.store.assetById(h.asset.id)).path), h.bytes);
    // A merchant repair frees this ID; migration can now synthesize the correct kind without touching evidence.
    await f.app.store.delete('productTypes', foreign.id); await f.restart();
    const migrated = await f.app.store.get('products', saved.id);
    assert.equal(migrated.kind, 'mug'); assert.equal(migrated.catalog.typeSnapshot.kind, 'mug');
    assert.equal(migrated.catalog.typeSnapshot.legacyProductId, saved.id);
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  }
});

test('historical nonstring size labels from records API defer startup safely and preserve raw record, backup, approval and PNG until explicit repair', async t => {
  const f = await fixture(t);
  for (const [id, sizes] of [['number', [42]], ['object', [{name: 'S'}]], ['null', [null]], ['mixed', ['S', 42]]]) {
    const source = legacy(id, sizes), h = await history(f, source);
    const response = await f.post('products', source); assert.equal(response.status, 200); const saved = await response.json();
    await f.restart(); assert.deepEqual(await f.app.store.get('products', saved.id), saved);
    assert.equal(await f.app.store.get('productTypes', `legacy-${saved.id}`), null);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(row => row.id === saved.id), saved);
    await f.restart(); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
    assert.deepEqual(await f.app.store.get('mockups', h.mockup.id), h.mockup);
    assert.deepEqual(await fs.readFile((await f.app.store.assetById(h.asset.id)).path), h.bytes);
    const repaired = await f.post('products', {...saved, sizes: ['Repaired size']}); assert.equal(repaired.status, 200);
    await f.restart(); const migrated = await f.app.store.get('products', saved.id);
    assert.equal(migrated.catalog.typeSnapshot.sizes[0].name, 'Repaired size');
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  }
});

test('matching owned partial migration type is reused; current authored nonstring type labels still reject', async t => {
  const f = await fixture(t), source = legacy('owned'), type = createProductType('mug', 'legacy-owned');
  type.legacyProductId = source.id;
  assert.equal((await f.post('productTypes', type)).status, 200);
  assert.equal((await f.post('products', source)).status, 200);
  await f.restart(); const migrated = await f.app.store.get('products', source.id);
  assert.equal(migrated.catalog.typeId, type.id); assert.deepEqual(migrated.catalog.typeSnapshot.colors, type.colors);
  const invalid = structuredClone(type); invalid.sizes[0].name = 42;
  assert.throws(() => validateProductType(invalid));
  assert.equal((await f.post('productTypes', invalid)).status, 400);
});

test('deferred malformed source labels do not conceal old fatal geometry or owned unverified back provenance', async t => {
  const f = await fixture(t), source = legacy('bad-geometry', [42]); source.exportWidth = -1;
  await f.app.store.upsert('products', source);
  await assert.rejects(migrateCatalog(f.app.store), /surface widthMm/i);
  assert.deepEqual(await f.app.store.get('products', source.id), source);
  await f.app.store.delete('products', source.id);
  const owned = legacy('bad-owned', [42]), type = createProductType('mug', 'legacy-bad-owned');
  type.legacyProductId = owned.id; type.surfaces[0].widthMm = 0;
  await f.app.store.upsert('productTypes', type); await f.app.store.upsert('products', owned);
  await assert.rejects(migrateCatalog(f.app.store), /surface widthMm/i);
  assert.deepEqual(await f.app.store.get('products', owned.id), owned);
  assert.deepEqual(await f.app.store.get('productTypes', type.id), type);
  await f.app.store.delete('products', owned.id);
  const backSource = {...legacy('unverified-back', [42]), kind: 'mousepad'};
  const backType = createProductType('mousepad', 'legacy-unverified-back'); backType.legacyProductId = backSource.id;
  backType.surfaces.push({...backType.surfaces[0], id: 'back', views: ['back']});
  await f.app.store.upsert('productTypes', backType); await f.app.store.upsert('products', backSource);
  await assert.rejects(migrateCatalog(f.app.store), /unverified nonprintable back/i);
  assert.deepEqual(await f.app.store.get('products', backSource.id), backSource);
  assert.deepEqual(await f.app.store.get('productTypes', backType.id), backType);
  await assert.rejects(f.restart(), /unverified nonprintable back/i);
});
