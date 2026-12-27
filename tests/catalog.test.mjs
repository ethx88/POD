import {PRODUCT_KINDS} from '../shared/product-kinds.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MOCKUP_COMPOSITOR,
  MOCKUP_PROJECTION,
  createCatalogProduct,
  createProductType,
  duplicateCatalogProduct,
  migrateCatalog,
  mockupCompositor,
  mockupProjection,
  productsInBatchOf,
  validateCatalogProduct,
  validateProductType,
  validateStoreOverrides,
} from '../shared/catalog.mjs';
import { startServer } from '../server/index.mjs';
import { createStorage } from '../server/storage.mjs';

async function tempDir() {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'pod-studio-catalog-test-'));
}

async function api(app, pathname, options = {}) {
  return await fetch(`http://127.0.0.1:${app.port}${pathname}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
  });
}

function design(overrides = {}) {
  return {
    id: 'design-1', title: 'Sunrise', imageUrl: '/samples/sunrise.png',
    createdAt: '2026-09-13T00:00:00.000Z', tags: [], version: 3, ...overrides,
  };
}

test('catalog helpers validate matrix selections and keep type snapshots independent', () => {
  const type = createProductType('tshirt', 'regular-tee', 'Regular tee');
  assert.equal(validateProductType(type), type);
  assert.equal(type.sizes.every(size => size.cost === null && size.price > 0), true);
  const invalidPrice = structuredClone(type);
  invalidPrice.sizes[0].price = -1;
  assert.throws(() => validateProductType(invalidPrice), /price/i);
  const invalidOverride = structuredClone(type);
  invalidOverride.sizes[0].surfaceOverrides = { front: { widthMm: 1, heightMm: 1 } };
  assert.throws(() => validateProductType(invalidOverride), /printable area/i);
  const unsupportedRevision = structuredClone(type);
  unsupportedRevision.templateRevision = 'native-alpha-v5';
  assert.throws(() => validateProductType(unsupportedRevision), /template revision/i);
  const disabled = type.combinations[0];
  disabled.enabled = false;

  assert.throws(() => createCatalogProduct(type, design(), {
    id: 'invalid-color', colorIds: ['missing'], sizeIds: [type.sizes[0].id],
  }), /color/i);
  assert.throws(() => createCatalogProduct(type, design(), {
    id: 'disabled-combination', colorIds: [disabled.colorId], sizeIds: [disabled.sizeId],
  }), /combination/i);

  const product = createCatalogProduct(type, design(), {
    id: 'catalog-product', batchId: 'batch-1',
    colorIds: [type.colors[1].id], sizeIds: type.sizes.slice(0, 2).map(size => size.id),
  });
  assert.equal(validateCatalogProduct(product), product);
  assert.equal(product.catalog.variants.length, 2);
  assert.equal(product.catalog.variants.every(variant => variant.cost === null), true);
  assert.equal(product.backArtworkUrl, undefined);
  const disabledProduct = structuredClone(product);
  disabledProduct.catalog.variants[0].enabled = false;
  disabledProduct.catalog.selectedColorId = disabledProduct.catalog.variants[1].colorId;
  disabledProduct.catalog.selectedSizeId = disabledProduct.catalog.variants[1].sizeId;
  assert.equal(validateCatalogProduct(disabledProduct), disabledProduct);
  disabledProduct.status = 'ready';
  disabledProduct.catalog.variants[1].enabled = false;
  assert.throws(() => validateCatalogProduct(disabledProduct), /enabled variant/i);
  const invalidArtwork = structuredClone(product);
  invalidArtwork.catalog.layouts[0].colorArtworks = { missing: '/samples/other.png' };
  assert.throws(() => validateCatalogProduct(invalidArtwork), /layouts/i);
  const mug = createCatalogProduct(createProductType('mug', 'mug-type'), design(), { id: 'mug-product' });
  assert.deepEqual(mug.catalog.layouts[0].placement, { x: .1, y: .2, width: .3, height: .6, rotation: 0 });
  assert.equal(mug.backArtworkUrl, design().imageUrl);
  const snapshotTitle = product.catalog.typeSnapshot.title;
  type.title = 'Changed later';
  type.colors[1].name = 'Renamed later';
  assert.equal(product.catalog.typeSnapshot.title, snapshotTitle);
  assert.notEqual(product.catalog.typeSnapshot.colors[1].name, type.colors[1].name);

  const sibling = createCatalogProduct(product.catalog.typeSnapshot, design(), {
    id: 'catalog-product-sibling', colorIds: [product.catalog.variants[0].colorId],
    sizeIds: product.catalog.variants.map(variant => variant.sizeId),
  });
  assert.equal(product.catalog.variants.some(variant => sibling.catalog.variants.some(other => other.sku === variant.sku)), false);

  product.slots = [{ id: 'slot-original', label: 'Name', type: 'text', required: false, x: .1, y: .1, width: .2, height: .1 }];
  product.mockupIds = ['approved-original'];
  product.remoteId = 'gid://shopify/Product/1';
  product.storeOverrides = {
    'store-1': {
      currency: 'EUR',
      prices: Object.fromEntries(product.catalog.variants.map((variant, index) => [variant.id, 40 + index])),
    },
  };
  const originalBeforeDuplicate = structuredClone(product);
  const duplicate = duplicateCatalogProduct(product, { id: 'catalog-product-copy', now: '2026-09-13T04:00:00.000Z' });
  assert.equal(duplicate.id, 'catalog-product-copy');
  assert.equal(duplicate.title, `${product.title} (bản sao)`);
  assert.equal(duplicate.revision, 1);
  assert.equal(duplicate.status, 'draft');
  assert.equal(duplicate.createdAt, '2026-09-13T04:00:00.000Z');
  assert.equal(duplicate.catalog.batchId, undefined);
  assert.equal(duplicate.mockupIds, undefined);
  assert.equal(duplicate.remoteId, undefined);
  assert.notEqual(duplicate.slots[0].id, product.slots[0].id);
  assert.deepEqual(duplicate.catalog.layouts, product.catalog.layouts);
  assert.notEqual(duplicate.catalog.layouts, product.catalog.layouts);
  assert.deepEqual(Object.values(duplicate.storeOverrides['store-1'].prices), [40, 41]);
  assert.deepEqual(Object.keys(duplicate.storeOverrides['store-1'].prices), duplicate.catalog.variants.map(variant => variant.id));
  assert.equal(validateCatalogProduct(duplicate), duplicate);
  assert.deepEqual(product, originalBeforeDuplicate);

  const batchMate = { ...structuredClone(product), id: 'catalog-product-mate' };
  const legacy = { id: 'legacy-product', designId: product.designId, title: 'Legacy' };
  const legacyMate = { id: 'legacy-product-mate', designId: product.designId, title: 'Legacy mate' };
  const all = [product, batchMate, duplicate, legacy, legacyMate];
  assert.deepEqual(productsInBatchOf(all, product).map(item => item.id), ['catalog-product', 'catalog-product-mate']);
  assert.deepEqual(productsInBatchOf(all, duplicate), [], 'a duplicate left its batch, so it stands alone');
  assert.deepEqual(productsInBatchOf(all, legacy).map(item => item.id), ['legacy-product', 'legacy-product-mate']);
  assert.deepEqual(productsInBatchOf(all, null), []);

  const [firstVariant, secondVariant] = product.catalog.variants;
  const invalidAmount = structuredClone(product);
  invalidAmount.storeOverrides = { 'store-1': { currency: 'USD', prices: { [firstVariant.id]: -1 } } };
  assert.throws(() => validateStoreOverrides(invalidAmount), /price/i);
  const unknownVariant = structuredClone(product);
  unknownVariant.storeOverrides = { 'store-1': { currency: 'USD', prices: { missing: 20 } } };
  assert.throws(() => validateStoreOverrides(unknownVariant), /unknown variant/i);
  const partialForeign = structuredClone(product);
  partialForeign.storeOverrides = { 'store-1': { currency: 'EUR', prices: { [firstVariant.id]: 20 } } };
  assert.throws(() => validateStoreOverrides(partialForeign), /every enabled variant/i);
  const inheritedBase = structuredClone(product);
  inheritedBase.storeOverrides = { 'store-1': { currency: 'USD', prices: { [secondVariant.id]: 31 } } };
  assert.equal(validateStoreOverrides(inheritedBase, ['store-1']), inheritedBase);
  assert.throws(() => validateStoreOverrides(inheritedBase, ['another-store']), /unknown store/i);
});

test('migration backs up once, repeats safely, and preserves legacy product data', async t => {
  const dataDir = await tempDir();
  const store = await createStorage({ dataDir });
  t.after(async () => { await store.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const legacy = {
    id: 'legacy-1', title: 'Legacy mug', kind: 'mug', color: '#123456', price: 17,
    artworkUrl: '/samples/legacy.png', backArtworkUrl: '/samples/legacy-back.png',
    placement: { x: .1, y: .2, width: .5, height: .4, rotation: 0 },
    backPlacement: { x: .2, y: .1, width: .4, height: .5, rotation: 0 }, sizes: ['S', 'M'],
    slots: [{ id: 'name', label: 'Name', type: 'text', required: true, x: .1, y: .1, width: .2, height: .1 }],
    exportWidth: 2400, exportHeight: 1800, mockupIds: ['approved-mockup'],
    createdAt: '2026-09-12T00:00:00.000Z', status: 'ready',
  };
  await store.upsert('products', legacy);
  await store.upsert('mockups', { id: 'approved-mockup', productId: legacy.id, status: 'approved', imageUrl: '/assets/old' });
  await store.upsert('remoteMaps', { id: 'store-1:legacy-1', remoteId: 'gid://shopify/Product/1' });

  await migrateCatalog(store);
  const once = await store.get('products', legacy.id);
  const typeCount = (await store.list('productTypes')).length;
  const backup = await store.get('catalogBackups', 'catalog-v1');
  assert.equal(backup.products[0].catalog, undefined);
  assert.deepEqual(once.slots, legacy.slots);
  assert.deepEqual(once.mockupIds, legacy.mockupIds);
  assert.equal(once.artworkUrl, legacy.artworkUrl);
  assert.equal(once.catalog.typeSnapshot.legacyProductId, legacy.id);
  const migratedDesign = await store.get('designs', once.designId);
  assert.equal(migratedDesign.imageUrl, legacy.artworkUrl);
  assert.equal(migratedDesign.version, 1);
  assert.equal(migratedDesign.source, 'catalog-migration');
  assert.equal(once.catalog.typeSnapshot.surfaces[0].kind, 'flat');
  assert.equal(once.catalog.typeSnapshot.surfaces[0].widthMm / once.catalog.typeSnapshot.surfaces[0].heightMm, 4 / 3);
  assert.equal(once.catalog.layouts.find(layout => layout.surfaceId === 'back').artworkUrl, legacy.backArtworkUrl);
  assert.deepEqual(once.catalog.layouts.find(layout => layout.surfaceId === 'back').placement, legacy.backPlacement);
  assert.equal(once.catalog.variants.every(variant => variant.cost === null), true);
  assert.equal((await store.get('mockups', 'approved-mockup')).status, 'approved');
  assert.equal((await store.get('remoteMaps', 'store-1:legacy-1')).remoteId, 'gid://shopify/Product/1');

  const editedSeed = await store.get('productTypes', 'generic-tshirt');
  editedSeed.title = 'Edited seed title';
  editedSeed.material = 'Edited material';
  await store.upsert('productTypes', editedSeed);
  await store.upsert('designs', { ...migratedDesign, title: 'Edited lineage title', version: 2 });
  await migrateCatalog(store);
  assert.deepEqual(await store.get('products', legacy.id), once);
  assert.equal((await store.get('designs', once.designId)).title, 'Edited lineage title');
  assert.equal((await store.get('designs', once.designId)).version, 2);
  assert.equal((await store.get('productTypes', 'generic-tshirt')).title, 'Edited seed title');
  assert.equal((await store.get('productTypes', 'generic-tshirt')).material, 'Edited material');
  assert.equal((await store.list('productTypes')).length, typeCount);
  assert.equal((await store.list('catalogBackups')).length, 1);
});

test('catalog API persists seeded types, enforces revisions, and retries batches without duplicates', async t => {
  const dataDir = await tempDir();
  let app = await startServer({ dataDir });
  t.after(async () => { await app.close().catch(() => {}); await fs.rm(dataDir, { recursive: true, force: true }); });

  let state = await (await api(app, '/api/state')).json();
  assert.equal(state.productTypes.length, PRODUCT_KINDS.length);
  const seed = state.productTypes.find(type => type.kind === 'tshirt');
  assert.equal(seed.status, 'ready');

  const custom = createProductType('tshirt', 'custom-tee', 'Custom tee');
  let response = await api(app, '/api/records/productTypes', { method: 'POST', body: JSON.stringify({ ...custom, revision: 99 }) });
  assert.equal(response.status, 200);
  let savedType = await response.json();
  assert.equal(savedType.revision, 1);
  response = await api(app, '/api/records/productTypes', {
    method: 'POST', body: JSON.stringify({ ...savedType, title: 'Custom tee v2', revision: savedType.revision }),
  });
  savedType = await response.json();
  assert.equal(savedType.revision, 2);
  response = await api(app, '/api/records/productTypes', {
    method: 'POST', body: JSON.stringify({ ...savedType, title: 'Stale', revision: 1 }),
  });
  assert.equal(response.status, 409);
  const [raceA, raceB] = await Promise.all([
    api(app, '/api/records/productTypes', { method: 'POST', body: JSON.stringify({ ...savedType, title: 'Race A' }) }),
    api(app, '/api/records/productTypes', { method: 'POST', body: JSON.stringify({ ...savedType, title: 'Race B' }) }),
  ]);
  assert.deepEqual([raceA.status, raceB.status].sort(), [200, 409]);
  savedType = await (raceA.status === 200 ? raceA : raceB).json();
  assert.equal(savedType.revision, 3);

  response = await api(app, '/api/records/designs', { method: 'POST', body: JSON.stringify(design()) });
  assert.equal(response.status, 200);
  response = await api(app, '/api/records/stores', {
    method: 'POST', body: JSON.stringify({ id: 'store-1', name: 'Store fixture', domain: 'fixture.myshopify.com' }),
  });
  assert.equal(response.status, 200);
  const item = {
    typeId: savedType.id, productId: 'batch-product',
    colorIds: [savedType.colors[0].id], sizeIds: [savedType.sizes[0].id],
  };
  const batchBody = { batchId: 'batch-fixed', designId: 'design-1', items: [item] };
  response = await api(app, '/api/catalog/batch', { method: 'POST', body: JSON.stringify(batchBody) });
  assert.equal(response.status, 200);
  const firstBatch = await response.json();
  assert.equal(firstBatch.products.length, 1);
  assert.deepEqual(firstBatch.errors, []);
  assert.equal(firstBatch.products[0].revision, 1);
  response = await api(app, '/api/catalog/batch', {
    method: 'POST',
    body: JSON.stringify({ ...batchBody, items: [item, { ...item, typeId: 'missing-type', productId: 'missing-product' }] }),
  });
  const partial = await response.json();
  assert.equal(partial.products.length, 1);
  assert.deepEqual(partial.errors.map(error => [error.typeId, error.productId]), [['missing-type', 'missing-product']]);
  response = await api(app, '/api/catalog/batch', { method: 'POST', body: JSON.stringify(batchBody) });
  const retry = await response.json();
  assert.equal(retry.products[0].revision, 1);
  assert.equal((await app.store.list('products')).filter(product => product.id === item.productId).length, 1);

  const expandedBatchBody = {
    ...batchBody,
    items: [{ ...item, sizeIds: savedType.sizes.slice(0, 2).map(size => size.id) }],
  };
  const editorDraft = structuredClone(retry.products[0]);
  editorDraft.catalog.variants[0].sku = 'CUSTOM-SKU';
  editorDraft.catalog.variants[0].price = 77;
  editorDraft.catalog.variants[0].priceOverride = true;
  const [editorResponse, batchResponse] = await Promise.all([
    api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(editorDraft) }),
    api(app, '/api/catalog/batch', { method: 'POST', body: JSON.stringify(expandedBatchBody) }),
  ]);
  const batchRace = await batchResponse.json();
  assert.equal(batchResponse.status, 200);
  assert.equal(batchRace.products.length + batchRace.errors.length, 1);
  const afterRace = await app.store.get('products', item.productId);
  if (editorResponse.status === 200) {
    assert.equal(afterRace.catalog.variants.find(variant => variant.id === editorDraft.catalog.variants[0].id).sku, 'CUSTOM-SKU');
    assert.equal(afterRace.catalog.variants.find(variant => variant.id === editorDraft.catalog.variants[0].id).price, 77);
  } else {
    assert.equal(editorResponse.status, 409);
  }

  response = await api(app, '/api/catalog/batch', { method: 'POST', body: JSON.stringify(expandedBatchBody) });
  const expanded = await response.json();
  const expandedProduct = expanded.products[0] || await app.store.get('products', item.productId);
  assert.equal(expandedProduct.catalog.variants.length, 2);
  const retryRevision = expandedProduct.revision;
  response = await api(app, '/api/catalog/batch', { method: 'POST', body: JSON.stringify(expandedBatchBody) });
  assert.equal((await response.json()).products[0].revision, retryRevision);

  response = await api(app, '/api/records/productTypes', {
    method: 'POST', body: JSON.stringify({ ...savedType, description: 'Type changed after product snapshot' }),
  });
  savedType = await response.json();
  assert.equal(savedType.revision, 4);
  response = await api(app, '/api/catalog/batch', { method: 'POST', body: JSON.stringify(expandedBatchBody) });
  assert.equal((await response.json()).products[0].revision, retryRevision, 'same-selection retry does not apply a newer type revision');
  response = await api(app, '/api/catalog/batch', { method: 'POST', body: JSON.stringify(batchBody) });
  const changedAfterTypeUpdate = await response.json();
  assert.equal(changedAfterTypeUpdate.errors[0].status, 409);

  response = await api(app, `/api/records/productTypes/${savedType.id}`, { method: 'DELETE', body: '{}' });
  assert.equal(response.status, 409);

  const currentProduct = await app.store.get('products', item.productId);
  response = await api(app, '/api/records/products', {
    method: 'POST', body: JSON.stringify({ ...currentProduct, title: 'Updated draft' }),
  });
  const updated = await response.json();
  assert.equal(updated.revision, currentProduct.revision + 1);
  response = await api(app, '/api/records/products', {
    method: 'POST', body: JSON.stringify({ ...updated, title: 'Stale draft', revision: currentProduct.revision }),
  });
  assert.equal(response.status, 409);
  response = await api(app, '/api/records/products', {
    method: 'POST',
    body: JSON.stringify({ ...updated, storeOverrides: { missing: { currency: 'USD', prices: {} } } }),
  });
  assert.equal(response.status, 400);
  response = await api(app, '/api/records/products', {
    method: 'POST',
    body: JSON.stringify({ ...updated, storeOverrides: { 'store-1': { currency: 'USD', prices: {} } } }),
  });
  const productWithOverride = await response.json();
  assert.equal(response.status, 200);
  response = await api(app, '/api/records/stores/store-1', { method: 'DELETE', body: '{}' });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /tắt cấu hình riêng/i);
  assert.notEqual(await app.store.get('stores', 'store-1'), null);
  response = await api(app, '/api/records/products', {
    method: 'POST', body: JSON.stringify({ ...productWithOverride, storeOverrides: {} }),
  });
  assert.equal(response.status, 200);
  response = await api(app, '/api/records/stores/store-1', { method: 'DELETE', body: '{}' });
  assert.equal(response.status, 200);
  assert.equal(await app.store.get('stores', 'store-1'), null);

  await app.close();
  app = await startServer({ dataDir });
  await app.store.upsert('stores', {id: 'store-2', name: 'Active fixture', domain: 'active.myshopify.com'});
  await app.store.upsert('remoteMaps', {
    id: 'store-2:batch-product', storeId: 'store-2', productId: 'batch-product',
    remoteId: 'gid://shopify/Product/9', updatedAt: '2026-09-13T03:00:00.000Z',
    remoteFingerprint: 'private-fingerprint',
  });
  state = await (await api(app, '/api/state')).json();
  assert.equal(state.productTypes.find(type => type.id === custom.id).revision, 4);
  assert.equal(state.products.find(product => product.id === item.productId).title, 'Updated draft');
  assert.deepEqual(state.listingSummaries, [{
    productId: 'batch-product', storeId: 'store-2', remoteProductId: 'gid://shopify/Product/9',
    status: 'outdated', // A historical remote ID without current local content evidence requires sync.
  }]);
  assert.equal(JSON.stringify(state.listingSummaries).includes('private-fingerprint'), false);
});

test('the compositor of a recipe without one is read from the surface that recipe rendered', () => {
  const placement = { x: .2, y: .2, width: .6, height: .6, rotation: 0 };
  const layers = [{ id: 'text-1', type: 'text', name: 'Dòng chữ', visible: true, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, ...placement }];
  const product = {
    catalog: {
      selectedColorId: 'red', selectedSizeId: 's',
      layouts: [{ surfaceId: 'front', artworkUrl: '/assets/a11', placement }, { surfaceId: 'back', artworkUrl: '', placement, layers }],
      typeSnapshot: {
        sizes: [{ id: 's', name: 'Small' }],
        surfaces: [
          { id: 'front', name: 'Front', kind: 'flat', widthMm: 300, heightMm: 400, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['front'] },
          { id: 'back', name: 'Back', kind: 'flat', widthMm: 300, heightMm: 400, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['back'] },
        ],
      },
    },
  };
  assert.equal(mockupCompositor(product, undefined, 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(product, undefined, 'back'), 'flat-v1');
  assert.equal(mockupCompositor(product, 'layers-v1', 'back'), 'layers-v1', 'the compositor a layered recipe recorded is the one that drew it');
  // The compositor never ran on a surface without layers, so the version a recipe recorded there says nothing about
  // its pixels and normalizing it keeps the approved mockup out of the stale bucket.
  assert.equal(mockupCompositor(product, 'layers-v1', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(product, 'flat-v1', 'front'), MOCKUP_COMPOSITOR);
  // A view that resolves no surface names nothing the recipe could have drawn, so every layout stays in scope.
  assert.equal(mockupCompositor(product, undefined, 'side'), 'flat-v1');
  assert.equal(mockupCompositor(undefined, undefined, 'front'), MOCKUP_COMPOSITOR);
});

test('only mug recipes keep the projection revision that drew their approved pixels', () => {
  assert.equal(mockupProjection({kind: 'mug'}, undefined), 'cylinder-v1');
  assert.equal(mockupProjection({kind: 'mug'}, MOCKUP_PROJECTION), MOCKUP_PROJECTION);
  assert.equal(mockupProjection({kind: 'tshirt'}, undefined), MOCKUP_PROJECTION);
  assert.equal(mockupProjection({kind: 'tshirt'}, 'cylinder-v1'), MOCKUP_PROJECTION);
  assert.equal(mockupProjection({
    kind: 'tshirt',
    catalog: {typeSnapshot: {templateKind: 'mug'}},
  }, undefined), 'cylinder-v1', 'the catalog template kind selects the mug projection');
});

test('the compositor of a recipe is normalized on a surface whose layers draw nothing', () => {
  const placement = { x: .2, y: .2, width: .6, height: .6, rotation: 0 };
  const text = overrides => ({ id: 'text-1', type: 'text', name: 'Dòng chữ', visible: true, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, ...placement, ...overrides });
  const image = overrides => ({ id: 'image-1', type: 'image', name: 'Thiết kế', visible: true, src: '/assets/a11', ...placement, ...overrides });
  const withLayers = (layers, layout) => ({
    catalog: {
      selectedColorId: 'red', selectedSizeId: 's',
      layouts: [{ surfaceId: 'front', artworkUrl: '', placement, layers, ...layout }],
      typeSnapshot: {
        sizes: [{ id: 's', name: 'Small' }],
        surfaces: [{ id: 'front', name: 'Front', kind: 'flat', widthMm: 300, heightMm: 400, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['front'] }],
      },
    },
  });

  // composeLayers leaves the canvas untouched for each of these, so the stack renders the same pixels whatever
  // compositor ran and the version the recipe recorded must not retire the approval.
  assert.equal(mockupCompositor(withLayers([text({ visible: false }), image({ visible: false })]), 'layers-v1', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([text({ text: '  \n ' })]), 'layers-v2', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([image({ src: '' })]), 'layers-v1', 'front'), MOCKUP_COMPOSITOR);

  // One drawing layer is enough for the compositor to have painted the image, so the version that drew it is read back.
  assert.equal(mockupCompositor(withLayers([image({ visible: false }), text()]), 'layers-v1', 'front'), 'layers-v1');
  // A color artwork replaces the source of the base image layer, so a stack that draws nothing on its own still
  // reaches the compositor for the color that names one. flat-v1 drew that same image in that same rectangle, so the
  // recipe holds the pixels it was approved with.
  assert.equal(mockupCompositor(withLayers([image({ src: '' })], { colorArtworks: { red: '/assets/red' } }), undefined, 'front'), MOCKUP_COMPOSITOR);
  // The recipe rendered the color its snapshot selected and no other, so an artwork another color names never reached
  // this image and must not hold the recipe to the compositor that never drew it.
  assert.equal(mockupCompositor(withLayers([image({ src: '' })], { colorArtworks: { blue: '/assets/blue' } }), undefined, 'front'), MOCKUP_COMPOSITOR);
  // A color that deliberately prints without the base image blanks the source of that layer, whatever the layout holds.
  assert.equal(mockupCompositor(withLayers([image()], { artworkUrl: '/assets/a11', colorArtworks: { red: '' } }), undefined, 'front'), MOCKUP_COMPOSITOR);

  // layoutWithLayers keeps the base image layer and the flat fields in step, so flat-v1 drew that one image in that
  // one rectangle and the recipe holds the pixels it was approved with.
  assert.equal(mockupCompositor(withLayers([image()], { artworkUrl: '/assets/a11' }), undefined, 'front'), MOCKUP_COMPOSITOR);
  // A layer the flat fields no longer match reached the two renderers as two different images or two different
  // rectangles, so the recipe stays with the renderer that drew it.
  assert.equal(mockupCompositor(withLayers([image({ src: '/assets/other' })], { artworkUrl: '/assets/a11' }), undefined, 'front'), 'flat-v1');
  assert.equal(mockupCompositor(withLayers([image({ x: .3 })], { artworkUrl: '/assets/a11' }), undefined, 'front'), 'flat-v1');
  assert.equal(mockupCompositor(withLayers([image({ rotation: 15 })], { artworkUrl: '/assets/a11' }), undefined, 'front'), 'flat-v1');
  // The flat renderer bounded the rectangle inside the safe margins and refused to draw one thinner than its floor,
  // and the compositor does neither, so a placement either bound moves was never drawn alike.
  assert.equal(mockupCompositor(withLayers([image({ x: .8, width: .6 })], { artworkUrl: '/assets/a11', placement: { x: .8, y: .2, width: .6, height: .6, rotation: 0 } }), undefined, 'front'), 'flat-v1');
  assert.equal(mockupCompositor(withLayers([image({ width: .01 })], { artworkUrl: '/assets/a11', placement: { x: .2, y: .2, width: .01, height: .6, rotation: 0 } }), undefined, 'front'), 'flat-v1');
  // A second drawing layer puts ink flat-v1 never painted on the product.
  assert.equal(mockupCompositor(withLayers([image(), text()], { artworkUrl: '/assets/a11' }), undefined, 'front'), 'flat-v1');
  assert.equal(mockupCompositor(withLayers([image(), image({ id: 'image-2', src: '/assets/badge' })], { artworkUrl: '/assets/a11' }), undefined, 'front'), 'flat-v1');

  // The poster renderer draws the layered stack through a second rasterization the flat path never went through, so
  // the rectangle matching is not enough there: the recipe holds pixels the current render no longer produces.
  const asPoster = product => ({ ...product, catalog: { ...product.catalog, typeSnapshot: { ...product.catalog.typeSnapshot, templateKind: 'poster' } } });
  assert.equal(mockupCompositor(asPoster(withLayers([image()], { artworkUrl: '/assets/a11' })), undefined, 'front'), 'flat-v1');
  // A poster stack that draws nothing never reached that renderer, so it stays where the plain surfaces stand.
  assert.equal(mockupCompositor(asPoster(withLayers([image({ visible: false })], { artworkUrl: '' })), undefined, 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(asPoster(withLayers([image({ visible: false })], { artworkUrl: '/assets/a11' })), undefined, 'front'), 'flat-v1');

  // Every version of the layer compositor draws an image the same way and differs only over text, so a stack without
  // text holds the pixels it was approved with and the version it recorded says nothing about them.
  assert.equal(mockupCompositor(withLayers([image(), image({ id: 'image-2' })]), 'layers-v1', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([image(), text({ visible: false })]), 'layers-v2', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([image()]), 'layers-v3', 'front'), MOCKUP_COMPOSITOR);
  // One drawn text layer did reach a version that draws it differently.
  assert.equal(mockupCompositor(withLayers([image(), text({ align: 'left' })]), 'layers-v2', 'front'), 'layers-v2');
  // flat-v1 names the renderer that drew a recipe before the compositor read a layer at all, so an image it drew is
  // not the image the compositor draws and the recipe stays stale.
  assert.equal(mockupCompositor(withLayers([image()], {}), undefined, 'front'), 'flat-v1');
  // That renderer drew the artwork the layout resolves however its layers stood, so a stack that draws nothing now
  // leaves the product plain where flat-v1 painted that artwork: the recipe holds an image the renderer no longer draws.
  assert.equal(mockupCompositor(withLayers([image({ visible: false })], { artworkUrl: '/assets/a11' }), undefined, 'front'), 'flat-v1');
  assert.equal(mockupCompositor(withLayers([text({ text: '  ' })], { artworkUrl: '/assets/a11' }), undefined, 'front'), 'flat-v1');
  // The artwork a color of its own resolves is the one that renderer drew.
  assert.equal(mockupCompositor(withLayers([image({ visible: false })], { artworkUrl: '', colorArtworks: { red: '/assets/red' } }), undefined, 'front'), 'flat-v1');
  // With no artwork to draw the older renderer left the product plain too, so the recipe holds the pixels it still has.
  assert.equal(mockupCompositor(withLayers([image({ visible: false })], { artworkUrl: '' }), undefined, 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([image({ visible: false })], { artworkUrl: '/assets/a11', colorArtworks: { red: '' } }), undefined, 'front'), MOCKUP_COMPOSITOR);
  // A layout without layers reaches the same flat artwork under either renderer, whatever artwork it holds.
  assert.equal(mockupCompositor(withLayers([], { artworkUrl: '/assets/a11' }), undefined, 'front'), MOCKUP_COMPOSITOR);

  // The source the image branch reads did change inside layers-v1: the base image layer took the artwork of the
  // selected color, and a blank entry there began to clear it. A recipe recorded under that version drew whatever the
  // layer held, so a color that resolves to an artwork of its own may hold an image the renderer no longer draws.
  assert.equal(mockupCompositor(withLayers([image()], { colorArtworks: { red: '/assets/red' } }), 'layers-v1', 'front'), 'layers-v1');
  // That override reached the renderer well before layers-v2, so a recipe recorded there drew it too.
  assert.equal(mockupCompositor(withLayers([image()], { colorArtworks: { red: '/assets/red' } }), 'layers-v2', 'front'), MOCKUP_COMPOSITOR);
  // An artwork another color names never reached this recipe, so the image it drew is the one the renderer draws.
  assert.equal(mockupCompositor(withLayers([image()], { colorArtworks: { blue: '/assets/blue' } }), 'layers-v1', 'front'), MOCKUP_COMPOSITOR);
  // The override lands on the base image layer, the first image of the stack: where that layer draws no ink the source
  // it takes is a source no renderer ever painted, so the pixels of the recipe are the ones it was approved with.
  assert.equal(mockupCompositor(withLayers([image({ visible: false }), image({ id: 'image-2' })], { colorArtworks: { red: '/assets/red' } }), 'layers-v1', 'front'), MOCKUP_COMPOSITOR);
  // An override that names the source already stored on that layer draws the same image under either reading.
  assert.equal(mockupCompositor(withLayers([image()], { colorArtworks: { red: '/assets/a11' } }), 'layers-v1', 'front'), MOCKUP_COMPOSITOR);
  // A blank override does clear a layer that draws, so the image layers-v1 painted there is gone from the render.
  assert.equal(mockupCompositor(withLayers([image(), image({ id: 'image-2' })], { artworkUrl: '/assets/a11', colorArtworks: { red: '' } }), 'layers-v1', 'front'), 'layers-v1');
});

test('the compositor of a recipe the flat renderer left plain on an opposed wrap keeps flat-v1', () => {
  const placement = { x: .2, y: .2, width: .6, height: .6, rotation: 0 };
  const wrap = layout => ({
    catalog: {
      selectedColorId: 'red', selectedSizeId: 's',
      layouts: [{ surfaceId: 'wrap', artworkUrl: '', placement, layers: [], mode: 'opposed', ...layout }],
      typeSnapshot: {
        sizes: [{ id: 's', name: 'Small' }],
        surfaces: [{ id: 'wrap', name: 'Wrap', kind: 'wrap', widthMm: 200, heightMm: 100, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['front'] }],
      },
    },
  });

  // That renderer drew the second artwork of an opposed wrap only once the layout resolved a first one, so a layout
  // that names the second alone stayed plain under it and carries an image the renderer now paints.
  assert.equal(mockupCompositor(wrap({ secondaryArtworkUrl: '/assets/back' }), undefined, 'front'), 'flat-v1');
  assert.equal(mockupCompositor(wrap({ secondaryArtworkUrl: '/assets/back', colorArtworks: { red: '' } }), undefined, 'front'), 'flat-v1');
  // With a first artwork of its own the layout entered that branch and both drew.
  assert.equal(mockupCompositor(wrap({ artworkUrl: '/assets/a11', secondaryArtworkUrl: '/assets/back' }), undefined, 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(wrap({ secondaryArtworkUrl: '/assets/back', colorArtworks: { red: '/assets/red' } }), undefined, 'front'), MOCKUP_COMPOSITOR);
  // A layout that names no second artwork repeats the first one half a turn away under either renderer.
  assert.equal(mockupCompositor(wrap({}), undefined, 'front'), MOCKUP_COMPOSITOR);
  // The second artwork of a layout that wraps its design around the whole surface never reached the canvas.
  assert.equal(mockupCompositor(wrap({ mode: 'wrap', secondaryArtworkUrl: '/assets/back' }), undefined, 'front'), MOCKUP_COMPOSITOR);
  // A recipe that recorded a compositor was drawn by one that reads the second artwork on its own.
  assert.equal(mockupCompositor(wrap({ secondaryArtworkUrl: '/assets/back' }), 'layers-v2', 'front'), MOCKUP_COMPOSITOR);

  const base = { id: 'image-1', type: 'image', name: 'Thiết kế', visible: true, src: '/assets/a11', ...placement };
  // The flat renderer drew the artwork of an opposed wrap a second time half a turn away, where the compositor
  // repeats the whole zone across the seam, so a stack that matches the flat fields still renders differently.
  assert.equal(mockupCompositor(wrap({ artworkUrl: '/assets/a11', layers: [base] }), undefined, 'front'), 'flat-v1');
  // With a second artwork of its own the layout drew that one on the far side under either renderer.
  assert.equal(mockupCompositor(wrap({ artworkUrl: '/assets/a11', secondaryArtworkUrl: '/assets/back', layers: [base] }), undefined, 'front'), MOCKUP_COMPOSITOR);
});

test('the compositor of a recipe that put text on the product is read back from every release that drew it elsewhere', () => {
  const placement = { x: .2, y: .2, width: .6, height: .6, rotation: 0 };
  const text = overrides => ({ id: 'text-1', type: 'text', name: 'Dòng chữ', visible: true, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, ...placement, ...overrides });
  const withLayers = layers => ({
    catalog: {
      selectedColorId: 'red', selectedSizeId: 's',
      layouts: [{ surfaceId: 'front', artworkUrl: '', placement, layers }],
      typeSnapshot: {
        sizes: [{ id: 's', name: 'Small' }],
        surfaces: [{ id: 'front', name: 'Front', kind: 'flat', widthMm: 300, heightMm: 400, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['front'] }],
      },
    },
  });

  // layers-v4 hands the line to the canvas whole, so the browser kerns it, joins the pairs the font joins and puts a
  // mark on its letter. Every release before it drew the code points one at a time and placed those glyphs elsewhere,
  // whatever the line is aligned to: a recipe that drew text holds an image the compositor no longer draws.
  for (const compositor of ['layers-v1', 'layers-v2', 'layers-v3']) {
    assert.equal(mockupCompositor(withLayers([text()]), compositor, 'front'), compositor);
    assert.equal(mockupCompositor(withLayers([text({ align: 'left' })]), compositor, 'front'), compositor);
    assert.equal(mockupCompositor(withLayers([text({ align: 'right' })]), compositor, 'front'), compositor);
    assert.equal(mockupCompositor(withLayers([text(), text({ id: 'text-2' })]), compositor, 'front'), compositor);
  }
  // A layer that draws no ink has no line the shaping could move.
  assert.equal(mockupCompositor(withLayers([text({ visible: false })]), 'layers-v2', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([text({ text: '' })]), 'layers-v3', 'front'), MOCKUP_COMPOSITOR);
  // The recipe that recorded this release drew the line the way the compositor draws it.
  assert.equal(mockupCompositor(withLayers([text()]), MOCKUP_COMPOSITOR, 'front'), MOCKUP_COMPOSITOR);

  // A line of one code point has no pair to kern, join or ligate and no glyph to carry a mark, so layers-v3 put it
  // where this release puts it: a monogram keeps the mockup it was approved with.
  assert.equal(mockupCompositor(withLayers([text({ text: 'M' })]), 'layers-v3', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([text({ text: 'M\nK' })]), 'layers-v3', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([text({ text: 'M' }), text({ id: 'text-2', text: 'K' })]), 'layers-v3', 'front'), MOCKUP_COMPOSITOR);
  // A second code point on any line of the layer brings back a pair the shaping moves.
  assert.equal(mockupCompositor(withLayers([text({ text: 'MK' })]), 'layers-v3', 'front'), 'layers-v3');
  assert.equal(mockupCompositor(withLayers([text({ text: 'M\nKK' })]), 'layers-v3', 'front'), 'layers-v3');
  assert.equal(mockupCompositor(withLayers([text({ text: 'M' }), text({ id: 'text-2', text: 'KK' })]), 'layers-v3', 'front'), 'layers-v3');
  // Tracking now lands after the last glyph too, the way the stage spaces it, so even one glyph is measured wider.
  assert.equal(mockupCompositor(withLayers([text({ text: 'M', tracking: 8 })]), 'layers-v3', 'front'), 'layers-v3');
  // layers-v2 anchored a left or right aligned line to the edge of its box, which moves a line of any length, but it
  // put a centered line at the same offset this release puts one.
  assert.equal(mockupCompositor(withLayers([text({ text: 'M' })]), 'layers-v2', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([text({ text: 'M', align: 'left' })]), 'layers-v2', 'front'), 'layers-v2');
  assert.equal(mockupCompositor(withLayers([text({ text: 'M', align: 'right' })]), 'layers-v2', 'front'), 'layers-v2');
  assert.equal(mockupCompositor(withLayers([text({ text: 'MK' })]), 'layers-v2', 'front'), 'layers-v2');
  assert.equal(mockupCompositor(withLayers([text({ text: 'M', tracking: 8 })]), 'layers-v2', 'front'), 'layers-v2');
  // layers-v1 painted the glyphs that fell outside the box, which no later release draws.
  assert.equal(mockupCompositor(withLayers([text({ text: 'M' })]), 'layers-v1', 'front'), 'layers-v1');

  // layers-v4 shaped the line whole but cleared the tracking on the way to the canvas, so it drew a tracked line tight
  // inside the width it had measured with that tracking. An untracked line it drew where this release draws it.
  assert.equal(mockupCompositor(withLayers([text()]), 'layers-v4', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([text({ text: 'M' })]), 'layers-v4', 'front'), MOCKUP_COMPOSITOR);
  assert.equal(mockupCompositor(withLayers([text({ tracking: 8 })]), 'layers-v4', 'front'), 'layers-v4');
  assert.equal(mockupCompositor(withLayers([text({ text: 'M', tracking: 8 })]), 'layers-v4', 'front'), 'layers-v4');
  assert.equal(mockupCompositor(withLayers([text(), text({ id: 'text-2', tracking: 8 })]), 'layers-v4', 'front'), 'layers-v4');
  // A tracked layer that puts no ink on the product drew nothing the tracking could have moved.
  assert.equal(mockupCompositor(withLayers([text({ tracking: 8, visible: false })]), 'layers-v4', 'front'), MOCKUP_COMPOSITOR);
});

test('catalog validation refuses a layer stack the compositor cannot draw', async () => {
  const type = createProductType('tshirt', 'layer-tee', 'Layer tee');
  const product = createCatalogProduct(type, design(), {
    id: 'layer-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id],
  });
  const placement = { x: .2, y: .2, width: .6, height: .3, rotation: 0 };
  const image = { id: 'layer-image', type: 'image', name: 'Thiết kế', visible: true, locked: false, src: '/assets/a11', ...placement };
  const text = {
    id: 'layer-text', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning',
    font: 'Be Vietnam Pro', weight: 600, sizePt: 24, color: '#111111', align: 'center', tracking: 0, ...placement,
  };
  const withLayers = layers => {
    const next = structuredClone(product);
    next.catalog.layouts[0].layers = layers;
    return next;
  };
  const stacked = withLayers([image, text]);
  assert.equal(validateCatalogProduct(stacked), stacked);

  // The renderer indexes the list and reads the keys of each entry, so anything that merely counts like a stack
  // reaches the compositor and throws in the middle of a draw.
  assert.throws(() => validateCatalogProduct(withLayers({ length: 1 })), /layer/i);
  assert.throws(() => validateCatalogProduct(withLayers([null])), /layer/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...image, type: 'shape' }])), /type/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...image, id: '' }])), /id/i);
  assert.throws(() => validateCatalogProduct(withLayers([image, { ...text, id: image.id }])), /unique/i);
  for (const key of ['x', 'y', 'width', 'height', 'rotation']) {
    assert.throws(() => validateCatalogProduct(withLayers([{ ...image, [key]: undefined }])), /placement/i);
    assert.throws(() => validateCatalogProduct(withLayers([{ ...image, [key]: 'near the top' }])), /placement/i);
  }
  assert.throws(() => validateCatalogProduct(withLayers([{ ...image, width: 0 }])), /placement/i);

  // A source of its own scheme, or one that names another host while looking like a path, makes the renderer fetch
  // off the machine the moment a saved layout is drawn.
  for (const src of ['https://attacker.example/art.png', 'javascript:alert(1)', '//attacker.example/art.png', ' javascript:alert(1)', 'blob:http://localhost/id']) {
    assert.throws(() => validateCatalogProduct(withLayers([{ ...image, src }])), /origin/i, `a layer source of ${src} is refused`);
  }
  assert.throws(() => validateCatalogProduct(withLayers([{ ...image, src: 42 }])), /source/i);
  // What the studio itself stores keeps working: an uploaded asset, a supported data URL and a relative path.
  for (const src of ['', '/assets/a11', 'dark-ink.png', 'data:image/png;base64,AA==']) {
    assert.equal(validateCatalogProduct(withLayers([{ ...image, src }])).catalog.layouts[0].layers[0].src, src);
  }

  assert.throws(() => validateCatalogProduct(withLayers([{ ...text, text: 42 }])), /text/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...text, font: '' }])), /font/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...text, weight: 500 }])), /weight/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...text, sizePt: 0 }])), /size/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...text, color: 'red' }])), /color/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...text, align: 'justify' }])), /alignment/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...text, tracking: Number.NaN }])), /tracking/i);
  assert.throws(() => validateCatalogProduct(withLayers([{ ...image, visible: 'yes' }])), /visible/i);

  // The endpoint stores the record, so the stack has to be refused there rather than at the first draw.
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  await app.store.upsert('productTypes', type);
  let response = await api(app, '/api/records/products', {
    method: 'POST', body: JSON.stringify(withLayers([{ ...image, src: 'https://attacker.example/art.png' }])),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /origin/i);
  response = await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(withLayers({ length: 1 })) });
  assert.equal(response.status, 400);
  assert.equal(await app.store.get('products', product.id), null);
  response = await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(stacked) });
  assert.equal(response.status, 200);
  await app.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

for (const field of ['colors', 'sizes']) {
  test(`ready type rejects duplicate trimmed enabled ${field} names but draft and disabled options remain editable`, () => {
    const type = createProductType('tshirt', `duplicate-${field}`);
    type[field][1].name = ` ${type[field][0].name} `;
    assert.throws(() => validateProductType(type), new RegExp(`unique ${field === 'colors' ? 'color' : 'size'} names.*trimming`));
    const draft = {...type, status: 'draft'};
    assert.equal(validateProductType(draft), draft);
    const key = field === 'colors' ? 'colorId' : 'sizeId';
    type.combinations.forEach(combination => {if (combination[key] === type[field][1].id) combination.enabled = false;});
    assert.equal(validateProductType(type), type);
    type.combinations.find(combination => combination[key] === type[field][1].id).enabled = true;
    assert.throws(() => validateProductType(type), /unique.*names/);
    type[field][1].name = type[field][0].name.toLowerCase();
    if (type[field][1].name === type[field][0].name) type[field][1].name = type[field][0].name.toUpperCase();
    assert.equal(validateProductType(type), type, 'Shopify preflight trims labels but does not case-fold them');
  });
}

function zeroPriceLegacy(price, status) {
  return {id: 'legacy-zero', title: 'Saved zero-price shirt', kind: 'tshirt', color: '#123456', price,
    artworkUrl: '/assets/approved-art', placement: {x: .1, y: .2, width: .5, height: .4, rotation: 0},
    sizes: ['S', 'M'], mockupIds: ['approved-zero'], createdAt: '2026-09-12T00:00:00.000Z', status};
}

for (const price of [0, .004]) {
  for (const status of ['draft', 'ready', 'synced']) {
    test(`startup migrates legacy ${status} price ${price} to draft without changing prices or approved mockups`, async t => {
      const dataDir = await tempDir();
      const store = await createStorage({dataDir});
      const legacy = zeroPriceLegacy(price, status);
      const mockup = {id: 'approved-zero', productId: legacy.id, status: 'approved', imageUrl: '/assets/saved-image', recipe: {version: 2, productSnapshot: {artworkUrl: legacy.artworkUrl, placement: legacy.placement}}};
      await store.upsert('products', legacy);
      await store.upsert('mockups', mockup);
      await store.close();
      let app = await startServer({dataDir});
      t.after(async () => {await app.close().catch(() => {}); await fs.rm(dataDir, {recursive: true, force: true});});
      const once = await (await api(app, '/api/state')).json();
      const product = once.products.find(item => item.id === legacy.id);
      const type = once.productTypes.find(item => item.id === product.catalog.typeId);
      assert.equal(product.status, 'draft');
      assert.equal(type.status, 'draft');
      assert.equal(product.price, price);
      assert.ok(product.catalog.variants.every(variant => variant.price === price));
      assert.ok(type.sizes.every(size => size.price === price));
      assert.equal(validateProductType(type), type);
      assert.equal(validateCatalogProduct(product), product);
      assert.deepEqual(once.mockups.find(item => item.id === mockup.id), mockup);
      await app.close();
      app = await startServer({dataDir});
      const twice = await (await api(app, '/api/state')).json();
      assert.deepEqual(twice.products.find(item => item.id === legacy.id), product);
      assert.deepEqual(twice.mockups.find(item => item.id === mockup.id), mockup);
      assert.equal(twice.productTypes.length, once.productTypes.length);
      assert.equal(twice.designs.length, once.designs.length);
    });
  }
  test(`partial migration retries a persisted invalid ready legacy type with price ${price}`, async t => {
    const dataDir = await tempDir();
    const store = await createStorage({dataDir});
    t.after(async () => {await store.close(); await fs.rm(dataDir, {recursive: true, force: true});});
    const legacy = zeroPriceLegacy(price, 'ready');
    const invalid = createProductType('tshirt', `legacy-${legacy.id}`);
    invalid.legacyProductId = legacy.id;
    invalid.sizes.forEach(size => {size.price = price;});
    invalid.material = 'Preserve persisted type edits';
    await store.upsert('products', legacy);
    await store.upsert('productTypes', invalid);
    const backup = {id: 'catalog-v1', createdAt: '2026-09-12T00:00:00.000Z', products: [legacy], mockups: []};
    await store.upsert('catalogBackups', backup);
    assert.throws(() => validateProductType(invalid), /positive sale price/);
    await migrateCatalog(store);
    const repaired = await store.get('productTypes', invalid.id);
    const migrated = await store.get('products', legacy.id);
    assert.deepEqual(repaired, {...invalid, status: 'draft'});
    assert.equal(migrated.catalog.typeId, invalid.id);
    assert.equal(migrated.status, 'draft');
    assert.equal(migrated.price, price);
    assert.ok(migrated.catalog.variants.every(variant => variant.price === price));
    assert.equal(validateCatalogProduct(migrated), migrated);
    await migrateCatalog(store);
    assert.deepEqual(await store.get('products', legacy.id), migrated);
    assert.deepEqual(await store.get('productTypes', invalid.id), repaired);
    assert.deepEqual(await store.get('catalogBackups', 'catalog-v1'), backup);
  });
}

test('legacy duplicate size labels migrate as draft rather than breaking startup under ready validation', async t => {
  const dataDir = await tempDir();
  const store = await createStorage({dataDir});
  t.after(async () => {await store.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const legacy = {...zeroPriceLegacy(20, 'ready'), sizes: ['S', ' S ']};
  await store.upsert('products', legacy);
  await migrateCatalog(store);
  const product = await store.get('products', legacy.id);
  assert.equal(product.status, 'draft');
  assert.equal(product.catalog.typeSnapshot.status, 'draft');
  assert.deepEqual(product.sizes, legacy.sizes);
  assert.equal(validateCatalogProduct(product), product);
});

test('migration draft support does not allow regular creation from an unready product type', () => {
  const type = createProductType('tshirt', 'unready-zero-type');
  type.status = 'draft';
  type.sizes.forEach(size => {size.price = 0;});
  assert.equal(validateProductType(type), type);
  assert.throws(() => createCatalogProduct(type, design(), {id: 'must-not-create'}), /Product type must be ready/);
});
