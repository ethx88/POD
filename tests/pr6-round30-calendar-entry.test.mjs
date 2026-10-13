import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {renderArtwork, renderPrintArtworkView} from '../server/storefront.mjs';
import {createProductType, createCatalogProduct, variantSku, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {createCalendarLayers, normalizeCalendarYear} from '../shared/calendar.mjs';

const source = readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Products.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(root, predicate) {
  let found;
  function visit(node) {if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit);}
  visit(root);
  assert.ok(found, 'actual component callback exists');
  return found;
}
function execute(node, bindings) {
  const code = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));
}
const modal = find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'UpdateTypeModal');
const apply = find(modal, node => ts.isFunctionDeclaration(node) && node.name?.text === 'apply');
const projectTypeUpdateGroups = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'projectTypeUpdateGroups'), {});
const stableSuffix = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'stableSuffix'), {});
const variantsForTypeUpdate = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'variantsForTypeUpdate'), {stableSuffix, variantSku});

async function update(product, target, options = {}, persist) {
  let saved, savedCalls = 0;
  const busy = [], notifications = [];
  await execute(apply, {
    product, target, current: product.catalog.typeSnapshot,
    palette: true, prices: true, surfaces: true, ...options,
    storePrices: {}, missingForeignPrices: [],
    projectTypeUpdateGroups, variantsForTypeUpdate, createCalendarLayers, normalizeCalendarYear, fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface,
    validateCatalogProduct, validateStoreOverrides,
    setBusy: value => busy.push(value),
    studio: {state: {stores: []}, notify: (...args) => notifications.push(args)},
    saveRecord: async (collection, value) => {assert.equal(collection, 'products'); saved = persist ? await persist(value) : structuredClone(value);},
    onSaved: () => savedCalls++,
  })();
  assert.ok(saved, JSON.stringify(notifications));
  assert.equal(savedCalls, 1);
  assert.deepEqual(busy, [true, false]);
  return saved;
}



