import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import sharp from 'sharp';
import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, createCatalogProduct, createProductType, validateStoreOverrides} from '../shared/catalog.mjs';
import {countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';
import {startServer} from '../server/index.mjs';
import {syncShopifyProduct} from '../server/shopify.mjs';

function productFixture({status = 'ready', currency = 'USD', price = 10} = {}) {
  const type = createProductType('tshirt', 'fixture-type');
  const product = createCatalogProduct(type, {id: 'design', title: 'Fixture', imageUrl: '/assets/a11'}, {
    id: 'price-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]
  });
  product.status = status;
  product.storeOverrides = {'price-store': {currency, prices: {[product.catalog.variants[0].id]: price}}};
  return product;
}

async function updatePriceCallback(bindings) {
  const file = new URL('../src/editor/ProductStoreSettings.tsx', import.meta.url);
  const source = ts.createSourceFile('ProductStoreSettings.tsx', await fs.readFile(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'updatePrice') declaration = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(declaration);
  const compiled = ts.transpileModule(`${declaration};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${compiled}\nreturn updatePrice;`)(...Object.values(bindings));
}

test('actual store price callback rejects zero and rounded-zero ready prices while retaining draft editing and inheritance', async () => {
  for (const status of ['ready', 'synced', 'draft']) {
    const product = productFixture({status}), override = product.storeOverrides['price-store'];
    const id = product.catalog.variants[0].id, updates = [];
    const callback = await updatePriceCallback({product, override, updateOverride: update => updates.push(update)});
    for (const raw of ['0', '0.004', '-1', 'Infinity']) callback(id, raw);
    assert.equal(updates.length, status === 'draft' ? 2 : 0);
    callback(id, '0.01');
    assert.equal(updates.at(-1).prices[id], 0.01);
    callback(id, '12.345');
    assert.equal(updates.at(-1).prices[id], Number((12.345).toFixed(2)));
    callback(id, '');
    assert.equal(Object.hasOwn(updates.at(-1).prices, id), false);
    assert.equal(override.prices[id], 10, 'invalid input never mutates the existing override');
  }
});

test('store validation requires positive effective enabled prices for ready/synced in either currency', () => {
  for (const status of ['ready', 'synced']) for (const currency of ['USD', 'CAD']) {
    for (const price of [0, 0.001, 0.004]) {
      assert.throws(() => validateStoreOverrides(productFixture({status, currency, price})), /positive effective sale price/);
    }
    assert.doesNotThrow(() => validateStoreOverrides(productFixture({status, currency, price: 0.01})));
  }
  assert.doesNotThrow(() => validateStoreOverrides(productFixture({status: 'draft', price: 0})));
  const inherited = productFixture();
  const id = inherited.catalog.variants[0].id;
  inherited.storeOverrides['price-store'].prices = {};
  assert.doesNotThrow(() => validateStoreOverrides(inherited));
  inherited.catalog.variants[0].price = 0.004;
  assert.throws(() => validateStoreOverrides(inherited), /positive effective sale price/);
  inherited.storeOverrides['price-store'].prices[id] = 5;
  assert.doesNotThrow(() => validateStoreOverrides(inherited), 'an explicit positive override replaces the invalid inherited value');
  const disabled = {...inherited.catalog.variants[0], id: 'disabled-price', enabled: false};
  inherited.catalog.variants.push(disabled);
  inherited.storeOverrides['price-store'].prices[disabled.id] = 0;
  assert.doesNotThrow(() => validateStoreOverrides(inherited), 'disabled variants do not impose a sale-price requirement');
});

test('product save permits zero draft prices but rejects ready transition without changing persisted status', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-store-price-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  await app.store.upsert('stores', {id: 'price-store', name: 'Fixture store', domain: 'fixture.myshopify.com'});
  const save = product => fetch(`http://127.0.0.1:${app.port}/api/records/products`, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(product)
  });
  const draft = productFixture({status: 'draft', price: 0});
  await app.store.upsert('productTypes', draft.catalog.typeSnapshot);
  let response = await save(draft);
  assert.equal(response.status, 200);
  const saved = await response.json();
  for (const price of [0, 0.004]) {
    const candidate = {...saved, status: 'ready', storeOverrides: {'price-store': {currency: 'USD', prices: {[saved.catalog.variants[0].id]: price}}}};
    response = await save(candidate);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /positive effective sale price/);
    const retained = await app.store.get('products', saved.id);
    assert.equal(retained.status, 'draft');
    assert.equal(retained.revision, saved.revision);
  }
  const positive = structuredClone(saved);
  positive.status = 'ready';
  positive.storeOverrides['price-store'].prices[positive.catalog.variants[0].id] = 0.01;
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'current-front.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const approval = {id: 'positive-price-front', productId: saved.id, imageUrl: asset.url, status: 'approved',
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(positive)}};
  await app.store.upsert('mockups', approval);
  assert.equal(countCurrentApprovedMockups(positive, [approval]), 1, 'positive price transition has a current inked approval');
  response = await save(positive);
  assert.equal(response.status, 200);
  assert.equal((await app.store.get('products', saved.id)).status, 'ready');
});

test('Shopify preflight blocks free effective prices before any transport including inherited base price', async t => {
  const nativeFetch = globalThis.fetch;
  t.after(() => {globalThis.fetch = nativeFetch;});
  const calls = [];
  globalThis.fetch = async (...args) => {calls.push(args); throw new Error('transport must not run');};
  const storage = {async get() {return null;}, async list() {throw new Error('media preparation must not run');}};
  const store = {id: 'price-store', domain: 'fixture.myshopify.com'};
  for (const currency of ['USD', 'CAD']) for (const price of [0, 0.004]) {
    await assert.rejects(syncShopifyProduct(store, productFixture({currency, price}), storage),
      error => error.status === 400 && /positive sale price/.test(error.message));
  }
  const inherited = productFixture();
  inherited.storeOverrides['price-store'].prices = {};
  inherited.catalog.variants[0].price = 0.004;
  await assert.rejects(syncShopifyProduct(store, inherited, storage),
    error => error.status === 400 && /positive effective sale price/.test(error.message));
  delete inherited.storeOverrides;
  await assert.rejects(syncShopifyProduct(store, inherited, storage),
    error => error.status === 400 && /positive effective sale price/.test(error.message));
  inherited.storeOverrides = {'price-store': {currency: 'USD', prices: {[inherited.catalog.variants[0].id]: 0.01}}};
  await assert.rejects(syncShopifyProduct(store, inherited, storage), /media preparation must not run/,
    'positive effective override clears price preflight even when the inherited base rounds to zero');
  assert.deepEqual(calls, []);
});
