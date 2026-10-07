import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import sharp from 'sharp';
import { createCatalogProduct, createProductType } from '../shared/catalog.mjs';
import { resolvePrintSurface } from '../shared/print-layout.mjs';
import { createStorefrontHandler, renderPrintArtworkView } from '../server/storefront.mjs';

const ADMIN_TOKEN = 'catalog-bridge-test-admin-secret-123456';
const clone = value => value == null ? value : structuredClone(value);
const dataUrl = async color => `data:image/png;base64,${(await sharp({ create: { width: 12, height: 8, channels: 4, background: color } }).png().toBuffer()).toString('base64')}`;

function memoryStore() {
  const records = new Map(), secrets = new Map(), assets = new Map();
  return {
    async upsert(collection, record) {
      if (!records.has(collection)) records.set(collection, new Map());
      records.get(collection).set(record.id, clone(record));
    },
    async get(collection, id) { return clone(records.get(collection)?.get(id)); },
    async list(collection) { return clone([...records.get(collection)?.values() || []]); },
    async getSecret(scope, id) { return secrets.get(`${scope}:${id}`); },
    async setSecret(scope, id, value) { secrets.set(`${scope}:${id}`, value); },
    async saveAsset({ name, dataUrl }) {
      const id = `asset-${assets.size + 1}`;
      const asset = { id, url: `/assets/${id}`, name, dataUrl, mimeType: 'image/png' };
      assets.set(id, asset);
      return clone(asset);
    },
    async assetById(id) { return clone(assets.get(id)); },
    assetCount() { return assets.size; },
  };
}

