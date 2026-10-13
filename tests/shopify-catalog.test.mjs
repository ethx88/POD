import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, createCatalogProduct, createProductType, migrateCatalog} from '../shared/catalog.mjs';
import {layoutWithLayers} from '../shared/print-layout.mjs';
import {syncShopifyProduct as actualSyncShopifyProduct} from '../server/shopify.mjs';
import {catalogMockupVariants, mockupDrawsInk} from '../shared/mockup-readiness.mjs';

const nativeFetch = globalThis.fetch;
function syncShopifyProduct(owner, product, storage, options) {
  storage.seedProduct(product);
  return actualSyncShopifyProduct(owner, product, storage, options);
}

function fakeStorage(records = {}) {
  const values = new Map(Object.entries(records));
  let epoch = 0;
  const mark = collection => {if (['products', 'mockups', 'remoteMaps'].includes(collection)) epoch++;};
  const fixtureMedia = new Map(Object.values(records).flatMap(record => Object.values(record?.mediaIdsByAsset || {}).map(id => [id, {id, status: 'READY'}])));
  return {
    mutationVersion: () => epoch,
    seedProduct(product) {const key = `products:${product.id}`;if (JSON.stringify(values.get(key)) !== JSON.stringify(product)) {values.set(key, structuredClone(product));mark('products');}},
    async commitProductMapping(record, expectedMapping, product, {expectedMutationVersion}) {
      if (epoch !== expectedMutationVersion || JSON.stringify(values.get(`products:${product.id}`)) !== JSON.stringify(product)
        || JSON.stringify(values.get(`remoteMaps:${record.id}`) || null) !== JSON.stringify(expectedMapping || null)) throw Object.assign(new Error('Sync checkpoint conflict'), {code: 'REVISION_CONFLICT'});
      const saved = structuredClone(record);values.set(`remoteMaps:${record.id}`, saved);mark('remoteMaps');return {record: structuredClone(saved), mutationVersion: epoch};
    },
    fixtureMedia,
    async get(collection, id) { return values.get(`${collection}:${id}`) || null; },
    async list(collection) { return [...values.entries()].filter(([key]) => key.startsWith(`${collection}:`)).map(([, value]) => value); },
    async upsert(collection, value) { values.set(`${collection}:${value.id}`, structuredClone(value));mark(collection);return structuredClone(value); },
    async upsertSnapshot(collection, value, expected) {
      const key = `${collection}:${value.id}`;
      if (JSON.stringify(values.get(key)) !== JSON.stringify(expected)) throw Object.assign(new Error('Snapshot conflict'), {code: 'REVISION_CONFLICT'});
      values.set(key, structuredClone(value));mark(collection);return structuredClone(value);
    },
    async getSecret(kind, id) { return values.get(`secret:${kind}:${id}`) || null; },
    async assetById(id) { return values.get(`asset:${id}`) || null; }
  };
}

// These fixtures declare their existing checkpoint images as live Shopify product media.
function fixtureMediaFetch(storage, transport) {
  return async (url, options) => {
    const request = options?.body && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    if (request.query?.includes('PodStudioProductMedia')) return Response.json({data: {product: {media: {nodes: [...storage.fixtureMedia.values()], pageInfo: {hasNextPage: false}}}}});
    const response = await transport(url, options);
    if (request.query) {
      const value = await response.clone().json();
      for (const media of value.data?.productCreateMedia?.media || []) storage.fixtureMedia.set(media.id, media);
      if (value.data?.node?.id && value.data.node.status) storage.fixtureMedia.set(value.data.node.id, value.data.node);
    }
    return response;
  };
}

function catalogProduct(overrides = {}) {
  const variants = overrides.variants || [
    {id: 'variant-red-s', colorId: 'red', sizeId: 's', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Small', sku: 'RED-S', enabled: true, cost: 8, price: 20},
    {id: 'variant-blue-s', colorId: 'blue', sizeId: 's', colorName: 'Blue', colorHex: '#0000ff', sizeName: 'Small', sku: 'BLUE-S', enabled: false, cost: 9, price: 21}
  ];
  return {
    id: 'catalog-product', title: 'Catalog shirt', description: '', tags: [], price: 20,
    kind: 'tshirt', color: '#ff0000', artworkUrl: '/assets/a11',
    placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0},
    createdAt: '2026-09-13T00:00:00Z', sizes: ['legacy-size'], status: 'ready', mockupIds: ['mockup-red'],
    catalog: {
      version: 1, typeId: 'type-1', typeRevision: 1, designVersion: 1,
      selectedColorId: 'red', selectedSizeId: 's', layouts: [{surfaceId: 'front', artworkUrl: '/assets/a11', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}}], variants,
      typeSnapshot: {
        id: 'type-1', title: 'Shirt', kind: 'tshirt', description: '', material: 'Cotton',
        status: 'ready', revision: 1, createdAt: '2026-09-13T00:00:00Z', updatedAt: '2026-09-13T00:00:00Z',
        currency: overrides.currency || 'USD', sizeLabel: overrides.sizeLabel || 'Size',
        colors: [{id: 'red', name: 'Red', hex: '#ff0000', code: 'RED'}, {id: 'blue', name: 'Blue', hex: '#0000ff', code: 'BLUE'}],
        sizes: [{id: 's', name: 'Small', cost: 8, price: 20}],
        combinations: [
          {colorId: 'red', sizeId: 's', enabled: true},
          {colorId: 'blue', sizeId: 's', enabled: false}
        ],
        surfaces: [{id: 'front', name: 'Front', kind: 'flat', widthMm: 300, heightMm: 400, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['front']}],
        templateKind: 'tshirt', templateRevision: 'native-alpha-v4', defaultBackground: '#ffffff'
      }
    },
    ...overrides
  };
}

function withCatalog(overrides = {}) {
  const base = catalogProduct();
  return {
    ...base,
    ...overrides,
    catalog: {
      ...base.catalog,
      ...(overrides.catalog || {}),
      typeSnapshot: {
        ...base.catalog.typeSnapshot,
        ...(overrides.catalog?.typeSnapshot || {})
      },
      variants: overrides.catalog?.variants || base.catalog.variants
    }
  };
}

async function mediaFixture(t, {colorId = 'red'} = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-shopify-catalog-'));
  const assetPath = path.join(directory, 'approved.webp');
  await sharp({create: {width: 2, height: 2, channels: 4, background: '#cc2233'}}).webp().toFile(assetPath);
  t.after(async () => { globalThis.fetch = nativeFetch; await fs.rm(directory, {recursive: true, force: true}); });
  const snapshot = withCatalog();
  snapshot.catalog.selectedColorId = colorId;
  return {
    'mockups:mockup-red': {
      id: 'mockup-red', productId: 'catalog-product', imageUrl: '/assets/a55', status: 'approved',
      templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: snapshot}
    },
    'asset:a55': {id: 'a55', name: 'approved.webp', mimeType: 'image/webp', path: assetPath}
  };
}

test('catalog sync rejects a store currency mismatch before any Shopify mutation', async t => {
  const media = await mediaFixture(t);
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) {
      return Response.json({data: {shop: {currencyCode: 'CAD'}}});
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage),
    error => error.status === 400 && /USD/.test(error.message) && /CAD/.test(error.message)
  );
  assert.equal(operations.some(query => /^\s*mutation\b/.test(query)), false);
  assert.equal(await storage.get('remoteMaps', 'store-1:catalog-product'), null);
});

test('new wrap kind keeps its local snapshot and capacity option through Shopify preflight', async t => {
  const type = createProductType('water-bottle', 'water-bottle-type');
  const product = createCatalogProduct(type, {
    id: 'water-bottle-design', title: 'Bottle art', imageUrl: '/assets/a11',
    createdAt: '2026-09-22T00:00:00.000Z', tags: [], version: 1,
  }, {id: 'catalog-product'});
  product.status = 'ready';
  product.mockupIds = ['mockup-red'];
  const media = await mediaFixture(t);
  media['mockups:mockup-red'].templateRecipe.product = structuredClone(product);
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: product.id,
      remoteId: 'gid://shopify/Product/1', remoteUpdatedAt: '2026-09-22T00:00:00Z',
    },
  });
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: 'gid://shopify/Product/1', title: product.title, descriptionHtml: '', tags: [], status: 'DRAFT',
      handle: 'pod-studio-catalog-product', updatedAt: '2026-09-22T00:00:00Z',
      options: [
        {id: 'color', name: 'Color', optionValues: [{id: 'white', name: 'Trắng'}]},
        {id: 'size', name: 'Size', optionValues: [{id: '500ml', name: '500 ml'}]},
      ],
      variants: {nodes: [], pageInfo: {hasNextPage: false, endCursor: null}},
    }}});
    throw new Error('mutation must not run');
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 409 && /Color, Dung tích/.test(error.message),
  );
  assert.notEqual(product.catalog.typeSnapshot, type, 'product keeps an independent type object');
  assert.deepEqual(product.catalog.typeSnapshot, type);
  assert.deepEqual(product.catalog.typeSnapshot.surfaces, [{
    id: 'wrap', name: 'Quanh thân', kind: 'wrap', widthMm: 210, heightMm: 140,
    dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['front', 'back'],
  }]);
  assert.equal(operations.some(query => /^\s*mutation\b/.test(query)), false);
});

test('catalog sync blocks an unsafe legacy remote option migration without recreating variants', async t => {
  const media = await mediaFixture(t);
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z'
    }
  });
  const waits = [];
  storage.shopifyRequestWait = async milliseconds => { waits.push(milliseconds); };
  let currencyReads = 0;
  const mutations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (/^\s*mutation\b/.test(body.query)) mutations.push(body);
    if (body.query.includes('PodStudioShopCurrency')) {
      currencyReads += 1;
      if (currencyReads === 1) return Response.json({errors: 'temporary'}, {status: 503});
      return Response.json({data: {shop: {currencyCode: 'USD'}}});
    }
    if (body.query.includes('PodStudioRemoteProduct')) {
      return Response.json({data: {product: {
        id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT',
        handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
        options: [{id: 'gid://shopify/ProductOption/size', name: 'Size', optionValues: [{id: 'gid://shopify/ProductOptionValue/s', name: 'Small'}]}],
        variants: {nodes: [{id: 'gid://shopify/ProductVariant/1', price: '20.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Size', value: 'Small'}]}], pageInfo: {hasNextPage: false}}
      }}});
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage),
    error => error.status === 409 && /Color/.test(error.message) && /option/i.test(error.message)
  );
  assert.deepEqual(mutations, []);
  assert.deepEqual(waits, [250]);
  assert.equal((await storage.get('remoteMaps', mapId)).remoteId, 'gid://shopify/Product/1');
});

