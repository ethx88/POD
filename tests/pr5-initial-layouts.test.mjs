import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {startServer} from '../server/index.mjs';
import {createProductType, createCatalogProduct, createSeedProductTypes, productHasInk, migrateCatalog, validateCatalogProduct, validateProductType} from '../shared/catalog.mjs';
import {getPrintableRect, resolvePrintSurface} from '../shared/print-layout.mjs';

const design = {id: 'initial-design', title: 'Selected design', imageUrl: '/assets/selected-design'};
function create(type, options = {}) {
  return createCatalogProduct(type, design, {id: 'initial-product', colorIds: [type.colors[0].id], ...options});
}
function assertFitsEveryVariant(product) {
  for (const variant of product.catalog.variants) {
    const catalog = {...product.catalog, selectedSizeId: variant.sizeId};
    for (const layout of catalog.layouts) {
      const base = catalog.typeSnapshot.surfaces.find(surface => surface.id === layout.surfaceId);
      const surface = resolvePrintSurface(catalog, base.views[0]);
      const rect = getPrintableRect(surface);
      assert.ok(layout.placement.x >= rect.x - 1e-9);
      assert.ok(layout.placement.y >= rect.y - 1e-9);
      assert.ok(layout.placement.x + layout.placement.width <= rect.x + rect.width + 1e-9);
      assert.ok(layout.placement.y + layout.placement.height <= rect.y + rect.height + 1e-9);
    }
  }
  assert.equal(validateCatalogProduct(product), product);
}

test('ready narrow type creates a valid product with its design inside the physical safe area', () => {
  const type = createProductType('tshirt', 'narrow-type');
  type.surfaces = [{...type.surfaces[0], widthMm: 100, heightMm: 100, safeInsetMm: 40}];
  assert.equal(validateProductType(type), type);
  const original = structuredClone(type);
  const product = create(type);
  assertFitsEveryVariant(product);
  assert.equal(product.catalog.layouts[0].artworkUrl, design.imageUrl);
  assert.ok(product.catalog.layouts[0].placement.width < .6);
  assert.ok(product.catalog.layouts[0].placement.height < .6);
  assert.deepEqual(type, original);
});

test('initial placement fits the intersection of opposite selected-size safe areas regardless of size order', () => {
  for (const reverse of [false, true]) {
    const type = createProductType('tshirt', `overrides-${reverse}`);
    type.surfaces = [{...type.surfaces[0], widthMm: 1000, heightMm: 1000, safeInsetMm: 40}];
    const [wide, tall] = type.sizes;
    wide.surfaceOverrides = {front: {widthMm: 1000, heightMm: 100}};
    tall.surfaceOverrides = {front: {widthMm: 100, heightMm: 1000}};
    if (reverse) type.sizes.reverse();
    assert.equal(validateProductType(type), type);
    const product = create(type, {sizeIds: [wide.id, tall.id]});
    assertFitsEveryVariant(product);
    assert.equal(product.catalog.variants.length, 2);
    assert.ok(product.catalog.layouts[0].placement.width <= .2 + 1e-9);
    assert.ok(product.catalog.layouts[0].placement.height <= .2 + 1e-9);
  }
});

test('unselected restrictive size does not shrink the selected product artwork', () => {
  const type = createProductType('tshirt', 'selected-only-type');
  type.surfaces = [{...type.surfaces[0], widthMm: 1000, heightMm: 1000, safeInsetMm: 40}];
  type.sizes[1].surfaceOverrides = {front: {widthMm: 100, heightMm: 100}};
  const product = create(type, {sizeIds: [type.sizes[0].id]});
  assertFitsEveryVariant(product);
  assert.ok(product.catalog.layouts[0].placement.width > .5);
  assert.ok(product.catalog.layouts[0].placement.height > .5);
});

test('a sole printable back surface receives the selected design and has actual catalog ink', () => {
  const type = createProductType('tshirt', 'back-only-type');
  type.surfaces = [{...type.surfaces.find(surface => surface.views.includes('back')), id: 'custom-back', widthMm: 100, heightMm: 100, safeInsetMm: 40}];
  assert.equal(validateProductType(type), type);
  const product = create(type);
  assertFitsEveryVariant(product);
  assert.equal(product.catalog.layouts.length, 1);
  assert.equal(product.catalog.layouts[0].surfaceId, 'custom-back');
  assert.equal(product.catalog.layouts[0].artworkUrl, design.imageUrl);
  assert.equal(productHasInk(product), true);
});

