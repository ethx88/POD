import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, createProductType, createCatalogProduct, variantSku, migrateCatalog, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import {CURRENT_MOCKUP_RECIPE_REVISION, catalogVisualState, countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';

function source(file) {
  return ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function find(root, predicate) {
  let found;
  function visit(node) {if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit);}
  visit(root);
  assert.ok(found, 'actual operation exists');
  return found;
}
function execute(node, ast, bindings = {}) {
  const code = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));
}
const ast = source('../src/pages/Products.tsx');
const named = name => find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name);
const typeUpdateVisualSignature = execute(named('typeUpdateVisualSignature'), ast, {catalogVisualState, CURRENT_MOCKUP_RECIPE_REVISION, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION});
const typeUpdateChangesVisualState = execute(named('typeUpdateChangesVisualState'), ast, {typeUpdateVisualSignature});
const projectTypeUpdateGroups = execute(named('projectTypeUpdateGroups'), ast);
const stableSuffix = execute(named('stableSuffix'), ast);
const variantsForTypeUpdate = execute(named('variantsForTypeUpdate'), ast, {stableSuffix, variantSku});
const modal = named('UpdateTypeModal');
const apply = find(modal, node => ts.isFunctionDeclaration(node) && node.name?.text === 'apply');

function fixture(artworkUrl = '/samples/bloom.svg') {
  const type = createProductType('tshirt', 'type-cost');
  type.sizes.forEach(size => {size.cost = 7; size.price = 20;});
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: artworkUrl}, {id: 'product-cost'});
  const target = structuredClone(type);
  target.revision++;
  target.sizes.forEach(size => {size.cost = 24; size.price = 30;});
  return {product, target};
}
async function update(product, target, options = {}, persist) {
  let saved, complete = 0;
  const busy = [], messages = [];
  await execute(apply, ast, {
    product, target, current: product.catalog.typeSnapshot,
    palette: true, prices: true, surfaces: false, ...options,
    storePrices: {}, missingForeignPrices: [], variantsForTypeUpdate, projectTypeUpdateGroups, countCurrentApprovedMockups, typeUpdateChangesVisualState,
    fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface, validateCatalogProduct, validateStoreOverrides,
    setBusy: value => busy.push(value), studio: {state: {stores: [], mockups: options.mockups ?? []}, notify: (...args) => messages.push(args)},
    saveRecord: async (collection, value) => {assert.equal(collection, 'products'); saved = persist ? await persist(value) : structuredClone(value);},
    onSaved: () => complete++,
  })();
  assert.ok(saved, JSON.stringify(messages));
  assert.equal(complete, 1);
  assert.deepEqual(busy, [true, false]);
  return saved;
}


function groupedFixture(artworkUrl) {
  const {product, target} = fixture(artworkUrl);
  target.currency = 'CAD';
  product.catalog.typeSnapshot.sizes[0].surfaceOverrides = {front: {widthMm: 280, heightMm: 350}};
  product.catalog.typeSnapshot.combinations[0].cost = 0;
  product.catalog.typeSnapshot.combinations[0].price = 22;
  target.sizes.forEach(size => {size.name += ' renamed'; size.surfaceOverrides = {front: {widthMm: 200, heightMm: 300}};});
  target.combinations[0].cost = 33;
  target.combinations[0].price = 55;
  target.colors[0].name = 'Renamed color';
  target.colors[0].hex = '#abcdef';
  product.catalog.variants[0].priceOverride = true;
  product.catalog.variants[0].price = 44;
  return {product, target};
}
function pricing(type) {
  return {currency: type.currency, sizes: type.sizes.map(({id, cost, price}) => ({id, cost, price})), combinations: type.combinations.map(({colorId, sizeId, cost, price}) => ({colorId, sizeId, ...(cost !== undefined ? {cost} : {}), ...(price !== undefined ? {price} : {})}))};
}
function geometry(type) {return {surfaces: type.surfaces, sizes: type.sizes.map(size => ({id: size.id, surfaceOverrides: size.surfaceOverrides}))};}

