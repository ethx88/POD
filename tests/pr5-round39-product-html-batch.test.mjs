import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';

const at = '2026-10-08T00:00:00Z';
const design = {id: 'design', title: 'Design', imageUrl: '', createdAt: at, tags: []};
function typeWithVariants(count) {
  const type = createProductType('tshirt', 'batch-type'); type.colors = [type.colors[0]];
  type.sizes = Array.from({length: count}, (_, i) => ({id: `size-${i}`, name: `Size ${i}`, price: 29, cost: null}));
  type.combinations = type.sizes.map(size => ({colorId: type.colors[0].id, sizeId: size.id, enabled: true}));
  return type;
}
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round39-boundaries-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});},
    async post(route, body) {return fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});}};
}

test('base product HTML rejects malformed or oversized input without persistence mutation; nullable boundaries and manual prices survive restart', async t => {
  const f = await fixture(t); const p = createCatalogProduct(typeWithVariants(1), design, {id: 'html-product'});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff3355'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'history.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  p.artworkUrl = asset.url; p.catalog.variants[0].price = 0; p.catalog.variants[0].priceOverride = true; p.catalog.variants[0].sku = 'MERCHANT-SKU';
  const history = {id: 'history', title: 'Approved', productId: p.id, imageUrl: asset.url, createdAt: at, status: 'approved', templateRecipe: {product: structuredClone(p)}};
  await f.app.store.upsert('mockups', history);
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  let response = await f.post('/api/records/products', p); assert.equal(response.status, 200); let current = await response.json();
  for (const descriptionHtml of [{}, [], 1, true, 'x'.repeat(50001), '😀'.repeat(25001)]) {
    response = await f.post('/api/records/products', {...current, descriptionHtml});
    assert.equal(response.status, 400, await response.clone().text()); assert.deepEqual(await f.app.store.get('products', p.id), current);
  }
  response = await f.post('/api/records/products', {...p, id: 'legacy-html', catalog: null, descriptionHtml: {old: 'object'}});
  assert.equal(response.status, 400); assert.equal(await f.app.store.get('products', 'legacy-html'), null);
  for (const descriptionHtml of [undefined, null, '', '<p>Merchant <strong>copy</strong></p>', '😀'.repeat(25000)]) {
    response = await f.post('/api/records/products', {...current, descriptionHtml}); assert.equal(response.status, 200, await response.clone().text());
    current = await response.json(); assert.equal(current.descriptionHtml, descriptionHtml);
    assert.equal(current.catalog.variants[0].price, 0); assert.equal(current.catalog.variants[0].cost, null);
    assert.equal(current.catalog.variants[0].priceOverride, true); assert.equal(current.catalog.variants[0].sku, 'MERCHANT-SKU');
    await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), current);
    assert.deepEqual(await f.app.store.get('mockups', 'history'), history); assert.deepEqual(await fs.readFile(asset.path), bytes);
  }
});

test('historical malformed base HTML remains raw on state/restart and requires explicit description repair before saving', async t => {
  const f = await fixture(t); const p = createCatalogProduct(typeWithVariants(1), design, {id: 'historical-html'}); p.descriptionHtml = {old: 'copy'};
  await f.app.store.upsert('products', p);
  const backup = {id: 'catalog-v1', createdAt: at, products: [structuredClone(p)]}; await f.app.store.upsert('catalogBackups', backup);
  await f.restart(); const r = await fetch(`http://127.0.0.1:${f.app.port}/api/state`); assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).products.find(row => row.id === p.id), p);
  let response = await f.post('/api/records/products', {...p, title: 'Explicit edit'}); assert.equal(response.status, 400);
  assert.deepEqual(await f.app.store.get('products', p.id), p); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  response = await f.post('/api/records/products', {...p, descriptionHtml: '<p>Repaired by merchant</p>'}); assert.equal(response.status, 200);
  const repaired = await response.json(); await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), repaired);
  assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
});