test('catalog sync keeps local variant IDs across renames and updates only enabled variants with SKU and cost', async t => {
  const media = await mediaFixture(t);
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
      mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/red'},
      catalogMediaAssignments: {'webp-v1:a55': {mediaId: 'gid://shopify/MediaImage/red', colorId: 'red', variantIds: ['gid://shopify/ProductVariant/red-s']}},
      catalogVariantIds: {
        'variant-red-s': 'gid://shopify/ProductVariant/red-s'
      }
    }
  });
  let redName = 'Crimson';
  let redPrice = '19.00';
  let redSku = 'OLD-RED';
  let redCost = '7.00';
  let remoteUpdatedAt = '2026-09-13T00:00:00Z';
  const mutations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) {
      return Response.json({data: {product: {
        id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT',
        handle: 'pod-studio-catalog-product', updatedAt: remoteUpdatedAt,
        options: [
          {id: 'gid://shopify/ProductOption/color', name: 'Color', optionValues: [
            {id: 'gid://shopify/ProductOptionValue/red', name: redName},
            {id: 'gid://shopify/ProductOptionValue/blue', name: 'Blue'}
          ]},
          {id: 'gid://shopify/ProductOption/size', name: 'Size', optionValues: [{id: 'gid://shopify/ProductOptionValue/s', name: 'Small'}]}
        ],
        variants: {nodes: [
          {id: 'gid://shopify/ProductVariant/red-s', price: redPrice, inventoryPolicy: 'CONTINUE', selectedOptions: [{name: 'Color', value: redName}, {name: 'Size', value: 'Small'}], inventoryItem: {sku: redSku, unitCost: {amount: redCost, currencyCode: 'USD'}}}
        ], pageInfo: {hasNextPage: false, endCursor: 'end'}}
      }}});
    }
    if (/^\s*mutation\b/.test(body.query)) mutations.push(body);
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: 'Catalog shirt', status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioCatalogOptionValues')) return Response.json({data: {productOptionUpdate: {userErrors: []}}});
    if (body.query.includes('PodStudioCatalogVariantUpdate')) {
      assert.deepEqual(body.variables.variants, [{
        id: 'gid://shopify/ProductVariant/red-s', price: '20.00', inventoryPolicy: 'CONTINUE',
        optionValues: [{optionName: 'Color', name: 'Red'}, {optionName: 'Size', name: 'Small'}],
        inventoryItem: {sku: 'RED-S', cost: '8.00'}
      }]);
      redName = 'Red';
      redPrice = '20.00';
      redSku = 'RED-S';
      redCost = '8.00';
      return Response.json({data: {productVariantsBulkUpdate: {productVariants: [{id: 'gid://shopify/ProductVariant/red-s'}], userErrors: []}}});
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage);
  assert.equal(mutations.some(item => item.query.includes('PodStudioVariantDelete')), false);
  assert.equal(mutations.some(item => item.query.includes('PodStudioCatalogVariantCreate')), false);
  const mapping = await storage.get('remoteMaps', mapId);
  assert.deepEqual(mapping.catalogVariantIds, {
    'variant-red-s': 'gid://shopify/ProductVariant/red-s'
  });
  assert.match(mapping.remoteFingerprint, /^owned-v2:[0-9a-f]{64}$/);
  assert.equal(mapping.syncInProgress, false);

  remoteUpdatedAt = '2026-09-13T00:00:01Z';
  redCost = '9.00';
  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage),
    error => error.status === 409 && /changed remotely/.test(error.message)
  );
});

test('catalog sync follows remote variant pagination before resolving a local variant mapping', async t => {
  const media = await mediaFixture(t);
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
      mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/red'},
      catalogMediaAssignments: {'webp-v1:a55': {mediaId: 'gid://shopify/MediaImage/red', colorId: 'red', variantIds: ['gid://shopify/ProductVariant/red-s']}},
      catalogVariantIds: {'variant-red-s': 'gid://shopify/ProductVariant/red-s'}
    }
  });
  let secondPageReads = 0;
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) {
      const secondPage = body.variables.variantsAfter === 'variant-cursor-1';
      if (secondPage) secondPageReads += 1;
      return Response.json({data: {product: {
        id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT',
        handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
        options: [
          {id: 'gid://shopify/ProductOption/color', name: 'Color', optionValues: [{id: 'color-red', name: 'Red'}, {id: 'color-blue', name: 'Blue'}]},
          {id: 'gid://shopify/ProductOption/size', name: 'Size', optionValues: [{id: 'size-s', name: 'Small'}]}
        ],
        variants: secondPage ? {
          nodes: [{id: 'gid://shopify/ProductVariant/red-s', price: '20.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: 'Small'}]}],
          pageInfo: {hasNextPage: false, endCursor: 'variant-cursor-2'}
        } : {
          nodes: [],
          pageInfo: {hasNextPage: true, endCursor: 'variant-cursor-1'}
        }
      }}});
    }
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: 'Catalog shirt', status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioCatalogVariantUpdate')) return Response.json({data: {productVariantsBulkUpdate: {productVariants: [{id: 'gid://shopify/ProductVariant/red-s'}], userErrors: []}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage);
  assert.equal(secondPageReads, 3, 'conflict check, variant sync and final fingerprint each read all pages');
});

test('catalog sync associates an approved mockup with every enabled variant of its snapshot color', async t => {
  const media = await mediaFixture(t);
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
      mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/red'},
      catalogVariantIds: {'variant-red-s': 'gid://shopify/ProductVariant/red-s'}
    }
  });
  const mediaMutations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT',
      handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
      options: [
        {id: 'color', name: 'Color', optionValues: [{id: 'red', name: 'Red'}]},
        {id: 'size', name: 'Size', optionValues: [{id: 'small', name: 'Small'}]}
      ],
      variants: {nodes: [{id: 'gid://shopify/ProductVariant/red-s', price: '20.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: 'Small'}]}], pageInfo: {hasNextPage: false, endCursor: 'end'}}
    }}});
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: 'Catalog shirt', status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioCatalogVariantUpdate')) return Response.json({data: {productVariantsBulkUpdate: {productVariants: [{id: 'gid://shopify/ProductVariant/red-s'}], userErrors: []}}});
    if (body.query.includes('PodStudioCatalogAppendMedia')) {
      mediaMutations.push(body);
      return Response.json({data: {productVariantAppendMedia: {userErrors: []}}});
    }
    if (body.query.includes('PodStudioCatalogFeaturedMedia')) {
      mediaMutations.push(body);
      return Response.json({data: {productVariantsBulkUpdate: {userErrors: []}}});
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage);
  assert.deepEqual(mediaMutations.map(item => item.variables), [
    {productId: 'gid://shopify/Product/1', variantMedia: [{variantId: 'gid://shopify/ProductVariant/red-s', mediaIds: ['gid://shopify/MediaImage/red']}]},
    {productId: 'gid://shopify/Product/1', variants: [{id: 'gid://shopify/ProductVariant/red-s', mediaId: 'gid://shopify/MediaImage/red'}]}
  ]);
  assert.deepEqual((await storage.get('remoteMaps', mapId)).catalogMediaAssignments, {
    'webp-v1:a55': {mediaId: 'gid://shopify/MediaImage/red', colorId: 'red', variantIds: ['gid://shopify/ProductVariant/red-s']}
  });
});

test('catalog sync maps created variants by returned option values and omits unknown cost', async t => {
  const media = await mediaFixture(t);
  const mapId = 'store-1:catalog-product';
  const product = withCatalog({catalog: {
    variants: [
      {id: 'variant-red-s', colorId: 'red', sizeId: 's', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Small', sku: 'RED-S', enabled: true, cost: 8, price: 20},
      {id: 'variant-blue-s', colorId: 'blue', sizeId: 's', colorName: 'Blue', colorHex: '#0000ff', sizeName: 'Small', sku: 'BLUE-S', enabled: true, cost: null, price: 21}
    ],
    typeSnapshot: {combinations: [
      {colorId: 'red', sizeId: 's', enabled: true},
      {colorId: 'blue', sizeId: 's', enabled: true}
    ]}
  }});
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
      mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/red'},
      catalogMediaAssignments: {'webp-v1:a55': {mediaId: 'gid://shopify/MediaImage/red', colorId: 'red', variantIds: ['gid://shopify/ProductVariant/red-s']}}
    }
  });
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT',
      handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
      options: [
        {id: 'color', name: 'Color', optionValues: [{id: 'red', name: 'Red'}, {id: 'blue', name: 'Blue'}]},
        {id: 'size', name: 'Size', optionValues: [{id: 'small', name: 'Small'}]}
      ],
      variants: {nodes: [], pageInfo: {hasNextPage: false, endCursor: 'end'}}
    }}});
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: 'Catalog shirt', status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioCatalogVariantCreate')) {
      assert.deepEqual(body.variables.variants, [
        {price: '20.00', optionValues: [{optionName: 'Color', name: 'Red'}, {optionName: 'Size', name: 'Small'}], inventoryItem: {sku: 'RED-S', cost: '8.00'}},
        {price: '21.00', optionValues: [{optionName: 'Color', name: 'Blue'}, {optionName: 'Size', name: 'Small'}], inventoryItem: {sku: 'BLUE-S'}}
      ]);
      return Response.json({data: {productVariantsBulkCreate: {productVariants: [
        {id: 'gid://shopify/ProductVariant/blue-s', selectedOptions: [{name: 'Color', value: 'Blue'}, {name: 'Size', value: 'Small'}]},
        {id: 'gid://shopify/ProductVariant/red-s', selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: 'Small'}]}
      ], userErrors: []}}});
    }
    if (body.query.includes('PodStudioCatalogAppendMedia')) return Response.json({data: {productVariantAppendMedia: {userErrors: []}}});
    if (body.query.includes('PodStudioCatalogFeaturedMedia')) return Response.json({data: {productVariantsBulkUpdate: {userErrors: []}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  assert.deepEqual((await storage.get('remoteMaps', mapId)).catalogVariantIds, {
    'variant-red-s': 'gid://shopify/ProductVariant/red-s',
    'variant-blue-s': 'gid://shopify/ProductVariant/blue-s'
  });
});

test('catalog sync enforces the Shopify color by size variant limit before transport', async t => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  const colors = Array.from({length: 2049}, (_, index) => ({id: `color-${index}`, name: `Color ${index}`, hex: '#000000', code: `C${index}`}));
  const variants = colors.map((color, index) => ({
    id: `variant-${index}`, colorId: color.id, sizeId: 's', colorName: color.name, colorHex: color.hex,
    sizeName: 'Small', sku: `SKU-${index}`, enabled: true, cost: null, price: 20
  }));
  const product = withCatalog({catalog: {
    variants,
    typeSnapshot: {
      colors,
      combinations: colors.map(color => ({colorId: color.id, sizeId: 's', enabled: true}))
    }
  }});
  const storage = fakeStorage({'secret:store:store-1': 'token'});
  globalThis.fetch = fixtureMediaFetch(storage, async () => { throw new Error('transport must not run'); });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /2048/.test(error.message)
  );
});

