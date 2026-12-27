import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createCatalogProduct,
  createProductType,
  createSeedProductTypes,
  migrateCatalog,
  productHasInk,
  validateCatalogProduct,
  validateProductType,
} from '../shared/catalog.mjs';
import {
  NEW_PRODUCT_KINDS,
  NEW_PRODUCT_PROFILES,
  PRODUCT_KINDS,
  WRAP_PRODUCT_KINDS,
} from '../shared/product-kinds.mjs';
import { startServer } from '../server/index.mjs';
import { createStorage } from '../server/storage.mjs';
import { NEW_PRINT_CALIBRATION } from '../shared/product-print-calibration.mjs';
import { PRINT_SURFACE_DIMENSIONS, PRINT_ZONES, fitPrintCanvasToZone, mapPlacementToPrintZone } from '../src/editor/geometry.mjs';

const expectedKinds = [
  'tshirt', 'sweatshirt', 'hoodie', 'mug', 'tote', 'poster',
  'pillow', 'blanket', 'tumbler', 'water-bottle', 'mousepad', 'notebook',
  'phone-case', 'cap', 'apron', 'towel', 'doormat', 'coaster', 'canvas',
  'ornament', 'cosmetic-pouch',
  'backpack', 'socks', 'calendar', 'bucket-hat', 'pet-bowl',
  'pet-food-mat', 'garden-kneeling-pad', 'guitar-strap', 'saddle-cover', 'oven-mitt',
  'luggage-strap', 'dice-tray', 'burp-cloth', 'seat-belt-pad', 'bath-mat',
  'book-sleeve', 'yoga-mat', 'picnic-blanket', 'pen-holder', 'camera-neck-strap',
  'needle-case', 'sleep-mask', 'wine-tote', 'golf-towel', 'key-rack',
  'tree-skirt', 'slide-sandals', 'scrunchie', 'wall-clock', 'laundry-hamper',
];

function design(kind) {
  return {
    id: `design-${kind}`,
    title: `Design ${kind}`,
    imageUrl: '/samples/sunrise.png',
    createdAt: '2026-09-22T00:00:00.000Z',
    tags: [],
    version: 1,
  };
}

async function api(app, pathname, options = {}) {
  return fetch(`http://127.0.0.1:${app.port}${pathname}`, {
    ...options,
    headers: {'content-type': 'application/json', ...(options.headers || {})},
  });
}

test('all registered product kinds create valid types and products from registry profiles', () => {
  assert.deepEqual(PRODUCT_KINDS, expectedKinds);
  assert.deepEqual(createSeedProductTypes().map(type => type.id), expectedKinds.map(kind => `generic-${kind}`));
  assert.equal(NEW_PRODUCT_KINDS.length, expectedKinds.length - 6);

  for (const kind of PRODUCT_KINDS) {
    const type = createProductType(kind, `type-${kind}`);
    assert.equal(validateProductType(type), type);
    const product = createCatalogProduct(type, design(kind), {id: `product-${kind}`});
    assert.equal(validateCatalogProduct(product), product);
    assert.equal(productHasInk(product), true);
    assert.deepEqual(product.catalog.typeSnapshot, type);
    assert.deepEqual(product.catalog.layouts.map(layout => layout.surfaceId), type.surfaces.map(surface => surface.id));
    assert.equal(product.catalog.variants.length, type.combinations.filter(combination => combination.enabled).length);
    assert.equal(product.catalog.variants.every(variant => variant.enabled), true);

    const profile = NEW_PRODUCT_PROFILES[kind];
    if (!profile) continue;
    assert.match(type.description, /minh họa/i);
    assert.match(type.description, /nhà cung cấp/i);
    assert.equal(type.sizeLabel, profile.sizeLabel || 'Size');
    assert.deepEqual(type.sizes.map(size => size.name), profile.sizes);

    if (profile.wrap) {
      assert.equal(type.surfaces.length, 1);
      assert.equal(type.surfaces[0].kind, 'wrap');
      assert.deepEqual(type.surfaces[0].views, ['front', 'back']);
    } else {
      if(['backpack','slide-sandals'].includes(kind))assert.deepEqual(type.surfaces.map(surface=>surface.views[0]),['front','front']);
      else if(kind==='calendar')assert.deepEqual(type.surfaces.map(surface=>surface.views[0]),Array(13).fill('front'));
      else assert.deepEqual(type.surfaces.map(surface => surface.views[0]), profile.views);
      assert.equal(type.surfaces.every(surface => surface.kind === 'flat'), true);
    }
  }

  const phoneCase = createProductType('phone-case', 'type-phone-case');
  assert.equal(phoneCase.sizes[0].name, 'Mẫu generic');
  assert.doesNotMatch(`${phoneCase.title} ${phoneCase.description} ${phoneCase.sizes[0].name}`, /iphone|samsung|pixel/i);
});