test('noncalendar surface ID collisions still initialize calendar year/dates while preserving user photo/style/history through actual callback/API/restart/render', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round30-calendar-entry-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 16, height: 12, channels: 4, background: '#dd3355'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'personal.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const type = createProductType('tshirt', 'entry-type');
  type.surfaces[0].id = 'cover'; type.surfaces[1].id = 'month-01';
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'entry-product'});
  product.catalog.selectedSurfaceId = 'month-01';
  const text = {id: 'personal-note', type: 'text', name: 'Personal', text: 'My calendar', font: 'Lora', weight: 400, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .2, y: .2, width: .4, height: .1, rotation: 0};
  const photo = {id: 'personal-photo', type: 'image', name: 'Edited photo', src: asset.url, designId: 'design', visible: true, locked: false, x: .12, y: .08, width: .65, height: .4, rotation: 11};
  for (const layout of product.catalog.layouts) {layout.artworkUrl = asset.url; layout.layers = [structuredClone(photo), structuredClone(text)]; layout.colorArtworks = {[type.colors[0].id]: asset.url};}
  const target = structuredClone(type), calendar = createProductType('calendar');
  Object.assign(target, {kind: 'calendar', templateKind: 'calendar', calendarYear: 2028, surfaces: calendar.surfaces, revision: type.revision + 1});
  for (const size of target.sizes) size.surfaceOverrides = {'month-01': {widthMm: 110, heightMm: 150}};
  const before = structuredClone(product), history = {id: 'entry-history', title: 'Saved proof', createdAt: '2026-01-01T00:00:00Z', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, product: structuredClone(product)}};
  await app.store.upsert('products', product); await app.store.upsert('mockups', history);
  const saved = await update(product, target, {}, async value => {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  });
  const actual = await renderPrintArtworkView(app.store, {product: saved, slots: []}, {}, 'front', 'month-01');
  const noDates = structuredClone(saved); noDates.catalog.layouts.find(l => l.surfaceId === 'month-01').layers = noDates.catalog.layouts.find(l => l.surfaceId === 'month-01').layers.filter(l => !/^calendar-(date-|weekday-|month-title)/.test(l.id));
  const missing = await renderPrintArtworkView(app.store, {product: noDates, slots: []}, {}, 'front', 'month-01');
  assert.notDeepEqual(await sharp(actual).raw().toBuffer(), await sharp(missing).raw().toBuffer(), 'actual monthly PNG includes generated dates and weekdays');
  assert.equal(saved.kind, 'calendar'); assert.equal(saved.catalog.typeSnapshot.calendarYear, 2028); assert.equal(saved.catalog.layouts.length, 13);
  for (const surface of saved.catalog.typeSnapshot.surfaces) {
    const layout = saved.catalog.layouts.find(l => l.surfaceId === surface.id);
    const sizeIds = [...new Set(saved.catalog.variants.filter(v => v.enabled).map(v => v.sizeId))];
    const resolved = sizeIds.map(id => ({...surface, ...saved.catalog.typeSnapshot.sizes.find(size => size.id === id)?.surfaceOverrides?.[surface.id]}));
    const generated = createCalendarLayers(surface, 2028, layout.artworkUrl, layout.designId).map(layer => fitLayerToSurfaces(layer, resolved));
    assert.deepEqual(layout.layers.filter(layer => /^calendar-(date-|weekday-|month-title|cover-title)/.test(layer.id)), generated.filter(layer => /^calendar-(date-|weekday-|month-title|cover-title)/.test(layer.id)), 'generated page geometry fits every enabled selected size');
    const dates = layout.layers.filter(l => l.id.startsWith('calendar-date-'));
    assert.deepEqual(dates.map(l => [l.id, l.text]), generated.filter(l => l.id.startsWith('calendar-date-')).map(l => [l.id, l.text]));
    if (surface.pageRole === 'month') {assert.equal(layout.layers.filter(l => l.id.startsWith('calendar-weekday-')).length, 7); assert.match(layout.layers.find(l => l.id === 'calendar-month-title').text, /2028/);} else assert.equal(layout.layers.find(l => l.id === 'calendar-cover-title').text, '2028');
  }
  for (const layout of before.catalog.layouts) {
    const kept = saved.catalog.layouts.find(l => l.surfaceId === layout.surfaceId);
    assert.deepEqual(kept.colorArtworks, layout.colorArtworks); assert.equal(kept.artworkUrl, layout.artworkUrl);
    for (const layer of layout.layers) assert.deepEqual(kept.layers.find(l => l.id === layer.id), layer);
  }
  assert.equal(saved.catalog.layouts.find(l => l.surfaceId === 'month-02').layers.filter(l => l.id.startsWith('calendar-date-')).length, 29);
  assert.deepEqual(product, before);
  const colliding = structuredClone(before);
  colliding.catalog.layouts.find(layout => layout.surfaceId === 'month-01').layers.find(layer => layer.id === 'personal-note').id = 'calendar-month-title';
  let writes = 0;
  await assert.rejects(update(colliding, target, {}, async value => {writes++; return value;}), /layer ids must be unique/i);
  assert.equal(writes, 0, 'reserved user IDs abort the actual callback without dropping or renaming user content');
  const duplicate = structuredClone(saved);
  duplicate.catalog.layouts.find(layout => layout.surfaceId === 'month-01').layers.find(layer => layer.id === 'personal-note').id = 'calendar-month-title';
  const rejected = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(duplicate)});
  assert.equal(rejected.status, 400, await rejected.clone().text());
  assert.deepEqual(await app.store.get('products', saved.id), saved);
  await app.close(); app = await startServer({dataDir});
  assert.deepEqual(await app.store.get('products', saved.id), saved); assert.deepEqual(await app.store.get('mockups', history.id), history); assert.deepEqual(await fs.readFile(asset.path), bytes);
});