test('catalog sync accepts only explicitly approved mockups, never ready as a substitute', async t => {
  const media = await mediaFixture(t);
  media['mockups:mockup-red'].status = 'ready';
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = fixtureMediaFetch(storage, async () => { throw new Error('transport must not run'); });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage),
    error => error.status === 400 && /approved/i.test(error.message)
  );
});

test('catalog sync applies independent store title, description, currency and variant prices without mutating the product', async t => {
  const media = await mediaFixture(t);
  const product = withCatalog({storeOverrides: {
    'store-us': {title: 'US Catalog shirt', description: '<p>US listing</p>', currency: 'USD', prices: {'variant-red-s': 22}},
    'store-ca': {title: 'CA Catalog shirt', description: '<p>CA listing</p>', currency: 'CAD', prices: {'variant-red-s': 30}}
  }});
  const original = structuredClone(product);
  const mapping = storeId => ({
    id: `${storeId}:catalog-product`, storeId, productId: 'catalog-product', remoteId: `gid://shopify/Product/${storeId}`,
    remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
    mediaIdsByAsset: {'webp-v1:a55': `gid://shopify/MediaImage/${storeId}`},
    catalogVariantIds: {'variant-red-s': `gid://shopify/ProductVariant/${storeId}-red-s`},
    catalogMediaAssignments: {'webp-v1:a55': {mediaId: `gid://shopify/MediaImage/${storeId}`, colorId: 'red', variantIds: [`gid://shopify/ProductVariant/${storeId}-red-s`]}}
  });
  const storage = fakeStorage({
    'secret:store:store-us': 'token-us', 'secret:store:store-ca': 'token-ca', ...media,
    'remoteMaps:store-us:catalog-product': mapping('store-us'),
    'remoteMaps:store-ca:catalog-product': mapping('store-ca')
  });
  const observed = new Map();
  globalThis.fetch = fixtureMediaFetch(storage, async (url, options) => {
    const body = JSON.parse(options.body);
    const storeId = String(url).includes('us.myshopify.com') ? 'store-us' : 'store-ca';
    if (body.query.includes('PodStudioShopCurrency')) {
      return Response.json({data: {shop: {currencyCode: storeId === 'store-us' ? 'USD' : 'CAD'}}});
    }
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: `gid://shopify/Product/${storeId}`, title: observed.get(storeId)?.title || product.title,
      descriptionHtml: observed.get(storeId)?.description || product.description || '', tags: [], status: 'DRAFT',
      handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
      options: [{id: 'color', name: 'Color', optionValues: [{id: 'red', name: 'Red'}]}, {id: 'size', name: 'Size', optionValues: [{id: 'small', name: 'Small'}]}],
      variants: {nodes: [{
        id: `gid://shopify/ProductVariant/${storeId}-red-s`, price: String(observed.get(storeId)?.price || 20), inventoryPolicy: 'DENY',
        selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: 'Small'}],
        inventoryItem: {sku: 'RED-S', unitCost: {amount: '8.00', currencyCode: storeId === 'store-us' ? 'USD' : 'CAD'}}
      }], pageInfo: {hasNextPage: false, endCursor: 'end'}}
    }}});
    if (body.query.includes('PodStudioProductUpdate')) {
      observed.set(storeId, {...observed.get(storeId), title: body.variables.product.title, description: body.variables.product.descriptionHtml});
      return Response.json({data: {productUpdate: {product: {id: `gid://shopify/Product/${storeId}`, title: body.variables.product.title, status: 'DRAFT'}, userErrors: []}}});
    }
    if (body.query.includes('PodStudioCatalogVariantUpdate')) {
      observed.set(storeId, {...observed.get(storeId), price: body.variables.variants[0].price});
      return Response.json({data: {productVariantsBulkUpdate: {productVariants: [{id: `gid://shopify/ProductVariant/${storeId}-red-s`}], userErrors: []}}});
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await syncShopifyProduct({id: 'store-us', domain: 'us.myshopify.com'}, product, storage);
  await syncShopifyProduct({id: 'store-ca', domain: 'ca.myshopify.com'}, product, storage);
  assert.deepEqual(observed, new Map([
    ['store-us', {title: 'US Catalog shirt', description: '<p>US listing</p>', price: '22.00'}],
    ['store-ca', {title: 'CA Catalog shirt', description: '<p>CA listing</p>', price: '30.00'}]
  ]));
  assert.deepEqual(product, original);
});

test('foreign-currency store override requires an explicit price for every enabled variant before transport', async t => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  const product = withCatalog({
    storeOverrides: {'store-ca': {currency: 'CAD', prices: {'variant-red-s': 30}}},
    catalog: {
      variants: [
        {id: 'variant-red-s', colorId: 'red', sizeId: 's', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Small', sku: 'RED-S', enabled: true, cost: 8, price: 20},
        {id: 'variant-blue-s', colorId: 'blue', sizeId: 's', colorName: 'Blue', colorHex: '#0000ff', sizeName: 'Small', sku: 'BLUE-S', enabled: true, cost: 9, price: 21}
      ],
      typeSnapshot: {combinations: [
        {colorId: 'red', sizeId: 's', enabled: true},
        {colorId: 'blue', sizeId: 's', enabled: true}
      ]}
    }
  });
  const storage = fakeStorage({'secret:store:store-ca': 'token'});
  globalThis.fetch = fixtureMediaFetch(storage, async () => { throw new Error('transport must not run'); });

  await assert.rejects(
    syncShopifyProduct({id: 'store-ca', domain: 'ca.myshopify.com'}, product, storage),
    error => error.status === 400 && /variant-blue-s/.test(error.message) && /CAD/.test(error.message)
  );
});

test('catalog sync rejects an approved mockup after its visual layout changes before transport', async t => {
  const media = await mediaFixture(t);
  const product = withCatalog();
  product.catalog.layouts[0].placement = {x: .1, y: .2, width: .6, height: .6, rotation: 0};
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = fixtureMediaFetch(storage, async () => { throw new Error('transport must not run'); });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /visual/i.test(error.message) && /mockup-red/.test(error.message)
  );
});

test('catalog sync detaches only its prior variant media association before a color reassignment', async t => {
  const media = await mediaFixture(t);
  const product = withCatalog({catalog: {
    variants: [
      {id: 'variant-red-s', colorId: 'red', sizeId: 's', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Small', sku: 'RED-S', enabled: true, cost: 8, price: 20},
      {id: 'variant-blue-s', colorId: 'blue', sizeId: 's', colorName: 'Blue', colorHex: '#0000ff', sizeName: 'Small', sku: 'BLUE-S', enabled: true, cost: 9, price: 21}
    ],
    typeSnapshot: {combinations: [
      {colorId: 'red', sizeId: 's', enabled: true},
      {colorId: 'blue', sizeId: 's', enabled: true}
    ]}
  }});
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
      mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/shared'},
      catalogVariantIds: {
        'variant-red-s': 'gid://shopify/ProductVariant/red-s',
        'variant-blue-s': 'gid://shopify/ProductVariant/blue-s'
      },
      catalogMediaAssignments: {'webp-v1:a55': {
        mediaId: 'gid://shopify/MediaImage/shared', colorId: 'blue', variantIds: ['gid://shopify/ProductVariant/blue-s']
      }}
    }
  });
  const associationMutations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT', handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
      options: [{id: 'color', name: 'Color', optionValues: [{id: 'red', name: 'Red'}, {id: 'blue', name: 'Blue'}]}, {id: 'size', name: 'Size', optionValues: [{id: 'small', name: 'Small'}]}],
      variants: {nodes: [
        {id: 'gid://shopify/ProductVariant/red-s', price: '20.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: 'Small'}]},
        {id: 'gid://shopify/ProductVariant/blue-s', price: '21.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Blue'}, {name: 'Size', value: 'Small'}]}
      ], pageInfo: {hasNextPage: false, endCursor: 'end'}}
    }}});
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: 'Catalog shirt', status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioCatalogVariantUpdate')) return Response.json({data: {productVariantsBulkUpdate: {productVariants: [], userErrors: []}}});
    if (body.query.includes('PodStudioCatalogDetachMedia')) {
      associationMutations.push(body);
      return Response.json({data: {productVariantDetachMedia: {userErrors: []}}});
    }
    if (body.query.includes('PodStudioCatalogAppendMedia')) {
      associationMutations.push(body);
      return Response.json({data: {productVariantAppendMedia: {userErrors: []}}});
    }
    if (body.query.includes('PodStudioCatalogFeaturedMedia')) {
      associationMutations.push(body);
      return Response.json({data: {productVariantsBulkUpdate: {userErrors: []}}});
    }
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  assert.deepEqual(associationMutations.map(item => item.variables), [
    {productId: 'gid://shopify/Product/1', variantMedia: [{variantId: 'gid://shopify/ProductVariant/blue-s', mediaIds: ['gid://shopify/MediaImage/shared']}]},
    {productId: 'gid://shopify/Product/1', variantMedia: [{variantId: 'gid://shopify/ProductVariant/red-s', mediaIds: ['gid://shopify/MediaImage/shared']}]},
    {productId: 'gid://shopify/Product/1', variants: [{id: 'gid://shopify/ProductVariant/red-s', mediaId: 'gid://shopify/MediaImage/shared'}]}
  ]);
  assert.deepEqual((await storage.get('remoteMaps', mapId)).catalogMediaAssignments, {
    'webp-v1:a55': {mediaId: 'gid://shopify/MediaImage/shared', colorId: 'red', variantIds: ['gid://shopify/ProductVariant/red-s']}
  });
});