test('geometry covers every registered kind and derives new zones and dimensions from shared data', () => {
  assert.deepEqual(Object.keys(PRINT_ZONES), PRODUCT_KINDS);
  assert.deepEqual(Object.keys(PRINT_SURFACE_DIMENSIONS), PRODUCT_KINDS);
  const full = {x: 0, y: 0, width: 1, height: 1, rotation: 0};

  for (const kind of NEW_PRODUCT_KINDS) {
    const profile = NEW_PRODUCT_PROFILES[kind];
    assert.deepEqual(PRINT_SURFACE_DIMENSIONS[kind], {width: profile.surface[0], height: profile.surface[1]});
    const calibration = NEW_PRINT_CALIBRATION[kind];
    assert.ok(calibration, `${kind} requires shared print calibration`);
    for (const view of profile.views) {
      const quad = calibration[view].quad;
      const expected = {
        x: Math.min(...quad.map(point => point.x)),
        y: Math.min(...quad.map(point => point.y)),
        width: Math.max(...quad.map(point => point.x)) - Math.min(...quad.map(point => point.x)),
        height: Math.max(...quad.map(point => point.y)) - Math.min(...quad.map(point => point.y)),
      };
      assert.deepEqual(PRINT_ZONES[kind][view], expected);
      assert.deepEqual(mapPlacementToPrintZone(kind, view, full), {...expected, rotation: 0});
      const fitted = fitPrintCanvasToZone(kind, view, 4 / 3);
      assert.ok(fitted.x >= expected.x && fitted.y >= expected.y);
      assert.ok(fitted.x + fitted.width <= expected.x + expected.width + 1e-6);
      assert.ok(fitted.y + fitted.height <= expected.y + expected.height + 1e-6);
      const physicalAspect = (fitted.width * profile.surface[0]) / (fitted.height * profile.surface[1]);
      assert.ok(Math.abs(physicalAspect - 4 / 3) < 1e-5, `${kind} preserves physical output aspect`);
    }
  }
});

test('seed migration adds only missing kinds and preserves existing records on repeat', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-studio-seed-expansion-'));
  const store = await createStorage({dataDir});
  t.after(async () => {
    await store.close();
    await fs.rm(dataDir, {recursive: true, force: true});
  });

  for (const kind of expectedKinds.slice(0, 6)) {
    const type = createProductType(kind, `generic-${kind}`);
    if (kind === 'tshirt') type.title = 'Edited before expansion';
    await store.upsert('productTypes', type);
  }
  const product = createCatalogProduct(createProductType('tshirt', 'custom-type'), design('tshirt'), {id: 'existing-product'});
  const mockup = {id: 'existing-mockup', productId: product.id, imageUrl: '/assets/existing', createdAt: '2026-09-22T00:00:00.000Z', status: 'approved'};
  await store.upsert('products', product);
  await store.upsert('mockups', mockup);

  await migrateCatalog(store);
  await migrateCatalog(store);

  const types = await store.list('productTypes');
  assert.deepEqual(types.map(type => type.id).sort(), expectedKinds.map(kind => `generic-${kind}`).sort());
  assert.equal((await store.get('productTypes', 'generic-tshirt')).title, 'Edited before expansion');
  assert.deepEqual(await store.get('products', product.id), product);
  assert.deepEqual(await store.get('mockups', mockup.id), mockup);
});

test('wrap products share one surface and initialize both preview sides', () => {
  assert.deepEqual(WRAP_PRODUCT_KINDS, ['mug', 'tumbler', 'water-bottle', 'pet-bowl']);
  for (const kind of WRAP_PRODUCT_KINDS) {
    const type = createProductType(kind, `type-${kind}`);
    const product = createCatalogProduct(type, design(kind), {id: `product-${kind}`});
    assert.equal(product.catalog.layouts.length, 1);
    assert.equal(product.catalog.layouts[0].mode, 'single');
    assert.deepEqual(product.catalog.layouts[0].placement, {x: .1, y: .2, width: .3, height: .6, rotation: 0});
    assert.equal(product.backArtworkUrl, design(kind).imageUrl);
    assert.deepEqual(product.backPlacement, product.catalog.layouts[0].placement);
  }
});

