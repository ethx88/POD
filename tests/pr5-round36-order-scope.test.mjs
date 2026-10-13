import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';

const React = {createElement: (type, props, ...children) => ({type, props: {...props, children}})};
function nodes(tree, predicate) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, predicate));
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}
async function harness(state, saveRecord) {
  const text = await fs.readFile(new URL('../src/pages/Connections.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile('Connections.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = ['normalizeOrderDomain', 'orderStoreScope', 'OrdersPage'];
  const code = source.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text)).map(node => node.getText(source).replace(/^export /, '')).join('\n');
  const values = [], notices = []; let index;
  const studio = {state, search: '', refresh: async () => {}, notify: (...args) => notices.push(args)};
  const bindings = {React, useStudio: () => studio, useState(initial) {const i = index++; if (!(i in values)) values[i] = initial; return [values[i], next => {values[i] = next;}];},
    byNewest: items => [...items].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')), matches: () => true, saveRecord, api: async () => {}, dateTimeLabel: value => value,
    PageHeader: 'header', Chips: 'chips', Empty: 'empty', TableWrap: 'table', StatusPill: 'status', Modal: 'modal', OrderItems: 'items', ShoppingBag: 'bag', RefreshCw: 'refresh', CheckCircle2: 'check'};
  const js = ts.transpileModule(code, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  const component = Function(...Object.keys(bindings), js + ';return OrdersPage;')(...Object.values(bindings));
  return {notices, render() {index = 0; return component();}};
}

const shop = {id: 'shop', name: 'Current shop', domain: 'current.myshopify.com'};
const base = {storeId: shop.id, remoteStoreDomain: 'HTTPS://CURRENT.MYSHOPIFY.COM/', name: '#1', createdAt: '2026-01-01', reviewStatus: 'reviewed'};
const cases = [
  {id: 'proven', remoteId: 'gid://shopify/Order/1'},
  {id: 'missing'},
  {id: 'invalid', remoteId: 'not-an-order'},
  {id: 'numeric', remoteId: 1},
  {id: 'array', remoteId: ['gid://shopify/Order/1']},
  {id: 'zero', remoteId: 'gid://shopify/Order/0'},
  {id: 'product', remoteId: 'gid://shopify/Product/1'},
  {id: 'old', remoteId: 'gid://shopify/Order/2', remoteStoreDomain: 'old.myshopify.com'},
  {id: 'unknown', remoteId: 'gid://shopify/Order/3', remoteStoreDomain: undefined},
  {id: 'foreign', remoteId: 'gid://shopify/Order/4', storeId: 'other'},
].map(value => JSON.parse(JSON.stringify({...base, ...value})));

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-order-scope-ui-'));
  const secure = {encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()};
  let app = await startServer({dataDir, ...secure});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  await app.store.upsert('stores', shop); await app.store.setSecret('store', shop.id, 'fixture-secret');
  for (const order of cases) await app.store.upsert('orders', order);
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir, ...secure});}};
}

test('actual Orders scopes and Stores reviewed counts require the complete captured ownership predicate across restart', async t => {
  const f = await fixture(t);
  const text = await fs.readFile(new URL('../src/pages/Connections.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile('Connections.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let count;
  function visit(node) {if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'readOrders') count = node.initializer.getText(source); ts.forEachChild(node, visit);}
  visit(source);
  const helpers = source.statements.filter(node => ts.isFunctionDeclaration(node) && ['normalizeOrderDomain', 'orderStoreScope'].includes(node.name?.text)).map(node => node.getText(source)).join('\n');
  const js = ts.transpileModule(`${helpers}\nconst count = ${count};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  for (const restarted of [false, true]) {
    if (restarted) await f.restart();
    const response = await fetch(`http://127.0.0.1:${f.app.port}/api/state`);
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(Function('state', js + ';return count;')(state)(shop.id), 1);
    const h = await harness(state, async () => {});
    let tree = h.render();
    for (const row of nodes(tree, node => node.type === 'tr')) {
      const label = nodes(row, node => node.type === 'td')[1].props.children[0];
      assert.equal(label === shop.name, row.props.key === 'proven', row.props.key);
    }
    const select = nodes(tree, node => node.type === 'select')[0];
    select.props.onChange({target: {value: shop.id}}); tree = h.render();
    assert.deepEqual(nodes(tree, node => node.type === 'tr').map(row => row.props.key), ['proven']);
    const counts = nodes(tree, node => node.type === 'chips')[0].props.options;
    assert.equal(counts[0].count, 1); assert.equal(counts[2].count, 1);
    for (const order of cases) assert.deepEqual(await f.app.store.get('orders', order.id), order);
  }
});

test('actual store removal callback sends one API DELETE and removes exactly the same proven scope shown by UI', async t => {
  const f = await fixture(t), calls = [];
  const text = await fs.readFile(new URL('../src/pages/Connections.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile('Connections.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const page = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'StoresPage');
  let callback;
  function visit(node) {if (ts.isFunctionDeclaration(node) && node.name?.text === 'remove') callback = node.getText(source); ts.forEachChild(node, visit);}
  visit(page);
  const js = ts.transpileModule(`const remove = ${callback};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  const studio = {ask(value) {this.confirm = value.onConfirm;}, refresh: async () => {}, notify() {}};
  const deleteRecord = async (collection, id) => {
    calls.push([collection, id]);
    const response = await fetch(`http://127.0.0.1:${f.app.port}/api/records/${collection}/${id}`, {method: 'DELETE'});
    assert.equal(response.status, 200);
  };
  const remove = Function('studio', 'deleteRecord', js + ';return remove;')(studio, deleteRecord);
  remove(shop); await studio.confirm(); assert.deepEqual(calls, [['stores', shop.id]]);
  for (const restarted of [false, true]) {
    if (restarted) await f.restart();
    assert.equal(await f.app.store.get('orders', 'proven'), null);
    for (const order of cases.filter(order => order.id !== 'proven')) assert.deepEqual(await f.app.store.get('orders', order.id), order);
    assert.equal(await f.app.store.getSecret('store', shop.id), null);
    const h = await harness({stores: [], orders: await f.app.store.list('orders')}, async () => {});
    assert.equal(nodes(h.render(), node => node.type === 'tr').length, cases.length - 1);
  }
});