test('catalog sync blocks an approved mockup that was composited before the layer revision', async t => {
  const media = await mediaFixture(t);
  const layers = [{id: 'layer-1', type: 'text', text: 'Slow morning', font: 'Inter', weight: 600, sizePt: 24, color: '#111111', align: 'center', x: .2, y: .2, width: .6, height: .2, rotation: 0}];
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = layers;
  const product = withCatalog();
  product.catalog.layouts[0].layers = layers;
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /older visual layout/.test(error.message)
  );
});

test('catalog sync blocks an approved mug mockup from the retired cylinder projection', async t => {
  const media = await mediaFixture(t);
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.kind = 'mug';
  approved.catalog.typeSnapshot.templateKind = 'mug';
  approved.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  const product = withCatalog({kind: 'mug', catalog: {typeSnapshot: {templateKind: 'mug', surfaces: [WRAP_SURFACE]}}});
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = shopFetch([]);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /older visual layout/.test(error.message)
  );
});

test('catalog sync accepts an approved mug mockup from the current cylinder projection', async t => {
  const media = await mediaFixture(t);
  const recipe = media['mockups:mockup-red'].templateRecipe;
  recipe.projection = MOCKUP_PROJECTION;
  recipe.product.kind = 'mug';
  recipe.product.catalog.typeSnapshot.templateKind = 'mug';
  recipe.product.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  const product = withCatalog({kind: 'mug', catalog: {typeSnapshot: {templateKind: 'mug', surfaces: [WRAP_SURFACE]}}});
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'the current mug projection passes the visual preflight');
});

test('catalog sync accepts a layered mockup once its recipe records the current compositor', async t => {
  const media = await mediaFixture(t);
  const layers = [{id: 'layer-1', type: 'text', text: 'Slow morning', font: 'Inter', weight: 600, sizePt: 24, color: '#111111', align: 'center', x: .2, y: .2, width: .6, height: .2, rotation: 0}];
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = layers;
  const product = withCatalog();
  product.catalog.layouts[0].layers = layers;
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a matching compositor lets the sync move past the visual preflight');
});

test('catalog sync keeps an approved layered mockup after a nonvisual layer edit', async t => {
  const media = await mediaFixture(t);
  const layer = {id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = [layer];
  const product = withCatalog();
  // Renaming, locking and re-keying a layer changes nothing composeLayers draws.
  product.catalog.layouts[0].layers = [{...layer, id: 'layer-renamed', name: 'Tiêu đề', locked: true}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a nonvisual layer edit keeps the approved mockup');
});

test('catalog sync blocks an approved layered mockup once the text color changes', async t => {
  const media = await mediaFixture(t);
  const layer = {id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = [layer];
  const product = withCatalog();
  product.catalog.layouts[0].layers = [{...layer, color: '#ff0000'}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /older visual layout/.test(error.message)
  );
});

test('catalog sync keeps an approved layered mockup when only an unselected color artwork changes', async t => {
  const media = await mediaFixture(t);
  const layer = {id: 'layer-1', type: 'image', name: 'Thiết kế', visible: true, locked: false, src: '/assets/a11', x: .2, y: .2, width: .6, height: .6, rotation: 0};
  const approved = media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0];
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  approved.colorArtworks = {red: '/assets/red'};
  approved.layers = [layer];
  const product = withCatalog();
  // The selected color still renders /assets/red, so swapping the default source leaves the printed pixels alone.
  product.catalog.layouts[0].colorArtworks = {red: '/assets/red'};
  product.catalog.layouts[0].artworkUrl = '/assets/a77';
  product.catalog.layouts[0].layers = [{...layer, src: '/assets/a77'}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'the fingerprint follows the artwork the selected color renders');
});

test('catalog sync keeps an approved layered mockup after a blank text layer moves', async t => {
  const media = await mediaFixture(t);
  const drawn = {id: 'layer-1', type: 'image', name: 'Ảnh nền', visible: true, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  const blank = {id: 'layer-2', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: '   ', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = [drawn, blank];
  const product = withCatalog();
  // composeLayers draws nothing for a text of whitespace, so moving and restyling it leaves the pixels alone.
  product.catalog.layouts[0].layers = [{...blank, x: .4, y: .5, sizePt: 40, font: 'Playfair Display'}, drawn];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'only the layers that draw ink reach the fingerprint');
});

test('catalog sync keeps an approved layered mockup after a hidden layer moves in the list', async t => {
  const media = await mediaFixture(t);
  const drawn = {id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  const hidden = {id: 'layer-2', type: 'image', name: 'Ảnh nền', visible: false, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = [drawn, hidden];
  const product = withCatalog();
  // composeLayers skips a hidden layer, so reordering and moving one draws exactly the same pixels.
  product.catalog.layouts[0].layers = [{...hidden, x: .4, y: .5, rotation: 30}, drawn];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'only the drawn layers reach the fingerprint');
});

test('catalog sync keeps an approved layered mockup after the hidden base image moves', async t => {
  const media = await mediaFixture(t);
  const drawn = {id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  const hidden = {id: 'layer-2', type: 'image', name: 'Ảnh nền', visible: false, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  const approved = media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0];
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0] = layoutWithLayers(approved, [drawn, hidden]);
  const product = withCatalog();
  // The editor keeps the legacy artwork URL and placement of a layout in sync with its first image layer, even
  // when that layer is hidden. Moving one therefore rewrites both fields while composeLayers skips the layer and
  // draws exactly the same pixels, so the approved mockup has to survive the edit.
  const moved = layoutWithLayers(product.catalog.layouts[0], [drawn, {...hidden, src: '/assets/a22', x: .4, y: .5, rotation: 30}]);
  product.catalog.layouts[0] = moved;
  assert.notDeepEqual(moved.placement, media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].placement,
    'the legacy placement of the layout follows the hidden layer');
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'the layer list is authoritative, so the legacy fields leave the fingerprint');
});

test('catalog sync keeps an approved mockup after the last layer that draws nothing leaves a blank layout', async t => {
  const media = await mediaFixture(t);
  const hidden = {id: 'layer-1', type: 'image', name: 'Ảnh nền', visible: false, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  const approved = media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0];
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0] = {...approved, artworkUrl: '', layers: [hidden]};
  const product = withCatalog();
  // A stack of one hidden layer draws the plain product, and so does the empty stack the deletion leaves: the
  // layout resolves no flat artwork for the fallback to draw either. Neither render puts a pixel on the mockup,
  // so the approval survives the deletion.
  product.catalog.layouts[0] = {...product.catalog.layouts[0], artworkUrl: '', layers: []};
  await assertBlankSupplementaryMedia(media, product, 'an empty stack with no flat artwork renders what a blank stack renders');
});

async function assertBlankSupplementaryMedia(media, product, pixelEquivalenceMessage, {complementaryBack = true} = {}) {
  const blank = media['mockups:mockup-red'];
  const enabledIds = product.catalog.variants.filter(variant => variant.enabled).map(variant => variant.id);
  assert.deepEqual(catalogMockupVariants(blank, product).variantIds, enabledIds, pixelEquivalenceMessage);
  assert.equal(mockupDrawsInk(blank, product), false);
  const operations = [];
  globalThis.fetch = shopFetch(operations);
  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, fakeStorage({'secret:store:store-1': 'token', ...media})),
    error => error.status === 400 && /mockup có thiết kế/.test(error.message),
    'pixel-equivalent blank approval alone cannot unlock sync'
  );
  assert.deepEqual(operations, [], 'blank-only rejection occurs before Shopify transport');
  if (!complementaryBack) return;

  const backLayout = {surfaceId: 'back', artworkUrl: '/assets/back-design', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}};
  for (const snapshot of [product, blank.templateRecipe.product]) {
    snapshot.catalog.typeSnapshot.surfaces.push(structuredClone(BACK_SURFACE));
    snapshot.catalog.layouts.push(structuredClone(backLayout));
  }
  const inkedPath = path.join(path.dirname(media['asset:a55'].path), 'inked-back.webp');
  await sharp({create: {width: 2, height: 2, channels: 4, background: '#1122cc'}}).webp().toFile(inkedPath);
  media['asset:a56'] = {id: 'a56', name: 'inked-back.webp', mimeType: 'image/webp', path: inkedPath};
  const inked = {...blank, id: 'mockup-inked-back', imageUrl: '/assets/a56', templateRecipe: {...blank.templateRecipe, view: 'back', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(product)}};
  media['mockups:mockup-inked-back'] = inked;
  product.mockupIds = [...product.mockupIds, inked.id];
  assert.equal(mockupDrawsInk(inked, product), true);
  assert.deepEqual(catalogMockupVariants(blank, product).variantIds, enabledIds, pixelEquivalenceMessage);
  assert.deepEqual(catalogMockupVariants(inked, product).variantIds, enabledIds);
  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, fakeStorage({'secret:store:store-1': 'token', ...media})),
    /Unexpected operation:/,
    'a genuine current inked approval lets the blank image remain supplementary media'
  );
  assert.ok(operations.length > 1, pixelEquivalenceMessage);
}

const BACK_SURFACE = {id: 'back', name: 'Back', kind: 'flat', widthMm: 300, heightMm: 400, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['back']};
const WRAP_SURFACE = {id: 'front', name: 'Wrap', kind: 'wrap', widthMm: 220, heightMm: 95, dpi: 300, safeInsetMm: 5, handleGapMm: 20, views: ['front']};

