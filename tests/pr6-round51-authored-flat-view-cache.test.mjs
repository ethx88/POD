import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {createProductType, createCatalogProduct, validateProductType, validateCatalogProduct} from '../shared/catalog.mjs';
import {resolvePrintSurface} from '../shared/print-layout.mjs';
import {createSnapshotMemoryStore} from './helpers/snapshot-memory-store.mjs';
import {createStorefrontHandler, renderArtwork, renderPrintArtworkView} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
const ADMIN = 'round51-authored-cache-admin-secret';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pixels = bytes => sharp(bytes).ensureAlpha().raw().toBuffer();
async function fixture(t, kind = 'tshirt') {
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'round51-flat-cache-'));
 t.after(() => fs.rm(dir, {recursive: true, force: true}));
 const store = createSnapshotMemoryStore({root: dir});
 const bytes = await sharp({create: {width: 16, height: 16, channels: 4, background: '#ee4477'}}).png().toBuffer();
 const asset = await store.saveAsset({name: 'original.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
 const type = createProductType(kind, 'shared-type', 'Shared');
 if (kind === 'tshirt') {
  type.surfaces = [{...type.surfaces[0], views: ['front', 'back']}];
  for (const size of type.sizes) delete size.surfaceOverrides;
 }
 validateProductType(type);
 const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'shared-product'});
 product.exportWidth = product.exportHeight = 320;
 const slot = {id: 'photo', type: 'image', label: 'Photo', required: false, x: .2, y: .3, width: .3, height: .2, fit: 'contain'};
 product.slots = [slot]; validateCatalogProduct(product);
 const handler = createStorefrontHandler({store, adminToken: ADMIN});
 const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 t.after(() => new Promise(resolve => server.close(resolve)));
 const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}${route}`, {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${ADMIN}`}, body: JSON.stringify(body)});
 return {store, product, asset, bytes, slot, post};
}
async function reference(f, values, sharedWrap = false) {
 const views = []; let shared;
 for (const view of ['front', 'back']) {
  const surface = resolvePrintSurface(f.product.catalog, view);
  const flat = sharedWrap && shared ? shared : await renderPrintArtworkView(f.store, {product: f.product, slots: [f.slot]}, view === 'front' || sharedWrap ? values : {}, view, surface.id);
  shared = flat;
  views.push(await renderNativeSnapshotView(f.product, view, [{surface, artwork: flat}]));
 }
 return sharp({create: {width: 640, height: 320, channels: 4, background: '#e8e6e2'}}).composite(views.map((input, index) => ({input, left: index * 320, top: 0}))).png().toBuffer();
}
for (const slotType of ['image', 'text']) test(`actual public PNG keeps selected front ${slotType} customization off authored shared flat back`, async t => {
 const f = await fixture(t);
 if (slotType === 'text') f.product.slots = [f.slot = {...f.slot, type: 'text', fontSize: 24, maxLength: 40, color: '#2244ff'}];
 const slotBytes = await sharp({create: {width: 16, height: 16, channels: 4, background: '#2244ff'}}).png().toBuffer();
 const dataUrl = 'data:image/png;base64,' + slotBytes.toString('base64');
 const input = slotType === 'image' ? {slotId: f.slot.id, dataUrl} : {slotId: f.slot.id, value: 'FRONT ONLY'};
 const values = slotType === 'image' ? {[f.slot.id]: {type: 'pending-image', dataUrl}} : {[f.slot.id]: {type: 'text', value: input.value}};
 const before = structuredClone(f.product);
 const expected = await reference(f, values), blank = await reference(f, {});
 assert.notEqual(hash(await pixels(expected)), hash(await pixels(blank)), 'front customization visibly changes the native reference');
 await f.store.upsert('products', f.product);
 const published = await f.post('/api/customize/publish', {productId: f.product.id}); assert.equal(published.status, 201, await published.clone().text());
 const response = await f.post('/api/customize/snapshots', {token: (await published.json()).token, values: [input]}); assert.equal(response.status, 201, await response.clone().text());
 const preview = await fetch((await response.json()).previewUrl); assert.equal(preview.status, 200);
 const actual = Buffer.from(await preview.arrayBuffer());
 assert.equal(hash(await pixels(actual)), hash(await pixels(expected)), 'HTTP snapshot uses independent front/back flat canvases');
 const back = bytes => sharp(bytes).extract({left: 320, top: 0, width: 320, height: 320}).raw().toBuffer();
 assert.deepEqual(await back(actual), await back(blank), 'back personalization remains absent');
 assert.deepEqual(f.product, before); assert.deepEqual(await f.store.get('products', f.product.id), before); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});
test('authored wrap keeps one shared personalized canvas and one read per artwork source', async t => {
 const f = await fixture(t, 'mug'), slotBytes = await sharp({create: {width: 16, height: 16, channels: 4, background: '#2244ff'}}).png().toBuffer();
 const slotAsset = await f.store.saveAsset({name: 'customer.png', dataUrl: 'data:image/png;base64,' + slotBytes.toString('base64')});
 const reads = [], assetById = f.store.assetById;
 f.store.assetById = async id => {reads.push(id); return assetById(id);};
 const values = {[f.slot.id]: {type: 'image', assetId: slotAsset.id}}, before = structuredClone(f.product);
 const actual = await renderArtwork(f.store, {product: f.product, slots: [f.slot]}, values);
 assert.equal(reads.filter(id => id === f.asset.id).length, 1); assert.equal(reads.filter(id => id === slotAsset.id).length, 1);
 assert.equal(hash(await pixels(actual)), hash(await pixels(await reference(f, values, true))));
 assert.deepEqual(f.product, before); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes); assert.deepEqual(await fs.readFile(slotAsset.path), slotBytes);
});
test('authored shared flat decodes each view artwork but reads the selected customer image only once', async t => {
 const f = await fixture(t), slotBytes = await sharp({create: {width: 16, height: 16, channels: 4, background: '#2244ff'}}).png().toBuffer();
 const slotAsset = await f.store.saveAsset({name: 'front-photo.png', dataUrl: 'data:image/png;base64,' + slotBytes.toString('base64')});
 const reads = [], assetById = f.store.assetById;
 f.store.assetById = async id => {reads.push(id); return assetById(id);};
 const values = {[f.slot.id]: {type: 'image', assetId: slotAsset.id}}, before = structuredClone(f.product);
 const actual = await renderArtwork(f.store, {product: f.product, slots: [f.slot]}, values);
 assert.equal(reads.filter(id => id === f.asset.id).length, 2, 'flat views have independent authored canvases');
 assert.equal(reads.filter(id => id === slotAsset.id).length, 1, 'only the selected front owns the customer photo');
 assert.equal(hash(await pixels(actual)), hash(await pixels(await reference(f, values))));
 assert.deepEqual(f.product, before); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes); assert.deepEqual(await fs.readFile(slotAsset.path), slotBytes);
});