test('palette-only callback preserves raw retained pricing and geometry while updating identity fields', async () => {
  const {product, target} = groupedFixture();
  const result = await update(product, target, {prices: false, surfaces: false});
  assert.deepEqual(pricing(result.catalog.typeSnapshot), pricing(product.catalog.typeSnapshot));
  assert.deepEqual(geometry(result.catalog.typeSnapshot), geometry(product.catalog.typeSnapshot));
  assert.equal(result.catalog.typeSnapshot.sizes[0].name, target.sizes[0].name);
  assert.equal(result.catalog.variants[0].colorName, target.colors[0].name);
  assert.equal(result.catalog.variants[0].price, 44);
  assert.equal(result.catalog.variants[0].id, product.catalog.variants[0].id);
  assert.equal(result.catalog.typeRevision, product.catalog.typeRevision);
});

test('palette with prices applies target pricing without target geometry', async () => {
  const {product, target} = groupedFixture();
  const result = await update(product, target, {prices: true, surfaces: false});
  assert.deepEqual(pricing(result.catalog.typeSnapshot), pricing(target));
  assert.deepEqual(geometry(result.catalog.typeSnapshot), geometry(product.catalog.typeSnapshot));
  assert.equal(result.catalog.variants[0].price, 44);
  assert.equal(result.catalog.variants[0].cost, 33);
});

test('palette with surfaces applies target geometry without target pricing', async () => {
  const {product, target} = groupedFixture();
  const result = await update(product, target, {prices: false, surfaces: true});
  assert.deepEqual(pricing(result.catalog.typeSnapshot), pricing(product.catalog.typeSnapshot));
  assert.deepEqual(geometry(result.catalog.typeSnapshot), geometry(target));
  assert.equal(result.catalog.variants[0].price, 44);
  assert.equal(result.catalog.variants[0].cost, product.catalog.variants[0].cost);
});

test('palette-only callback never imports an override for an unselected newly added surface', async () => {
  const {product, target} = groupedFixture();
  target.surfaces.push({...target.surfaces[0], id: 'new-panel', views: ['back']});
  target.sizes[0].surfaceOverrides = {'new-panel': {widthMm: 20, heightMm: 30}};
  const result = await update(product, target, {prices: false, surfaces: false});
  assert.deepEqual(geometry(result.catalog.typeSnapshot), geometry(product.catalog.typeSnapshot));
  assert.equal(validateCatalogProduct(result), result);
});

test('new color uses current size defaults and ignores unchecked target combination overrides', async () => {
  const {product, target} = groupedFixture();
  const size = target.sizes[0];
  target.colors.push({id: 'new-color', name: 'New color', hex: '#112233', code: 'NEW'});
  target.combinations.push({colorId: 'new-color', sizeId: size.id, enabled: true, cost: 88, price: 99});
  const projectedGroups = projectTypeUpdateGroups(product.catalog.typeSnapshot, target, true, false, false);
  const prospective = find(ast, node => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'prospectiveVariants');
  const preview = execute(prospective.initializer, ast, {palette: true, prices: false, product, projectedGroups, variantsForTypeUpdate});
  const result = await update(product, target, {prices: false, surfaces: false});
  assert.deepEqual(result.catalog.variants, preview, 'foreign-price UX and apply see the same projected variants');
  const added = result.catalog.variants.find(variant => variant.colorId === 'new-color');
  assert.equal(added.cost, product.catalog.typeSnapshot.sizes[0].cost);
  assert.equal(added.price, product.catalog.typeSnapshot.sizes[0].price);
  assert.equal(added.priceOverride, undefined);
  assert.deepEqual(result.catalog.typeSnapshot.combinations.at(-1), {colorId: 'new-color', sizeId: size.id, enabled: true});
});

test('new size requires explicit price group before busy/save and preserves the original product', async () => {
  const {product, target} = groupedFixture();
  target.sizes.push({id: 'new-size', name: 'New size', cost: 70, price: 90, surfaceOverrides: {'new-panel': {widthMm: 30, heightMm: 40}}});
  target.combinations.push({colorId: target.colors[0].id, sizeId: 'new-size', enabled: true});
  const before = structuredClone(product);
  const busy = [], messages = []; let saves = 0;
  await execute(apply, ast, {product, target, current: product.catalog.typeSnapshot, palette: true, prices: false, surfaces: false,
    projectTypeUpdateGroups, setBusy: value => busy.push(value), saveRecord: async () => saves++, studio: {notify: (...args) => messages.push(args)}})();
  assert.equal(saves, 0); assert.deepEqual(busy, []);
  assert.match(messages[0][0], /Chọn Giá mặc định/);
  assert.deepEqual(product, before);
  const disabled = find(ast, node => ts.isJsxAttribute(node) && node.name.getText(ast) === 'disabled' && node.initializer?.getText(ast).includes('projectedGroups.error'));
  assert.equal(execute(disabled.initializer.expression, ast, {busy: false, projectedGroups: projectTypeUpdateGroups(product.catalog.typeSnapshot, target, true, false, false), missingForeignPrice: false, changes: [{value: true}]}), true, 'the actual Apply control is disabled with an explicit missing-price policy notice');
  const result = await update(product, target, {prices: true, surfaces: false});
  const newSize = result.catalog.typeSnapshot.sizes.find(size => size.id === 'new-size');
  assert.equal(newSize.price, 90); assert.equal(newSize.cost, 70);
  assert.equal(newSize.surfaceOverrides, undefined, 'unchecked surfaces use base geometry, not unknown target surface');
  assert.equal(result.catalog.variants.find(variant => variant.sizeId === 'new-size').price, 90);
});