function shopFetch(operations) {
  return async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  };
}

test('catalog sync keeps an approved front mockup after a back layout changes', async t => {
  const media = await mediaFixture(t);
  const front = {id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  const back = {...front, id: 'layer-2', text: 'Mặt sau'};
  const backLayout = layers => ({surfaceId: 'back', artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, layers});
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  approved.catalog.typeSnapshot.surfaces = [...approved.catalog.typeSnapshot.surfaces, BACK_SURFACE];
  approved.catalog.layouts = [{...approved.catalog.layouts[0], layers: [front]}, backLayout([back])];
  const product = withCatalog();
  // The front recipe renders the front layout alone, so a design that only exists on the back cannot reach its
  // pixels and cannot make the approved image stale.
  product.catalog.typeSnapshot.surfaces = [...product.catalog.typeSnapshot.surfaces, BACK_SURFACE];
  product.catalog.layouts = [{...product.catalog.layouts[0], layers: [front]}, backLayout([{...back, text: 'Dòng khác', x: .5, sizePt: 40}])];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'each saved image tracks the surface it rendered');
});

test('catalog sync keeps an approved wrap mockup after a dormant secondary placement changes', async t => {
  const media = await mediaFixture(t);
  const layer = {id: 'layer-1', type: 'image', name: 'Ảnh nền', visible: true, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  const wrapLayout = secondaryPlacement => ({surfaceId: 'front', artworkUrl: '/assets/a11', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, mode: 'opposed', secondaryPlacement, layers: [layer]});
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  approved.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  approved.catalog.layouts = [wrapLayout({x: .7, y: .2, width: .3, height: .3, rotation: 0})];
  const product = withCatalog();
  // Without a second artwork the opposed wrap repeats the composited layers half a turn away and never reads a
  // secondary placement, so the stored one is dormant and changing it draws exactly the same pixels.
  product.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  product.catalog.layouts = [wrapLayout({x: .1, y: .8, width: .2, height: .2, rotation: 45})];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a placement the renderer never reads leaves the fingerprint');
});

test('catalog sync blocks an approved wrap mockup once a drawn secondary placement moves', async t => {
  const media = await mediaFixture(t);
  const layer = {id: 'layer-1', type: 'image', name: 'Ảnh nền', visible: true, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  const wrapLayout = secondaryPlacement => ({surfaceId: 'front', artworkUrl: '/assets/a11', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, mode: 'opposed', secondaryArtworkUrl: '/assets/a22', secondaryPlacement, layers: [layer]});
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  approved.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  approved.catalog.layouts = [wrapLayout({x: .7, y: .2, width: .3, height: .3, rotation: 0})];
  const product = withCatalog();
  // The second artwork of the wrap does read its placement, so moving that one repaints the back of the mug.
  product.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  product.catalog.layouts = [wrapLayout({x: .1, y: .8, width: .2, height: .2, rotation: 45})];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = shopFetch([]);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    /older visual layout/
  );
});

test('catalog sync blocks an approved layered mockup once a hidden layer becomes visible', async t => {
  const media = await mediaFixture(t);
  const drawn = {id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  const hidden = {id: 'layer-2', type: 'image', name: 'Ảnh nền', visible: false, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = [drawn, hidden];
  const product = withCatalog();
  product.catalog.layouts[0].layers = [drawn, {...hidden, visible: true}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /older visual layout/.test(error.message)
  );
});

test('legacy catalog migration can reuse a visually identical approved legacy snapshot with one color', async t => {
  const media = await mediaFixture(t);
  delete media['mockups:mockup-red'].templateRecipe.product.catalog;
  const product = withCatalog();
  product.catalog.typeSnapshot.legacyProductId = product.id;
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'CAD'}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /USD/.test(error.message) && /CAD/.test(error.message)
  );
  assert.equal(operations.length, 1, 'legacy visual preflight reaches the currency check without a Shopify mutation');
});

test('legacy mug migration rejects an approved snapshot from the retired cylinder projection', async t => {
  const media = await mediaFixture(t);
  const recipe = media['mockups:mockup-red'].templateRecipe;
  delete recipe.product.catalog;
  recipe.product.kind = 'mug';
  const product = withCatalog({kind: 'mug', catalog: {typeSnapshot: {templateKind: 'mug'}}});
  product.catalog.typeSnapshot.legacyProductId = product.id;
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = fixtureMediaFetch(storage, async () => { throw new Error('transport must not run'); });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /current catalog visual snapshot/.test(error.message)
  );
});

test('catalog sync blocks before remote writes when a mapped remote variant is now disabled locally', async t => {
  const media = await mediaFixture(t);
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
      mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/red'},
      catalogVariantIds: {
        'variant-red-s': 'gid://shopify/ProductVariant/red-s',
        'variant-blue-s': 'gid://shopify/ProductVariant/blue-s'
      }
    }
  });
  const mutations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (/^\s*mutation\b/.test(body.query)) mutations.push(body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT', handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
      options: [{id: 'color', name: 'Color', optionValues: [{id: 'red', name: 'Red'}, {id: 'blue', name: 'Blue'}]}, {id: 'size', name: 'Size', optionValues: [{id: 'small', name: 'Small'}]}],
      variants: {nodes: [
        {id: 'gid://shopify/ProductVariant/red-s', price: '20.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: 'Small'}]},
        {id: 'gid://shopify/ProductVariant/blue-s', price: '21.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Blue'}, {name: 'Size', value: 'Small'}]}
      ], pageInfo: {hasNextPage: false, endCursor: 'end'}}
    }}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage),
    error => error.status === 409 && /variant-blue-s/.test(error.message) && /tắt|không còn/.test(error.message)
  );
  assert.deepEqual(mutations, []);
  assert.equal((await storage.get('remoteMaps', mapId)).catalogVariantIds['variant-blue-s'], 'gid://shopify/ProductVariant/blue-s');
});

for (const merchantExtra of [false, true]) {
test(`catalog stale mapping ${merchantExtra ? 'blocks an uncovered merchant variant' : 'is cleaned when no uncovered remote variant exists'}`,  async t => {
  const media = await mediaFixture(t);
  const mapId = 'store-1:catalog-product';
  const storage = fakeStorage({
    'secret:store:store-1': 'token', ...media,
    [`remoteMaps:${mapId}`]: {
      id: mapId, storeId: 'store-1', productId: 'catalog-product', remoteId: 'gid://shopify/Product/1',
      remoteUpdatedAt: '2026-09-13T00:00:00Z', mediaAssetIds: ['webp-v1:a55'],
      mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/red'},
      catalogMediaAssignments: {'webp-v1:a55': {mediaId: 'gid://shopify/MediaImage/red', colorId: 'red', variantIds: ['gid://shopify/ProductVariant/red-s']}},
      catalogVariantIds: {
        'variant-red-s': 'gid://shopify/ProductVariant/red-s',
        'variant-blue-s': 'gid://shopify/ProductVariant/already-removed'
      }
    }
  });
  const mutations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: 'gid://shopify/Product/1', title: 'Catalog shirt', descriptionHtml: '', tags: [], status: 'DRAFT', handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
      options: [{id: 'color', name: 'Color', optionValues: [{id: 'red', name: 'Red'}, {id: 'manual', name: 'Merchant Gold'}]}, {id: 'size', name: 'Size', optionValues: [{id: 'small', name: 'Small'}]}],
      variants: {nodes: [
        {id: 'gid://shopify/ProductVariant/red-s', price: '20.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: 'Small'}]},
        ...(merchantExtra ? [{id: 'gid://shopify/ProductVariant/manual', price: '99.00', inventoryPolicy: 'DENY', selectedOptions: [{name: 'Color', value: 'Merchant Gold'}, {name: 'Size', value: 'Small'}]}] : [])
      ], pageInfo: {hasNextPage: false, endCursor: 'end'}}
    }}});
    if (/^\s*mutation\b/.test(body.query)) mutations.push(body);
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: 'Catalog shirt', status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioCatalogVariantUpdate')) return Response.json({data: {productVariantsBulkUpdate: {productVariants: [{id: 'gid://shopify/ProductVariant/red-s'}], userErrors: []}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });

  if (merchantExtra) {
    await assert.rejects(syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage), error => error.status === 409 && /no enabled local catalog mapping/.test(error.message));
    assert.deepEqual(mutations, []);
  } else {
    await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, withCatalog(), storage);
    assert.deepEqual((await storage.get('remoteMaps', mapId)).catalogVariantIds, {'variant-red-s': 'gid://shopify/ProductVariant/red-s'});
  }
  assert.equal(mutations.some(item => item.query.includes('VariantDelete')), false);
  assert.equal(mutations.some(item => JSON.stringify(item.variables).includes('gid://shopify/ProductVariant/manual')), false);
});

}

test('catalog sync keeps an approved mockup after a nonvisual size selection', async t => {
  const media = await mediaFixture(t);
  const sizes = [{id: 's', name: 'Small', cost: 8, price: 20}, {id: 'm', name: 'Medium', cost: 8, price: 22}];
  const variants = colorHex => [
    {id: 'variant-red-s', colorId: 'red', sizeId: 's', colorName: 'Red', colorHex, sizeName: 'Small', sku: 'RED-S', enabled: true, cost: 8, price: 20},
    {id: 'variant-red-m', colorId: 'red', sizeId: 'm', colorName: 'Red', colorHex, sizeName: 'Medium', sku: 'RED-M', enabled: true, cost: 8, price: 22}
  ];
  const combinations = [{colorId: 'red', sizeId: 's', enabled: true}, {colorId: 'red', sizeId: 'm', enabled: true}];
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.typeSnapshot.sizes = sizes;
  approved.catalog.typeSnapshot.combinations = combinations;
  approved.catalog.variants = variants('#ff0000');
  const product = withCatalog({catalog: {selectedSizeId: 'm', variants: variants('#ff0000'), typeSnapshot: {sizes, combinations}}});
  // Neither size overrides the print zone of the front surface and both paint the same color, so the renderer
  // draws the same pixels and Shopify hands the one color mockup to every enabled size.
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a size that repaints nothing leaves the fingerprint');
});