for (const kind of ['mousepad', 'doormat', 'canvas', 'pet-food-mat', 'garden-kneeling-pad', 'saddle-cover', 'bath-mat', 'yoga-mat', 'picnic-blanket', 'sleep-mask', 'slide-sandals', 'wall-clock']) {
  for (const views of [['back'], ['front', 'back']]) {
    test(`${kind} rejects a nonprintable ${views.join('/')} surface without modifying its source`, () => {
      const type = createProductType(kind, `unsupported-${kind}`);
      type.surfaces[0].views = views;
      const source = structuredClone(type);
      assert.throws(() => validateProductType(type), /Back print surfaces are unsupported/);
      assert.throws(() => create(type), /Back print surfaces are unsupported/);
      assert.deepEqual(type, source);
      type.status = 'draft';
      assert.throws(() => validateProductType(type), /Back print surfaces are unsupported/, 'unsupported physical faces are rejected independently of readiness');
    });
  }
  test(`${kind} front remains printable and the runtime template kind enforces the same back contract`, () => {
    const type = createProductType(kind, `supported-${kind}`);
    const product = create(type);
    assertFitsEveryVariant(product);
    assert.equal(productHasInk(product), true);
    const alternate = createProductType('tshirt', `alternate-${kind}`);
    alternate.templateKind = kind;
    assert.throws(() => validateProductType(alternate), /Product kind must match its template kind/);
    alternate.kind = kind;
    assert.throws(() => validateProductType(alternate), /Back print surfaces are unsupported/);
    alternate.surfaces = alternate.surfaces.filter(surface => surface.views.includes('front'));
    assert.equal(validateProductType(alternate), alternate);
  });
}

test('every supported seed still creates valid initial products without rewriting type snapshots', () => {
  for (const type of createSeedProductTypes()) {
    const original = structuredClone(type);
    const product = create(type);
    assertFitsEveryVariant(product);
    assert.equal(productHasInk(product), true);
    assert.deepEqual(type, original);
  }
});

for (const kind of ['mousepad', 'doormat', 'canvas', 'pet-food-mat', 'garden-kneeling-pad', 'saddle-cover', 'bath-mat', 'yoga-mat', 'picnic-blanket', 'sleep-mask', 'slide-sandals', 'wall-clock']) {
  test(`${kind} legacy startup creates only printable front while preserving original source, backup and approved image across restarts`, async t => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-initial-legacy-'));
    let storage = await createStorage({dataDir});
    let app;
    t.after(async () => {if (app) await app.close(); await storage.close(); await fs.rm(dataDir, {recursive: true, force: true});});
    const bytes = await sharp({create: {width: 4, height: 4, channels: 4, background: '#123456'}}).png().toBuffer();
    const image = await storage.saveAsset({name: 'legacy-approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
    const legacy = {id: `legacy-${kind}`, title: 'Saved product', kind, price: 20, color: '#123456',
      artworkUrl: image.url, backArtworkUrl: image.url, placement: {x: .2, y: .2, width: .4, height: .4, rotation: 0},
      backPlacement: {x: .3, y: .3, width: .2, height: .2, rotation: 0}, sizes: ['One size'],
      exportWidth: 1000, exportHeight: 1000, createdAt: '2026-01-01T00:00:00Z', status: 'ready', mockupIds: ['saved-approved']};
    const mockup = {id: 'saved-approved', productId: legacy.id, status: 'approved', imageUrl: image.url,
      recipe: {version: 2, productSnapshot: {artworkUrl: legacy.artworkUrl, placement: legacy.placement, exportWidth: 1000, exportHeight: 1000}}};
    await storage.upsert('products', legacy);
    await storage.upsert('mockups', mockup);
    await storage.close();
    app = await startServer({dataDir});
    const response = await fetch(`http://127.0.0.1:${app.port}/api/state`);
    assert.equal(response.status, 200);
    const state = await response.json();
    const product = state.products.find(product => product.id === legacy.id);
    assert.deepEqual(product.catalog.typeSnapshot.surfaces.map(surface => surface.views), [['front']]);
    assertFitsEveryVariant(product);
    assert.equal(productHasInk(product), true);
    assert.equal(product.backArtworkUrl, legacy.backArtworkUrl);
    assert.deepEqual(product.backPlacement, legacy.backPlacement);
    assert.deepEqual(state.mockups.find(item => item.id === mockup.id), mockup);
    assert.deepEqual(await fs.readFile(image.path), bytes);
    await app.close(); app = undefined;
    storage = await createStorage({dataDir});
    const backup = await storage.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(item => item.id === legacy.id), legacy);
    assert.deepEqual(backup.mockups.find(item => item.id === mockup.id), mockup);
    await storage.close();
    app = await startServer({dataDir});
    const restarted = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
    assert.deepEqual(restarted.products.find(item => item.id === legacy.id), product);
    assert.deepEqual(restarted.mockups.find(item => item.id === mockup.id), mockup);
    assert.deepEqual(await fs.readFile(image.path), bytes);
  });
}