test('palette membership follows target disabled combinations while preserving retained disabled variant flags', async () => {
  const {product, target} = groupedFixture();
  product.catalog.variants[0].enabled = false;
  product.catalog.selectedColorId = product.catalog.variants[2].colorId;
  product.catalog.selectedSizeId = product.catalog.variants[2].sizeId;
  const removed = product.catalog.variants[1];
  target.combinations.find(item => item.colorId === removed.colorId && item.sizeId === removed.sizeId).enabled = false;
  const result = await update(product, target, {prices: false, surfaces: false});
  assert.equal(result.catalog.variants.find(item => item.id === product.catalog.variants[0].id).enabled, false);
  assert.equal(result.catalog.variants.some(item => item.id === removed.id), false);
});

test('palette-only API persistence keeps unchecked snapshot prices and geometry', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-type-groups-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'design.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const {product, target} = groupedFixture(asset.url);
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const result = await update(product, target, {prices: false, surfaces: false}, async value => {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  });
  const readback = await app.store.get('products', result.id);
  assert.deepEqual(pricing(readback.catalog.typeSnapshot), pricing(product.catalog.typeSnapshot));
  assert.deepEqual(geometry(readback.catalog.typeSnapshot), geometry(product.catalog.typeSnapshot));
});

test('price preview uses effective enabled combination prices and preserves explicit zero', () => {
  const range = execute(named('priceRangeForType'), ast, {priceLabel: facts => [facts.minPrice, facts.maxPrice]});
  const {target} = groupedFixture();
  target.sizes.forEach(size => {size.price = 30;});
  target.combinations.forEach(combination => {combination.enabled = false;});
  target.combinations[0] = {...target.combinations[0], enabled: true, price: 0};
  target.combinations[1] = {...target.combinations[1], enabled: true, price: 80};
  assert.deepEqual(range(target), [0, 80]);
  target.combinations.forEach(combination => {combination.enabled = false;});
  assert.equal(range(target), 'Chưa có giá');
});

for (const deletedArtwork of ['', '/assets/deleted-photo']) {
  test(`palette removal prunes only orphan color artwork bindings, including ${deletedArtwork ? 'image' : 'blank'} bindings`, async () => {
    const {product, target} = groupedFixture();
    const surviving = target.colors[0].id, removed = target.colors.at(-1).id;
    product.catalog.layouts[0].colorArtworks = {[surviving]: '/assets/surviving-photo', [removed]: deletedArtwork};
    const before = structuredClone(product);
    target.colors = target.colors.filter(color => color.id !== removed);
    target.combinations = target.combinations.filter(combination => combination.colorId !== removed);
    const result = await update(product, target, {prices: false, surfaces: false});
    assert.deepEqual(result.catalog.layouts[0], {...before.catalog.layouts[0], colorArtworks: {[surviving]: '/assets/surviving-photo'}});
    assert.deepEqual(product, before);
    assert.equal(validateCatalogProduct(result), result);
  });
}

