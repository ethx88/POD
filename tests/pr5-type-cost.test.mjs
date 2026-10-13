import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';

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
const projectTypeUpdateGroups = execute(named('projectTypeUpdateGroups'), ast);
const stableSuffix = execute(named('stableSuffix'), ast);
const variantsForTypeUpdate = execute(named('variantsForTypeUpdate'), ast, {stableSuffix});
const modal = named('UpdateTypeModal');
const apply = find(modal, node => ts.isFunctionDeclaration(node) && node.name?.text === 'apply');
const shopify = source('../server/shopify.mjs');
const catalogVariantInput = execute(find(shopify, node => ts.isFunctionDeclaration(node) && node.name?.text === 'catalogVariantInput'), shopify);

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
    storePrices: {}, missingForeignPrices: [], variantsForTypeUpdate, projectTypeUpdateGroups,
    fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface, validateCatalogProduct, validateStoreOverrides,
    setBusy: value => busy.push(value), studio: {state: {stores: []}, notify: (...args) => messages.push(args)},
    saveRecord: async (collection, value) => {assert.equal(collection, 'products'); saved = persist ? await persist(value) : structuredClone(value);},
    onSaved: () => complete++,
  })();
  assert.ok(saved, JSON.stringify(messages));
  assert.equal(complete, 1);
  assert.deepEqual(busy, [true, false]);
  return saved;
}
function payload(variant, result) {
  return catalogVariantInput(variant, {id: `gid://shopify/ProductVariant/${variant.id}`}, {sizeLabel: result.catalog.typeSnapshot.sizeLabel});
}

for (const palette of [false, true]) {
  test(`actual prices callback refreshes size costs with palette=${palette} and preserves manual selling prices`, async () => {
    const {product, target} = fixture();
    product.catalog.variants[0].priceOverride = true;
    product.catalog.variants[0].price = 19;
    const before = structuredClone(product);
    const result = await update(product, target, {palette});
    for (const variant of result.catalog.variants) {
      assert.equal(variant.cost, 24);
      assert.equal(variant.price, variant.priceOverride ? 19 : 30);
      assert.equal(payload(variant, result).inventoryItem.cost, '24.00');
    }
    assert.ok(result.catalog.variants[0].price < result.catalog.variants[0].cost, 'below-cost comparison observes refreshed cost');
    assert.deepEqual(product, before);
  });
  test(`actual prices callback respects explicit zero, null and combination costs with palette=${palette}`, async () => {
    const {product, target} = fixture();
    const overrides = [0, null, 18];
    target.combinations.slice(0, overrides.length).forEach((combination, index) => {combination.cost = overrides[index];});
    product.catalog.variants.slice(0, overrides.length).forEach(variant => {variant.priceOverride = true; variant.price = 44;});
    const result = await update(product, target, {palette});
    for (let index = 0; index < overrides.length; index++) {
      const variant = result.catalog.variants.find(item => item.id === product.catalog.variants[index].id);
      assert.equal(variant.cost, overrides[index]);
      assert.equal(variant.price, 44);
      const expected = overrides[index] === null ? {sku: variant.sku} : {sku: variant.sku, cost: overrides[index].toFixed(2)};
      assert.deepEqual(payload(variant, result).inventoryItem, expected);
    }
  });
  test(`unselected prices leave retained variant costs and prices unchanged with palette=${palette}`, async () => {
    const {product, target} = fixture();
    const result = await update(product, target, {palette, prices: false});
    assert.deepEqual(result.catalog.variants, product.catalog.variants);
  });
}

test('prices-only update preserves cost and price for a size missing from the new type', async () => {
  const {product, target} = fixture();
  const removed = target.sizes.pop();
  target.combinations = target.combinations.filter(combination => combination.sizeId !== removed.id);
  const result = await update(product, target, {palette: false});
  const existing = product.catalog.variants.filter(variant => variant.sizeId === removed.id);
  assert.ok(existing.length);
  assert.deepEqual(result.catalog.variants.filter(variant => variant.sizeId === removed.id), existing);
  assert.equal(result.catalog.typeSnapshot.sizes.find(size => size.id === removed.id).cost, 7);
});

test('callback API save and SQLite readback preserve updated cost for Shopify inventory input', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-type-cost-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'design.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const {product, target} = fixture(asset.url);
  product.catalog.variants[0].priceOverride = true;
  product.catalog.variants[0].price = 19;
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const saved = await update(product, target, {}, async value => {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  });
  const readback = await app.store.get('products', saved.id);
  assert.deepEqual(readback.catalog.variants, saved.catalog.variants);
  assert.equal(readback.catalog.variants[0].cost, 24);
  assert.equal(readback.catalog.variants[0].price, 19);
  assert.equal(payload(readback.catalog.variants[0], readback).inventoryItem.cost, '24.00');
});
