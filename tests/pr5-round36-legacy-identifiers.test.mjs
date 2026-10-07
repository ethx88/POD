import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {createProductType, validateCatalogProduct} from '../shared/catalog.mjs';

const createdAt = '2026-10-08T00:00:00.000Z';
function legacy(id, fields = {}) {
  return {id, title: `Legacy ${id}`, kind: 'tshirt', color: '#ffffff', price: 29, sizes: ['S'],
    artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0},
    exportWidth: 1800, exportHeight: 2400, status: 'draft', createdAt, mockupIds: ['history'], ...fields};
}
async function fixture(t, source, partial) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round36-identifiers-'));
  const store = await createStorage({dataDir});
  let app;
  t.after(async () => {if (app) await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff3355'}}).png().toBuffer();
  const asset = await store.saveAsset({name: 'immutable.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  source = JSON.parse(JSON.stringify({...source, artworkUrl: asset.url}));
  const foreign = {id: 'merchant-design', title: 'Foreign design', imageUrl: asset.url, tags: ['original'],
    createdAt, source: 'merchant', version: 7};
  const history = {id: 'history', title: 'History', productId: source.id, imageUrl: asset.url, createdAt,
    status: 'approved', templateRecipe: {version: 2, product: structuredClone(source)}};
  await store.upsert('products', source);
  await store.upsert('designs', foreign);
  await store.upsert('mockups', history);
  if (partial) await store.upsert('productTypes', partial);
  await store.close();
  return {dataDir, source, foreign, history, asset, bytes, get app() {return app;},
    async start() {app = await startServer({dataDir});},
    async restart() {await app.close(); app = undefined; await this.start();},
    async post(record) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {
      method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record),
    });}};
}
async function immutable(f, backup) {
  assert.deepEqual(await f.app.store.get('mockups', 'history'), f.history);
  assert.deepEqual(await f.app.store.get('designs', f.foreign.id), f.foreign);
  assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
  if (backup) assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
}

test('actual SQLite startup defers malformed explicit legacy design IDs and API repair resumes migration', async t => {
  const invalidIds = [{id: 'object'}, ['array'], true, 12, 'bad id', '/path', '-prefix', 'x'.repeat(129)];
  for (const [index, designId] of invalidIds.entries()) {
    const f = await fixture(t, legacy(`bad-design-${index}`, {designId, revision: 3}));
    await f.start();
    assert.deepEqual(await f.app.store.get('products', f.source.id), f.source);
    assert.equal(await f.app.store.get('productTypes', `legacy-${f.source.id}`), null);
    assert.deepEqual(await f.app.store.list('designs'), [f.foreign]);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(row => row.id === f.source.id), f.source);
    await f.restart();
    assert.deepEqual(await f.app.store.get('products', f.source.id), f.source);
    await immutable(f, backup);
    const response = await f.post({...f.source, designId: f.foreign.id});
    assert.equal(response.status, 200, await response.clone().text());
    await f.restart();
    const saved = await f.app.store.get('products', f.source.id);
    validateCatalogProduct(saved);
    assert.equal(saved.designId, f.foreign.id);
    assert.equal(saved.revision, 3);
    assert.equal(saved.catalog.designVersion, f.foreign.version);
    await immutable(f, backup);
  }
});

test('invalid truthy legacy revisions remain raw and explicit API repair creates an editable catalog product after restart', async t => {
  const revisions = ['1', {}, [], true, -1, 1.5, Number.MAX_SAFE_INTEGER + 1];
  for (const [index, revision] of revisions.entries()) {
    const f = await fixture(t, legacy(`bad-revision-${index}`, {revision, designId: 'missing-design'}));
    await f.start();
    assert.deepEqual(await f.app.store.get('products', f.source.id), f.source);
    assert.equal(await f.app.store.get('productTypes', `legacy-${f.source.id}`), null);
    assert.deepEqual(await f.app.store.list('designs'), [f.foreign]);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(row => row.id === f.source.id), f.source);
    await f.restart();
    assert.deepEqual(await f.app.store.get('products', f.source.id), f.source);
    await immutable(f, backup);
    const response = await f.post({...f.source, revision: 4});
    assert.equal(response.status, 200, await response.clone().text());
    await f.restart();
    const saved = await f.app.store.get('products', f.source.id);
    validateCatalogProduct(saved);
    assert.equal(saved.revision, 4);
    assert.equal(saved.designId, 'missing-design');
    assert.equal((await f.app.store.get('designs', saved.designId)).legacyProductId, f.source.id);
    const edit = await f.post({...saved, title: 'Explicit edited title'});
    assert.equal(edit.status, 200, await edit.clone().text());
    assert.equal((await edit.json()).revision, 5);
    await f.restart();
    assert.equal((await f.app.store.get('products', f.source.id)).revision, 5);
    await immutable(f, backup);
  }
});

test('valid explicit IDs and safe revisions preserve intent while historical falsy values retain defaults', async t => {
  const fields = [{designId: 'A._:-9', revision: Number.MAX_SAFE_INTEGER},
    {designId: 'x'.repeat(128), revision: 1}, {designId: 'merchant-design', revision: 8},
    ...[undefined, null, false, 0, ''].map(value => ({designId: value, revision: value}))];
  for (const [index, values] of fields.entries()) {
    const f = await fixture(t, legacy(`valid-${index}`, values));
    await f.start();
    const saved = await f.app.store.get('products', f.source.id);
    validateCatalogProduct(saved);
    assert.equal(saved.revision, values.revision || 1);
    if (values.designId) assert.equal(saved.designId, values.designId);
    else {
      assert.match(saved.catalog.layouts[0].designId, /^legacy-design-/);
      if (Object.hasOwn(f.source, 'designId')) assert.equal(saved.designId, values.designId);
      else assert.equal(saved.designId, saved.catalog.layouts[0].designId);
    }
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(row => row.id === f.source.id), f.source);
    await f.restart();
    assert.deepEqual(await f.app.store.get('products', f.source.id), saved);
    await immutable(f, backup);
  }
});

