import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import React, {useMemo, useState} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as catalog from '../shared/catalog.mjs';
import * as readiness from '../shared/mockup-readiness.mjs';
import {resolvePrintSurface} from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';

const createdAt = '2026-10-08T00:00:00Z';
const design = {id: 'design', title: 'Design', imageUrl: ''};
function legacy(id, catalogValue) {return {id, title: `Legacy ${id}`, kind: 'tshirt', color: '#ffffff', price: 29,
  sizes: ['S'], artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0},
  exportWidth: 1800, exportHeight: 2400, status: 'draft', revision: 1, createdAt, mockupIds: ['history'], catalog: catalogValue};}
async function fixture(t, source, type) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round37-catalog-'));
  const store = await createStorage({dataDir}); let app;
  t.after(async () => {if (app) await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff3355'}}).png().toBuffer();
  const asset = await store.saveAsset({name: 'immutable.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  source = {...source, artworkUrl: asset.url};
  const history = {id: 'history', title: 'History', productId: source.id, imageUrl: asset.url, createdAt, status: 'approved',
    templateRecipe: {version: 2, view: 'front', templateRevision: 'native-alpha-v4', product: structuredClone(source)}};
  await store.upsert('products', source); await store.upsert('mockups', history);
  await store.upsert('stores', {id: 'shop', name: 'Shop', domain: 'fixture.myshopify.com'});
  await store.upsert('remoteMaps', {id: `shop:${source.id}`, storeId: 'shop', productId: source.id, remoteId: 'gid://shopify/Product/7'});
  if (type) await store.upsert('productTypes', type);
  await store.close();
  return {dataDir, source, history, asset, bytes, get app() {return app;},
    async start() {app = await startServer({dataDir});},
    async restart() {await app.close(); app = undefined; await this.start();},
    async post(record) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});},
    async state() {const response = await fetch(`http://127.0.0.1:${app.port}/api/state`); assert.equal(response.status, 200, await response.clone().text()); return response.json();}};
}
async function immutable(f, backup) {
  assert.deepEqual(await f.app.store.get('mockups', 'history'), f.history);
  assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
  if (backup) assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
}
const source = ts.createSourceFile('Products.tsx', readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function named(name) {let found; function visit(node) {if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; ts.forEachChild(node, visit);} visit(source); assert.ok(found); return found;}
function execute(name, bindings = {}) {const code = ts.transpileModule(`const action = ${named(name).getText(source).replace(/^export /, '')};`, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText; return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));}
function ui(state, view) {
  const previews = []; const stub = ({children}) => React.createElement('div', null, children);
  const studio = {state, search: '', view, setView() {}, notify() {}, openEditor() {throw new Error('Malformed product must not open editor');}};
  const names = ['readableCatalog', 'needsCatalogRepair', 'productFacts', 'priceLabel', 'ProductsPage', 'ProductCard', 'Readiness', 'ListingStatus'];
  const code = names.filter(name => source.statements.some(node => ts.isFunctionDeclaration(node) && node.name?.text === name)).map(name => named(name).getText(source).replace(/^export /, '')).join('\n');
  const bindings = {React, useMemo, useState, useStudio: () => studio, hasCatalogSnapshot: catalog.hasCatalogSnapshot, productHasInk: catalog.productHasInk,
    countCurrentApprovedMockups: readiness.countCurrentApprovedMockups, byNewest: rows => rows, matches: () => true,
    PRODUCT_LABELS: {tshirt: 'Tshirt'}, STATUS_LABEL: {draft: 'Nháp'}, STATUS_TONE: {draft: 'draft'},
    ProductPreview: props => {previews.push(props); return React.createElement('div', null, 'Preview');},
    PageHeader: stub, Chips: stub, Empty: stub, IconButton: ({label, disabled}) => React.createElement('button', {disabled}, label),
    Modal: stub, StatusPill: stub, TableWrap: stub, ViewToggle: stub,
    AlertTriangle: stub, Check: stub, CheckCircle2: stub, Copy: stub, ExternalLink: stub, Layers3: stub, Plus: stub, RefreshCw: stub, Shirt: stub, SlidersHorizontal: stub, Trash2: stub, X: stub};
  const js = ts.transpileModule(code, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  const component = Function(...Object.keys(bindings), js + ';return ProductsPage;')(...Object.values(bindings));
  return {html: renderToStaticMarkup(React.createElement(component)), previews};
}

const malformed = [{}, true, 'legacy-extra', [], {version: 1, variants: {}}, {version: 2}];
test('malformed truthy catalog preserves SQLite raw record and approved history while state/UI fail closed; API repair resumes', async t => {
  for (const [index, value] of malformed.entries()) {
    const f = await fixture(t, legacy(`malformed-${index}`, value)); await f.start();
    const state = await f.state();
    assert.deepEqual(state.products.find(row => row.id === f.source.id), f.source);
    assert.deepEqual(state.mockupApprovals.find(row => row.productId === f.source.id).mockupIds, []);
    assert.equal(state.listingSummaries[0].status, 'outdated');
    for (const view of ['grid', 'list']) {
      const rendered = ui(state, view);
      assert.match(rendered.html, /Cần sửa dữ liệu rõ ràng/);
      assert.match(rendered.html, /disabled=""/);
      assert.ok(rendered.previews.every(preview => preview.catalog === undefined));
    }
    assert.equal(readiness.isCurrentApprovedMockup(f.history, f.source), false);
    assert.equal(readiness.countCurrentApprovedMockups(f.source, [f.history]), 0);
    assert.equal(readiness.catalogVisualState(f.source), null);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    assert.deepEqual(backup.products.find(row => row.id === f.source.id), f.source);
    assert.equal(await f.app.store.get('productTypes', `legacy-${f.source.id}`), null);
    assert.deepEqual(await f.app.store.list('designs'), []);
    await f.restart(); await f.state(); await immutable(f, backup);
    assert.deepEqual(await f.app.store.get('products', f.source.id), f.source);
    const invalidWrite = await f.post(f.source); assert.equal(invalidWrite.status, 400);
    const repair = await f.post({...f.source, catalog: null}); assert.equal(repair.status, 200, await repair.clone().text());
    await f.restart(); const repaired = await f.app.store.get('products', f.source.id); catalog.validateCatalogProduct(repaired);
    await f.state(); await immutable(f, backup);
  }
});

test('shape classifier rejects unsafe nested arrays, null rows, currencies and layers but retains historical semantic snapshots', async t => {
  const type = catalog.createProductType('tshirt', 'type');
  const valid = catalog.createCatalogProduct(type, design, {id: 'shape'});
  const nullable = structuredClone(valid); nullable.catalog.layouts[0].layers = null;
  catalog.validateCatalogProduct(nullable); assert.equal(catalog.hasCatalogSnapshot(nullable), true);
  const nullableFixture = await fixture(t, nullable); await nullableFixture.start(); await nullableFixture.restart();
  assert.deepEqual(await nullableFixture.app.store.get('products', nullable.id), nullableFixture.source);
  const alterations = [p => p.catalog.variants = [null], p => p.catalog.typeSnapshot.surfaces = {},
    p => p.catalog.typeSnapshot.colors = [null], p => p.catalog.layouts = [null],
    p => p.catalog.typeSnapshot.surfaces[0].views = {}, p => p.catalog.typeSnapshot.currency = 'not-currency',
    p => delete p.catalog.typeSnapshot.sizeLabel, p => p.catalog.layouts[0].layers = [{type: 'text', text: {}, visible: true}]];
  for (const alter of alterations) {
    const p = structuredClone(valid); alter(p);
    assert.equal(catalog.hasCatalogSnapshot(p), false);
    assert.equal(catalog.productHasInk(p), false);
    const f = await fixture(t, p); await f.start(); const state = await f.state();
    assert.deepEqual(await f.app.store.get('products', p.id), f.source);
    assert.doesNotThrow(() => ui(state, 'grid'));
  }
  const historical = structuredClone(valid);
  historical.catalog.typeSnapshot.surfaces[0].widthMm = Number.MAX_VALUE;
  historical.catalog.typeSnapshot.sizeLabel = 'Color';
  historical.catalog.layouts[0].layers = [{id: 'text', type: 'text', text: 'Old font', font: 'Retired Font', weight: 999,
    sizePt: 30, color: '#000000', align: 'center', x: .2, y: .2, width: .4, height: .4, rotation: 0}];
  assert.equal(catalog.hasCatalogSnapshot(historical), true);
  const f = await fixture(t, historical); await f.start(); await f.restart();
  assert.deepEqual(await f.app.store.get('products', historical.id), f.source);
});

test('malformed catalog deferral retains old fatal source geometry, owned quad and unverified back guards', async t => {
  for (const fault of ['geometry', 'quad', 'back']) {
    const p = legacy(`fatal-${fault}`, {});
    if (fault === 'geometry') p.exportWidth = -1;
    if (fault === 'back') p.kind = 'mousepad';
    const type = fault === 'geometry' ? undefined : catalog.createProductType(p.kind, `legacy-${p.id}`);
    if (type) {type.legacyProductId = p.id; if (fault === 'quad') type.surfaces[0].quad = [{x: 0, y: 0}];
      if (fault === 'back') type.surfaces.push({...type.surfaces[0], id: 'back', views: ['back']});}
    const f = await fixture(t, p, type);
    await assert.rejects(f.start(), fault === 'geometry' ? /surface widthMm/ : fault === 'quad' ? /quad/i : /unverified nonprintable back/);
  }
});

test('malformed catalog and prior rendering deferral still validate old geometry, quad and back before any owned type write', async t => {
  for (const fault of ['none', 'geometry', 'quad', 'back']) {
    const p = legacy(`mixed-${fault}`, {});
    if (fault === 'geometry') p.exportWidth = -1;
    if (fault === 'back') p.kind = 'mousepad';
    const type = catalog.createProductType(p.kind, `legacy-${p.id}`);
    type.legacyProductId = p.id; type.description = {};
    if (fault === 'quad') type.surfaces[0].quad = [{x: 0, y: 0}];
    if (fault === 'back') type.surfaces.push({...type.surfaces[0], id: 'back', views: ['back']});
    const f = await fixture(t, p, type);
    if (fault === 'none') {
      await f.start(); await f.state();
      const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
      await f.restart(); await immutable(f, backup);
      assert.deepEqual(await f.app.store.get('productTypes', type.id), type);
      assert.deepEqual(await f.app.store.get('products', p.id), f.source);
    } else {
      await assert.rejects(f.start(), fault === 'geometry' ? /surface widthMm/ : fault === 'quad' ? /quad/i : /unverified nonprintable back/);
      const store = await createStorage({dataDir: f.dataDir});
      try {
        assert.deepEqual(await store.get('productTypes', type.id), type);
        assert.deepEqual(await store.get('products', p.id), f.source);
        assert.deepEqual(await store.get('mockups', f.history.id), f.history);
        assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
      } finally {await store.close();}
    }
  }
});

test('approved malformed nested catalog plus mapping cannot abort the actual state API', async t => {
  for (const value of [{version: 1, typeSnapshot: {surfaces: {}}}, {version: 1, variants: {}}]) {
    const f = await fixture(t, legacy('nested-state', value)); await f.start();
    const state = await f.state();
    assert.deepEqual(state.products[0], f.source);
    assert.deepEqual(state.mockupApprovals[0].mockupIds, []);
    assert.equal(state.listingSummaries[0].status, 'outdated');
    await immutable(f);
  }
});

test('actual App open-editor and product-route callbacks refuse malformed catalogs while valid and legacy routes remain usable', () => {
  const appSource = ts.createSourceFile('App.tsx', readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let open, route;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(appSource) === 'openEditor') open = node.initializer.arguments[0];
    if (ts.isCallExpression(node) && node.expression.getText(appSource) === 'useEffect'
      && node.arguments[0].getText(appSource).includes("const parts=route.split")) route = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(appSource); assert.ok(open); assert.ok(route);
  function callback(node, bindings) {
    const code = ts.transpileModule(`const action = ${node.getText(appSource)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
    return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));
  }
  const valid = catalog.createCatalogProduct(catalog.createProductType('tshirt', 'route-type'), design, {id: 'route-valid'});
  for (const p of [...malformed.map((value, index) => legacy(`route-${index}`, value)), legacy('route-legacy', null), valid]) {
    let editing, destination, page;
    const bindings = {hasCatalogSnapshot: catalog.hasCatalogSnapshot, setEditing: value => {editing = value;},
      navigate: value => {destination = value;}, setPage: value => {page = value;}, setSearch() {},
      state: {products: [p]}, route: `/products/${p.id}`, NAV: [{id: 'products'}]};
    const invalid = Boolean(p.catalog) && !catalog.hasCatalogSnapshot(p);
    callback(open, bindings)(p);
    assert.equal(editing, invalid ? null : p);
    assert.equal(destination, invalid ? '/products' : `/products/${p.id}`);
    callback(route, bindings)();
    assert.equal(editing, invalid ? null : p); assert.equal(page, 'products');
  }
});

test('actual Home counters exclude malformed catalog approvals without altering valid or legacy counts', () => {
  const text = readFileSync(new URL('../src/pages/Home.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('Home.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'HomePage');
  const statements = [];
  for (const statement of declaration.body.statements) {
    if (statement.getText(ast).startsWith('const unseenOrders')) break;
    statements.push(statement.getText(ast));
  }
  const code = ts.transpileModule(`function counters() {${statements.join('\n')} return {readyToSync, pendingMockups, approvedMockups, approved: state.products.map(p => approved(p.id))};}`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  const valid = catalog.createCatalogProduct(catalog.createProductType('tshirt', 'home-type'), design, {id: 'home-valid'});
  valid.status = 'ready';
  const state = {products: [{...legacy('home-malformed', {}), status: 'ready'}, valid, {...legacy('home-legacy', null), status: 'ready'}],
    mockups: [{id: 'bad', productId: 'home-malformed', status: 'approved'}, {id: 'valid', productId: valid.id, status: 'approved'}, {id: 'legacy', productId: 'home-legacy', status: 'ready'}]};
  const original = structuredClone(state);
  const actual = Function('useStudio', 'useState', 'hasCatalogSnapshot', `${code}\nreturn counters();`)(() => ({state}), () => [null, () => {}], catalog.hasCatalogSnapshot);
  assert.deepEqual(actual, {readyToSync: 2, pendingMockups: 1, approvedMockups: 2, approved: [0, 1, 1]});
  assert.deepEqual(state, original);
});

const variantsForTypeUpdate = execute('variantsForTypeUpdate', {stableSuffix: execute('stableSuffix'), variantSku: catalog.variantSku});
const projectTypeUpdateGroups = execute('projectTypeUpdateGroups');
const bulkPriceProduct = execute('bulkPriceProduct', {needsCatalogRepair: p => Boolean(p.catalog) && !catalog.hasCatalogSnapshot(p), validateCatalogProduct: catalog.validateCatalogProduct});
test('type combination defaults refresh through the actual Products callback, preserving manual overrides and historical snapshots', async t => {
  for (const palette of [false, true]) {
    const type = catalog.createProductType('tshirt', `priced-${palette}`);
    type.combinations[0].price = 35; type.combinations[0].cost = null;
    const p = catalog.createCatalogProduct(type, design, {id: `priced-product-${palette}`});
    assert.equal(Object.hasOwn(p.catalog.variants[0], 'priceOverride'), false);
    const manual = p.catalog.variants[1]; manual.price = 0; manual.priceOverride = true;
    const f = await fixture(t, p); await f.start();
    const target = structuredClone(type); target.revision++; target.combinations[0].price = 48;
    const extra = {...target.sizes[0], id: 'new-size', name: 'New size'};
    target.sizes.push(extra); target.combinations.push({colorId: target.colors[0].id, sizeId: extra.id, enabled: true, price: 52, cost: null});
    let saved; const notices = [];
    await execute('apply', {product: f.source, target, current: type, palette, prices: true, surfaces: false,
      storePrices: {}, missingForeignPrices: [], variantsForTypeUpdate, projectTypeUpdateGroups,
      countCurrentApprovedMockups: readiness.countCurrentApprovedMockups, typeUpdateChangesVisualState: () => false, resolvePrintSurface,
      validateCatalogProduct: catalog.validateCatalogProduct, validateStoreOverrides: catalog.validateStoreOverrides,
      setBusy() {}, studio: {state: {stores: [], mockups: []}, notify: (...args) => notices.push(args)}, onSaved() {},
      saveRecord: async (_collection, value) => {const response = await f.post(value); assert.equal(response.status, 200, await response.clone().text()); saved = await response.json();}})();
    assert.ok(saved, JSON.stringify(notices));
    assert.equal(saved.catalog.variants[0].price, 48); assert.equal(saved.catalog.variants[0].cost, null);
    assert.equal(saved.catalog.variants.find(v => v.id === manual.id).price, 0);
    assert.equal(saved.catalog.variants.find(v => v.id === manual.id).priceOverride, true);
    if (palette) {const added = saved.catalog.variants.find(v => v.sizeId === extra.id); assert.equal(added.price, 52); assert.equal(Object.hasOwn(added, 'priceOverride'), false);}
    const edited = bulkPriceProduct(saved, () => 0); assert.ok(edited.catalog.variants.every(v => !v.enabled || (v.price === 0 && v.priceOverride === true)));
    await f.restart(); assert.deepEqual(await f.app.store.get('products', saved.id), saved); await immutable(f);
  }
});

test('new palette variants keep explicit zero price and null cost defaults without claiming merchant override ownership', () => {
  const type = catalog.createProductType('tshirt', 'zero-default-type');
  const p = catalog.createCatalogProduct(type, design, {id: 'zero-default-product'});
  const target = structuredClone(type);
  const size = {...target.sizes[0], id: 'zero-size', name: 'Zero default'};
  target.sizes.push(size);
  target.combinations.push({colorId: target.colors[0].id, sizeId: size.id, enabled: true, price: 0, cost: null});
  const generated = variantsForTypeUpdate(p, target, true).find(variant => variant.sizeId === size.id);
  assert.equal(generated.price, 0); assert.equal(generated.cost, null);
  assert.equal(Object.hasOwn(generated, 'priceOverride'), false);
  const historical = structuredClone(p); historical.catalog.variants[0].priceOverride = true;
  assert.equal(variantsForTypeUpdate(historical, type, true)[0].priceOverride, true);
  const malformedProduct = {...p, catalog: {}};
  assert.throws(() => bulkPriceProduct(malformedProduct, () => 1), /sửa dữ liệu rõ ràng/);
});
