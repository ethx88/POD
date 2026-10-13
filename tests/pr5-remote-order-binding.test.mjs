import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.mjs';

test('order API resolves bindings only through configured remote and verifies each ordered identity', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pod-remote-order-binding-'));
  const app = await startServer({dataDir: dir});
  t.after(async () => {await app.close(); await rm(dir, {recursive: true, force: true});});
  await app.store.upsert('stores', {id: 'shop', name: 'Shop', kind: 'shopify', domain: 'fixture.myshopify.com'});
  await app.store.setSecret('store', 'shop', 'fixture-shopify-key');
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://trusted.example', secret: 'fixture-remote-admin-key-with-at-least32'}));
  const token = 'a'.repeat(40), bad = 'b'.repeat(40), missing = 'c'.repeat(40), failed = 'd'.repeat(40);
  const line = (id, value, variant = '101') => ({id, title: id, quantity: 1, product: {id: 'gid://shopify/Product/55'}, variant: {id: `gid://shopify/ProductVariant/${variant}`},
    customAttributes: [{key: '_pod_customization_token', value}, {key: '_pod_endpoint', value: 'https://untrusted.example'}]});
  const lines = [line('valid', token), line('other-variant', token, '102'), line('other-product', bad), line('missing', missing), line('failed', failed), line('unsafe-token', '../foreign')];
  const nativeFetch = globalThis.fetch, requests = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'fixture.myshopify.com') return Response.json({data: {orders: {nodes: [{id: 'gid://shopify/Order/1', name: '#1', lineItems: {nodes: lines, pageInfo: {hasNextPage: false}}}], pageInfo: {hasNextPage: false}}}});
    if (url.hostname === 'trusted.example') {
      requests.push(url.pathname); assert.equal(options.headers.authorization, 'Bearer fixture-remote-admin-key-with-at-least32');
      if (url.pathname.endsWith(missing)) return Response.json({error: 'not found'}, {status: 404});
      if (url.pathname.endsWith(failed)) return Response.json({error: 'temporarily unavailable'}, {status: 503});
      return Response.json({kind: 'snapshot', id: url.pathname.endsWith(bad) ? 'bad-snapshot' : 'remote-snapshot', productId: 'local-product',
        template: {shopifyBinding: {storeId: 'shop', remoteProductId: `gid://shopify/Product/${url.pathname.endsWith(bad) ? '99' : '55'}`}, shopifyVariantId: '101', shopifyVariants: {'101': 'local-variant'}}});
    }
    assert.notEqual(url.hostname, 'untrusted.example'); return nativeFetch(input, options);
  };
  t.after(() => {globalThis.fetch = nativeFetch;});
  const response = await fetch(`http://127.0.0.1:${app.port}/api/stores/shop/orders`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
  assert.equal(response.status, 200); const result = await response.json();
  const items = result.orders[0].lineItems;
  assert.equal(items[0].customizationSnapshotId, 'remote-snapshot');
  assert.equal(items[1].customizationReviewReason, 'snapshot_variant_mismatch');
  assert.equal(items[2].customizationReviewReason, 'snapshot_product_mismatch');
  for (const item of items.slice(1)) {assert.equal(item.customizationSnapshotId, undefined); assert.ok(item.customizationReviewReason);}
  assert.deepEqual(items.map(item => item.customAttributes), lines.map(item => item.customAttributes), 'raw line metadata is retained for audit');
  assert.equal(requests.filter(p => p.endsWith(token)).length, 1, 'repeated token resolves once but every order line is verified');
  assert.ok(requests.every(p => p.startsWith('/api/customize/admin/snapshot-binding/')));
  assert.equal(requests.length, 4, 'invalid token never reaches remote and unavailable snapshot does not abort other lines');
});
