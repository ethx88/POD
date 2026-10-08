import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import {createProductType, createCatalogProduct, hasCatalogSnapshot, productHasInk, validateCatalogProduct} from '../shared/catalog.mjs';
import {createStorage} from '../server/storage.mjs';
import {startServer} from '../server/index.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
const at = '2026-10-08T00:00:00Z';
const textLayer = () => ({id: 'history-text', type: 'text', text: 'History', x: .2, y: .2, width: .4, height: .2, rotation: 0, sizePt: 18, weight: 999, font: 'Historical Font', color: '#123456'});
const product = () => createCatalogProduct(createProductType('tshirt', 'history-type'), {id: 'design', title: 'History', imageUrl: ''}, {id: 'history-product', now: at});
const ast = ts.createSourceFile('Products.tsx', await fs.readFile(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const code = ['readableCatalog', 'needsCatalogRepair', 'productFacts'].map(name => ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name).getText(ast)).join('\n');
const ui = Function('hasCatalogSnapshot', 'productHasInk', ts.transpileModule(code, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText + ';return {readableCatalog,productFacts};')(hasCatalogSnapshot, productHasInk);
async function fixture(t, input) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round43-render-shape-')); const store = await createStorage({dataDir}); let app;
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff3355'}}).png().toBuffer();
  const asset = await store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const history = {id: 'proof', title: 'Historical proof', productId: input.id, imageUrl: asset.url, status: 'approved', createdAt: at, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: structuredClone(input)}};
  await store.upsert('products', input); await store.upsert('mockups', history); await store.close();
  t.after(async () => {await app?.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, history, asset, bytes, async start() {app = await startServer({dataDir});}, async restart() {await app.close(); app = undefined; await this.start();},
    async post(body) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});},
    async unchanged() {assert.deepEqual(await app.store.get('mockups', history.id), history); assert.deepEqual(await fs.readFile(asset.path), bytes);}};
}

test('minimal text with no geometry is unreadable by actual Products consumer and available for explicit API repair without rewriting historical evidence', async t => {
  const p = product(); p.catalog.layouts[0].layers = [{type: 'text', text: 'History'}];
  const f = await fixture(t, p); await f.start();
  await assert.rejects(renderPrintArtworkView(f.app.store, {product: p, slots: []}, {}, 'front'), /font size|layer width|layer height/);
  assert.equal(hasCatalogSnapshot(p), false);
  assert.equal(ui.readableCatalog(p), undefined); assert.match(ui.productFacts(p, 1).blockers.join(' '), /Cần sửa dữ liệu rõ ràng/);
  const stateResponse = await fetch(`http://127.0.0.1:${f.app.port}/api/state`); assert.equal(stateResponse.status, 200); const state = await stateResponse.json();
  assert.deepEqual(state.products.find(row => row.id === p.id), p); assert.deepEqual(state.mockupApprovals.find(row => row.productId === p.id).mockupIds, []);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); assert.deepEqual(backup.products.find(row => row.id === p.id), p);
  let r = await f.post(p); assert.equal(r.status, 400); assert.deepEqual(await f.app.store.get('products', p.id), p);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), p); await f.unchanged();
  r = await f.post({id: p.id, catalog: null}); assert.equal(r.status, 200, await r.clone().text());
  await f.restart(); validateCatalogProduct(await f.app.store.get('products', p.id)); await f.unchanged(); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
});

test('layer classifier requires finite authored geometry and required text raster primitives, without imposing latest font or normalized placement policy', () => {
  const mutations = [
    layer => delete layer.id, layer => layer.id = {},
    ...['x', 'y', 'width', 'height', 'rotation', 'sizePt', 'weight'].flatMap(field => [layer => delete layer[field], layer => layer[field] = NaN, layer => layer[field] = Infinity, layer => layer[field] = 'broken']),
    layer => layer.width = 0, layer => layer.height = -1, layer => layer.sizePt = 0,
    layer => delete layer.font, layer => layer.font = {}, layer => delete layer.color, layer => layer.color = {},
    layer => layer.align = {}, layer => layer.tracking = Infinity, layer => layer.tracking = {},
  ];
  for (const mutate of mutations) {const p = product(), layer = textLayer(); mutate(layer); p.catalog.layouts[0].layers = [layer]; assert.equal(hasCatalogSnapshot(p), false, JSON.stringify(layer)); assert.equal(ui.readableCatalog(p), undefined);}
  for (const field of ['id', 'x', 'y', 'width', 'height', 'rotation']) {
    const p = product(), image = {id: 'old-image', type: 'image', src: '', x: .2, y: .2, width: .4, height: .4, rotation: 0}; delete image[field]; p.catalog.layouts[0].layers = [image]; assert.equal(hasCatalogSnapshot(p), false, `missing image ${field}`);
  }
  const historical = product(); const layer = textLayer(); layer.x = -.1; layer.rotation = 721; historical.catalog.layouts[0].layers = [layer];
  assert.equal(hasCatalogSnapshot(historical), true, 'finite historical clipping/rotation and unsupported font weight remain readable'); assert.throws(() => validateCatalogProduct(historical));
});

test('historical text with omitted renderer-defaulted metadata remains readable and renders PNG without changing raw fields across SQLite restart', async t => {
  const p = product(); p.catalog.layouts[0].layers = [textLayer()];
  assert.equal(hasCatalogSnapshot(p), true); assert.throws(() => validateCatalogProduct(p), /font|weight/);
  const f = await fixture(t, p); await f.start();
  const png = await renderPrintArtworkView(f.app.store, {product: p, slots: []}, {}, 'front'); assert.equal((await sharp(png).metadata()).format, 'png');
  const empty = structuredClone(p); empty.catalog.layouts[0].layers = [];
  assert.notDeepEqual(png, await renderPrintArtworkView(f.app.store, {product: empty, slots: []}, {}, 'front'), 'historical text raster contains actual visible ink');
  for (const field of ['name', 'visible', 'locked', 'tracking', 'align']) assert.equal(Object.hasOwn(p.catalog.layouts[0].layers[0], field), false);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), p); await f.unchanged();
  const nullable = structuredClone(p); nullable.catalog.layouts[0].layers[0].tracking = null; assert.equal(hasCatalogSnapshot(nullable), true);
});

test('persisted image missing geometry also enters repair without migrating or writing over its raw snapshot/history', async t => {
  const p = product(); p.catalog.layouts[0].layers = [{id: 'saved-image', type: 'image', src: '', x: .2, y: .2, width: .4, height: .4}];
  assert.equal(hasCatalogSnapshot(p), false); const f = await fixture(t, p); await f.start();
  const stateResponse = await fetch(`http://127.0.0.1:${f.app.port}/api/state`); assert.equal(stateResponse.status, 200);
  const state = await stateResponse.json(); assert.deepEqual(state.products.find(row => row.id === p.id), p);
  assert.equal(ui.readableCatalog(p), undefined); assert.match(ui.productFacts(p, 1).blockers.join(' '), /Cần sửa dữ liệu rõ ràng/);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); assert.deepEqual(backup.products.find(row => row.id === p.id), p);
  assert.equal(await f.app.store.get('productTypes', `legacy-${p.id}`), null);
  const r = await f.post(p); assert.equal(r.status, 400); await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), p); await f.unchanged(); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
});
