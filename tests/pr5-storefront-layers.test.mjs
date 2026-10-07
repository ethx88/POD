import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

async function publishAndSnapshot(remote, local, product) {
  await local.store.upsert('products', product);
  const publishedResponse = await post(local.base, '/api/customize/publish', { productId: product.id });
  assert.equal(publishedResponse.status, 201, await publishedResponse.clone().text());
  const published = await publishedResponse.json();
  const response = await post(remote.base, '/api/customize/snapshots', { token: published.token, values: [{ slotId: 'name', value: 'Customer' }] });
  assert.equal(response.status, 201, await response.clone().text());
  const snapshot = await response.json();
  const preview = await fetch(snapshot.previewUrl);
  assert.equal(preview.status, 200);
  const nativePixels = await sharp(Buffer.from(await preview.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const record = (await remote.store.list('customizations')).filter(record => record.kind === 'snapshot').at(-1);
  const front = await renderPrintArtworkView(remote.store, record.template, record.values);
  const frontSurface = resolvePrintSurface(record.template.product.catalog, 'front');
  const backSurface = resolvePrintSurface(record.template.product.catalog, 'back');
  let flat = front;
  if (backSurface && backSurface.id !== frontSurface?.id) {
    const back = await renderPrintArtworkView(remote.store, record.template, record.values, 'back');
    const f = await sharp(front).metadata(), b = await sharp(back).metadata();
    flat = await sharp({ create: {width: f.width + b.width, height: Math.max(f.height, b.height), channels: 4, background: '#00000000'} }).composite([{input: front, left: 0, top: 0}, {input: back, left: f.width, top: 0}]).png().toBuffer();
  }
  assert.equal(nativePixels.info.width, 1200, 'snapshot contains calibrated native front/back panels');
  assert.equal(nativePixels.info.height, 600);
  return { published, snapshot, nativePixels, pixels: await sharp(flat).ensureAlpha().raw().toBuffer({ resolveWithObject: true }) };
}

function countColor(pixels, color, region = [0, 0, pixels.info.width, pixels.info.height]) {
  let count = 0;
  for (let y = region[1]; y < region[3]; y++) for (let x = region[0]; x < region[2]; x++) {
    const offset = (y * pixels.info.width + x) * 4;
    if (color.every((channel, index) => Math.abs(pixels.data[offset + index] - channel) < 12)) count++;
  }
  return count;
}

function surfacePixels(product, view) {
  const surface = resolvePrintSurface(product.catalog, view);
  const preferred = Math.max(product.exportWidth, product.exportHeight);
  const scale = Math.min(1, preferred / Math.max(surface.widthMm * surface.dpi / 25.4, surface.heightMm * surface.dpi / 25.4));
  return { width: Math.round(surface.widthMm * surface.dpi / 25.4 * scale), height: Math.round(surface.heightMm * surface.dpi / 25.4 * scale) };
}

test('remote publish preserves every layer and remaps images, with selected-color and back pixels in customer/order previews', async t => {
  const remote = await fixture(t);
  await remote.store.saveAsset({ name: 'unrelated.png', dataUrl: await dataUrl('#000000') });
  const local = await fixture(t, { remoteUrl: remote.base, remoteToken: ADMIN_TOKEN });
  const { product } = await layeredProduct(local.store);
  const original = clone(product);
  const { published, snapshot, pixels, nativePixels } = await publishAndSnapshot(remote, local, product);
  assert.deepEqual(product, original, 'publishing must not mutate the desktop product');
  const imported = (await remote.store.list('customizations')).find(record => record.kind === 'template').template.product;
  const front = imported.catalog.layouts[0];
  assert.deepEqual(front.layers[3], product.catalog.layouts[0].layers[3], 'text/font/weight/tracking/transform are immutable');
  assert.equal(front.colorArtworks[product.catalog.typeSnapshot.colors[1].id], '', 'blank per-color override is preserved');
  assert.equal(front.layers[0].src, front.artworkUrl, 'shared sources are deduplicated');
  for (const layout of imported.catalog.layouts) {
    const urls = [layout.artworkUrl, layout.secondaryArtworkUrl, ...Object.values(layout.colorArtworks || {}), ...layout.layers.filter(layer => layer.type === 'image').map(layer => layer.src)].filter(Boolean);
    for (const url of urls) assert.ok(await remote.store.assetById(url.split('/').pop()), 'every design image is owned remotely');
  }
  const frontSize = surfacePixels(product, 'front');
  const backSize = surfacePixels(product, 'back');
  assert.deepEqual(frontSize, {width: 450, height: 600}, 'front uses its 300 x 400 mm geometry');
  assert.deepEqual(backSize, {width: 450, height: 600}, 'back uses its 300 x 400 mm geometry');
  assert.equal(pixels.info.width, frontSize.width + backSize.width, 'both printable sides preserve their physical widths');
  assert.equal(pixels.info.height, Math.max(frontSize.height, backSize.height));
  assert.equal(pixels.info.width, 900);
  assert.equal(pixels.info.height, 600);
  assert.ok(countColor(pixels, [0, 255, 0], [0, 0, 450, 600]) > 10000, 'selected-color override reaches preview');
  assert.ok(countColor(pixels, [0, 255, 255], [0, 0, 450, 600]) > 2000, 'additional rotated image reaches preview');
  assert.ok(countColor(pixels, [0, 17, 255], [0, 300, 450, 600]) > 100, 'styled text reaches preview, including XML metacharacters');
  assert.ok(countColor(pixels, [255, 0, 255], [450, 0, 900, 600]) > 10000, 'back layout reaches preview');
  assert.equal(countColor(pixels, [255, 0, 0]), 0, 'legacy artwork must not cover catalog layers');
  assert.equal(countColor(pixels, [255, 255, 0]), 0, 'hidden layer must stay hidden');
  const order = await fetch(`${local.base}/api/customize/snapshots/${snapshot.customizationToken}`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } }).then(response => response.json());
  assert.equal(order.values.name.value, 'Customer');
  const orderPixels = await fetch(order.previewUrl).then(response => response.arrayBuffer());
  assert.deepEqual(await sharp(Buffer.from(orderPixels)).raw().toBuffer(), nativePixels.data);
  product.catalog.layouts[0].layers[3].text = 'Changed after publication';
  await local.store.upsert('products', product);
  const records = await remote.store.list('customizations');
  assert.equal(records.find(record => record.kind === 'snapshot').template.product.catalog.layouts[0].layers[3].text, original.catalog.layouts[0].layers[3].text);
  assert.match(published.url, /\/customize\//);
});

test('blank selected-color override clears only the base image, preserving text and other layers', async t => {
  const remote = await fixture(t);
  const local = await fixture(t, { remoteUrl: remote.base, remoteToken: ADMIN_TOKEN });
  const { product } = await layeredProduct(local.store);
  product.catalog.layouts[0].colorArtworks[product.catalog.selectedColorId] = '';
  const { pixels } = await publishAndSnapshot(remote, local, product);
  assert.equal(countColor(pixels, [0, 255, 0]), 0);
  assert.equal(countColor(pixels, [255, 0, 0]), 0);
  assert.ok(countColor(pixels, [0, 255, 255]) > 2000);
  assert.ok(countColor(pixels, [0, 17, 255]) > 100);
});

test('catalog import rejects unowned sources and malformed layers before writing assets or templates', async t => {
  const remote = await fixture(t);
  const { product } = await layeredProduct(memoryStore());
  delete product.artworkUrl;
  for (const source of ['/assets/missing', '/samples/not-owned.png', 'https://example.com/image.png', await dataUrl('#ff0000')]) {
    const invalid = clone(product);
    invalid.catalog.layouts[0].layers[0].src = source;
    const response = await post(remote.base, '/api/customize/admin/import-publish', { product: invalid, assets: {} });
    assert.equal(response.status, 400);
  }
  const invalid = clone(product);
  invalid.catalog.layouts[0].layers[0].width = 0;
  assert.equal((await post(remote.base, '/api/customize/admin/import-publish', { product: invalid, assets: {} })).status, 400);
  assert.equal(remote.store.assetCount(), 0);
  assert.deepEqual(await remote.store.list('customizations'), []);
});

test('opposed wrap repeats the full stack across the seam and resolves explicit or fallback secondary placement', async t => {
  const remote = await fixture(t);
  const local = await fixture(t, { remoteUrl: remote.base, remoteToken: ADMIN_TOKEN });
  const base = await local.store.saveAsset({ name: 'wrap.png', dataUrl: await dataUrl('#00ff00') });
  const secondary = await local.store.saveAsset({ name: 'secondary.png', dataUrl: await dataUrl('#ff00ff') });
  const type = createProductType('mug', 'mug-type', 'Mug');
  const product = createCatalogProduct(type, { id: 'wrap-design', title: 'Wrap', imageUrl: base.url }, { id: 'wrap-product' });
  product.exportWidth = 600;
  product.exportHeight = 600;
  product.slots = [{ id: 'name', label: 'Name', type: 'text', required: false, x: .1, y: .1, width: .5, height: .1, fontSize: 24, color: '#111111', maxLength: 20 }];
  const layout = product.catalog.layouts[0];
  layout.mode = 'opposed';
  layout.placement = { x: .2, y: .25, width: .2, height: .2, rotation: 0 };
  layout.layers = [{ id: 'wrap-image', type: 'image', src: base.url, ...layout.placement }];
  let result = await publishAndSnapshot(remote, local, product);
  assert.deepEqual({width: result.pixels.info.width, height: result.pixels.info.height}, surfacePixels(product, 'front'), 'wrap preview preserves its physical aspect');
  assert.equal(result.pixels.info.width, 600);
  assert.equal(result.pixels.info.height, 259);
  assert.ok(countColor(result.pixels, [0, 255, 0], [100, 52, 250, 130]) > 5000);
  assert.ok(countColor(result.pixels, [0, 255, 0], [400, 52, 550, 130]) > 5000, 'stack repeats half a turn away without an explicit second image');
  layout.secondaryArtworkUrl = secondary.url;
  result = await publishAndSnapshot(remote, local, product);
  assert.ok(countColor(result.pixels, [255, 0, 255], [400, 52, 550, 130]) > 1000, 'default secondary placement shifts by half a turn');
  assert.equal(countColor(result.pixels, [255, 0, 255], [100, 52, 250, 130]), 0);
  layout.secondaryPlacement = { x: .55, y: .6, width: .15, height: .2, rotation: 0 };
  result = await publishAndSnapshot(remote, local, product);
  assert.ok(countColor(result.pixels, [255, 0, 255], [320, 151, 450, 216]) > 1000, 'explicit secondary placement is honored');
  delete layout.layers;
  delete layout.secondaryArtworkUrl;
  delete layout.secondaryPlacement;
  result = await publishAndSnapshot(remote, local, product);
  assert.ok(countColor(result.pixels, [0, 255, 0], [400, 52, 550, 130]) > 1000, 'flat primary artwork also repeats');
});

test('prepared Cloudflare container carries the complete storefront module dependency graph', async t => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'pod-container-dependencies-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  await mkdir(path.join(sandbox, 'deploy/cloudflare/scripts'), { recursive: true });
  await mkdir(path.join(sandbox, 'public/storefront'), { recursive: true });
  await mkdir(path.join(sandbox, 'public/samples'), { recursive: true });
  await cp(path.join(repo, 'shared'), path.join(sandbox, 'shared'), { recursive: true });
  await cp(path.join(repo, 'src/lib'), path.join(sandbox, 'src/lib'), { recursive: true });
  await cp(path.join(repo, 'public/mockup-templates/v4'), path.join(sandbox, 'public/mockup-templates/v4'), { recursive: true });
  await cp(path.join(repo, 'server'), path.join(sandbox, 'server'), { recursive: true });
  await cp(path.join(repo, 'assets/storefront-fonts'), path.join(sandbox, 'assets/storefront-fonts'), { recursive: true });
  const script = path.join(sandbox, 'deploy/cloudflare/scripts/prepare-container.mjs');
  await writeFile(script, await readFile(path.join(repo, 'deploy/cloudflare/scripts/prepare-container.mjs')));
  execFileSync(process.execPath, [script]);
  await symlink(path.join(repo, 'node_modules'), path.join(sandbox, 'node_modules'));
  const container = path.join(sandbox, 'deploy/cloudflare/container');
  const module = await import(path.join(container, 'server/storefront.mjs'));
  assert.equal(typeof module.createStorefrontHandler, 'function');
  for (const name of ['catalog.mjs', 'fonts.mjs', 'print-layout.mjs', 'product-kinds.mjs', 'product-print-calibration.mjs']) {
    assert.deepEqual(await readFile(path.join(container, 'shared', name)), await readFile(path.join(repo, 'shared', name)));
  }
  assert.match(await readFile(path.join(repo, 'deploy/cloudflare/Dockerfile'), 'utf8'), /^COPY container\/shared \.\/shared$/m);
  const fontManifest = JSON.parse(await readFile(path.join(repo, 'assets/storefront-fonts/manifest.json'), 'utf8'));
  for (const name of ['manifest.json', '99-pod-storefront.conf', ...fontManifest.fonts.flatMap(font => [font.license, ...font.files.map(file => file.file)])]) {
    assert.deepEqual(await readFile(path.join(container, 'fonts', name)), await readFile(path.join(repo, 'assets/storefront-fonts', name)));
  }
});
