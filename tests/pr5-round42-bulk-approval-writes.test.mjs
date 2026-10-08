import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';
import {createProductType, createCatalogProduct, hasCatalogSnapshot, productHasInk, validateCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
const source = ts.createSourceFile('Products.tsx', readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(root, name) {let found; function visit(node) {if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; ts.forEachChild(node, visit);} visit(root); assert.ok(found, name); return found;}
function execute(node, bindings) {const code = ts.transpileModule(`const action = ${node.getText(source)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText; return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));}
const readableCatalog = execute(find(source, 'readableCatalog'), {hasCatalogSnapshot});
const needsCatalogRepair = execute(find(source, 'needsCatalogRepair'), {hasCatalogSnapshot});
const productFacts = execute(find(source, 'productFacts'), {readableCatalog, needsCatalogRepair, productHasInk});
const bulkPriceProduct = execute(find(source, 'bulkPriceProduct'), {needsCatalogRepair, validateCatalogProduct});
async function fixture(t, status) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round42-bulk-writes-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#194cee'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'proof.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const products = [], proofs = [];
  for (let i = 0; i < 3; i++) {
    const type = createProductType('tshirt', `type-${i}`);
    const product = createCatalogProduct(type, {id: 'design', title: `Design ${i}`, imageUrl: asset.url}, {id: `product-${i}`, colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]});
    product.status = status; product.mockupIds = [`proof-${i}`]; product.catalog.variants[0].priceOverride = true; product.catalog.variants[0].price = 37 + i;
    product.price = 37 + i;
    const proof = {id: product.mockupIds[0], title: 'Proof', productId: product.id, imageUrl: asset.url, status: 'approved', createdAt: '2026-01-01T00:00:00Z', source: 'product-template', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}};
    await app.store.upsert('products', product); await app.store.upsert('mockups', proof); products.push(product); proofs.push(proof);
  }
  const notifications = [], requests = [], busy = []; let active = 0, peak = 0, refreshes = 0, completed = 0;
  const studio = {notify: (...args) => notifications.push(args), refresh: async () => {refreshes++;}};
  const originalAsset = app.store.assetById;
  app.store.assetById = async id => {await new Promise(resolve => setTimeout(resolve, 35)); return originalAsset(id);};
  const saveRecord = async (collection, product) => {
    assert.equal(collection, 'products'); active++; peak = Math.max(peak, active); requests.push(product.id);
    try {const r = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(product)}); const body = await r.json(); if (!r.ok) throw new Error(body.error ?? JSON.stringify(body)); return body;} finally {active--;}
  };
  return {get app() {return app;}, products, proofs, asset, bytes, studio, saveRecord, notifications, requests, busy,
    stats: () => ({peak, refreshes, completed}), onSaved: () => {completed++;}, setBusy: value => busy.push(value),
    async restart() {await app.close(); app = await startServer({dataDir});},
    async unchangedHistory() {for (const proof of proofs) assert.deepEqual(await app.store.get('mockups', proof.id), proof); assert.deepEqual(await fs.readFile(asset.path), bytes);}};
}
async function ready(f, products = f.products, overrides = {}) {
  await execute(find(source, 'markSelectedReady'), {selectedProducts: products, studio: f.studio, productFacts, approved: () => 1, setBulkBusy: f.setBusy, saveRecord: f.saveRecord, ...overrides})();
}
async function price(f, products = f.products, transforms = products.map(() => value => value + 5), overrides = {}) {
  const modal = find(source, 'BulkPriceModal');
  await execute(find(modal, 'apply'), {previews: products.map((product, i) => ({product, transform: transforms[i]})), setBusy: f.setBusy, saveRecord: f.saveRecord, bulkPriceProduct, studio: f.studio, onSaved: f.onSaved, ...overrides})();
}
for (const operation of ['ready', 'price']) test(`actual bulk ${operation} callback/API saves every independently approved product in selection order across the global epoch`, async t => {
  const f = await fixture(t, operation === 'ready' ? 'draft' : 'ready'), before = structuredClone(f.products);
  await (operation === 'ready' ? ready(f) : price(f));
  assert.equal(f.notifications[0][1]?.error, undefined, JSON.stringify(f.notifications));
  assert.equal(f.stats().peak, 1, 'each save settles before the next request starts');
  assert.deepEqual(f.requests, before.map(p => p.id)); assert.deepEqual(f.busy, [true, false]);
  assert.equal(f.notifications.length, 1); assert.notEqual(f.notifications[0][1]?.error, true, JSON.stringify(f.notifications));
  const saved = [];
  for (const original of before) {
    const current = await f.app.store.get('products', original.id); saved.push(current);
    assert.equal(current.status, 'ready'); assert.equal(current.revision, original.revision + 1);
    assert.deepEqual(current.catalog.variants.map(v => v.id), original.catalog.variants.map(v => v.id));
    assert.equal(current.catalog.variants[0].price, original.catalog.variants[0].price + (operation === 'price' ? 5 : 0));
    assert.equal(current.catalog.variants[0].priceOverride, true);
  }
  assert.deepEqual(f.products, before); await f.unchangedHistory();
  await f.restart(); for (const p of saved) assert.deepEqual(await f.app.store.get('products', p.id), p); await f.unchangedHistory();
  assert.equal(operation === 'ready' ? f.stats().refreshes : f.stats().completed, 1);
});

test('bulk Ready continues after an actual per-product revision conflict and reports skipped blockers in the original order', async t => {
  const f = await fixture(t, 'draft'), before = structuredClone(f.products);
  await f.app.store.upsertRevision('products', {...f.products[1], revision: f.products[1].revision + 1, title: 'Concurrent merchant edit'}, f.products[1].revision);
  const blocked = structuredClone(f.products[0]); blocked.id = 'blocked'; blocked.title = 'Blocked'; blocked.artworkUrl = ''; blocked.catalog.layouts.forEach(l => {l.artworkUrl = '';});
  await ready(f, [...f.products, blocked]);
  assert.deepEqual(f.requests, f.products.map(p => p.id)); assert.equal(f.stats().peak, 1);
  assert.equal((await f.app.store.get('products', f.products[0].id)).status, 'ready');
  assert.equal((await f.app.store.get('products', f.products[1].id)).title, 'Concurrent merchant edit');
  assert.equal((await f.app.store.get('products', f.products[2].id)).status, 'ready');
  assert.match(f.notifications[0][0], /2\/4/); assert.match(f.notifications[0][0], /Blocked:.*Design 1.*:/);
  assert.equal(f.notifications[0][1].error, true); assert.deepEqual(f.products, before); await f.unchangedHistory();
});

test('bulk price catches synchronous transform failures and actual stale revisions while saving later manual prices unchanged in identity', async t => {
  const f = await fixture(t, 'ready'), before = structuredClone(f.products);
  await f.app.store.upsertRevision('products', {...f.products[1], revision: f.products[1].revision + 1, title: 'Concurrent price edit'}, f.products[1].revision);
  await price(f, f.products, [() => {throw new Error('Invalid transform');}, value => value + 5, value => value + 7]);
  assert.deepEqual(f.requests, [f.products[1].id, f.products[2].id]); assert.equal(f.stats().peak, 1);
  assert.deepEqual(await f.app.store.get('products', f.products[0].id), before[0]);
  assert.equal((await f.app.store.get('products', f.products[1].id)).title, 'Concurrent price edit');
  const last = await f.app.store.get('products', f.products[2].id); assert.equal(last.price, before[2].price + 7); assert.equal(last.catalog.variants[0].priceOverride, true);
  assert.match(f.notifications[0][0], /1\/3/); assert.match(f.notifications[0][0], /Design 0.*: Invalid transform; Design 1.*:/);
  assert.equal(f.stats().completed, 1); assert.deepEqual(f.products, before); await f.unchangedHistory();
});