test('palette removal API save preserves surviving bindings, personal layers, artwork URLs and original asset bytes', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-palette-color-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'personal-photo.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const {product, target} = groupedFixture(asset.url);
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const surviving = target.colors[0].id, removed = target.colors.at(-1).id;
  const layer = {id: 'personal-photo', type: 'image', name: 'Personal photo', src: asset.url, visible: true, locked: false, x: .2, y: .2, width: .4, height: .4, rotation: 0};
  product.catalog.layouts[0].layers = [layer];
  product.catalog.layouts[0].artworkUrl = asset.url;
  product.catalog.layouts[0].colorArtworks = {[surviving]: asset.url, [removed]: ''};
  const before = structuredClone(product);
  const historic = {id: 'historic-color-proof', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: structuredClone(product)}};
  await app.store.upsert('mockups', historic);
  target.colors = target.colors.filter(color => color.id !== removed);
  target.combinations = target.combinations.filter(combination => combination.colorId !== removed);
  const saved = await update(product, target, {prices: false, surfaces: false}, async value => {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  });
  assert.deepEqual(saved.catalog.layouts[0].layers, [layer]);
  assert.equal(saved.catalog.layouts[0].artworkUrl, asset.url);
  assert.deepEqual(saved.catalog.layouts[0].colorArtworks, {[surviving]: asset.url});
  assert.deepEqual(await fs.readFile(asset.path), bytes);
  assert.deepEqual(await app.store.get('mockups', historic.id), historic);
  assert.deepEqual(product, before);
});

test('price-enabled prospective variants equal the final variants including refreshed costs and manual price overrides', async () => {
  const {product, target} = groupedFixture();
  const projectedGroups = projectTypeUpdateGroups(product.catalog.typeSnapshot, target, true, true, false);
  const prospective = find(ast, node => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'prospectiveVariants');
  const preview = execute(prospective.initializer, ast, {palette: true, prices: true, product, projectedGroups, variantsForTypeUpdate});
  const result = await update(product, target, {prices: true, surfaces: false});
  assert.deepEqual(preview, result.catalog.variants);
});

async function readyApiFixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-type-ready-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'current-front.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const {product, target} = fixture(asset.url);
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  product.status = 'ready';
  const approval = {id: 'ready-proof', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(product)}};
  await app.store.upsert('mockups', approval);
  const persist = async value => {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  };
  await persist(product);
  return {app, product: await app.store.get('products', product.id), target, approval, persist};
}

test('removed selected combination skips disabled fallback and selects the first still-enabled variant in callback/API', async t => {
  const {app, product, target, approval, persist} = await readyApiFixture(t);
  product.status = 'draft';
  const removed = product.catalog.variants[1];
  product.catalog.selectedColorId = removed.colorId;
  product.catalog.selectedSizeId = removed.sizeId;
  product.catalog.variants[0].enabled = false;
  target.combinations.find(combination => combination.colorId === removed.colorId && combination.sizeId === removed.sizeId).enabled = false;
  const result = await update(product, target, {prices: false, surfaces: false, mockups: [approval]}, persist);
  const chosen = result.catalog.variants.find(variant => variant.colorId === result.catalog.selectedColorId && variant.sizeId === result.catalog.selectedSizeId);
  assert.ok(chosen.enabled);
  assert.equal(chosen.id, product.catalog.variants[2].id);
  assert.equal(result.catalog.variants[0].enabled, false);
  assert.deepEqual((await app.store.get('products', result.id)).catalog, result.catalog);
});

test('ready product with current proof applies changed palette hex by demoting to draft before API save', async t => {
  const {app, product, target, approval, persist} = await readyApiFixture(t);
  assert.equal(countCurrentApprovedMockups(product, [approval]), 1);
  target.colors[0].hex = '#fedcba';
  const before = structuredClone(product);
  const result = await update(product, target, {prices: false, surfaces: false, mockups: [approval]}, persist);
  assert.equal(result.status, 'draft');
  assert.equal(result.catalog.typeSnapshot.colors[0].hex, '#fedcba');
  assert.equal(countCurrentApprovedMockups(result, [approval]), 0);
  assert.equal((await app.store.get('products', result.id)).status, 'draft');
  assert.deepEqual(product, before);
});

test('price-only ready update keeps its genuine approval and remains ready through API', async t => {
  const {product, target, approval, persist} = await readyApiFixture(t);
  const result = await update(product, target, {palette: false, prices: true, surfaces: false, mockups: [approval]}, persist);
  assert.equal(result.status, 'ready');
  assert.equal(result.catalog.variants[0].price, 30);
  assert.equal(countCurrentApprovedMockups(result, [approval]), 1);
});

