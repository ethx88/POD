import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, validateCatalogProduct} from '../shared/catalog.mjs';
import {resolvePrintSurface} from '../shared/print-layout.mjs';
import {catalogSyncFingerprint, completeProductSync, startServer} from '../server/index.mjs';

function editorFunction(name, bindings = {}) {
  const file = '../src/editor/ProductEditor.tsx';
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) expression = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(expression, name);
  const code = ts.transpileModule(`const result = ${expression};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}
const project = editorFunction('syncCatalogProduct', {resolvePrintSurface,
  getSurfaceLayout: editorFunction('getSurfaceLayout'), surfaceExportSize: editorFunction('surfaceExportSize')});
function productFixture(artworkUrl = '/samples/bloom.svg') {
  const type = createProductType('tshirt', 'selection-type');
  type.sizes[1].surfaceOverrides = {front: {widthMm: 240, heightMm: 280}};
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: artworkUrl},
    {id: 'selection-product', colorIds: type.colors.slice(0, 2).map(c => c.id), sizeIds: type.sizes.slice(0, 2).map(s => s.id)});
  product.catalog.variants.forEach((v, i) => {v.price = 10 + i;});
  return project(product, product.catalog);
}
function selectOther(product) {
  const other = product.catalog.variants.at(-1);
  return project(product, {...product.catalog, selectedColorId: other.colorId, selectedSizeId: other.sizeId});
}
test('actual editor color/size projection leaves listing fingerprint unchanged', () => {
  const product = productFixture(), selected = selectOther(product);
  validateCatalogProduct(selected);
  assert.notEqual(selected.color, product.color); assert.notEqual(selected.price, product.price);
  assert.notEqual(selected.exportWidth, product.exportWidth);
  assert.equal(catalogSyncFingerprint(selected), catalogSyncFingerprint(product));
  for (const mutate of [p => {p.catalog.variants[0].price++;}, p => {p.catalog.layouts[0].artworkUrl = '/assets/new';},
    p => {p.catalog.typeSnapshot.sizes[1].surfaceOverrides.front.widthMm++;}, p => {p.title += ' changed';},
    p => {p.mockupBackgroundColor = '#123456';}, p => {p.catalog.variants[0].enabled = false;}]) {
    const changed = structuredClone(selected); mutate(changed);
    assert.notEqual(catalogSyncFingerprint(changed), catalogSyncFingerprint(product));
  }
  const fallback = structuredClone(product); fallback.catalog.layouts = [];
  const changedFallback = {...fallback, artworkUrl: '/assets/changed-fallback'};
  assert.notEqual(catalogSyncFingerprint(fallback), catalogSyncFingerprint(changedFallback), 'flat fallback artwork still affects approved media');
  const partial = structuredClone(product); partial.catalog.layouts = partial.catalog.layouts.filter(layout => layout.surfaceId === 'front');
  partial.backArtworkUrl = '/assets/flat-back'; validateCatalogProduct(partial);
  assert.notEqual(catalogSyncFingerprint(partial), catalogSyncFingerprint({...partial, exportWidth: partial.exportWidth + 100}), 'a missing back layout still reads shared flat export dimensions');
});
test('saving only preview selection retains synced status and both store mapping proofs', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pod-selection-sync-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'design.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = productFixture(asset.url); await app.store.upsert('products', product);
  for (const id of ['one', 'two']) {
    await app.store.upsert('stores', {id, name: id, kind: 'shopify', domain: `${id}.myshopify.com`});
    await app.store.upsert('remoteMaps', {id: `${id}:${product.id}`, productId: product.id, storeId: id, remoteId: 'gid://shopify/Product/123', status: 'synced'});
  }
  let synced = await completeProductSync(app.store, product, 'one'); synced = await completeProductSync(app.store, synced, 'two');
  const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(selectOther(synced))});
  assert.equal(response.status, 200); const saved = await response.json();
  assert.equal(saved.status, 'synced'); assert.equal(saved.revision, synced.revision + 1);
  const state = await fetch(`http://127.0.0.1:${app.port}/api/state`).then(r => r.json());
  assert.equal(state.stores.length, 2);
  for (const id of ['one', 'two']) {
    const mapping = await app.store.get('remoteMaps', `${id}:${product.id}`);
    assert.equal(mapping.localProductFingerprint, catalogSyncFingerprint(saved));
  }
  const stale = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(synced)});
  assert.equal(stale.status, 409);
});
