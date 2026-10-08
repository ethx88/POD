import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import * as catalog from '../shared/catalog.mjs';
import {resolvePrintSurface, getPrintableRect} from '../shared/print-layout.mjs';
import {createStorage} from '../server/storage.mjs';
import {startServer} from '../server/index.mjs';

const at = '2026-10-08T00:00:00Z';
function product() {return catalog.createCatalogProduct(catalog.createProductType('tshirt', 'shape-type'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'shape-product', now: at});}
const source = await fs.readFile(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Products.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const code = ['readableCatalog', 'needsCatalogRepair', 'productFacts'].map(name => ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast)).join('\n');
const callbacks = Function('hasCatalogSnapshot', 'productHasInk', ts.transpileModule(code, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText + ';return {readableCatalog, productFacts};')(catalog.hasCatalogSnapshot, catalog.productHasInk);
async function fixture(t, input) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round38-shape-'));
  let app; const store = await createStorage({dataDir});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff3355'}}).png().toBuffer();
  const asset = await store.saveAsset({name: 'history.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const p = {...input, artworkUrl: asset.url};
  const history = {id: 'history', title: 'History', productId: p.id, status: 'approved', imageUrl: asset.url, createdAt: at,
    templateRecipe: {version: 2, view: 'front', templateRevision: 'native-alpha-v4', product: structuredClone(p)}};
  await store.upsert('products', p); await store.upsert('mockups', history);
  await store.upsert('stores', {id: 'shop', name: 'Shop', domain: 'fixture.myshopify.com'}); await store.close();
  t.after(async () => {if (app) await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {p, history, asset, bytes, get app() {return app;},
    async start() {app = await startServer({dataDir});}, async restart() {await app.close(); app = undefined; await this.start();},
    async state() {const r = await fetch(`http://127.0.0.1:${app.port}/api/state`); assert.equal(r.status, 200, await r.clone().text()); return r.json();},
    async post(value) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});},
    async unchanged() {assert.deepEqual(await app.store.get('products', p.id), p); assert.deepEqual(await app.store.get('mockups', history.id), history); assert.deepEqual(await fs.readFile(asset.path), bytes);}};
}

test('missing renderer type identity and physical fields enter actual Products repair route and survive SQLite restart unchanged', async t => {
  for (const [index, mutate] of [
    p => delete p.catalog.typeSnapshot.kind, p => delete p.catalog.typeSnapshot.templateKind,
    p => delete p.catalog.typeSnapshot.status, p => delete p.catalog.typeSnapshot.revision,
    p => delete p.catalog.typeSnapshot.templateRevision, p => delete p.catalog.typeSnapshot.surfaces[0].name,
    ...['widthMm', 'heightMm', 'dpi', 'safeInsetMm', 'handleGapMm'].map(field => p => delete p.catalog.typeSnapshot.surfaces[0][field]),
    p => p.catalog.typeSnapshot.sizes[0].surfaceOverrides = {front: {widthMm: 'broken', heightMm: 400}},
    p => p.catalog.typeSnapshot.kind = 'unknown-kind', p => p.catalog.typeSnapshot.status = {},
    p => p.catalog.typeSnapshot.revision = 0, p => p.catalog.typeSnapshot.surfaces[0].widthMm = 0,
    p => p.catalog.typeSnapshot.surfaces[0].safeInsetMm = -1,
    p => p.catalog.typeSnapshot.sizes[0].surfaceOverrides = {front: {widthMm: 200, heightMm: 300, dpi: 'broken'}},
  ].entries()) {
    const p = product(); p.id = `broken-${index}`; mutate(p);
    assert.equal(catalog.hasCatalogSnapshot(p), false, `malformation ${index}`);
    assert.equal(callbacks.readableCatalog(p), undefined);
    assert.match(callbacks.productFacts(p, 1).blockers.join(' '), /Cần sửa dữ liệu rõ ràng/);
    const f = await fixture(t, p); await f.start();
    assert.deepEqual((await f.state()).products.find(row => row.id === p.id), f.p);
    assert.deepEqual((await f.state()).mockupApprovals.find(row => row.productId === p.id).mockupIds, []);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(row => row.id === p.id), f.p);
    assert.equal(await f.app.store.get('productTypes', `legacy-${p.id}`), null);
    const response = await f.post(f.p); assert.equal(response.status, 400, await response.clone().text());
    await f.restart(); await f.state(); await f.unchanged();
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  }
});

test('structural reader preserves usable historical semantics, sparse text and effective physical override geometry', async t => {
  const p = product(), type = p.catalog.typeSnapshot;
  type.kind = 'mug'; type.status = 'archived'; type.sizeLabel = 'Color'; type.title = 'x'.repeat(300);
  type.surfaces[0].quad = [{x: .1, y: .1}, {x: .9, y: .1}, {x: .9, y: .9}, {x: .1, y: .9}];
  type.surfaces[0].zone = [.1, .1, .9, .9];
  type.sizes[0].surfaceOverrides = {front: {widthMm: 200, heightMm: 300}};
  p.catalog.layouts[0].layers = [{id: 'history-text', type: 'text', text: 'History', font: 'Old font', weight: 999, sizePt: 18, color: '#123456', x: .2, y: .2, width: .4, height: .2, rotation: 0}];
  assert.equal(catalog.hasCatalogSnapshot(p), true);
  const surface = resolvePrintSurface(p.catalog, 'front');
  assert.equal(surface.widthMm, 200); assert.equal(surface.heightMm, 300);
  assert.deepEqual(getPrintableRect(surface), {x: .025, y: 5 / 300, width: .95, height: 1 - 10 / 300});
  assert.equal(callbacks.readableCatalog(p), p.catalog);
  assert.doesNotThrow(() => callbacks.productFacts(p, 1));
  assert.throws(() => catalog.validateCatalogProduct(p));
  const f = await fixture(t, p); await f.start(); await f.state(); await f.restart(); await f.unchanged();
  const extreme = product(); extreme.catalog.typeSnapshot.surfaces[0].widthMm = Number.MAX_VALUE;
  assert.equal(catalog.hasCatalogSnapshot(extreme), true);
});

test('store descriptionHtml rejects nonstrings and oversized UTF16 before API writes, retaining SQLite history and zero/null costs', async t => {
  const p = product(); p.catalog.variants[0].price = 0; p.catalog.variants[0].cost = null;
  const f = await fixture(t, p); await f.start();
  for (const value of [{html: 'bad'}, [], 7, true, 'x'.repeat(50001), '😀'.repeat(25001)]) {
    const record = {...f.p, storeOverrides: {shop: {currency: 'USD', prices: {[p.catalog.variants[0].id]: 0}, descriptionHtml: value}}};
    const r = await f.post(record); assert.equal(r.status, 400, await r.clone().text()); await f.unchanged();
  }
  let current = f.p;
  for (const value of [undefined, null, '', '<p>Merchant</p>', '😀'.repeat(25000)]) {
    const record = {...current, storeOverrides: {shop: {currency: 'USD', prices: {[p.catalog.variants[0].id]: 0}, descriptionHtml: value}}};
    const r = await f.post(record); assert.equal(r.status, 200, await r.clone().text());
    const saved = await r.json(); current = saved; assert.deepEqual(saved.storeOverrides, JSON.parse(JSON.stringify(record.storeOverrides)));
    assert.equal(saved.catalog.variants[0].price, 0); assert.equal(saved.catalog.variants[0].cost, null);
    await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), saved);
    assert.deepEqual(await f.app.store.get('mockups', 'history'), f.history); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
  }
});
