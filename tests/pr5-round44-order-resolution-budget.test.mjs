import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {startServer} from '../server/index.mjs';
const nativeFetch = globalThis.fetch;
const token = i => `token_${String(i).padStart(32, '0')}`;
const line = i => ({id: `line-${i}`, product: {id: 'gid://shopify/Product/7'}, variant: {id: 'gid://shopify/ProductVariant/70'}, customAttributes: [{key: '_pod_customization_token', value: token(i)}]});
const order = lines => ({id: 'gid://shopify/Order/1', name: '#1', createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z', lineItems: {nodes: lines, pageInfo: {hasNextPage: false}}});
const binding = i => ({id: `snapshot-${i}`, kind: 'snapshot', template: {shopifyBinding: {storeId: 'shop', remoteProductId: 'gid://shopify/Product/7'}, shopifyVariantId: '70', shopifyVariants: {'70': 'variant'}}});
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round44-order-budget-')); let app = await startServer({dataDir});
  const timeout = AbortSignal.timeout;
  t.after(async () => {globalThis.fetch = nativeFetch; AbortSignal.timeout = timeout; await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  await app.store.upsert('stores', {id: 'shop', domain: 'fixture.myshopify.com'});
  const secrets = async () => {await app.store.setSecret('store', 'shop', 'fixture-token'); await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://personal.example', secret: 'fixture-admin-token-with-at-least-32-chars'}));};
  await secrets();
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir}); await secrets();}, refresh: () => nativeFetch(`http://127.0.0.1:${app.port}/api/stores/shop/orders`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})};
}
function transport(nodes, resolve) {
  globalThis.fetch = async (input, options) => {
    if (String(input).startsWith('https://personal.example/')) return resolve(Number(decodeURIComponent(String(input).split('/').at(-1)).slice(6)), options);
    if (!String(input).includes('.myshopify.com/')) return nativeFetch(input, options);
    const {query, variables} = JSON.parse(options.body);
    if (query.includes('PodStudioOrderResume')) return Response.json({data: {order: nodes[0]}});
    return Response.json({data: {orders: {nodes: variables.filter.includes('updated_at') ? [] : nodes, pageInfo: {hasNextPage: false}}}});
  };
}
test('one controlled remote timeout stops additional remote resolutions while local bindings survive and durable retry recovers after restart', async t => {
  const f = await fixture(t); const timeoutCalls = [], looked = [], nativeTimeout = AbortSignal.timeout; let modeledElapsed = 0;
  // Exercise the real remoteJson timeout contract without sleeping or allocating long-lived timers.
  AbortSignal.timeout = ms => {timeoutCalls.push(ms); const controller = new AbortController(); controller.abort(new DOMException('Controlled timeout', 'TimeoutError')); return controller.signal;};
  const local = binding(31); await f.app.store.upsert('customizations', local);
  await f.app.store.setSecret('storefront-snapshot', crypto.createHash('sha256').update(token(31)).digest('hex'), local.id);
  transport([order(Array.from({length: 32}, (_, i) => line(i)))], (i, options) => {looked.push(i); modeledElapsed += 20_000; throw options.signal.reason;});
  assert.equal((await f.refresh()).status, 200);
  assert.deepEqual(looked, [0]); assert.deepEqual(timeoutCalls, [20_000]); assert.equal(modeledElapsed, 20_000);
  let saved = await f.app.store.get('orders', 'shop:1'); assert.equal(saved.lineItems.length, 32); assert.equal(saved.lineItemsIncomplete, false);
  assert.ok(saved.lineItems.slice(0, 31).every(item => item.customizationReviewReason === 'snapshot_resolution_failed'));
  assert.equal(saved.lineItems[31].customizationSnapshotId, local.id);
  AbortSignal.timeout = nativeTimeout;
  await f.app.store.upsert('orders', {...saved, reviewStatus: 'reviewed'}); await f.restart();
  const recovered = []; transport([], i => {recovered.push(i); return Response.json(binding(i));});
  for (let i = 0; i < 12 && (await f.app.store.get('orders', 'shop:1')).lineItems.some(item => item.customizationReviewReason); i++) assert.equal((await f.refresh()).status, 200);
  saved = await f.app.store.get('orders', 'shop:1'); assert.equal(saved.reviewStatus, 'reviewed'); assert.ok(saved.lineItems.every(item => item.customizationSnapshotId && !item.customizationReviewReason));
  assert.equal(new Set(recovered).size, 31); assert.deepEqual((await f.app.store.list('orderRefreshes'))[0].retry.progress, {});
});
test('definitive missing snapshots do not stop successful remote resolutions or exceed the existing resolver checkpoint budget', async t => {
  const f = await fixture(t); const looked = [];
  transport([order(Array.from({length: 40}, (_, i) => line(i)))], i => {looked.push(i); return i === 0 ? new Response('Missing', {status: 404}) : Response.json(binding(i));});
  assert.equal((await f.refresh()).status, 200); assert.equal(looked.length, 32); assert.equal(await f.app.store.get('orders', 'shop:1'), null);
  const checkpoint = (await f.app.store.list('orderRefreshes'))[0]; assert.equal(checkpoint.history.pending.associationIndex, 32); assert.equal(checkpoint.history.pending.resolved[0].customizationReviewReason, 'snapshot_not_found');
  await f.restart(); assert.equal((await f.refresh()).status, 200); assert.equal((await f.refresh()).status, 200);
  const saved = await f.app.store.get('orders', 'shop:1'); assert.equal(saved.lineItems.length, 40); assert.equal(saved.lineItems[0].customizationReviewReason, 'snapshot_not_found'); assert.ok(saved.lineItems.slice(1).every(item => item.customizationSnapshotId));
});
test('remote identity conflicts propagate rather than becoming retryable outage markers or partial order writes', async t => {
  const f = await fixture(t); let calls = 0;
  transport([order([line(0), line(1)])], () => {calls++; return new Response('Conflict', {status: 409});});
  assert.equal((await f.refresh()).status, 409); assert.equal(calls, 1); assert.deepEqual(await f.app.store.list('orders'), []);
  const checkpoint = (await f.app.store.list('orderRefreshes'))[0]; assert.equal(checkpoint.history.pending.associationIndex, 0); assert.deepEqual(checkpoint.history.pending.resolved, []);
});