test('catalog sync blocks an approved mockup when no enabled size retains its print zone', async t => {
  const media = await mediaFixture(t);
  const sizes = [
    {id: 's', name: 'Small', cost: 8, price: 20},
    {id: 'm', name: 'Medium', cost: 8, price: 22, surfaceOverrides: {front: {widthMm: 360, heightMm: 460}}}
  ];
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.typeSnapshot.sizes = sizes;
  // Only Medium remains enabled, so the Small approval has no compatible variant to represent.
  const product = withCatalog({catalog: {
    selectedSizeId: 'm',
    variants: [{id: 'variant-red-m', colorId: 'red', sizeId: 'm', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Medium', sku: 'RED-M', enabled: true, cost: 8, price: 22}],
    typeSnapshot: {sizes, combinations: [{colorId: 'red', sizeId: 'm', enabled: true}]}
  }});
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = shopFetch([]);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    /older visual layout/
  );
});

test('catalog sync keeps an approved wrap mockup after the mode of a blank layout changes', async t => {
  const media = await mediaFixture(t);
  const layer = {id: 'layer-1', type: 'image', name: 'Ảnh nền', visible: false, locked: false, src: '/assets/a11', x: .1, y: .1, width: .8, height: .8, rotation: 0};
  const wrapLayout = mode => ({surfaceId: 'front', artworkUrl: '/assets/a11', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, mode, layers: [layer]});
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  approved.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  approved.catalog.layouts = [wrapLayout('single')];
  const product = withCatalog();
  // An opposed wrap repeats what the layers draw, and a hidden layer draws nothing, so there is no second copy
  // for the mode to place anywhere.
  product.catalog.typeSnapshot.surfaces = [WRAP_SURFACE];
  product.catalog.layouts = [wrapLayout('opposed')];
  await assertBlankSupplementaryMedia(media, product, 'a mode with nothing to repeat leaves the fingerprint', {complementaryBack: false});
});

test('catalog sync keeps a front mockup saved before the compositor field when only the back carries layers', async t => {
  const media = await mediaFixture(t);
  const back = {id: 'layer-2', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Mặt sau', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  const backLayout = {surfaceId: 'back', artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, layers: [back]};
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  // The recipe predates the compositor field, so its compositor is guessed from the layouts. Only the layout the
  // front view resolves reached that image, and it carries no layers, so the old and the current renderer draw it
  // the same way and the approval still holds.
  approved.catalog.typeSnapshot.surfaces = [...approved.catalog.typeSnapshot.surfaces, BACK_SURFACE];
  approved.catalog.layouts = [approved.catalog.layouts[0], backLayout];
  const product = withCatalog();
  product.catalog.typeSnapshot.surfaces = [...product.catalog.typeSnapshot.surfaces, BACK_SURFACE];
  product.catalog.layouts = [product.catalog.layouts[0], backLayout];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'layers the recipe never rendered leave its compositor alone');
});

test('catalog sync blocks a layered mockup drawn by a retired compositor', async t => {
  // layers-v5 hands a line to the canvas whole and lets the browser shape it, so every release before layers-v4 placed
  // the glyphs of a line elsewhere whatever that line is aligned to, and layers-v4 cleared the tracking on the way to
  // the canvas. The recipe keeps the version that drew it and the approval retires with it.
  for (const [compositor, align, tracking] of [['layers-v1', 'center', 0], ['layers-v2', 'left', 0], ['layers-v3', 'center', 0], ['layers-v4', 'center', 12]]) {
    const media = await mediaFixture(t);
    const layers = [{id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align, tracking, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0}];
    media['mockups:mockup-red'].templateRecipe.compositor = compositor;
    media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = layers;
    const product = withCatalog();
    product.catalog.layouts[0].layers = layers;
    const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
    globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
      const body = JSON.parse(options.body);
      if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
      throw new Error(`Unexpected operation: ${body.query}`);
    });

    await assert.rejects(
      syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
      error => error.status === 400 && /older visual layout/.test(error.message),
      `${compositor} keeps its approval on a line aligned ${align}`
    );
  }
});

test('catalog sync keeps a layers-v2 mockup whose text layer drew nothing', async t => {
  const media = await mediaFixture(t);
  // Shaping moves the glyphs of a line, and a hidden layer has no line: the compositor leaves the canvas untouched for
  // it under every release, so the version the recipe recorded says nothing about its pixels.
  media['mockups:mockup-red'].templateRecipe.compositor = 'layers-v2';
  const layers = [{id: 'layer-1', type: 'text', name: 'Dòng chữ', visible: false, locked: false, text: 'Slow morning', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0}];
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts[0].layers = layers;
  const product = withCatalog();
  product.catalog.layouts[0].layers = layers;
  await assertBlankSupplementaryMedia(media, product, 'a layer that draws nothing passes the visual preflight under any compositor');
});

test('catalog sync blocks a mockup the flat renderer left plain on an opposed wrap', async t => {
  const media = await mediaFixture(t);
  // The renderer that drew a recipe before the compositor existed reached the second artwork of an opposed wrap only
  // once the layout resolved a first one, so a layout that names the second alone was approved plain. The renderer
  // paints that second artwork on its own now, so the approval holds an image it no longer matches.
  const surfaces = [{id: 'front', name: 'Wrap', kind: 'wrap', widthMm: 200, heightMm: 100, dpi: 300, safeInsetMm: 5, handleGapMm: 0, views: ['front']}];
  const layout = {artworkUrl: '', mode: 'opposed', secondaryArtworkUrl: '/assets/back', layers: []};
  delete media['mockups:mockup-red'].templateRecipe.compositor;
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.typeSnapshot.surfaces = surfaces;
  approved.catalog.layouts = [{...approved.catalog.layouts[0], ...layout}];
  const product = withCatalog();
  product.catalog.typeSnapshot.surfaces = surfaces;
  product.catalog.layouts = [{...product.catalog.layouts[0], ...layout}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = shopFetch([]);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    /older visual layout/
  );
});

test('catalog sync blocks a mockup the flat renderer drew from the artwork of a layout that now carries layers', async t => {
  const media = await mediaFixture(t);
  // The renderer that drew a recipe before the compositor existed read no layer and painted the artwork the layout
  // resolves. The layers that reached this layout put no ink on the product, so the compositor leaves it plain and the
  // approved image is an artwork nothing draws any more.
  const placement = {x: .2, y: .2, width: .6, height: .6, rotation: 0};
  const layers = [{id: 'image-1', type: 'image', name: 'Thiết kế', visible: false, src: '/assets/a11', ...placement}];
  delete media['mockups:mockup-red'].templateRecipe.compositor;
  const layout = {artworkUrl: '/assets/a11', layers};
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.layouts = [{...approved.catalog.layouts[0], ...layout}];
  const product = withCatalog();
  product.catalog.layouts = [{...product.catalog.layouts[0], ...layout}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = shopFetch([]);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    /older visual layout/
  );
});

test('catalog sync keeps an image an override leaves on a layer that draws nothing', async t => {
  const media = await mediaFixture(t);
  // The artwork of a color replaces the source of the base image layer, the first image of the stack. That layer is
  // hidden here, so the source it takes is one no renderer ever painted and the pixels of the recipe never moved.
  const placement = {x: .2, y: .2, width: .6, height: .6, rotation: 0};
  const layers = [
    {id: 'image-1', type: 'image', name: 'Thiết kế', visible: false, src: '/assets/a11', ...placement},
    {id: 'image-2', type: 'image', name: 'Thiết kế phụ', visible: true, src: '/assets/a11', ...placement}
  ];
  media['mockups:mockup-red'].templateRecipe.compositor = 'layers-v1';
  const layout = {artworkUrl: '', layers, colorArtworks: {red: '/assets/red'}};
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.layouts = [{...approved.catalog.layouts[0], ...layout}];
  const product = withCatalog();
  product.catalog.layouts = [{...product.catalog.layouts[0], ...layout}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'an override on a layer that draws nothing passes the visual preflight');
});

test('catalog sync keeps a layerless mockup saved by an earlier compositor', async t => {
  const media = await mediaFixture(t);
  // Only layers reach the compositor, so a recipe whose surface carries none renders the same pixels under every
  // version of it and the version it recorded must not retire the approval.
  media['mockups:mockup-red'].templateRecipe.compositor = 'layers-v2';
  const product = withCatalog();
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a layerless recipe passes the visual preflight whatever compositor it names');
});

test('catalog sync keeps a mockup whose layers draw nothing out of the compositor bump', async t => {
  const media = await mediaFixture(t);
  // The compositor leaves the canvas untouched for a hidden layer and for an image without a source, so a stack made
  // only of those renders the flat artwork under every version of it and must not retire the approval either.
  media['mockups:mockup-red'].templateRecipe.compositor = 'layers-v2';
  const placement = {x: .2, y: .2, width: .6, height: .6, rotation: 0};
  const product = withCatalog({catalog: {layouts: [{
    surfaceId: 'front', artworkUrl: '/assets/a11', placement,
    layers: [
      {id: 'image-1', type: 'image', name: 'Thiết kế', visible: false, src: '/assets/a11', ...placement},
      {id: 'text-1', type: 'text', name: 'Dòng chữ', visible: true, text: '   ', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, ...placement}
    ]
  }]}});
  // The recipe rendered the very stack the product carries now, so only the compositor it named can retire it.
  media['mockups:mockup-red'].templateRecipe.product.catalog.layouts = product.catalog.layouts;
  await assertBlankSupplementaryMedia(media, product, 'a stack that draws no ink passes the visual preflight whatever compositor it names');
});

