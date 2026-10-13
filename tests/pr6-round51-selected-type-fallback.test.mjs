import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import * as catalog from '../shared/catalog.mjs';
import * as print from '../shared/print-layout.mjs';
import * as calendar from '../shared/calendar.mjs';
import * as readiness from '../shared/mockup-readiness.mjs';
import {startServer} from '../server/index.mjs';
import {renderArtwork, renderPrintArtworkView} from '../server/storefront.mjs';
const ast = ts.createSourceFile('Products.tsx', readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function named(name, root = ast) {let result; function visit(node) {if (!result && ts.isFunctionDeclaration(node) && node.name?.text === name) result = node; ts.forEachChild(node, visit);} visit(root); assert.ok(result, name); return result;}
function execute(node, bindings) {const code = ts.transpileModule(node.getText(ast).replace(/^export /, ''), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText; return Function(...Object.keys(bindings), `${code};return ${node.name.text};`)(...Object.values(bindings));}
async function update(product, options = {}, persist) {
  const before = structuredClone(product), notices = []; let saved, done = 0;
  const bindings = {...catalog, ...print, ...calendar, ...readiness};
  for (const name of ['stableSuffix', 'projectTypeUpdateGroups', 'variantsForTypeUpdate', 'typeUpdateVisualSignature', 'typeUpdateChangesVisualState']) bindings[name] = execute(named(name), bindings);
  const target = structuredClone(product.catalog.typeSnapshot); target.revision++; target.sizes.forEach(size => {size.price += 2;}); options.changeTarget?.(target);
  await execute(named('apply', named('UpdateTypeModal')), {...bindings, product, current: product.catalog.typeSnapshot, target, palette: false, prices: true, surfaces: false, ...options, storePrices: {}, missingForeignPrices: [], setBusy() {}, studio: {state: {stores: [], mockups: options.mockups ?? []}, notify: (...args) => notices.push(args)}, saveRecord: async (collection, next) => {assert.equal(collection, 'products'); saved = persist ? await persist(next) : structuredClone(next);}, onSaved: () => done++})();
  assert.ok(saved, JSON.stringify(notices)); assert.equal(done, 1); assert.deepEqual(product, before); return saved;
}
async function fixture(t) {const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round51-selected-type-')); let app = await startServer({dataDir}); t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});}); return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(value) {const r = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)}); assert.equal(r.status, 200, await r.clone().text()); return r.json();}};}

test('price-only type refresh preserves selected layoutless pocket fallback, native PNG/current proof and raw evidence through API/restart', async t => {
  const f = await fixture(t);
  const asset = async (name, color) => {const bytes = await sharp({create: {width: 18, height: 26, channels: 4, background: color}}).png().toBuffer(); return {bytes, ...await f.app.store.saveAsset({name, dataUrl: `data:image/png;base64,${bytes.toString('base64')}`})};};
  const flat = await asset('flat.png', '#cc3355'), peer = await asset('peer.png', '#2266bb');
  const type = catalog.createProductType('backpack', 'pocket-type'), p = catalog.createCatalogProduct(type, {id: 'flat-design', title: 'Pocket', imageUrl: flat.url}, {id: 'pocket-product'});
  p.catalog.selectedSurfaceId = 'front-pocket'; p.catalog.layouts = p.catalog.layouts.filter(layout => layout.surfaceId !== 'front-pocket');
  p.catalog.layouts[0].artworkUrl = peer.url; p.catalog.layouts[0].designId = 'peer-design';
  p.placement = {x: .25, y: .25, width: .4, height: .4, rotation: 7};
  const selected = print.resolvePrintSurface(p.catalog, 'front', 'front-pocket'); p.exportWidth = Math.round(selected.widthMm * selected.dpi / 25.4); p.exportHeight = Math.round(selected.heightMm * selected.dpi / 25.4);
  const png = await renderArtwork(f.app.store, {product: p, slots: []}, {}), image = await f.app.store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  p.mockupIds = ['pocket-proof']; const proof = {id: 'pocket-proof', title: 'Approved pocket', productId: p.id, imageUrl: image.url, status: 'approved', createdAt: '2026-10-08T00:00:00Z', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: catalog.MOCKUP_COMPOSITOR, projection: catalog.MOCKUP_PROJECTION, view: 'front', surfaceId: 'front-pocket', product: structuredClone(p)}};
  await f.app.store.upsert('productTypes', type); await f.app.store.upsert('mockups', proof);
  let saved = await f.post(p); saved = await f.post({...saved, status: 'ready'}); const before = structuredClone(saved);
  const backup = {id: 'catalog-v1', products: [before], mockups: [proof]}; await f.app.store.upsert('catalogBackups', backup);
  const next = await update(saved, {mockups: [proof]}, value => f.post(value));
  assert.equal(next.artworkUrl, before.artworkUrl); assert.equal(next.designId, before.designId); assert.deepEqual(next.placement, before.placement); assert.equal(next.catalog.selectedSurfaceId, 'front-pocket'); assert.deepEqual(next.catalog.layouts, before.catalog.layouts);
  assert.equal(next.status, 'ready'); assert.equal(readiness.countCurrentApprovedMockups(next, [proof]), 1); assert.deepEqual(await renderArtwork(f.app.store, {product: next, slots: []}, {}), png);
  assert.equal(next.catalog.variants[0].price, before.catalog.variants[0].price + 2);
  const geometry = await update(next, {surfaces: true, mockups: [proof], changeTarget: target => {const pocket = target.surfaces.find(surface => surface.id === 'front-pocket'); pocket.widthMm = 35; pocket.heightMm = 35; pocket.safeInsetMm = 10;}}, value => f.post(value));
  assert.equal(geometry.status, 'draft'); assert.equal(readiness.countCurrentApprovedMockups(geometry, [proof]), 0); assert.notDeepEqual(await renderArtwork(f.app.store, {product: geometry, slots: []}, {}), png);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', next.id), geometry); assert.deepEqual(await f.app.store.get('mockups', proof.id), proof); assert.deepEqual(await f.app.store.get('catalogBackups', backup.id), backup); assert.deepEqual(await fs.readFile(flat.path), flat.bytes); assert.deepEqual(await fs.readFile(peer.path), peer.bytes); assert.deepEqual(await fs.readFile(image.path), png);
});

test('selected authored or blank front is authoritative; selected back keeps front mapping and calendar keeps selected semantic page', async () => {
  for (const blank of [false, true]) {
    const p = catalog.createCatalogProduct(catalog.createProductType('backpack'), {id: 'flat', title: 'Design', imageUrl: '/samples/bloom.png'}, {id: `authored-${blank}`});
    p.catalog.selectedSurfaceId = 'front-pocket'; const pocket = p.catalog.layouts.find(l => l.surfaceId === 'front-pocket'); pocket.artworkUrl = blank ? '' : '/samples/weekend.png'; pocket.designId = 'pocket'; pocket.placement = {x: .2, y: .25, width: .4, height: .4, rotation: 3};
    for (const surfaces of [false, true]) {const next = await update(p, {surfaces}); assert.equal(next.artworkUrl, pocket.artworkUrl); assert.equal(next.designId, pocket.designId); for (const key of ['x', 'y', 'width', 'height', 'rotation']) assert.ok(Math.abs(next.placement[key] - pocket.placement[key]) < 1e-12);
    if (!surfaces) assert.deepEqual(next.catalog.layouts, p.catalog.layouts); else for (const layout of next.catalog.layouts) {const original = p.catalog.layouts.find(l => l.surfaceId === layout.surfaceId); assert.deepEqual({...layout, placement: original.placement}, original); for (const key of ['x', 'y', 'width', 'height', 'rotation']) assert.ok(Math.abs(layout.placement[key] - original.placement[key]) < 1e-12);}}
  }
  const back = catalog.createCatalogProduct(catalog.createProductType('tshirt'), {id: 'front', title: 'Design', imageUrl: '/samples/bloom.png'}, {id: 'back-selected'}); back.catalog.selectedSurfaceId = 'back'; back.catalog.layouts.find(l => l.surfaceId === 'back').artworkUrl = '/samples/weekend.png';
  const nextBack = await update(back, {surfaces: true}); assert.equal(nextBack.artworkUrl, back.catalog.layouts.find(l => l.surfaceId === 'front').artworkUrl); assert.equal(nextBack.backArtworkUrl, '/samples/weekend.png');
  const dated = catalog.createCatalogProduct(catalog.createProductType('calendar'), {id: 'design', title: 'Calendar', imageUrl: '/samples/bloom.png'}, {id: 'calendar'}); dated.catalog.selectedSurfaceId = 'month-02';
  const nextCalendar = await update(dated, {surfaces: true}); assert.equal(nextCalendar.catalog.selectedSurfaceId, 'month-02'); for (const layout of nextCalendar.catalog.layouts) {const original = dated.catalog.layouts.find(l => l.surfaceId === layout.surfaceId); assert.deepEqual({...layout, placement: original.placement}, original); for (const key of ['x', 'y', 'width', 'height', 'rotation']) assert.ok(Math.abs(layout.placement[key] - original.placement[key]) < 1e-12);} assert.equal(nextCalendar.catalog.typeSnapshot.calendarYear, dated.catalog.typeSnapshot.calendarYear);
});


test('surface group preserves existing selected layoutless flat ownership while blank peer remains blank', async t => {
  const f = await fixture(t), bytes = await sharp({create: {width: 18, height: 26, channels: 4, background: '#cc3355'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'fallback.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const type = catalog.createProductType('backpack', 'geometry-type'), p = catalog.createCatalogProduct(type, {id: 'flat-design', title: 'Pocket', imageUrl: ''}, {id: 'geometry-product'});
  p.artworkUrl = asset.url; p.catalog.selectedSurfaceId = 'front-pocket'; p.catalog.layouts = p.catalog.layouts.filter(layout => layout.surfaceId !== 'front-pocket'); p.placement = {x: .25, y: .25, width: .4, height: .4, rotation: 7};
  const selected = print.resolvePrintSurface(p.catalog, 'front', 'front-pocket'); p.exportWidth = Math.round(selected.widthMm * selected.dpi / 25.4); p.exportHeight = Math.round(selected.heightMm * selected.dpi / 25.4);
  await f.app.store.upsert('productTypes', type); const saved = await f.post(p);
  const original = await renderPrintArtworkView(f.app.store, {product: saved, slots: []}, {}, 'front', 'front-pocket');
  const next = await update(saved, {surfaces: true}, value => f.post(value));
  const actual = await renderPrintArtworkView(f.app.store, {product: next, slots: []}, {}, 'front', 'front-pocket');
  const inkPixels = async png => {const {data, info} = await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject: true}); let count = 0; for (let i = 3; i < data.length; i += info.channels) if (data[i]) count++; return count;};
  await fs.writeFile('/tmp/pod-round51-selected-surface-pixels.json', JSON.stringify({before: await inkPixels(original), after: await inkPixels(actual)}));
  const pocket = next.catalog.layouts.find(layout => layout.surfaceId === 'front-pocket'); assert.equal(pocket.artworkUrl, p.artworkUrl); assert.equal(pocket.designId, p.designId);
  for (const key of ['x', 'y', 'width', 'height', 'rotation']) assert.ok(Math.abs(pocket.placement[key] - p.placement[key]) < 1e-12);
  assert.equal(next.catalog.layouts.find(layout => layout.surfaceId === 'main-panel').artworkUrl, '');
  assert.deepEqual(await renderPrintArtworkView(f.app.store, {product: next, slots: []}, {}, 'front', 'front-pocket'), original);
  assert.deepEqual(p.catalog.layouts, saved.catalog.layouts);
  const absent = structuredClone(saved); absent.catalog.layouts = [];
  const absentBefore = structuredClone(absent); const both = await update(absent, {surfaces: true});
  assert.equal(both.catalog.layouts.find(layout => layout.surfaceId === 'main-panel').artworkUrl, ''); assert.equal(both.catalog.layouts.find(layout => layout.surfaceId === 'front-pocket').artworkUrl, asset.url); assert.deepEqual(absent, absentBefore);
  const removed = await update(absent, {surfaces: true, changeTarget: target => {target.surfaces = target.surfaces.filter(surface => surface.id !== 'front-pocket');}}); assert.equal(removed.catalog.selectedSurfaceId, 'main-panel'); assert.equal(removed.catalog.layouts[0].artworkUrl, asset.url);
  const changed = await update(saved, {surfaces: true, changeTarget: target => {const pocket = target.surfaces.find(surface => surface.id === 'front-pocket'); pocket.widthMm = 35; pocket.heightMm = 35; pocket.safeInsetMm = 10;}});
  const fitted = changed.catalog.layouts.find(layout => layout.surfaceId === 'front-pocket'); assert.equal(fitted.artworkUrl, asset.url); assert.ok(fitted.placement.width < p.placement.width); assert.equal(fitted.placement.rotation, p.placement.rotation); catalog.validateCatalogProduct(changed);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', next.id), next); assert.deepEqual(await fs.readFile(asset.path), bytes);
});