test('owned partial types and foreign type collisions remain preserved during identifier deferral', async t => {
  for (const owned of [true, false]) {
    const source = legacy(`partial-${owned}`, {designId: {bad: true}, revision: '1'});
    const type = createProductType('tshirt', `legacy-${source.id}`);
    if (owned) type.legacyProductId = source.id;
    const f = await fixture(t, source, type);
    await f.start();
    assert.deepEqual(await f.app.store.get('productTypes', type.id), type);
    assert.deepEqual(await f.app.store.get('products', source.id), f.source);
    assert.deepEqual(await f.app.store.list('designs'), [f.foreign]);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    const response = await f.post({...f.source, designId: f.foreign.id, revision: 2});
    assert.equal(response.status, 200, await response.clone().text());
    await f.restart();
    assert.equal(Boolean((await f.app.store.get('products', source.id)).catalog), owned);
    assert.deepEqual(await f.app.store.get('productTypes', type.id), type);
    await immutable(f, backup);
  }
});

test('identifier deferral never hides older fatal geometry, owned quad faults or unproven back provenance', async t => {
  for (const fault of ['geometry', 'quad', 'back']) {
    const source = legacy(`fatal-${fault}`, {designId: {invalid: true}, revision: 'bad'});
    if (fault === 'geometry') source.exportWidth = -1;
    if (fault === 'back') source.kind = 'mousepad';
    const type = fault === 'geometry' ? undefined : createProductType(source.kind, `legacy-${source.id}`);
    if (type) {
      type.legacyProductId = source.id;
      if (fault === 'quad') type.surfaces[0].quad = [{x: 0, y: 0}];
      if (fault === 'back') type.surfaces.push({...type.surfaces[0], id: 'back', views: ['back']});
    }
    const f = await fixture(t, source, type);
    await assert.rejects(f.start(), fault === 'geometry' ? /surface widthMm/ : fault === 'quad' ? /quad/i : /unverified nonprintable back/);
    const store = await createStorage({dataDir: f.dataDir});
    try {
      assert.deepEqual(await store.get('products', source.id), f.source);
      if (type) assert.deepEqual(await store.get('productTypes', type.id), type);
      assert.deepEqual(await store.list('designs'), [f.foreign]);
      assert.deepEqual(await store.get('mockups', 'history'), f.history);
      assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
    } finally {await store.close();}
  }
});

test('proven synthetic back repair persists during identifier deferral while raw backup and approved history remain immutable', async t => {
  const source = legacy('proven-identifier-back', {kind: 'mousepad', designId: ['invalid'], revision: '1'});
  const type = createProductType('mousepad', `legacy-${source.id}`);
  type.legacyProductId = source.id;
  const front = {id: 'front', name: 'Mặt trước legacy', kind: 'flat', widthMm: source.exportWidth * 25.4 / 300,
    heightMm: source.exportHeight * 25.4 / 300, dpi: 300, safeInsetMm: 0, handleGapMm: 0, views: ['front']};
  type.surfaces = [front, {...front, id: 'back', name: 'Mặt sau legacy', views: ['back']}];
  const f = await fixture(t, source, type);
  await f.start();
  const repairedType = {...type, surfaces: [front]};
  assert.deepEqual(await f.app.store.get('productTypes', type.id), repairedType);
  assert.deepEqual(await f.app.store.get('products', source.id), f.source);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
  const repairBackups = (await f.app.store.list('catalogBackups')).filter(row => row.sourceBackupId === 'catalog-v1');
  assert.equal(repairBackups.length, 1);
  assert.deepEqual(repairBackups[0].product, f.source);
  assert.deepEqual(repairBackups[0].productType, type);
  await f.restart();
  assert.deepEqual(await f.app.store.get('productTypes', type.id), repairedType);
  const response = await f.post({...f.source, designId: f.foreign.id, revision: 2});
  assert.equal(response.status, 200, await response.clone().text());
  await f.restart();
  const saved = await f.app.store.get('products', source.id);
  validateCatalogProduct(saved);
  assert.deepEqual(saved.catalog.typeSnapshot.surfaces, [front]);
  assert.deepEqual(await f.app.store.get('catalogBackups', repairBackups[0].id), repairBackups[0]);
  await immutable(f, backup);
});

test('owned Ready-to-Draft repair remains active during deferral and fatal source geometry prevents type writes', async t => {
  for (const fatal of [false, true]) {
    const source = legacy(`owned-ready-identifiers-${fatal}`, {designId: {bad: true}, revision: []});
    const type = createProductType('tshirt', `legacy-${source.id}`);
    type.legacyProductId = source.id;
    type.sizes[0].price = 0;
    if (fatal) source.exportWidth = -1;
    const f = await fixture(t, source, type);
    if (fatal) {
      await assert.rejects(f.start(), /surface widthMm/);
      const store = await createStorage({dataDir: f.dataDir});
      try {
        assert.deepEqual(await store.get('productTypes', type.id), type);
        assert.deepEqual(await store.get('products', source.id), f.source);
      } finally {await store.close();}
    } else {
      await f.start();
      assert.deepEqual(await f.app.store.get('productTypes', type.id), {...type, status: 'draft'});
      assert.deepEqual(await f.app.store.get('products', source.id), f.source);
      const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
      await f.restart();
      assert.deepEqual(await f.app.store.get('productTypes', type.id), {...type, status: 'draft'});
      await immutable(f, backup);
    }
  }
});