test('already saved user-authored nonprintable back catalog remains readable but is rejected on edit without silent rewrite', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-invalid-back-'));
  const storage = await createStorage({dataDir});
  let app;
  t.after(async () => {if (app) await app.close(); await storage.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const type = createProductType('canvas', 'saved-invalid-back');
  const product = create(type);
  type.surfaces[0].views = ['back'];
  product.catalog.typeSnapshot = structuredClone(type);
  const historical = {id: 'historical-back-image', productId: product.id, status: 'approved', imageUrl: '/assets/historical', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'back', product: structuredClone(product)}};
  await storage.upsert('productTypes', type);
  await storage.upsert('products', product);
  await storage.upsert('mockups', historical);
  await storage.close();
  app = await startServer({dataDir});
  const stateResponse = await fetch(`http://127.0.0.1:${app.port}/api/state`);
  assert.equal(stateResponse.status, 200);
  const state = await stateResponse.json();
  assert.deepEqual(state.productTypes.find(item => item.id === type.id), type);
  assert.deepEqual(state.products.find(item => item.id === product.id), product);
  assert.deepEqual(state.mockups.find(item => item.id === historical.id), historical);
  const save = await fetch(`http://127.0.0.1:${app.port}/api/records/productTypes`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({...type, title: 'Attempted edit'})});
  assert.equal(save.status, 400);
  assert.match((await save.json()).error, /Back print surfaces are unsupported/);
  const after = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
  assert.deepEqual(after.productTypes.find(item => item.id === type.id), type);
  assert.deepEqual(after.mockups.find(item => item.id === historical.id), historical);
});

async function partialLegacyStore(t, kind) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-partial-back-'));
  const storage = await createStorage({dataDir});
  t.after(async () => {await storage.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 4, height: 4, channels: 4, background: '#123456'}}).png().toBuffer();
  const image = await storage.saveAsset({name: 'partial-approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = {id: `partial-${kind}`, title: 'Partial migration', kind, price: 20, color: '#123456',
    artworkUrl: image.url, backArtworkUrl: image.url, placement: {x: .2, y: .2, width: .4, height: .4, rotation: 0},
    backPlacement: {x: .3, y: .3, width: .2, height: .2, rotation: 0}, sizes: ['One size'],
    exportWidth: 1000, exportHeight: 1000, createdAt: '2026-01-01T00:00:00Z', status: 'ready', mockupIds: ['partial-approved']};
  const type = createProductType(kind, `legacy-${product.id}`, `${product.title} (legacy)`);
  type.legacyProductId = product.id;
  type.colors = [{id: 'legacy-color', name: 'Màu đã lưu', hex: product.color, code: 'LEGACY'}];
  type.sizes = [{id: 'legacy-size-1', name: 'One size', cost: null, price: product.price, surfaceOverrides: {front: {widthMm: 200, heightMm: 200}, back: {widthMm: 100, heightMm: 100}}}];
  type.combinations = [{colorId: 'legacy-color', sizeId: 'legacy-size-1', enabled: true}];
  type.surfaces = ['front', 'back'].map(view => ({id: view, name: view === 'front' ? 'Mặt trước legacy' : 'Mặt sau legacy', kind: 'flat',
    widthMm: product.exportWidth * 25.4 / 300, heightMm: product.exportHeight * 25.4 / 300,
    dpi: 300, safeInsetMm: 0, handleGapMm: 0, views: [view]}));
  type.material = 'Preserve existing metadata';
  const mockup = {id: 'partial-approved', productId: product.id, status: 'approved', imageUrl: image.url};
  const backup = {id: 'catalog-v1', createdAt: product.createdAt, products: [product], productTypes: [], mockups: [mockup]};
  await storage.upsert('products', product);
  await storage.upsert('productTypes', type);
  await storage.upsert('mockups', mockup);
  await storage.upsert('catalogBackups', backup);
  return {dataDir, storage, product, type, mockup, backup, image, bytes};
}