async function fixture(t, options = {}) {
  const store = memoryStore();
  const handler = createStorefrontHandler({ store, adminToken: ADMIN_TOKEN, ...options });
  const server = http.createServer(async (req, res) => {
    if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { store, base: `http://127.0.0.1:${server.address().port}` };
}

async function post(base, pathname, body) {
  return fetch(base + pathname, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` }, body: JSON.stringify(body) });
}

async function layeredProduct(store) {
  const assets = {};
  for (const [name, color] of Object.entries({ base: '#ff0000', override: '#00ff00', extra: '#00ffff', back: '#ff00ff', hidden: '#ffff00' })) {
    assets[name] = await store.saveAsset({ name: `${name}.png`, dataUrl: await dataUrl(color) });
  }
  const type = createProductType('tshirt', 'type-1', 'Layered shirt');
  type.status = 'ready';
  const product = createCatalogProduct(type, { id: 'design-1', title: 'Layered design', imageUrl: assets.base.url }, { id: 'product-1' });
  product.exportWidth = 600;
  product.exportHeight = 600;
  product.slots = [{ id: 'name', label: 'Name', type: 'text', required: false, x: .1, y: .1, width: .5, height: .1, fontSize: 24, color: '#111111', maxLength: 20 }];
  const front = product.catalog.layouts.find(layout => layout.surfaceId === 'front');
  front.colorArtworks = { [product.catalog.selectedColorId]: assets.override.url, [type.colors[1].id]: '' };
  front.layers = [
    { id: 'base', type: 'image', src: assets.base.url, x: .2, y: .25, width: .2, height: .2, rotation: 0 },
    { id: 'extra', type: 'image', src: assets.extra.url, x: .6, y: .3, width: .1, height: .1, rotation: 20 },
    { id: 'hidden', type: 'image', src: assets.hidden.url, visible: false, x: .1, y: .1, width: .1, height: .1, rotation: 0 },
    { id: 'text', type: 'text', text: 'An & <B>\nFamily', font: 'Lora', weight: 700, sizePt: 48, color: '#0011ff', align: 'right', tracking: 12, x: .3, y: .6, width: .4, height: .15, rotation: 12 },
  ];
  const back = product.catalog.layouts.find(layout => layout.surfaceId === 'back');
  back.artworkUrl = assets.back.url;
  back.layers = [{ id: 'back-image', type: 'image', src: assets.back.url, x: .2, y: .25, width: .2, height: .2, rotation: 0 }];
  return { product, assets };
}

function countColor(pixels, color, region = [0, 0, pixels.info.width, pixels.info.height]) {
  let count = 0;
  for (let y = region[1]; y < region[3]; y++) for (let x = region[0]; x < region[2]; x++) {
    const offset = (y * pixels.info.width + x) * 4;
    if (color.every((channel, index) => Math.abs(pixels.data[offset + index] - channel) < 12)) count++;
  }
  return count;
}

test('bound remote snapshots select mapped color and size and reject other listing variants', async t => {
  const remote = await fixture(t);
  const local = await fixture(t, { remoteUrl: remote.base, remoteToken: ADMIN_TOKEN });
  const { product, assets } = await layeredProduct(local.store);
  const first = product.catalog.variants.find(item => item.enabled);
  const selected = product.catalog.variants.find(item => item.enabled && item.colorId !== first.colorId && item.sizeId !== first.sizeId);
  assert.ok(selected);
  const sameColor = product.catalog.variants.find(item => item.enabled && item.colorId === selected.colorId && item.sizeId === first.sizeId);
  const disabled = product.catalog.variants.find(item => ![first.id, selected.id, sameColor.id].includes(item.id));
  disabled.enabled = false;
  product.catalog.typeSnapshot.sizes.find(item => item.id === selected.sizeId).surfaceOverrides = { front: { heightMm: 500, widthMm: 300 } };
  const back = product.catalog.layouts.find(layout => layout.surfaceId === 'back');
  back.layers = [];
  back.artworkUrl = '';
  await local.store.upsert('products', product);
  await local.store.upsert('remoteMaps', { id: `store-a:${product.id}`, remoteId: 'gid://shopify/Product/10', catalogVariantIds: {
    [first.id]: 'gid://shopify/ProductVariant/101', [selected.id]: 'gid://shopify/ProductVariant/102', [disabled.id]: 'gid://shopify/ProductVariant/103', [sameColor.id]: 'gid://shopify/ProductVariant/104',
  } });
  await local.store.upsert('remoteMaps', { id: `store-b:${product.id}`, remoteId: 'gid://shopify/Product/20', catalogVariantIds: { [selected.id]: 'gid://shopify/ProductVariant/202' } });
  const published = await post(local.base, '/api/customize/publish', { productId: product.id, storeId: 'store-a' });
  assert.equal(published.status, 201, await published.clone().text());
  const { token } = await published.json();
  const values = [{ slotId: 'name', value: 'Customer' }];
  const attemptId = '33333333-3333-4333-8333-333333333333';
  const result = await post(remote.base, '/api/customize/snapshots', { token, values, variantId: '102', attemptId });
  assert.equal(result.status, 201, await result.clone().text());
  const snapshotResult = await result.json();
  const snapshot = (await remote.store.list('customizations')).find(record => record.kind === 'snapshot');
  assert.equal(snapshot.template.product.catalog.selectedColorId, selected.colorId);
  assert.equal(snapshot.template.product.catalog.selectedSizeId, selected.sizeId);
  assert.equal(snapshot.template.product.color, selected.colorHex);
  assert.equal(snapshot.template.shopifyVariantId, '102');
  const nativePixels = await fetch(snapshotResult.previewUrl).then(response => response.arrayBuffer()).then(bytes => sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({resolveWithObject: true}));
  assert.equal(nativePixels.info.width, 600);
  assert.equal(nativePixels.info.height, 600);
  const pixels = await sharp(await renderPrintArtworkView(remote.store, snapshot.template, snapshot.values)).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  assert.equal(pixels.info.width, 360, 'selected 300 mm width resolves to 360 print pixels');
  assert.equal(pixels.info.height, 600, 'selected 500 mm height resolves to 600 print pixels');
  assert.equal(pixels.info.width / pixels.info.height, 300 / 500, 'print artwork preserves physical surface aspect ratio');
  const color = selected.colorHex.slice(1).match(/../g).map(channel => parseInt(channel, 16));
  assert.ok(countColor(nativePixels, color) > 1000, 'selected variant product color reaches the native material');
  assert.equal(countColor(pixels, [0, 255, 0]), 0, 'published default color artwork must not leak into selected color');
  for (const variantId of ['202', '103', '999', undefined]) {
    const response = await post(remote.base, '/api/customize/snapshots', { token, values, ...(variantId ? {variantId} : {}) });
    assert.equal(response.status, 400, `variant ${variantId} must be rejected`);
  }
  const changed = await post(remote.base, '/api/customize/snapshots', { token, values, variantId: '101', attemptId });
  assert.equal(changed.status, 409, 'variant changes affect the idempotency fingerprint');
  const same = await post(remote.base, '/api/customize/snapshots', { token, values, variantId: 'gid://shopify/ProductVariant/102', attemptId });
  assert.equal(same.status, 201, 'numeric and GID identity have the same semantics');
  assert.equal((await same.json()).customizationToken, snapshotResult.customizationToken);
  assert.equal((await remote.store.list('customizations')).filter(record => record.kind === 'snapshot').length, 1);
  const otherSize = await post(remote.base, '/api/customize/snapshots', { token, values, variantId: '104' });
  assert.equal(otherSize.status, 201);
  await otherSize.json();
  const otherSnapshot = (await remote.store.list('customizations')).filter(record => record.kind === 'snapshot').at(-1);
  const otherPixels = await sharp(await renderPrintArtworkView(remote.store, otherSnapshot.template, otherSnapshot.values)).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  assert.ok(countColor(otherPixels, [0, 17, 255]) > countColor(pixels, [0, 17, 255]) * 1.4, 'text uses selected size surface height rather than published default geometry');
  assert.equal(product.catalog.selectedColorId, first.colorId, 'published product stays unchanged');
  back.artworkUrl = assets.back.url;
  back.layers = [{id: 'back-image', type: 'image', src: assets.back.url, x: .2, y: .25, width: .2, height: .2, rotation: 0}];
  await local.store.upsert('products', product);
  const twoSideToken = await post(local.base, '/api/customize/publish', {productId: product.id, storeId: 'store-a'}).then(response => response.json());
  const twoSide = await post(remote.base, '/api/customize/snapshots', {token: twoSideToken.token, values, variantId: '102'});
  assert.equal(twoSide.status, 201);
  const twoSidePixels = await fetch((await twoSide.json()).previewUrl).then(response => response.arrayBuffer()).then(bytes => sharp(Buffer.from(bytes)).metadata());
  const backSurface = resolvePrintSurface({...product.catalog, selectedSizeId: selected.sizeId}, 'back');
  const backWidth = Math.round(600 * backSurface.widthMm / Math.max(backSurface.widthMm, backSurface.heightMm));
  assert.equal(twoSidePixels.width, 1200, 'native preview assembles two calibrated product views');
  const twoSideSnapshot = (await remote.store.list('customizations')).filter(record => record.kind === 'snapshot').at(-1);
  const backPrint = await sharp(await renderPrintArtworkView(remote.store, twoSideSnapshot.template, twoSideSnapshot.values, 'back')).metadata();
  assert.equal(backPrint.width, backWidth, 'back artwork retains its own physical aspect');
  assert.equal(twoSidePixels.height, 600);
  const extraSurface = {...product.catalog.typeSnapshot.surfaces[0], id: 'second-front', name: 'Extra front'};
  product.catalog.typeSnapshot.surfaces.push(extraSurface);
  product.catalog.layouts.push({surfaceId: extraSurface.id, artworkUrl: assets.extra.url, placement: {x: .2, y: .25, width: .4, height: .2, rotation: 0}});
  product.catalog.typeSnapshot.sizes.find(item => item.id === selected.sizeId).surfaceOverrides[extraSurface.id] = {widthMm: 100, heightMm: 500};
  await local.store.upsert('products', product);
  const panelPublish = await post(local.base, '/api/customize/publish', {productId: product.id, storeId: 'store-a'});
  assert.equal(panelPublish.status, 201);
  const panelSnapshot = await post(remote.base, '/api/customize/snapshots', {token: (await panelPublish.json()).token, values, variantId: '102'});
  assert.equal(panelSnapshot.status, 201);
  const panelPixels = await fetch((await panelSnapshot.json()).previewUrl).then(response => response.arrayBuffer()).then(bytes => sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({resolveWithObject: true}));
  assert.equal(panelPixels.info.width, 1200, 'additional front panel shares the native front view, followed by back');
  const panelRecord = (await remote.store.list('customizations')).filter(record => record.kind === 'snapshot').at(-1);
  const extraPrint = await sharp(await renderPrintArtworkView(remote.store, panelRecord.template, panelRecord.values, 'front', extraSurface.id)).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  assert.equal(extraPrint.info.width, 120, 'extra panel retains selected-size physical width');
  assert.equal(extraPrint.info.height, 600);
  assert.ok(countColor(extraPrint, [0,255,255]) > 100, 'additional artwork reaches the independent physical panel');
  assert.equal(panelPixels.info.height, 600);
  assert.ok(countColor(panelPixels, [0, 255, 255], [0, 0, 600, 600]) > 10, 'additional front artwork reaches its calibrated native quad');
});

test('unbound standalone templates preserve omission while refusing arbitrary Shopify identity', async t => {
  const local = await fixture(t);
  const {product} = await layeredProduct(local.store);
  await local.store.upsert('products', product);
  const published = await post(local.base, '/api/customize/publish', {productId: product.id});
  const {token} = await published.json();
  const values = [{slotId: 'name', value: 'An'}];
  assert.equal((await post(local.base, '/api/customize/snapshots', {token, values})).status, 201);
  const identity = await post(local.base, '/api/customize/snapshots', {token, values, variantId: '123456'});
  assert.equal(identity.status, 409);
  assert.match((await identity.json()).error, /gắn lại cá nhân hóa/);
  const boundWithoutMapping = await post(local.base, '/api/customize/publish', {productId: product.id, storeId: 'unmapped-store'});
  assert.equal(boundWithoutMapping.status, 409);
});
