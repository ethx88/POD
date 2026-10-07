import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {renderArtwork} from '../server/storefront.mjs';
import {createProductType, createCatalogProduct, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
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
const variantsForTypeUpdate = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'variantsForTypeUpdate'), {stableSuffix});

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


function fixture(imageUrl = '/calendar-photo.png') {
  const type = createProductType('calendar', 'calendar-kind-type');
  type.calendarYear = 2028;
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl}, {id: 'calendar-kind-product'});
  const users = ['personal-name', 'calendar-user-note', 'calendar-date-user', 'calendar-cover-title-personal'].map(id => ({id, type: 'text', name: 'Personal text', text: `Personal ${id}`, font: 'Lora', weight: 400, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .1, y: .2, width: .8, height: .1, rotation: 0}));
  for (const layout of product.catalog.layouts) {
    const photo = layout.layers.find(layer => layer.id === 'calendar-photo');
    Object.assign(photo, {x: .12, y: .08, width: .7, height: .45, rotation: 11, name: 'Personal edited photo'});
    layout.layers.push(...structuredClone(users));
    layout.colorArtworks = {[type.colors[0].id]: imageUrl};
  }
  const target = structuredClone(type);
  const backpack = createProductType('backpack');
  Object.assign(target, {kind: backpack.kind, templateKind: backpack.templateKind, surfaces: structuredClone(backpack.surfaces), revision: type.revision + 1});
  return {product, target, users};
}
function expectedPersonalLayers(layout, users) {return [layout.layers.find(layer => layer.id === 'calendar-photo'), ...users];}

for (const retainedId of [false, true]) {
  test(`actual calendar-to-backpack callback removes only known generated text with retained ID=${retainedId}`, async () => {
    const {product, target, users} = fixture();
    const original = retainedId ? product.catalog.layouts.find(layout => layout.surfaceId === 'month-06') : product.catalog.layouts[0];
    if (retainedId) target.surfaces[0].id = original.surfaceId;
    const before = structuredClone(product);
    const result = await update(product, target);
    const main = result.catalog.layouts[0], pocket = result.catalog.layouts[1];
    assert.deepEqual(main.layers, expectedPersonalLayers(original, users));
    assert.deepEqual(main.colorArtworks, original.colorArtworks);
    assert.equal(main.artworkUrl, original.artworkUrl);
    assert.equal(main.designId, original.designId);
    assert.equal(result.kind, 'backpack');
    assert.equal(result.catalog.typeSnapshot.kind, 'backpack');
    assert.equal(result.catalog.typeSnapshot.calendarYear, undefined);
    assert.equal(pocket.artworkUrl, ''); assert.equal(pocket.layers, undefined);
    assert.deepEqual(product, before);
    assert.equal(validateCatalogProduct(result), result);
  });
}

test('unchecked surfaces leave calendar generated text, personal layers and printed year untouched', async () => {
  const {product, target} = fixture();
  const result = await update(product, target, {surfaces: false});
  assert.equal(result.kind, 'calendar');
  assert.equal(result.catalog.typeSnapshot.calendarYear, 2028);
  assert.deepEqual(result.catalog.layouts, product.catalog.layouts);
});

test('calendar-to-calendar semantic remap preserves generated text, personal layers, printed year and selected June', async () => {
  const {product} = fixture();
  product.catalog.selectedSurfaceId = 'month-06';
  const target = structuredClone(product.catalog.typeSnapshot);
  target.revision++; target.calendarYear = 2040;
  target.surfaces = target.surfaces.map(surface => ({...surface, id: `renamed-${surface.id}`})).reverse();
  const result = await update(product, target);
  assert.equal(result.catalog.selectedSurfaceId, 'renamed-month-06');
  assert.equal(result.catalog.typeSnapshot.calendarYear, 2028);
  for (const layout of product.catalog.layouts) assert.deepEqual(result.catalog.layouts.find(item => item.surfaceId === `renamed-${layout.surfaceId}`).layers, layout.layers);
});

test('actual API save/reopen and native production render contain only personal photo/text after leaving calendar', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-calendar-kind-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 16, height: 12, channels: 4, background: '#dd3355'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'personal-photo.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const {product, target, users} = fixture(asset.url);
  const before = structuredClone(product);
  const history = {id: 'calendar-history', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', surfaceId: 'cover', product: structuredClone(product)}};
  await app.store.upsert('products', product); await app.store.upsert('mockups', history);
  const saved = await update(product, target, {}, async value => {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  });
  await app.close(); app = await startServer({dataDir});
  const reopened = await app.store.get('products', saved.id);
  assert.deepEqual(reopened, saved);
  const expectedLayers = expectedPersonalLayers(before.catalog.layouts[0], users);
  assert.deepEqual(reopened.catalog.layouts[0].layers, expectedLayers);
  assert.deepEqual(await fs.readFile(asset.path), bytes);
  assert.deepEqual(await app.store.get('mockups', history.id), history);
  assert.deepEqual(product, before);
  const rendered = await renderArtwork(app.store, {product: {...reopened, exportWidth: 400, exportHeight: 400}, slots: []}, {});
  const expected = structuredClone(reopened);
  expected.catalog.layouts[0].layers = structuredClone(expectedLayers);
  const expectedRender = await renderArtwork(app.store, {product: {...expected, exportWidth: 400, exportHeight: 400}, slots: []}, {});
  const actualPixels = await sharp(rendered).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const expectedPixels = await sharp(expectedRender).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  assert.deepEqual(actualPixels, expectedPixels, 'real native preview matches independently specified personal-only stack without old calendar title/date text');
  const unclean = structuredClone(reopened);
  unclean.catalog.layouts[0].layers = structuredClone(before.catalog.layouts[0].layers);
  const uncleanRender = await renderArtwork(app.store, {product: {...unclean, exportWidth: 400, exportHeight: 400}, slots: []}, {});
  const uncleanPixels = await sharp(uncleanRender).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  assert.notDeepEqual(actualPixels.data, uncleanPixels.data, 'the old generated calendar title would visibly alter the actual native backpack preview');
  const pocket = reopened.catalog.layouts.find(layout => layout.surfaceId === 'front-pocket');
  assert.equal(pocket.artworkUrl, ''); assert.equal(pocket.layers, undefined);
});