test('catalog sync keeps an approved back mockup after a size override resizes the front surface', async t => {
  const media = await mediaFixture(t);
  const back = {id: 'layer-2', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Mặt sau', font: 'Inter', weight: 600, color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .2, width: .6, height: .2, rotation: 0};
  const backLayout = {surfaceId: 'back', artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, layers: [back]};
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  media['mockups:mockup-red'].templateRecipe.view = 'back';
  media['mockups:mockup-red'].templateRecipe.compositor = MOCKUP_COMPOSITOR;
  approved.catalog.typeSnapshot.surfaces = [...approved.catalog.typeSnapshot.surfaces, BACK_SURFACE];
  approved.catalog.layouts = [approved.catalog.layouts[0], backLayout];
  const product = withCatalog();
  product.catalog.typeSnapshot.surfaces = [...product.catalog.typeSnapshot.surfaces, BACK_SURFACE];
  product.catalog.layouts = [product.catalog.layouts[0], backLayout];
  // A size override resizes the front surface alone, and syncCatalogProduct copies that surface into the export
  // fields of the product. The back mockup is rendered from the back surface, which never moved, so those fields
  // must not reach the fingerprint of a back recipe.
  product.exportWidth = 4000;
  product.exportHeight = 5200;
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a back recipe reads the size of the surface it rendered');
});

test('catalog sync retires an approved mockup once the flat artwork a layoutless surface draws is replaced', async t => {
  const media = await mediaFixture(t);
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  // Without a layout on the surface it resolves, the renderer draws the flat artwork of the product and its
  // placement. Those fields then hold every pixel of the mockup, so replacing the artwork after an approval must
  // retire the image instead of letting the preflight upload the one drawn from the artwork before it.
  approved.catalog.layouts = [];
  approved.artworkUrl = '/assets/a11';
  const product = withCatalog();
  product.catalog.layouts = [];
  product.artworkUrl = '/assets/a22';
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = fixtureMediaFetch(storage, async () => { throw new Error('transport must not run'); });

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /visual/i.test(error.message) && /mockup-red/.test(error.message)
  );
});

test('catalog sync keeps an approved mockup a layoutless surface drew from an unchanged flat artwork', async t => {
  const media = await mediaFixture(t);
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.layouts = [];
  approved.artworkUrl = '/assets/a11';
  const product = withCatalog();
  product.catalog.layouts = [];
  product.artworkUrl = '/assets/a11';
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a flat artwork that never moved leaves the approval standing');
});

test('catalog sync keeps an approved mockup of images saved by an earlier compositor', async t => {
  const media = await mediaFixture(t);
  const placement = {x: .2, y: .2, width: .6, height: .6, rotation: 0};
  const image = {id: 'layer-1', type: 'image', name: 'Thiết kế', visible: true, locked: false, src: '/assets/a11', ...placement};
  // Every release of the compositor so far changed how it draws text and nothing else, so a stack of images alone
  // holds the pixels it was approved with whatever version drew it.
  media['mockups:mockup-red'].templateRecipe.compositor = 'layers-v1';
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.layouts = [{...approved.catalog.layouts[0], artworkUrl: '', layers: [image]}];
  const product = withCatalog();
  product.catalog.layouts = [{...product.catalog.layouts[0], artworkUrl: '', layers: [image]}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = shopFetch(operations);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => !/older visual layout/.test(error.message)
  );
  assert.ok(operations.length > 1, 'a stack without text passes the visual preflight whatever compositor it names');
});

test('catalog sync retires an image a color override reached after the compositor that drew it', async t => {
  const media = await mediaFixture(t);
  const placement = {x: .2, y: .2, width: .6, height: .6, rotation: 0};
  const image = {id: 'layer-1', type: 'image', name: 'Thiết kế', visible: true, locked: false, src: '/assets/a11', ...placement};
  // The source of the base image layer did move inside layers-v1: the artwork of the selected color took it over.
  // A recipe recorded there drew the source stored on the layer, which is not the image the renderer draws now.
  media['mockups:mockup-red'].templateRecipe.compositor = 'layers-v1';
  const layout = {artworkUrl: '', layers: [image], colorArtworks: {red: '/assets/red'}};
  const approved = media['mockups:mockup-red'].templateRecipe.product;
  approved.catalog.layouts = [{...approved.catalog.layouts[0], ...layout}];
  const product = withCatalog();
  product.catalog.layouts = [{...product.catalog.layouts[0], ...layout}];
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  globalThis.fetch = shopFetch([]);

  await assert.rejects(
    syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    /older visual layout/
  );
});


async function sizeMediaSyncFixture(t, {sameGeometry = false, mediumMockup = false, sharedAsset = false, staleAssignment = false} = {}) {
  const media = await mediaFixture(t);
  const variants = [
    {id: 'variant-red-s', colorId: 'red', sizeId: 's', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Small', sku: 'RED-S', enabled: true, cost: 8, price: 20},
    {id: 'variant-red-m', colorId: 'red', sizeId: 'm', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Medium', sku: 'RED-M', enabled: true, cost: 8, price: 22},
    {id: 'variant-red-l', colorId: 'red', sizeId: 'l', colorName: 'Red', colorHex: '#ff0000', sizeName: 'Large', sku: 'RED-L', enabled: false, cost: 8, price: 24}
  ];
  const sizes = [
    {id: 's', name: 'Small', cost: 8, price: 20},
    {id: 'm', name: 'Medium', cost: 8, price: 22, ...(sameGeometry ? {} : {surfaceOverrides: {front: {widthMm: 360, heightMm: 460}}})},
    {id: 'l', name: 'Large', cost: 8, price: 24}
  ];
  const product = withCatalog({catalog: {selectedSizeId: 'm', variants, typeSnapshot: {
    sizes, combinations: variants.map(({colorId, sizeId, enabled}) => ({colorId, sizeId, enabled}))
  }}});
  const smallSnapshot = structuredClone(product);
  smallSnapshot.catalog.selectedSizeId = 's';
  media['mockups:mockup-red'].templateRecipe.product = smallSnapshot;
  if (mediumMockup) {
    const medium = structuredClone(media['mockups:mockup-red']);
    medium.id = 'mockup-medium';
    medium.imageUrl = sharedAsset ? '/assets/a55' : '/assets/a66';
    medium.templateRecipe.product = structuredClone(product);
    media['mockups:mockup-medium'] = medium;
    media['asset:a66'] = {...media['asset:a55'], id: 'a66', name: 'medium.webp'};
    product.mockupIds.push(medium.id);
  }
  const mapId = 'store-1:catalog-product';
  const remoteIds = Object.fromEntries(variants.filter(variant => variant.enabled).map(variant => [variant.id, `gid://shopify/ProductVariant/${variant.sizeId}`]));
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media, [`remoteMaps:${mapId}`]: {
    id: mapId, storeId: 'store-1', productId: product.id, remoteId: 'gid://shopify/Product/1',
    remoteUpdatedAt: '2026-09-13T00:00:00Z',
    mediaAssetIds: ['webp-v1:a55', 'webp-v1:a66'],
    mediaIdsByAsset: {'webp-v1:a55': 'gid://shopify/MediaImage/s', 'webp-v1:a66': 'gid://shopify/MediaImage/m'},
    catalogVariantIds: remoteIds,
    ...(staleAssignment ? {catalogMediaAssignments: {'webp-v1:a55': {
      mediaId: 'gid://shopify/MediaImage/s', colorId: 'red', variantIds: Object.values(remoteIds)
    }}} : {})
  }});
  const operations = [];
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body);
    if (body.query.includes('PodStudioOwnedMedia')) return Response.json({data: {product: {media: {nodes: [
      {id: 'gid://shopify/MediaImage/s'}, {id: 'gid://shopify/MediaImage/m'}, {id: 'gid://shopify/MediaImage/merchant'}
    ], pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('PodStudioDeleteOwnedMedia')) {
      assert.deepEqual(body.variables.mediaIds, ['gid://shopify/MediaImage/m']);
      return Response.json({data: {productDeleteMedia: {deletedMediaIds: body.variables.mediaIds, mediaUserErrors: []}}});
    }
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'USD'}}});
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {
      id: 'gid://shopify/Product/1', title: product.title, descriptionHtml: '', tags: [], status: 'DRAFT',
      handle: 'pod-studio-catalog-product', updatedAt: '2026-09-13T00:00:00Z',
      options: [{id: 'color', name: 'Color', optionValues: [{id: 'red', name: 'Red'}]},
        {id: 'size', name: 'Size', optionValues: [{id: 's', name: 'Small'}, {id: 'm', name: 'Medium'}]}],
      variants: {nodes: variants.filter(variant => variant.enabled).map(variant => ({
        id: remoteIds[variant.id], price: String(variant.price), inventoryPolicy: 'DENY',
        selectedOptions: [{name: 'Color', value: 'Red'}, {name: 'Size', value: variant.sizeName}]
      })), pageInfo: {hasNextPage: false, endCursor: 'end'}}
    }}});
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({data: {productUpdate: {product: {id: 'gid://shopify/Product/1', title: product.title, status: 'DRAFT'}, userErrors: []}}});
    if (body.query.includes('PodStudioCatalogDetachMedia')) return Response.json({data: {productVariantDetachMedia: {userErrors: []}}});
    if (body.query.includes('PodStudioCatalogAppendMedia')) return Response.json({data: {productVariantAppendMedia: {userErrors: []}}});
    if (body.query.includes('PodStudioCatalogVariantUpdate') || body.query.includes('PodStudioCatalogFeaturedMedia')) return Response.json({data: {productVariantsBulkUpdate: {productVariants: Object.values(remoteIds).map(id => ({id})), userErrors: []}}});
    throw new Error(`Unexpected operation: ${body.query}`);
  });
  return {product, storage, operations, mapId};
}

test('catalog sync limits selected-size media to matching enabled geometry', async t => {
  const {product, storage, operations, mapId} = await sizeMediaSyncFixture(t);
  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  const assignments = (await storage.get('remoteMaps', mapId)).catalogMediaAssignments;
  assert.deepEqual(assignments['webp-v1:a55'].variantIds, ['gid://shopify/ProductVariant/s']);
  assert.deepEqual(operations.find(item => item.query.includes('PodStudioCatalogFeaturedMedia')).variables.variants,
    [{id: 'gid://shopify/ProductVariant/s', mediaId: 'gid://shopify/MediaImage/s'}]);
  assert.equal(operations.some(item => item.query.includes('PodStudioCatalogAppendMedia') && JSON.stringify(item.variables).includes('ProductVariant/m')), false);
});

