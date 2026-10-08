import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import * as catalog from '../shared/catalog.mjs';
import {resolvePrintSurface} from '../shared/print-layout.mjs';
import {createCalendarLayers, normalizeCalendarYear} from '../shared/calendar.mjs';
import {startServer} from '../server/index.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
import {countCurrentApprovedMockups, catalogVisualState, CURRENT_MOCKUP_RECIPE_REVISION} from '../shared/mockup-readiness.mjs';

const ast = ts.createSourceFile('Products.tsx', readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function named(name) {let found; function visit(n) {if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n; ts.forEachChild(n, visit);} visit(ast); assert.ok(found); return found;}
function execute(name, bindings = {}) {const code = ts.transpileModule(`const action = ${named(name).getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText; return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));}
const variantsForTypeUpdate = execute('variantsForTypeUpdate', {stableSuffix: execute('stableSuffix'), variantSku: catalog.variantSku});
const projectTypeUpdateGroups = execute('projectTypeUpdateGroups');
const typeUpdateVisualSignature = execute('typeUpdateVisualSignature', {catalogVisualState, CURRENT_MOCKUP_RECIPE_REVISION, MOCKUP_COMPOSITOR: catalog.MOCKUP_COMPOSITOR, MOCKUP_PROJECTION: catalog.MOCKUP_PROJECTION});
const typeUpdateChangesVisualState = execute('typeUpdateChangesVisualState', {typeUpdateVisualSignature});
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round29-type-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(value) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});}};
}

test('actual type update callback uses bounded generator for new long-ID variants while retaining custom SKUs, IDs and raw history through API/restart', async t => {
  const f = await fixture(t), type = catalog.createProductType('tshirt', 'T'.repeat(128));
  const product = catalog.createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: ''}, {id: 'P'.repeat(128)});
  product.catalog.variants[0].sku = 'MERCHANT-CUSTOM-SKU';
  await f.app.store.upsert('products', product);
  const history = {id: 'history', productId: product.id, status: 'approved', templateRecipe: {product: structuredClone(product)}};
  await f.app.store.upsert('mockups', history);
  const target = structuredClone(type); target.revision++;
  const size = {...target.sizes[0], id: 'S'.repeat(128), name: 'New size'}; target.sizes.push(size);
  target.combinations.push({colorId: target.colors[0].id, sizeId: size.id, enabled: true});
  let saved; const notices = [];
  await execute('apply', {resolvePrintSurface, createCalendarLayers, normalizeCalendarYear, product, target, current: type, palette: true, prices: true, surfaces: false, storePrices: {}, missingForeignPrices: [], variantsForTypeUpdate, projectTypeUpdateGroups, countCurrentApprovedMockups, typeUpdateChangesVisualState, validateCatalogProduct: catalog.validateCatalogProduct, validateStoreOverrides: catalog.validateStoreOverrides, setBusy() {}, studio: {state: {stores: [], mockups: []}, notify: (...args) => notices.push(args)}, onSaved() {}, saveRecord: async (_collection, value) => {const response = await f.post(value); assert.equal(response.status, 200, await response.clone().text()); saved = await response.json();}})();
  assert.ok(saved, JSON.stringify(notices));
  const added = saved.catalog.variants.find(v => v.sizeId === size.id);
  assert.equal(added.sku.length, 255); assert.equal(added.sku, catalog.createCatalogProduct(target, {id: 'design', title: 'Design', imageUrl: ''}, {id: product.id}).catalog.variants.find(v => v.sizeId === size.id).sku);
  for (const original of product.catalog.variants) {const retained = saved.catalog.variants.find(v => v.id === original.id); assert.equal(retained.sku, original.sku); assert.equal(retained.price, original.price);}
  await f.restart(); assert.deepEqual(await f.app.store.get('products', saved.id), saved); assert.deepEqual(await f.app.store.get('mockups', history.id), history);
});

test('current native proof cannot promote Draft snapshots with Color size label or duplicate enabled names; valid captured Draft status remains unchanged', async t => {
  const f = await fixture(t), bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'art.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  for (const problem of ['size-label', 'color-names', 'size-names', 'valid']) {
    const product = catalog.createCatalogProduct(catalog.createProductType('tshirt', `type-${problem}`), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: problem});
    product.catalog.typeSnapshot.status = 'draft';
    if (problem === 'size-label') product.catalog.typeSnapshot.sizeLabel = ' Color ';
    if (problem === 'color-names') {product.catalog.typeSnapshot.colors[1].name = product.catalog.typeSnapshot.colors[0].name; product.catalog.variants.filter(v => v.colorId === product.catalog.typeSnapshot.colors[1].id).forEach(v => v.colorName = product.catalog.typeSnapshot.colors[0].name);}
    if (problem === 'size-names') {product.catalog.typeSnapshot.sizes[1].name = product.catalog.typeSnapshot.sizes[0].name; product.catalog.variants.filter(v => v.sizeId === product.catalog.typeSnapshot.sizes[1].id).forEach(v => v.sizeName = product.catalog.typeSnapshot.sizes[0].name);}
    const png = await renderNativeSnapshotView(product, 'front', bytes), proofAsset = await f.app.store.saveAsset({name: 'proof.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
    product.mockupIds = [`proof-${problem}`];
    const proof = {id: product.mockupIds[0], title: 'Proof', createdAt: '2026-01-01T00:00:00Z', productId: product.id, status: 'approved', imageUrl: proofAsset.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: catalog.MOCKUP_COMPOSITOR, projection: catalog.MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}};
    await f.app.store.upsert('mockups', proof);
    await f.app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const draft = await f.post(product); assert.equal(draft.status, 200); const saved = await draft.json();
    assert.deepEqual((await deriveMockupApprovals(saved, [proof], f.app.store)).mockupIds, [proof.id]);
    let expectedHistorical = saved;
    for (const status of ['ready', 'synced']) {
      const candidate = {...saved, status}, before = structuredClone(candidate);
      if (status === 'ready') {const response = await f.post(candidate); assert.equal(response.status, problem === 'valid' ? 200 : 400, await response.clone().text());}
      if (status === 'synced' && problem !== 'valid') {
        // An existing historical Synced record must reject writes without silently demoting or rewriting it.
        await f.app.store.upsert('products', candidate); expectedHistorical = candidate;
        const response = await f.post(candidate); assert.equal(response.status, 400, await response.clone().text());
        assert.deepEqual(await f.app.store.get('products', candidate.id), candidate);
      }
      if (problem !== 'valid') assert.throws(() => catalog.validateCatalogProduct(candidate), /size option label|unique.*names/i); else assert.doesNotThrow(() => catalog.validateCatalogProduct(candidate));
      assert.deepEqual(candidate, before, 'validation never rewrites captured snapshot status');
    }
    const persisted = await f.app.store.get('products', product.id); assert.equal(persisted.catalog.typeSnapshot.status, 'draft');
    if (problem !== 'valid') assert.deepEqual(persisted, expectedHistorical);
    await f.restart(); assert.deepEqual(await f.app.store.get('products', product.id), persisted); assert.deepEqual(await f.app.store.get('mockups', proof.id), proof); assert.deepEqual(await fs.readFile(proofAsset.path), png);
  }
});

test('Draft products retain Draft/Archived snapshot compatibility without normalizing stored labels or status', () => {
  for (const status of ['draft', 'archived']) {
    const product = catalog.createCatalogProduct(catalog.createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: ''}, {id: `compat-${status}`});
    product.catalog.typeSnapshot.status = status;
    product.catalog.typeSnapshot.sizeLabel = 'Color';
    product.catalog.typeSnapshot.colors[1].name = product.catalog.typeSnapshot.colors[0].name;
    product.catalog.variants.filter(v => v.colorId === product.catalog.typeSnapshot.colors[1].id).forEach(v => v.colorName = product.catalog.typeSnapshot.colors[0].name);
    const before = structuredClone(product);
    assert.doesNotThrow(() => catalog.validateCatalogProduct(product));
    assert.deepEqual(product, before);
    assert.throws(() => catalog.validateCatalogProduct({...product, status: 'ready'}), /size option label/);
  }
});
