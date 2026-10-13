import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct, createProductType, hasCatalogSnapshot, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';

function callback(name, bindings, file = '../src/pages/Mockups.tsx') {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) expression = node.getText(source);
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) {
      const initializer = node.initializer;
      expression = (ts.isCallExpression(initializer) ? initializer.arguments[0] : initializer).getText(source);
    }
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(expression, name);
  const code = ts.transpileModule(`const result = ${expression};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}
async function fixture(t, status = 'ready', remaining = 'none') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-mockup-delete-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const base = `http://127.0.0.1:${app.port}`;
  const request = async (route, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(base + route, {method, headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    const value = await response.json();
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#194cee'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'ink.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
  product.status = status;
  product.mockupIds = remaining === 'none' ? ['first'] : ['first', 'second'];
  const proof = (id, captured) => ({id, title: id, productId: product.id, imageUrl: asset.url, status: 'approved', source: 'product-template', createdAt: '2020-01-01T00:00:00.000Z',
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(captured)}});
  const first = proof('first', product);
  const secondProduct = structuredClone(product);
  secondProduct.catalog.selectedSizeId = secondProduct.catalog.variants.at(-1).sizeId;
  if (remaining === 'stale') secondProduct.mockupBackgroundColor = '#123456';
  const second = proof('second', secondProduct);
  await app.store.upsert('products', product);
  await app.store.upsert('mockups', first);
  if (remaining !== 'none') await app.store.upsert('mockups', second);
  const state = await request('/api/state');
  const notices = [], busy = [];
  const notify = (message, options) => notices.push({message, options});
  const refresh = async () => request('/api/state');
  let beforeSave = async () => {};
  const saveRecord = async (collection, record) => {await beforeSave(collection, record); return request(`/api/records/${collection}`, record);};
  let beforeDelete = async () => {};
  const deleteRecord = async (collection, id) => {await beforeDelete(); return request(`/api/records/${collection}/${id}`, undefined, 'DELETE');};
  const studio = {refresh, notify, removeWithUndo: callback('removeWithUndo', {deleteRecord, refresh, notify, saveRecord}, '../src/App.tsx')};
  const remove = callback('removeMockup', {studio, state, products: state.products, api: request, saveRecord, deleteRecord, hasCatalogSnapshot, fetch: (route, options) => fetch(base + route, options), countCurrentApprovedMockups, setBusy: value => busy.push(value)});
  return {app, product, first, second, asset, bytes, notices, busy, remove, request, beforeDelete: action => {beforeDelete = action;}, beforeSave: action => {beforeSave = action;}};
}
for (const status of ['ready', 'synced']) {
  for (const remaining of ['none', 'current', 'stale']) {
    test(`actual delete callback ${status}/${remaining} demotes only when no genuine proof remains and preserves assets`, async t => {
      const f = await fixture(t, status, remaining);
      await f.remove(f.first);
      assert.equal(f.notices.some(item => item.options?.error), false, JSON.stringify(f.notices));
      assert.equal(await f.app.store.get('mockups', f.first.id), null);
      const product = await f.app.store.get('products', f.product.id);
      assert.equal(product.status, remaining === 'current' ? status : 'draft');
      if (remaining !== 'none') assert.deepEqual(await f.app.store.get('mockups', f.second.id), f.second);
      assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
      assert.deepEqual(f.first.templateRecipe.product, f.product, 'source recipe stays immutable in the undo payload');
    });
  }
}
test('failed actual DELETE keeps product status and record intact', async t => {
  const f = await fixture(t);
  f.app.store.commitMockupMutation = async () => {throw new Error('Fixture delete failure');};
  await f.remove(f.first);
  assert.equal(f.notices.filter(item => item.options?.error).length, 1);
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.deepEqual(await f.app.store.get('mockups', f.first.id), f.first);
});
test('delete demotion uses the current product revision without overwriting a concurrent edit', async t => {
  const f = await fixture(t);
  f.beforeDelete(async () => {
    const changed = {...f.product, title: 'Concurrent title'};
    await f.request('/api/records/products', changed);
  });
  await f.remove(f.first);
  assert.equal(f.notices.some(item => item.options?.error), false, JSON.stringify(f.notices));
  const product = await f.app.store.get('products', f.product.id);
  assert.equal(product.title, 'Concurrent title');
  assert.equal(product.status, 'draft');
  assert.equal(product.revision, f.product.revision + 2);
});
test('actual local undo restores the approved record verbatim and restores Synced only to Ready', async t => {
  const f = await fixture(t, 'synced');
  await f.remove(f.first);
  assert.equal((await f.app.store.get('products', f.product.id)).status, 'draft');
  const notice = f.notices.find(item => item.options?.undo);
  assert.ok(notice);
  await notice.options.undo();
  assert.deepEqual(await f.app.store.get('mockups', f.first.id), f.first);
  const restored = await f.app.store.get('products', f.product.id);
  assert.equal(restored.status, 'ready');
  assert.equal(restored.revision, f.product.revision + 2, 'delete demotion and guarded readiness restore each advance the revision');
  assert.ok(f.notices.some(item => item.message.includes('Hãy đồng bộ lại Shopify.')), 'undo never resurrects a remote Synced claim');
  const state = await f.request('/api/state');
  assert.equal(countCurrentApprovedMockups(restored, state.mockups, state.mockupApprovals), 1, 'restored proof has current fingerprint and readable asset bytes');
  assert.deepEqual(f.first.templateRecipe.product, f.product, 'frozen proof recipe remains unchanged');
  assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});

test('concurrent save during demotion wins CAS and is never overwritten', async t => {
  const f = await fixture(t);
  const commit = f.app.store.commitMockupMutation;
  f.app.store.commitMockupMutation = async (...args) => {
    const current = await f.app.store.get('products', f.product.id);
    await f.request('/api/records/products', {...current, status: 'draft', title: 'Saved while deleting'});
    return commit(...args);
  };
  await f.remove(f.first);
  const product = await f.app.store.get('products', f.product.id);
  assert.equal(product.title, 'Saved while deleting');
  assert.equal(product.status, 'draft');
  assert.equal(product.revision, f.product.revision + 1);
  assert.equal(f.notices.filter(item => item.options?.error).length, 1, 'the rejected stale CAS is reported');
  assert.deepEqual(await f.app.store.get('mockups', f.first.id), f.first, 'rejected transaction preserves the proof');
  assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
  assert.deepEqual(f.busy, [true, false]);
});
