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
const shop = {id: 'shop', name: 'Replacement shop', domain: 'replacement.myshopify.com'};
const original = {id: 'shop:1', storeId: shop.id, remoteStoreDomain: 'old.myshopify.com', remoteId: 'gid://shopify/Order/1', name: '#1', createdAt: '2026-01-01', financialStatus: 'pending', lineItems: [{id: 'line', customizationReviewReason: 'snapshot_resolution_failed'}], reviewStatus: 'new'};

test('actual stale modal review callback sends only review intent and preserves newer API resolution after restart', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-order-review-ui-'));
  let app = await startServer({dataDir});
  const nativeFetch = globalThis.fetch;
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const token = 'token_00000000000000000000000000000001';
  const line = {id: 'line', product: {id: 'gid://shopify/Product/7'}, variant: {id: 'gid://shopify/ProductVariant/70'}, customAttributes: [{key: '_pod_customization_token', value: token}]};
  const stale = {...original, remoteUpdatedAt: '2026-01-01', lineItems: [{...line, customizationReviewReason: 'snapshot_resolution_failed'}]};
  await app.store.upsert('stores', {...shop, domain: original.remoteStoreDomain});
  await app.store.setSecret('store', shop.id, 'fixture-token');
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://personal.example', secret: 'fixture-admin-token-with-at-least-32-chars'}));
  await app.store.upsert('orders', stale);
  const requests = [];
  const h = await harness({stores: [shop], orders: [stale]}, async (collection, value) => {
    requests.push(value);
    const response = await fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
    assert.equal(response.status, 200); return response.json();
  });
  nodes(h.render(), node => node.type === 'tr')[0].props.onClick();
  const staleModal = h.render();
  globalThis.fetch = async (input, options) => {
    if (String(input).startsWith('https://personal.example/')) return Response.json({id: 'snapshot-resolved', kind: 'snapshot', template: {shopifyBinding: {storeId: shop.id, remoteProductId: line.product.id}, shopifyVariantId: '70', shopifyVariants: {'70': 'variant'}}});
    if (!String(input).includes('.myshopify.com/')) return nativeFetch(input, options);
    return Response.json({data: {orders: {nodes: [{id: original.remoteId, name: original.name, createdAt: original.createdAt, updatedAt: '2026-01-02', displayFinancialStatus: 'PAID', lineItems: {nodes: [line], pageInfo: {hasNextPage: false}}}], pageInfo: {hasNextPage: false}}}});
  };
  const response = await nativeFetch(`http://127.0.0.1:${app.port}/api/stores/shop/orders`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
  assert.equal(response.status, 200);
  const refreshed = await app.store.get('orders', original.id);
  assert.equal(refreshed.lineItems[0].customizationSnapshotId, 'snapshot-resolved');
  assert.equal(refreshed.financialStatus, 'PAID');
  await nodes(staleModal, node => node.type === 'button' && node.props.className === 'button primary' && !node.props.children.includes('Lấy đơn từ Shopify'))[0].props.onClick();
  assert.deepEqual(requests, [{id: original.id, reviewStatus: 'reviewed'}]);
  assert.deepEqual(await app.store.get('orders', original.id), {...refreshed, reviewStatus: 'reviewed'});
  await app.close(); app = await startServer({dataDir});
  assert.deepEqual(await app.store.get('orders', original.id), {...refreshed, reviewStatus: 'reviewed'});
});

test('actual Orders labels, options, scopes and counts preserve old domain and unknown legacy ownership', async () => {
  const current = {...original, id: 'current', remoteStoreDomain: 'HTTPS://REPLACEMENT.MYSHOPIFY.COM/', reviewStatus: 'reviewed'};
  const unknown = {...original, id: 'legacy', remoteStoreDomain: undefined};
  const orders = [original, current, unknown]; const before = structuredClone(orders);
  const h = await harness({stores: [shop], orders}, async () => {});
  let tree = h.render();
  const rows = () => nodes(tree, node => node.type === 'tr');
  assert.equal(nodes(rows()[0], node => node.type === 'td')[1].props.children[0], 'old.myshopify.com');
  assert.equal(nodes(rows()[1], node => node.type === 'td')[1].props.children[0], shop.name);
  assert.match(nodes(rows()[2], node => node.type === 'td')[1].props.children[0], /Không rõ cửa hàng/);
  const select = nodes(tree, node => node.type === 'select')[0];
  const options = nodes(select, node => node.type === 'option');
  assert.equal(options.length, 4);
  for (const [option, expected, reviewed] of [[options[1], current, 1], [options[2], original, 0], [options[3], unknown, 0]]) {
    select.props.onChange({target: {value: option.props.value}}); tree = h.render();
    assert.deepEqual(rows().map(row => row.props.key), [expected.id]);
    const counts = nodes(tree, node => node.type === 'chips')[0].props.options;
    assert.equal(counts[0].count, 1); assert.equal(counts[2].count, reviewed);
    rows()[0].props.onClick(); tree = h.render();
    const modal = nodes(tree, node => node.type === 'modal')[0];
    assert.equal(nodes(modal, node => node.type === 'dd')[0].props.children[0], option.props.children[0]);
    modal.props.onClose();
  }
  assert.deepEqual(orders, before);
});

test('actual Stores reviewed count includes only captured domain matching the current shop', async () => {
  const text = await fs.readFile(new URL('../src/pages/Connections.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile('Connections.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let count;
  function visit(node) {if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'readOrders') count = node.initializer.getText(source); ts.forEachChild(node, visit);}
  visit(source);
  const helpers = source.statements.filter(node => ts.isFunctionDeclaration(node) && ['normalizeOrderDomain', 'orderStoreScope'].includes(node.name?.text)).map(node => node.getText(source)).join('\n');
  const js = ts.transpileModule(`${helpers}\nconst count = ${count};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  const state = {stores: [shop], orders: [
    {...original, reviewStatus: 'reviewed'},
    {...original, id: 'current', remoteStoreDomain: shop.domain, reviewStatus: 'reviewed'},
    {...original, id: 'legacy', remoteStoreDomain: undefined, reviewStatus: 'reviewed'},
  ]};
  assert.equal(Function('state', js + ';return count;')(state)(shop.id), 1);
});

test('actual Orders renders mixed malformed historical timestamps last without rewriting SQLite history', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-order-timestamp-ui-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const orders = [
    {...original, id: 'numeric', createdAt: 123},
    {...original, id: 'old', createdAt: '2025-01-01T00:00:00Z'},
    {...original, id: 'new', createdAt: '2026-01-01T00:00:00Z'},
    {...original, id: 'invalid', createdAt: 'not-a-date'},
  ];
  for (const order of orders) await app.store.upsert('orders', order);
  const h = await harness({stores: [shop], orders}, async () => {});
  assert.deepEqual(nodes(h.render(), node => node.type === 'tr').map(row => row.props.key), ['new', 'old', 'numeric', 'invalid']);
  await app.close(); app = await startServer({dataDir});
  for (const order of orders) assert.deepEqual(await app.store.get('orders', order.id), order);
});