for (const kind of ['mousepad', 'doormat', 'canvas', 'pet-food-mat', 'garden-kneeling-pad', 'saddle-cover', 'bath-mat', 'yoga-mat', 'picnic-blanket', 'sleep-mask', 'slide-sandals', 'wall-clock']) {
  test(`${kind} proven partial migration repairs only its synthetic back, retains prior type backup, and restarts idempotently`, async t => {
    const {dataDir, storage, product, type, mockup, backup, image, bytes} = await partialLegacyStore(t, kind);
    await storage.close();
    let app = await startServer({dataDir});
    try {
      const state = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
      const migrated = state.products.find(item => item.id === product.id);
      assertFitsEveryVariant(migrated);
      assert.equal(migrated.backArtworkUrl, product.backArtworkUrl);
      assert.deepEqual(migrated.backPlacement, product.backPlacement);
      const repaired = state.productTypes.find(item => item.id === type.id);
      assert.deepEqual(repaired, {...type, surfaces: [type.surfaces[0]], sizes: [{...type.sizes[0], surfaceOverrides: {front: type.sizes[0].surfaceOverrides.front}}]});
      assert.deepEqual(state.mockups.find(item => item.id === mockup.id), mockup);
      await app.close(); app = undefined;
      const readback = await createStorage({dataDir});
      try {
        assert.deepEqual(await readback.get('catalogBackups', 'catalog-v1'), backup);
        const repairBackup = (await readback.list('catalogBackups')).find(item => item.id !== 'catalog-v1');
        assert.deepEqual(repairBackup.productType, type);
        assert.deepEqual(repairBackup.product, product);
        assert.deepEqual(await fs.readFile(image.path), bytes);
      } finally {await readback.close();}
      app = await startServer({dataDir});
      const restarted = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
      assert.deepEqual(restarted.products.find(item => item.id === product.id), migrated);
      assert.deepEqual(restarted.productTypes.find(item => item.id === type.id), repaired);
      assert.deepEqual(restarted.mockups.find(item => item.id === mockup.id), mockup);
      assert.deepEqual(await fs.readFile(image.path), bytes);
    } finally {if (app) await app.close();}
  });
}

for (const change of ['edited-back', 'unproven-source']) {
  test(`partial migration refuses ${change} without silently changing the saved type or approved image`, async t => {
    const {storage, type, product, mockup, backup, image, bytes} = await partialLegacyStore(t, 'canvas');
    if (change === 'edited-back') type.surfaces[1].widthMm += 1;
    if (change === 'unproven-source') backup.products[0] = {...product, price: 21};
    await storage.upsert('productTypes', type);
    await storage.upsert('catalogBackups', backup);
    await assert.rejects(migrateCatalog(storage), /unverified nonprintable back surface.*repair its saved type explicitly/);
    assert.deepEqual(await storage.get('productTypes', type.id), type);
    assert.deepEqual(await storage.get('products', product.id), product);
    assert.deepEqual(await storage.get('mockups', mockup.id), mockup);
    assert.deepEqual(await storage.get('catalogBackups', 'catalog-v1'), backup);
    assert.equal((await storage.list('catalogBackups')).length, 1);
    assert.deepEqual(await fs.readFile(image.path), bytes);
  });
}

test('valid default wrap placement retains its exact saved coordinates without float drift', () => {
  const product = create(createProductType('mug', 'exact-wrap-placement'));
  const original = {x: .1, y: .2, width: .3, height: .6, rotation: 0};
  assert.deepEqual(product.catalog.layouts[0].placement, original);
  assert.deepEqual(product.placement, original);
  assert.deepEqual(product.backPlacement, original);
  assertFitsEveryVariant(product);
});

test('custom narrow wrap mirrors the constrained back layout rather than the unconstrained constant', () => {
  const type = createProductType('mug', 'narrow-wrap-mirrors');
  const base = type.surfaces[0];
  type.surfaces = [
    {...base, id: 'front', views: ['front'], widthMm: 100, heightMm: 100, safeInsetMm: 40, handleGapMm: 10},
    {...base, id: 'back', views: ['back'], widthMm: 120, heightMm: 160, safeInsetMm: 30, handleGapMm: 10},
  ];
  const product = create(type);
  assertFitsEveryVariant(product);
  const front = product.catalog.layouts.find(layout => layout.surfaceId === 'front');
  const back = product.catalog.layouts.find(layout => layout.surfaceId === 'back');
  assert.deepEqual(product.placement, front.placement);
  assert.deepEqual(product.backPlacement, back.placement);
  assert.notDeepEqual(back.placement, {x: .1, y: .2, width: .3, height: .6, rotation: 0});
});