test('catalog sync shares media across enabled sizes with identical geometry and excludes disabled sizes', async t => {
  const {product, storage, operations, mapId} = await sizeMediaSyncFixture(t, {sameGeometry: true});
  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  assert.deepEqual((await storage.get('remoteMaps', mapId)).catalogMediaAssignments['webp-v1:a55'].variantIds,
    ['gid://shopify/ProductVariant/m', 'gid://shopify/ProductVariant/s']);
  assert.deepEqual(operations.find(item => item.query.includes('PodStudioCatalogFeaturedMedia')).variables.variants,
    [{id: 'gid://shopify/ProductVariant/m', mediaId: 'gid://shopify/MediaImage/s'}, {id: 'gid://shopify/ProductVariant/s', mediaId: 'gid://shopify/MediaImage/s'}]);
});

test('catalog sync replaces stale cross-size media and features the matching size image on retry', async t => {
  const {product, storage, operations, mapId} = await sizeMediaSyncFixture(t, {mediumMockup: true, staleAssignment: true});
  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  assert.deepEqual(operations.filter(item => /PodStudioCatalog(?:Detach|Append|Featured)Media/.test(item.query)).map(item => item.variables), [
    {productId: 'gid://shopify/Product/1', variantMedia: [{variantId: 'gid://shopify/ProductVariant/m', mediaIds: ['gid://shopify/MediaImage/s']}]},
    {productId: 'gid://shopify/Product/1', variantMedia: [{variantId: 'gid://shopify/ProductVariant/m', mediaIds: ['gid://shopify/MediaImage/m']}]},
    {productId: 'gid://shopify/Product/1', variants: [{id: 'gid://shopify/ProductVariant/m', mediaId: 'gid://shopify/MediaImage/m'}]}
  ]);
  assert.deepEqual((await storage.get('remoteMaps', mapId)).catalogMediaAssignments['webp-v1:a66'].variantIds, ['gid://shopify/ProductVariant/m']);
  operations.length = 0;
  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  assert.equal(operations.some(item => /PodStudioCatalog(?:Detach|Append|Featured)Media/.test(item.query)), false);
});

test('catalog sync rejects one image asset claiming incompatible size snapshots before transport', async t => {
  const {product, storage, operations} = await sizeMediaSyncFixture(t, {mediumMockup: true, sharedAsset: true});
  await assert.rejects(syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage),
    error => error.status === 400 && /incompatible catalog visual snapshots/.test(error.message));
  assert.deepEqual(operations, []);
});

test('catalog sync deduplicates one asset approved for compatible sizes without duplicate media writes', async t => {
  const {product, storage, operations, mapId} = await sizeMediaSyncFixture(t, {sameGeometry: true, mediumMockup: true, sharedAsset: true});
  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  assert.deepEqual(Object.keys((await storage.get('remoteMaps', mapId)).catalogMediaAssignments), ['webp-v1:a55']);
  assert.deepEqual(operations.find(item => item.query.includes('PodStudioCatalogAppendMedia')).variables.variantMedia,
    [{variantId: 'gid://shopify/ProductVariant/m', mediaIds: ['gid://shopify/MediaImage/s']}, {variantId: 'gid://shopify/ProductVariant/s', mediaIds: ['gid://shopify/MediaImage/s']}]);
});

test('catalog sync restores compatible featured media when only a stale size association is detached', async t => {
  const {product, storage, operations, mapId} = await sizeMediaSyncFixture(t, {mediumMockup: true, staleAssignment: true});
  const mapping = await storage.get('remoteMaps', mapId);
  mapping.catalogMediaAssignments['webp-v1:a66'] = {
    mediaId: 'gid://shopify/MediaImage/m', colorId: 'red', variantIds: ['gid://shopify/ProductVariant/m']
  };
  await storage.upsert('remoteMaps', mapping);
  await syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage);
  assert.equal(operations.some(item => item.query.includes('PodStudioCatalogAppendMedia')), false);
  assert.deepEqual(operations.find(item => item.query.includes('PodStudioCatalogFeaturedMedia')).variables.variants,
    [{id: 'gid://shopify/ProductVariant/m', mediaId: 'gid://shopify/MediaImage/m'}]);
});

async function migratedLifestyleFixture(t) {
  const media = await mediaFixture(t);
  const original = {...catalogProduct(), id: 'catalog-product', revision: 1, sizes: ['S', 'M'], exportWidth: 1800, exportHeight: 2400};
  delete original.catalog;
  const mockup = media['mockups:mockup-red'];
  delete mockup.templateRecipe;
  mockup.recipe = {version: 2, backgroundUrl: '/assets/photo', quad: [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}, {x: 0, y: 1}], productSnapshot: {title: original.title, artworkUrl: original.artworkUrl, placement: {...original.placement}, exportWidth: 1800, exportHeight: 2400}};
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media, 'products:catalog-product': original});
  await migrateCatalog(storage);
  await storage.upsert('catalogBackups', structuredClone(await storage.get('catalogBackups', 'catalog-v1')));
  return {storage, product: await storage.get('products', original.id), mockup};
}

test('approved saved lifestyle mockup survives actual single-color catalog migration without replacing its image', async t => {
  const {storage, product, mockup} = await migratedLifestyleFixture(t);
  const operations = [];
  const originalMockup = structuredClone(mockup);
  globalThis.fetch = fixtureMediaFetch(storage, async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'CAD'}}});
    throw new Error('Unexpected mutation');
  });
  await assert.rejects(syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage), error => error.status === 400 && /USD/.test(error.message) && /CAD/.test(error.message));
  assert.equal(operations.length, 1, 'verified migrated lifestyle media reaches currency preflight');
  assert.deepEqual(await storage.get('mockups', mockup.id), originalMockup);
});

for (const change of ['color', 'size', 'artwork', 'image', 'recipe', 'missing-backup']) {
  test(`migrated lifestyle compatibility rejects changed ${change} before remote transport`, async t => {
    const {storage, product, mockup} = await migratedLifestyleFixture(t);
    if (change === 'color') {
      product.catalog.typeSnapshot.colors[0].hex = '#0000ff';
      product.catalog.variants.forEach(variant => {variant.colorHex = '#0000ff';});
    }
    if (change === 'size') product.catalog.typeSnapshot.sizes.forEach(size => {size.surfaceOverrides = {front: {widthMm: 100, heightMm: 100}};});
    if (change === 'artwork') product.catalog.layouts[0].artworkUrl = '/assets/changed';
    if (change === 'image') mockup.imageUrl = '/assets/changed';
    if (change === 'recipe') mockup.recipe.quad[0].x = .1;
    if (change === 'missing-backup') await storage.upsert('catalogBackups', {id: 'catalog-v1', products: [], mockups: []});
    globalThis.fetch = fixtureMediaFetch(storage, async () => {throw new Error('Transport must not run');});
    await assert.rejects(syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage), error => error.status === 400);
  });
}

async function approvedCalendarPageFixture(t) {
  const media = await mediaFixture(t);
  const type = createProductType('calendar', 'calendar-page-type');
  const product = createCatalogProduct(type, {id: 'calendar-design', title: 'Calendar design', imageUrl: '/assets/a11'}, {
    id: 'catalog-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id],
  });
  const page = product.catalog.typeSnapshot.surfaces.find(surface => surface.pageRole === 'month' && surface.month === 1);
  product.status = 'ready';
  product.mockupIds = ['mockup-red'];
  product.catalog.selectedSurfaceId = page.id;
  media['mockups:mockup-red'].templateRecipe = {
    version: 2, templateRevision: 'native-alpha-v4', view: 'front', surfaceId: page.id,
    compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(product),
  };
  return {media, product, page};
}

test('approved calendar page remains usable while its current surface ID is unchanged', async t => {
  const {media, product} = await approvedCalendarPageFixture(t);
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  const operations = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.query);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'CAD'}}});
    throw new Error('Unexpected mutation');
  };
  await assert.rejects(syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage), error => error.status === 400 && /USD/.test(error.message) && /CAD/.test(error.message));
  assert.equal(operations.length, 1, 'current approved calendar page reaches currency preflight');
});

test('semantic calendar page rename retains proof while changed physical geometry rejects before transport', async t => {
  const {media, product, page} = await approvedCalendarPageFixture(t);
  const mockup = media['mockups:mockup-red'];
  const approvedMockup = structuredClone(mockup);
  const approvedImage = await fs.readFile(media['asset:a55'].path);
  const oldId = page.id;
  const newId = 'renamed-january-page';
  page.id = newId;
  product.catalog.selectedSurfaceId = newId;
  product.catalog.layouts.find(layout => layout.surfaceId === oldId).surfaceId = newId;
  product.catalog.typeSnapshot.revision += 1;
  product.catalog.typeRevision = product.catalog.typeSnapshot.revision;
  assert.equal(page.month, 1, 'semantic month is unchanged');
  assert.ok(mockup.templateRecipe.product.catalog.typeSnapshot.surfaces.some(surface => surface.id === oldId), 'approved recipe has a valid old page in its original snapshot');
  const storage = fakeStorage({'secret:store:store-1': 'token', ...media});
  let transportCalls = 0;
  globalThis.fetch = async (_url, options) => {
    transportCalls += 1;
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioShopCurrency')) return Response.json({data: {shop: {currencyCode: 'CAD'}}});
    throw new Error('Unexpected mutation');
  };
  await assert.rejects(syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage), error => error.status === 400 && /USD/.test(error.message) && /CAD/.test(error.message));
  assert.equal(transportCalls, 1, 'same semantic page rename reaches currency preflight');
  assert.deepEqual(await storage.get('mockups', mockup.id), approvedMockup);
  assert.deepEqual(await fs.readFile(media['asset:a55'].path), approvedImage);
  page.widthMm += 5;
  transportCalls = 0;
  globalThis.fetch = async () => {transportCalls += 1; throw new Error('Transport must not run');};
  await assert.rejects(syncShopifyProduct({id: 'store-1', domain: 'fixture.myshopify.com'}, product, storage), error => error.status === 400 && /older visual layout/.test(error.message) && /Render and approve/.test(error.message));
  assert.equal(transportCalls, 0);
  assert.deepEqual(await storage.get('mockups', mockup.id), approvedMockup);
  assert.deepEqual(await fs.readFile(media['asset:a55'].path), approvedImage);
});