test('canonical nonvisual name/price changes preserve ready even when pure approval metadata has no matching proof', async () => {
  const {product, target} = fixture();
  product.status = 'ready';
  target.colors[0].name = 'Renamed color';
  target.sizes[0].name = 'Renamed size';
  const result = await update(product, target, {prices: true, surfaces: false, mockups: []});
  assert.equal(countCurrentApprovedMockups(result, []), 0);
  assert.equal(typeUpdateChangesVisualState(product, result), false);
  assert.equal(result.status, 'ready', 'unchanged canonical visual state does not invent a visual revision from price/name fields');
});

test('canonical comparison conservatively demotes ready for a newly enabled pair without current approval', async () => {
  const {product, target} = fixture();
  product.status = 'ready';
  target.colors.push({id: 'new-color', name: 'New', code: 'NEW', hex: '#123456'});
  target.combinations.push({colorId: 'new-color', sizeId: target.sizes[0].id, enabled: true});
  const result = await update(product, target, {prices: false, surfaces: false});
  assert.equal(result.status, 'draft');
});

test('backup-proven migrated lifestyle keeps ready during nonvisual type update and passes actual API guard', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-type-lifestyle-'));
  const storage = await createStorage({dataDir});
  let app;
  t.after(async () => {if (app) await app.close(); else await storage.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await storage.saveAsset({name: 'historical-proof.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const {product: original} = fixture(asset.url);
  const legacy = {...original, status: 'ready', revision: 1, sizes: ['S'], exportWidth: 1800, exportHeight: 2400, mockupIds: ['historical-lifestyle']};
  delete legacy.catalog;
  const mockup = {id: 'historical-lifestyle', productId: legacy.id, imageUrl: asset.url, status: 'approved', recipe: {version: 2, backgroundUrl: '/assets/photo', quad: [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}, {x: 0, y: 1}], productSnapshot: {title: legacy.title, artworkUrl: legacy.artworkUrl, placement: structuredClone(legacy.placement), exportWidth: 1800, exportHeight: 2400}}};
  await storage.upsert('products', legacy); await storage.upsert('mockups', mockup);
  await migrateCatalog(storage);
  const product = await storage.get('products', legacy.id);
  assert.equal(countCurrentApprovedMockups(product, [mockup]), 0, 'pure matching cannot substitute for migration backup proof');
  assert.deepEqual((await deriveMockupApprovals(product, [mockup], storage)).mockupIds, [mockup.id]);
  await storage.close();
  app = await startServer({dataDir});
  const target = structuredClone(product.catalog.typeSnapshot);
  target.revision++;
  target.sizes.forEach(size => {size.price += 10; size.name += ' renamed';});
  const result = await update(product, target, {prices: true, surfaces: false, mockups: [mockup]}, async value => {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  });
  assert.equal(result.status, 'ready');
  assert.deepEqual((await deriveMockupApprovals(result, [mockup], app.store)).mockupIds, [mockup.id]);
  assert.deepEqual(await fs.readFile(asset.path), bytes);
});

test('visual palette change retains ready when a genuine current inked approval still matches the next product', async t => {
  const {product, target, approval, persist} = await readyApiFixture(t);
  target.colors[1].hex = '#fedcba';
  const result = await update(product, target, {prices: false, surfaces: false, mockups: [approval]}, persist);
  assert.equal(typeUpdateChangesVisualState(product, result), true);
  assert.equal(countCurrentApprovedMockups(result, [approval]), 1);
  assert.equal(result.status, 'ready');
});

test('PR6 canonical type signature pins each calendar page and stays independent of current editor page', () => {
  const type = createProductType('calendar', 'signature-calendar');
  type.calendarYear = 2028;
  const product = createCatalogProduct(type, {id: 'calendar-design', title: 'Calendar', imageUrl: '/calendar-photo.png'}, {id: 'calendar-signature-product'});
  const june = product.catalog.typeSnapshot.surfaces.find(surface => surface.month === 6);
  const cover = product.catalog.typeSnapshot.surfaces.find(surface => surface.pageRole === 'cover');
  product.catalog.selectedSurfaceId = june.id;
  const changedSelection = structuredClone(product);
  changedSelection.catalog.selectedSurfaceId = cover.id;
  assert.deepEqual(typeUpdateVisualSignature(product), typeUpdateVisualSignature(changedSelection));
  const changedJune = structuredClone(changedSelection);
  changedJune.catalog.layouts.find(layout => layout.surfaceId === june.id).layers.find(layer => layer.type === 'text').text = 'Edited June';
  assert.equal(typeUpdateChangesVisualState(changedSelection, changedJune), true, 'an edit on June remains visible to the signature while the cover is selected');
  assert.equal(product.catalog.selectedSurfaceId, june.id);
});

test('explicit bowl type refresh pins r2 and demotes existing native approval to draft', async () => {
  const type=createProductType('pet-bowl','bowl-refresh');delete type.templateAssetRevision;
  const product=createCatalogProduct(type,{id:'bowl-design',title:'Bowl',imageUrl:'/samples/bloom.svg'},{id:'bowl-refresh-product'});
  product.status='ready';
  const approval={id:'bowl-old-approval',productId:product.id,imageUrl:'/saved-approved.webp',status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(product)}};
  const target={...structuredClone(type),revision:type.revision+1,templateAssetRevision:'pet-bowl-r2'};
  const original=structuredClone(product);
  const unchanged=await update(product,target,{palette:false,prices:false,surfaces:false,mockups:[approval]});
  assert.equal(unchanged.catalog.typeSnapshot.templateAssetRevision,undefined);
  assert.equal(unchanged.status,'ready');
  const result=await update(product,target,{palette:false,prices:false,surfaces:true,mockups:[approval]});
  assert.equal(result.catalog.typeSnapshot.templateAssetRevision,'pet-bowl-r2');
  assert.equal(result.status,'draft');
  assert.equal(countCurrentApprovedMockups(result,[approval]),0);
  assert.deepEqual(product,original);
  assert.equal(approval.templateRecipe.product.catalog.typeSnapshot.templateAssetRevision,undefined);
  assert.deepEqual(result.catalog.layouts,product.catalog.layouts);
});

test('migrated legacy native bowl approval cannot authorize r2 type refresh', async t => {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'bowl-legacy-proof-'));
  const storage=await createStorage({dataDir});
  t.after(async()=>{await storage.close();await fs.rm(dataDir,{recursive:true,force:true});});
  const sourceType=createProductType('pet-bowl','legacy-bowl-source');delete sourceType.templateAssetRevision;
  const legacy=createCatalogProduct(sourceType,{id:'legacy-bowl-design',title:'Bowl',imageUrl:'/samples/bloom.svg'},{id:'legacy-native-bowl'});
  delete legacy.catalog;
  Object.assign(legacy,{status:'ready',revision:1,sizes:['18 oz'],exportWidth:1800,exportHeight:315,backArtworkUrl:legacy.artworkUrl,backPlacement:structuredClone(legacy.placement)});
  const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#123456'}}).png().toBuffer();
  const asset=await storage.saveAsset({name:'legacy-bowl-approved.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
  const approval={id:'legacy-bowl-proof',productId:legacy.id,imageUrl:asset.url,status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(legacy)}};
  const historical=structuredClone(approval);
  await storage.upsert('products',legacy);await storage.upsert('mockups',approval);
  assert.deepEqual((await deriveMockupApprovals(legacy,[approval],storage)).mockupIds,[approval.id]);
  await migrateCatalog(storage);
  const product=await storage.get('products',legacy.id);
  assert.equal(countCurrentApprovedMockups(product,[approval]),1);
  assert.deepEqual((await deriveMockupApprovals(product,[approval],storage)).mockupIds,[approval.id]);
  const revised=structuredClone(product);revised.catalog.typeSnapshot.templateAssetRevision='pet-bowl-r2';
  assert.equal(countCurrentApprovedMockups(revised,[approval]),0,'migration bridge reads the renderer asset revision from its catalog snapshot');
  assert.deepEqual((await deriveMockupApprovals(revised,[approval],storage)).mockupIds,[]);
  const target={...structuredClone(product.catalog.typeSnapshot),revision:product.catalog.typeRevision+1,templateAssetRevision:'pet-bowl-r2'};
  const refreshed=await update(product,target,{palette:false,prices:false,surfaces:true,mockups:[approval]});
  assert.equal(refreshed.status,'draft');
  assert.equal(countCurrentApprovedMockups(refreshed,[approval]),0);
  assert.deepEqual((await deriveMockupApprovals(refreshed,[approval],storage)).mockupIds,[]);
  assert.deepEqual(await storage.get('mockups',approval.id),historical);
  assert.deepEqual(await fs.readFile(asset.path),bytes);
  assert.equal(historical.templateRecipe.product.templateAssetRevision,undefined);
});
