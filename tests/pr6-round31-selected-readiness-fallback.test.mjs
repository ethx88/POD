import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, productHasInk, hasCatalogSnapshot, validateCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';
import {startServer} from '../server/index.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {renderPrintArtworkView, renderArtwork} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';
const ast = ts.createSourceFile('Products.tsx', readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function action(name, bindings) {let found; function visit(n) {if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n; ts.forEachChild(n, visit);} visit(ast); assert.ok(found); const code = ts.transpileModule(`const result = ${found.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText; return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));}
const readableCatalog = action('readableCatalog', {hasCatalogSnapshot});
const needsCatalogRepair = action('needsCatalogRepair', {hasCatalogSnapshot});
const productFacts = action('productFacts', {productHasInk, readableCatalog, needsCatalogRepair});
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round31-ink-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(value) {const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)}); assert.equal(response.status, 200, await response.clone().text()); return response.json();}};
}
function product(id = 'product') {return createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: ''}, {id});}


test('selected nonfirst missing layout permits actual Ready callback/current native proof/API/restart while preserving main blank/history/PNG', async t => {
  const f = await fixture(t), bytes = await sharp({create: {width: 12, height: 12, channels: 4, background: '#c73540'}}).png().toBuffer();
  const artwork = await f.app.store.saveAsset({name: 'fallback.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const p = createCatalogProduct(createProductType('backpack'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'selected-pocket'});
  p.catalog.selectedSurfaceId = 'front-pocket'; p.artworkUrl = artwork.url;
  p.catalog.layouts = p.catalog.layouts.filter(layout => layout.surfaceId !== 'front-pocket');
  const before = structuredClone(p);
  const png = await renderArtwork(f.app.store, {product: p, slots: []}, {});
  const blank = structuredClone(p); blank.artworkUrl = '';
  const blankPng = await renderArtwork(f.app.store, {product: blank, slots: []}, {});
  assert.notDeepEqual(await sharp(png).raw().toBuffer(), await sharp(blankPng).raw().toBuffer(), 'native renderer draws selected pocket flat fallback despite blank main');
  const image = await f.app.store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  p.mockupIds = ['pocket-proof'];
  const proof = {id: p.mockupIds[0], title: 'Approved pocket', createdAt: '2026-01-01T00:00:00Z', productId: p.id, status: 'approved', imageUrl: image.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', surfaceId: 'front-pocket', product: structuredClone(p)}};
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  await f.app.store.upsert('mockups', proof); const draft = await f.post(p);
  assert.deepEqual((await deriveMockupApprovals(draft, [proof], f.app.store)).mockupIds, [proof.id]); assert.equal(countCurrentApprovedMockups(draft, [proof]), 1);
  const inputBeforeCallback = structuredClone(draft);
  let saved; const messages = [];
  await action('changeStatus', {productFacts, needsCatalogRepair, approved: () => 1, STATUS_LABEL: {ready: 'Sẵn sàng'}, saveRecord: async (_collection, value) => {saved = await f.post(value);}, studio: {refresh: async () => {}, notify: (...args) => messages.push(args)}})(draft, 'ready');
  assert.ok(saved, JSON.stringify(messages)); assert.equal(saved.status, 'ready'); assert.deepEqual(productFacts(draft, 1).blockers, []); assert.deepEqual(draft, inputBeforeCallback);
  assert.deepEqual(saved.catalog.layouts, before.catalog.layouts); assert.doesNotThrow(() => validateCatalogProduct(saved));
  await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), saved); assert.deepEqual(await f.app.store.get('mockups', proof.id), proof); assert.deepEqual(await fs.readFile(image.path), png); assert.deepEqual(await fs.readFile(artwork.path), bytes);
});

test('selected present blank and unselected layoutless panels cannot borrow fallback, while authored known peers and calendar semantic ink remain eligible', () => {
  const p = createCatalogProduct(createProductType('backpack'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'negative-pocket'});
  p.artworkUrl = '/assets/00000000-0000-4000-8000-000000000001'; p.catalog.selectedSurfaceId = 'front-pocket';
  assert.equal(productHasInk(p), false, 'present selected blank masks flat');
  const main = p.catalog.typeSnapshot.surfaces.find(surface => surface.id === 'main-panel');
  p.catalog.layouts = p.catalog.layouts.filter(layout => layout.surfaceId !== main.id);
  assert.equal(productHasInk(p), false, 'unselected absent main cannot read selected pocket flat');
  p.catalog.layouts.find(layout => layout.surfaceId === 'front-pocket').artworkUrl = p.artworkUrl;
  assert.equal(productHasInk(p), true, 'authored known panel ink remains valid');
  p.catalog.layouts.find(layout => layout.surfaceId === 'front-pocket').artworkUrl = '';
  p.catalog.layouts.push({surfaceId: main.id, artworkUrl: p.artworkUrl, placement: structuredClone(p.placement)});
  assert.equal(productHasInk(p), true, 'authored ink on an unselected known peer still paints the native product');
  const calendar = createCatalogProduct(createProductType('calendar'), {id: 'design', title: 'Dates only', imageUrl: ''}, {id: 'calendar-semantic'});
  calendar.catalog.selectedSurfaceId = 'month-06';
  assert.equal(productHasInk(calendar), true, 'generated calendar text remains ink even without artwork');
  const before = structuredClone(calendar); assert.doesNotThrow(() => validateCatalogProduct(calendar)); assert.deepEqual(calendar, before, 'text budget and semantic calendar validation preserve input');
});
