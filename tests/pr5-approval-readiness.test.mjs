import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {startServer} from '../server/index.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
import ts from 'typescript';
import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, createProductType, createCatalogProduct, productHasInk, hasCatalogSnapshot, migrateCatalog} from '../shared/catalog.mjs';
import {catalogMockupVariants, countCurrentApprovedMockups, isCurrentApprovedMockup} from '../shared/mockup-readiness.mjs';

const text = readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
const source = ts.createSourceFile('Products.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback(name, bindings) {
  let expression;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) expression = node.getText(source);
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) expression = node.initializer.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(expression, `${name} exists`);
  const code = ts.transpileModule(`const result = ${expression};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}
const readableCatalog = callback('readableCatalog', {hasCatalogSnapshot});
const needsCatalogRepair = callback('needsCatalogRepair', {hasCatalogSnapshot});
const productFacts = callback('productFacts', {productHasInk, readableCatalog, needsCatalogRepair});
function fixture() {
  const type = createProductType('tshirt', 'readiness-type');
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: '/assets/design'}, {
    id: 'readiness-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id],
  });
  product.mockupIds = ['approved-image'];
  const mockup = {id: 'approved-image', productId: product.id, imageUrl: '/assets/historical', status: 'approved',
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(product)}};
  return {product, mockup};
}
function approvedCallback(product, mockups) {
  return callback('approved', {state: {products: [product], mockups}, countCurrentApprovedMockups});
}

test('Products uses the canonical current visual matcher for unchanged approved media', () => {
  const {product, mockup} = fixture();
  assert.equal(isCurrentApprovedMockup(mockup, product), true);
  assert.deepEqual(catalogMockupVariants(mockup, product).variantIds, [product.catalog.variants[0].id]);
  assert.equal(approvedCallback(product, [mockup])(product.id), 1);
  assert.deepEqual(productFacts(product, 1).blockers, []);
  product.title = 'Nonvisual rename';
  product.catalog.variants[0].price += 2;
  assert.equal(isCurrentApprovedMockup(mockup, product), true);
});

const changes = {
  artwork: product => {product.catalog.layouts[0].artworkUrl = '/assets/replaced';},
  color: product => {product.catalog.typeSnapshot.colors[0].hex = '#112233'; product.catalog.variants[0].colorHex = '#112233';},
  sizeGeometry: product => {product.catalog.typeSnapshot.sizes[0].surfaceOverrides = {front: {widthMm: 200, heightMm: 250}};},
  placement: product => {product.catalog.layouts[0].placement.x += .01;},
  background: product => {product.mockupBackgroundColor = '#123456';},
  templateRevision: product => {product.catalog.typeSnapshot.templateRevision = 'native-alpha-v3';},
  disabledSize: product => {product.catalog.variants[0].enabled = false;},
};
for (const [name, mutate] of Object.entries(changes)) {
  test(`Products rejects stale approved ${name} while preserving historical recipe and image`, () => {
    const {product, mockup} = fixture();
    const historical = structuredClone(mockup);
    mutate(product);
    assert.equal(isCurrentApprovedMockup(mockup, product), false);
    assert.equal(approvedCallback(product, [mockup])(product.id), 0);
    assert.ok(productFacts(product, 0).blockers.includes('Chưa có ảnh mockup duyệt phù hợp hiện tại'));
    assert.deepEqual(mockup, historical);
  });
}

test('layer content changes retire approved media but nonvisual layer metadata remains eligible', () => {
  const {product, mockup} = fixture();
  const layer = {id: 'art', type: 'image', name: 'Artwork', visible: true, locked: false, src: '/assets/drawn', x: .2, y: .2, width: .3, height: .3, rotation: 0};
  product.catalog.layouts[0].layers = [layer];
  mockup.templateRecipe.product = structuredClone(product);
  const historical = structuredClone(mockup);
  layer.name = 'Renamed layer';
  layer.locked = true;
  assert.equal(isCurrentApprovedMockup(mockup, product), true);
  layer.src = '/assets/new-drawn';
  assert.equal(isCurrentApprovedMockup(mockup, product), false);
  assert.deepEqual(mockup, historical);
});

test('readiness matches enabled variants rather than requiring the current editor selection', () => {
  const {product, mockup} = fixture();
  const size = {...product.catalog.typeSnapshot.sizes[0], id: 'another-size', name: 'Another size', surfaceOverrides: {front: {widthMm: 200, heightMm: 250}}};
  product.catalog.typeSnapshot.sizes.push(size);
  product.catalog.typeSnapshot.combinations.push({colorId: product.catalog.selectedColorId, sizeId: size.id, enabled: true});
  product.catalog.variants.push({...product.catalog.variants[0], id: 'second-variant', sizeId: size.id, sizeName: size.name});
  product.catalog.selectedSizeId = size.id;
  assert.equal(isCurrentApprovedMockup(mockup, product), true, 'original enabled size still matches the saved pixels');
  assert.deepEqual(catalogMockupVariants(mockup, product).variantIds, [product.catalog.variants[0].id]);
  product.catalog.variants[0].enabled = false;
  assert.equal(isCurrentApprovedMockup(mockup, product), false, 'the remaining enabled size paints different pixels');
});

test('catalog readiness requires explicitly approved selected media and a persisted visual snapshot', () => {
  const {product, mockup} = fixture();
  assert.equal(isCurrentApprovedMockup({...mockup, status: 'ready'}, product), false);
  assert.equal(isCurrentApprovedMockup({...mockup, templateRecipe: undefined}, product), false);
  assert.equal(isCurrentApprovedMockup({...mockup, productId: 'another-product'}, product), false);
  assert.equal(isCurrentApprovedMockup({...mockup, imageUrl: ''}, product), false);
  product.mockupIds = [];
  assert.equal(isCurrentApprovedMockup(mockup, product), false);
});

test('legacy ready media stays compatible and available legacy snapshots reject changed artwork', () => {
  const {product: catalogProduct, mockup} = fixture();
  const product = {...catalogProduct};
  delete product.catalog;
  const legacy = {...mockup, status: 'ready', templateRecipe: undefined};
  assert.equal(isCurrentApprovedMockup(legacy, product), true);
  legacy.recipe = {version: 2, productSnapshot: {artworkUrl: product.artworkUrl, placement: structuredClone(product.placement)}};
  assert.equal(isCurrentApprovedMockup(legacy, product), true);
  const historical = structuredClone(legacy);
  product.artworkUrl = '/assets/new-legacy-art';
  assert.equal(isCurrentApprovedMockup(legacy, product), false);
  assert.deepEqual(legacy, historical);
});

test('individual and bulk ready callbacks block stale media and retain valid siblings', async () => {
  const {product, mockup} = fixture();
  const valid = structuredClone(product);
  valid.id = 'valid-product';
  valid.mockupIds = ['valid-approved'];
  const validMockup = {...structuredClone(mockup), id: 'valid-approved', productId: valid.id};
  validMockup.templateRecipe.product = structuredClone(valid);
  product.catalog.layouts[0].artworkUrl = '/assets/replaced';
  const mockups = [mockup, validMockup];
  const approved = id => countCurrentApprovedMockups(id === product.id ? product : valid, mockups);
  const saved = [];
  const notices = [];
  const studio = {refresh: async () => {}, notify: (...args) => notices.push(args)};
  const bindings = {productFacts, needsCatalogRepair, approved, studio, saveRecord: async (_collection, value) => {saved.push(value);}, STATUS_LABEL: {ready: 'Sẵn sàng'}, selectedProducts: [product, valid], setBulkBusy: () => {}};
  await callback('changeStatus', bindings)(product, 'ready');
  assert.equal(saved.length, 0);
  assert.match(notices[0][0], /mockup duyệt phù hợp hiện tại/);
  await callback('markSelectedReady', bindings)();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, valid.id);
  assert.equal(saved[0].status, 'ready');
  assert.equal(product.status, 'draft');
});

async function migratedLifestyleStore(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-readiness-backup-'));
  const storage = await createStorage({dataDir});
  t.after(async () => {await storage.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#112233'}}).png().toBuffer();
  const asset = await storage.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const {product: catalogProduct, mockup: templateMockup} = fixture();
  const legacy = {...catalogProduct, revision: 1, sizes: ['S'], exportWidth: 1800, exportHeight: 2400};
  delete legacy.catalog;
  const mockup = {...templateMockup, imageUrl: asset.url, templateRecipe: undefined,
    recipe: {version: 2, backgroundUrl: '/assets/photo', quad: [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}, {x: 0, y: 1}],
      productSnapshot: {title: legacy.title, artworkUrl: legacy.artworkUrl, placement: structuredClone(legacy.placement), exportWidth: 1800, exportHeight: 2400}}};
  await storage.upsert('products', legacy);
  await storage.upsert('mockups', mockup);
  await migrateCatalog(storage);
  return {dataDir, storage, asset, bytes, product: await storage.get('products', legacy.id), mockup: await storage.get('mockups', mockup.id)};
}

test('SQLite migration backup supplies exact current readiness proof without changing approved image', async t => {
  const {storage, product, mockup, asset, bytes} = await migratedLifestyleStore(t);
  const historical = structuredClone(mockup);
  const approval = await deriveMockupApprovals(product, [mockup], storage);
  assert.deepEqual(approval, {productId: product.id, productRevision: product.revision, mockupIds: [mockup.id]});
  const state = {products: [product], mockups: [mockup], mockupApprovals: [approval]};
  const approved = callback('approved', {state, countCurrentApprovedMockups});
  assert.equal(approved(product.id), 1);
  assert.deepEqual(await storage.get('mockups', mockup.id), historical);
  assert.deepEqual(await fs.readFile(asset.path), bytes);
  product.catalog.layouts[0].artworkUrl = '/assets/replaced';
  product.revision += 1;
  assert.equal(approved(product.id), 0, 'old hint cannot authorize a new product revision');
  assert.deepEqual((await deriveMockupApprovals(product, [mockup], storage)).mockupIds, []);
});

for (const change of ['forged-recipe', 'missing-backup', 'missing-asset', 'not-approved', 'not-selected']) {
  test(`server readiness proof rejects migrated lifestyle ${change}`, async t => {
    const {storage, product, mockup} = await migratedLifestyleStore(t);
    if (change === 'forged-recipe') mockup.recipe.quad[0].x = .2;
    if (change === 'missing-backup') await storage.delete('catalogBackups', 'catalog-v1');
    if (change === 'missing-asset') mockup.imageUrl = '/assets/00000000-0000-0000-0000-000000000000';
    if (change === 'not-approved') mockup.status = 'ready';
    if (change === 'not-selected') product.mockupIds = [];
    assert.deepEqual((await deriveMockupApprovals(product, [mockup], storage)).mockupIds, []);
  });
}

test('UI revision-bound hints still require approved belonging selected image records', () => {
  const {product, mockup} = fixture();
  const approval = {productId: product.id, productRevision: product.revision, mockupIds: [mockup.id]};
  assert.equal(countCurrentApprovedMockups(product, [mockup], [approval]), 1);
  for (const invalid of [{...mockup, status: 'ready'}, {...mockup, productId: 'wrong-product'}, {...mockup, imageUrl: ''}]) {
    assert.equal(countCurrentApprovedMockups(product, [invalid], [approval]), 0);
  }
  product.mockupIds = [];
  assert.equal(countCurrentApprovedMockups(product, [mockup], [approval]), 0);
  assert.equal(countCurrentApprovedMockups(product, [mockup], []), 0, 'the catalog hint set is authoritative');
});

test('/api/state exposes revision-bound derived approvals for its exact product snapshot without leaking backups', async t => {
  const {storage, dataDir, product, mockup} = await migratedLifestyleStore(t);
  await storage.close();
  const app = await startServer({dataDir});
  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/state`);
    assert.equal(response.status, 200);
    const state = await response.json();
    const current = state.products.find(item => item.id === product.id);
    const approval = state.mockupApprovals.find(item => item.productId === product.id);
    assert.deepEqual(approval, {productId: product.id, productRevision: current.revision, mockupIds: [mockup.id]});
    assert.equal(callback('approved', {state, countCurrentApprovedMockups})(product.id), 1);
    assert.equal(Object.hasOwn(state, 'catalogBackups'), false);
    assert.deepEqual(Object.keys(approval).sort(), ['mockupIds', 'productId', 'productRevision']);
  } finally {await app.close();}
});