test('batch creation and changed selections cap enabled variants, preserving oversized draft retries, manual pricing and history', async t => {
  const f = await fixture(t), type = typeWithVariants(2049);
  let typeResponse = await f.post('/api/records/productTypes', type); assert.equal(typeResponse.status, 200, await typeResponse.clone().text());
  const disabledType = structuredClone(type); disabledType.id = 'disabled-type'; disabledType.combinations.at(-1).enabled = false;
  typeResponse = await f.post('/api/records/productTypes', disabledType); assert.equal(typeResponse.status, 200);
  await f.app.store.upsert('designs', design);
  const disabledResponse = await f.post('/api/catalog/batch', {batchId: 'disabled-batch', designId: design.id, items: [{typeId: disabledType.id, productId: 'disabled-product', colorIds: [type.colors[0].id], sizeIds: type.sizes.map(s => s.id)}]});
  const disabledResult = await disabledResponse.json(); assert.deepEqual(disabledResult.errors, []); assert.equal(disabledResult.products[0].catalog.variants.filter(v => v.enabled).length, 2048);
  const item = {typeId: type.id, productId: 'batch-product', colorIds: [type.colors[0].id], sizeIds: type.sizes.map(s => s.id)};
  const body = {batchId: 'batch', designId: design.id, items: [item]};
  let r = await f.post('/api/catalog/batch', body); assert.equal(r.status, 200); let result = await r.json();
  assert.equal(result.products.length, 0); assert.equal(result.errors[0].status, 400); assert.match(result.errors[0].error, /2048/);
  assert.equal(await f.app.store.get('products', item.productId), null);
  const limited = {...body, items: [{...item, sizeIds: item.sizeIds.slice(0, 2048)}]};
  r = await f.post('/api/catalog/batch', limited); result = await r.json(); assert.deepEqual(result.errors, []); assert.equal(result.products[0].catalog.variants.length, 2048);
  let current = result.products[0]; current.catalog.variants[0] = {...current.catalog.variants[0], price: 0, cost: null, priceOverride: true, sku: 'MANUAL'};
  r = await f.post('/api/records/products', current); assert.equal(r.status, 200); current = await r.json();
  r = await f.post('/api/catalog/batch', body); result = await r.json(); assert.equal(result.products.length, 0); assert.equal(result.errors[0].status, 400);
  assert.deepEqual(await f.app.store.get('products', item.productId), current);
  const oversized = createCatalogProduct(type, design, {id: item.productId, batchId: body.batchId});
  oversized.catalog.variants[0] = structuredClone(current.catalog.variants[0]); oversized.mockupIds = ['old-history'];
  r = await f.post('/api/records/products', {...oversized, revision: current.revision}); assert.equal(r.status, 200, await r.clone().text()); current = await r.json();
  assert.equal(current.catalog.variants.length, 2049);
  const history = {id: 'old-history', title: 'Approved history', createdAt: at, status: 'approved', productId: current.id, imageUrl: '', templateRecipe: {product: structuredClone(current)}};
  await f.app.store.upsert('mockups', history);
  r = await f.post('/api/catalog/batch', body); result = await r.json(); assert.deepEqual(result.errors, []); assert.deepEqual(result.products, [current]);
  r = await f.post('/api/catalog/batch', limited); result = await r.json(); assert.deepEqual(result.errors, []); current = result.products[0];
  assert.equal(current.catalog.variants.length, 2048); assert.equal(current.catalog.variants[0].price, 0); assert.equal(current.catalog.variants[0].cost, null);
  assert.equal(current.catalog.variants[0].sku, 'MANUAL'); assert.deepEqual(current.mockupIds, ['old-history']);
  r = await f.post('/api/catalog/batch', limited); assert.deepEqual((await r.json()).products, [current]);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', current.id), current); assert.deepEqual(await f.app.store.get('mockups', history.id), history);
});

const React = {createElement(type, props, ...children) {return {type, props: {...props, children}};}};
function find(node, predicate) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {for (const child of node) {const result = find(child, predicate); if (result) return result;} return;}
  return predicate(node) ? node : find(node.props?.children, predicate);
}
async function applyHarness(type, saved, api) {
  const ts = await import('typescript');
  const source = ts.createSourceFile('ApplyDesign.tsx', await fs.readFile(new URL('../src/pages/ApplyDesign.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'ApplyDesignPage');
  const js = ts.transpileModule(declaration.getText(source).replace(/^export /, ''), {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  let index = 0, draft = structuredClone(saved), errors = [];
  const storage = new Map([['pod-studio-catalog-batch-v1', JSON.stringify(saved)]]);
  const studio = {state: {productTypes: [type], designs: [design], products: []}, async refresh() {}, notify() {}, openEditor() {}};
  const bindings = {React, useStudio: () => studio, useState(initial) {const i = index++; return [i === 0 ? draft : (typeof initial === 'function' ? initial() : initial), value => {if (i === 0) draft = typeof value === 'function' ? value(draft) : value; if (i === 2) errors = value;}];},
    useEffect() {}, localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)},
    newId() {throw new Error('Restored retry IDs must remain unchanged');}, api, KEY: 'pod-studio-catalog-batch-v1',
    ArrowLeft: 'left', ArrowRight: 'right', Check: 'check', Layers: 'layers', LoaderCircle: 'loader', ProductPreview: 'preview', PRODUCT_LABELS: {tshirt: 'Tshirt'}, frontZone: () => [], batchPriceRange: () => '29 USD'};
  const component = Function(...Object.keys(bindings), js + ';return ApplyDesignPage;')(...Object.values(bindings));
  return {get draft() {return draft;}, get errors() {return errors;}, render() {index = 0; return component({onBack() {}});}};
}
test('actual Apply Design buttons and callback block oversized selection but allow 2048 enabled combinations with exact retry IDs', async () => {
  const type = typeWithVariants(2049), saved = {id: 'restored-batch', designId: design.id, step: 3,
    items: [{typeId: type.id, productId: 'restored-product', colorIds: [type.colors[0].id], sizeIds: type.sizes.map(size => size.id)}], completed: ['old-product']};
  const payloads = []; const api = async (route, body) => {payloads.push({route, body: structuredClone(body)}); return {products: [], errors: [{typeId: type.id, error: 'Retry fixture'}]};};
  const h = await applyHarness(type, saved, api), tree = h.render();
  const button = find(tree, node => node.type === 'button' && node.props.onClick?.constructor.name === 'AsyncFunction');
  assert.equal(button.props.disabled, true); assert.ok(find(tree, node => node.props?.role === 'alert'));
  await button.props.onClick(); assert.deepEqual(payloads, []); assert.match(h.errors.join(' '), /2048/); assert.deepEqual(h.draft, saved);
  type.combinations.at(-1).enabled = false;
  const validTree = h.render(), validButton = find(validTree, node => node.type === 'button' && node.props.onClick?.constructor.name === 'AsyncFunction');
  assert.equal(validButton.props.disabled, false); await validButton.props.onClick();
  assert.deepEqual(payloads, [{route: '/api/catalog/batch', body: {batchId: saved.id, designId: saved.designId, items: saved.items}}]);
  assert.equal(h.draft.id, saved.id); assert.equal(h.draft.items[0].productId, saved.items[0].productId); assert.deepEqual(h.draft.completed, saved.completed);
});
