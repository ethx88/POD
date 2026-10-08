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
import {renderPrintArtworkView} from '../server/storefront.mjs';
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

for (const view of ['front', 'back']) test(`absent ${view} layout flat fallback unlocks actual Products Ready callback with current native proof/API/restart and unchanged history/PNG`, async t => {
  const f = await fixture(t), bytes = await sharp({create: {width: 12, height: 12, channels: 4, background: '#c73540'}}).png().toBuffer();
  const artwork = await f.app.store.saveAsset({name: 'fallback.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`}), p = product(view);
  p.catalog.layouts = p.catalog.layouts.filter(layout => layout.surfaceId !== view);
  if (view === 'front') p.artworkUrl = artwork.url; else {p.backArtworkUrl = artwork.url; p.backPlacement = structuredClone(p.placement);}
  const printed = await renderPrintArtworkView(f.app.store, {product: p, slots: []}, {}, view);
  const stats = await sharp(printed).ensureAlpha().stats(); assert.ok(stats.channels[3].max > 0, 'actual renderer draws the flat fallback');
  const png = await renderNativeSnapshotView(p, view, printed), image = await f.app.store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  p.mockupIds = [`proof-${view}`];
  const proof = {id: p.mockupIds[0], title: 'Approved fallback', createdAt: '2026-01-01T00:00:00Z', productId: p.id, status: 'approved', imageUrl: image.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view, product: structuredClone(p)}};
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  await f.app.store.upsert('mockups', proof); const savedDraft = await f.post(p);
  assert.deepEqual((await deriveMockupApprovals(savedDraft, [proof], f.app.store)).mockupIds, [proof.id]);
  assert.equal(countCurrentApprovedMockups(savedDraft, [proof]), 1);
  let saved; const messages = [];
  await action('changeStatus', {productFacts, needsCatalogRepair, approved: () => 1, STATUS_LABEL: {ready: 'Sẵn sàng'}, saveRecord: async (_collection, value) => {saved = await f.post(value);}, studio: {refresh: async () => {}, notify: (...args) => messages.push(args)}})(savedDraft, 'ready');
  assert.ok(saved, JSON.stringify(messages)); assert.equal(saved.status, 'ready');
  assert.equal(productHasInk(savedDraft), true); assert.deepEqual(productFacts(savedDraft, 1).blockers, []);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), saved); assert.deepEqual(await f.app.store.get('mockups', proof.id), proof); assert.deepEqual(await fs.readFile(image.path), png); assert.deepEqual(await fs.readFile(artwork.path), bytes);
});

test('present blank selected layout stays authoritative over flat or unselected peer/color artwork', () => {
  const p = product(); p.artworkUrl = '/assets/00000000-0000-4000-8000-000000000001'; p.backArtworkUrl = p.artworkUrl;
  assert.equal(productHasInk(p), false);
  p.catalog.layouts[0].colorArtworks = {[p.catalog.typeSnapshot.colors[1].id]: p.artworkUrl, [p.catalog.selectedColorId]: ''};
  assert.equal(productHasInk(p), false);
  p.catalog.layouts.push({surfaceId: 'orphan-peer', artworkUrl: p.artworkUrl, placement: structuredClone(p.placement)});
  assert.equal(productHasInk(p), false);
  const peer = {...p.catalog.typeSnapshot.surfaces[0], id: 'unselected-peer'}; p.catalog.typeSnapshot.surfaces.push(peer);
  p.catalog.layouts.push({surfaceId: peer.id, artworkUrl: p.artworkUrl, placement: structuredClone(p.placement)});
  assert.equal(productHasInk(p), true, 'authored ink on a known peer remains visible in native multi-panel composition');
});

test('unsupported back views cannot borrow top-level artwork; valid front layers/wrap opposed ink preserve their contracts', () => {
  const p = createCatalogProduct(createProductType('poster'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'poster'});
  p.catalog.layouts = []; p.backArtworkUrl = '/assets/00000000-0000-4000-8000-000000000001'; assert.equal(productHasInk(p), false);
  p.artworkUrl = p.backArtworkUrl; assert.equal(productHasInk(p), true); assert.doesNotThrow(() => validateCatalogProduct(p));
  const wrap = createCatalogProduct(createProductType('mug'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'wrap'});
  wrap.catalog.layouts[0].mode = 'opposed'; wrap.catalog.layouts[0].secondaryArtworkUrl = p.artworkUrl; assert.equal(productHasInk(wrap), true);
  wrap.catalog.layouts[0].secondaryArtworkUrl = ''; wrap.catalog.layouts[0].layers = [{id: 'text', type: 'text', text: 'Ink', visible: true, x: .2, y: .2, width: .4, height: .2, rotation: 0, sizePt: 18, font: 'Be Vietnam Pro', weight: 400, color: '#123456'}]; assert.equal(productHasInk(wrap), true);
  wrap.catalog.layouts[0].layers[0].visible = false; assert.equal(productHasInk(wrap), false);
});