test('unexpected storage failures stay visible rather than becoming false approvals', async () => {
  const {product, mockup} = fixture();
  mockup.imageUrl = '/assets/00000000-0000-0000-0000-000000000000';
  await assert.rejects(deriveMockupApprovals(product, [mockup], {assetById: async () => {throw new Error('Unexpected storage failure');}}), /Unexpected storage failure/);
});

for (const replacement of ['missing-file', 'directory']) {
  test(`readiness excludes an orphaned SQLite asset with ${replacement} and preserves approval metadata`, async t => {
    const {storage, product, mockup, asset} = await migratedLifestyleStore(t);
    const history = structuredClone(await storage.get('mockups', mockup.id));
    const metadata = await storage.assetById(asset.id);
    await fs.unlink(asset.path);
    if (replacement === 'directory') await fs.mkdir(asset.path);
    assert.deepEqual(await storage.assetById(asset.id), metadata, 'the asset row still exists');
    const approval = await deriveMockupApprovals(product, [mockup], storage);
    assert.deepEqual(approval.mockupIds, []);
    const state = {products: [product], mockups: [mockup], mockupApprovals: [approval]};
    assert.equal(callback('approved', {state, countCurrentApprovedMockups})(product.id), 0);
    assert.deepEqual(await storage.get('mockups', mockup.id), history);
  });
}


test('bulk readiness updates only drafts and leaves ready/synced revisions and listing state untouched', async () => {
  const {product} = fixture();
  const products = ['draft', 'ready', 'synced'].map(status => ({...structuredClone(product), id: status, status, revision: 7}));
  const before = structuredClone(products);
  const saved = [], notices = [];
  const bindings = {selectedProducts: products, productFacts, approved: () => 1,
    saveRecord: async (_collection, value) => saved.push(structuredClone(value)),
    studio: {refresh: async () => {}, notify: (...args) => notices.push(args)}, setBulkBusy: () => {}};
  await callback('markSelectedReady', bindings)();
  assert.deepEqual(saved.map(value => [value.id, value.status]), [['draft', 'ready']]);
  assert.deepEqual(products, before);
  saved.length = 0; notices.length = 0; bindings.selectedProducts = products.slice(1);
  await callback('markSelectedReady', bindings)();
  assert.equal(saved.length, 0);
  assert.notEqual(notices[0]?.[1]?.error, true);
});