test('one-sided types omit a back layout and an optional blank back does not block ink readiness', () => {
  for (const kind of NEW_PRODUCT_KINDS.filter(kind => NEW_PRODUCT_PROFILES[kind].views.length === 1)) {
    const product = createCatalogProduct(createProductType(kind, `type-${kind}`), design(kind), {id: `product-${kind}`});
    assert.equal(product.catalog.layouts.length,product.catalog.typeSnapshot.surfaces.length);
    assert.ok(product.catalog.typeSnapshot.surfaces.every(surface=>surface.views.length===1&&surface.views[0]==='front'));
    assert.equal(product.catalog.layouts.length,kind==='calendar'?13:['backpack','slide-sandals'].includes(kind)?2:1);
  }

  const twoSided = createCatalogProduct(createProductType('pillow', 'type-pillow'), design('pillow'), {id: 'product-pillow'});
  assert.equal(twoSided.catalog.layouts.find(layout => layout.surfaceId === 'back').artworkUrl, '');
  assert.equal(productHasInk(twoSided), true);
  twoSided.catalog.layouts.find(layout => layout.surfaceId === 'front').artworkUrl = '';
  assert.equal(productHasInk(twoSided), false);
});

test('server saves every new kind through product type and product validation', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-studio-product-expansion-'));
  const app = await startServer({dataDir});
  t.after(async () => {
    await app.close();
    await fs.rm(dataDir, {recursive: true, force: true});
  });

  for (const kind of NEW_PRODUCT_KINDS) {
    const type = createProductType(kind, `custom-${kind}`);
    let response = await api(app, '/api/records/productTypes', {method: 'POST', body: JSON.stringify(type)});
    assert.equal(response.status, 200, `${kind} product type`);
    const savedType = await response.json();
    const product = createCatalogProduct(savedType, design(kind), {id: `saved-${kind}`});
    // Match the editor's save payload, which carries physical print dimensions.
    // Large textile profiles must remain inside the API/canvas export limit.
    const surface = savedType.surfaces[0];
    product.exportWidth = Math.round(surface.widthMm * surface.dpi / 25.4);
    product.exportHeight = Math.round(surface.heightMm * surface.dpi / 25.4);
    assert.ok(product.exportWidth <= 16000 && product.exportHeight <= 16000, `${kind} export dimensions`);
    response = await api(app, '/api/records/products', {method: 'POST', body: JSON.stringify(product)});
    assert.equal(response.status, 200, `${kind} product`);
    assert.equal((await response.json()).kind, kind);
  }

  const bridgeProduct = {
    id: 'bridge-tumbler', title: 'Bridge tumbler', kind: 'tumbler', color: '#ffffff', price: 29,
    placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0},
    createdAt: '2026-09-22T00:00:00.000Z', status: 'ready',
    slots: [{id: 'name', label: 'Name', type: 'text', required: true, x: .2, y: .3, width: .6, height: .2, fontSize: 30, maxLength: 20}],
  };
  const bridgeResponse = await api(app, '/api/customize/admin/import-publish', {
    method: 'POST', body: JSON.stringify({product: bridgeProduct, assets: {}}),
  });
  assert.equal(bridgeResponse.status, 201, await bridgeResponse.text());
});

test('needle case print areas preserve physical scale and clear the closure on each cover', async () => {
  const type = createSeedProductTypes().find(item => item.id === 'generic-needle-case');
  const spec = JSON.parse(await fs.readFile(new URL('../scripts/product-templates/specs/needle-case.json', import.meta.url), 'utf8'));
  assert.equal(type.combinations.filter(item => item.enabled).length, 3);
  for (const surface of type.surfaces) {
    const [view] = surface.views;
    const {left, top, right, bottom} = spec.views[view].printQuad;
    assert.deepEqual(PRINT_ZONES[type.kind][view], {x: left, y: top, width: right - left, height: bottom - top});
    assert.ok(Math.abs((right - left) / (bottom - top) - surface.widthMm / surface.heightMm) < 1e-6);
    assert.ok(view === 'front' ? right < .62 : left > .28);
  }
});
