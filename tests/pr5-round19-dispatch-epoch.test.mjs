import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createStorage} from '../server/storage.mjs';
import {attachShopifyCustomizer} from '../server/shopify.mjs';

function deferred() {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};}
async function fixture(t, authMode = 'token') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-dispatch-epoch-'));
  const controls = {beforeDecrypt: null};
  const store = await createStorage({dataDir: root, encrypt: value => Buffer.from(value), decrypt: async value => {if (controls.beforeDecrypt) await controls.beforeDecrypt(); return value.toString();}});
  t.after(async () => {await store.close(); await fs.rm(root, {recursive: true, force: true});});
  const shop = {id: crypto.randomUUID(), domain: 'dispatch.myshopify.com', authMode, ...(authMode === 'client_credentials' ? {clientId: 'fixture-client'} : {})};
  await store.upsertCredential('stores', shop, {secret: crypto.randomUUID(), expectedRecord: null});
  const product = {id: 'product', status: 'synced', revision: 1};
  const mapping = {id: `${shop.id}:product`, storeId: shop.id, productId: product.id, remoteId: 'gid://shopify/Product/123'};
  await store.upsert('products', product);
  await store.upsert('remoteMaps', mapping);
  return {store, shop, product, mapping, controls};
}

for (const phase of ['decrypt', 'oauth']) test(`attachment guard rejects proof changes while ${phase} awaits, before metafield dispatch`, async t => {
  const f = await fixture(t, phase === 'oauth' ? 'client_credentials' : 'token');
  const entered = deferred(), release = deferred(), nativeFetch = globalThis.fetch;
  let dispatched = 0, oauth = 0, checked = 0;
  if (phase === 'decrypt') f.controls.beforeDecrypt = () => {f.controls.beforeDecrypt = null; entered.resolve(); return release.promise;};
  globalThis.fetch = async url => {
    if (String(url).includes('/admin/oauth/')) {oauth++; entered.resolve(); await release.promise; return Response.json({access_token: 'fixture-derived-token', expires_in: 0});}
    dispatched++;
    return Response.json({data: {metafieldsSet: {metafields: [{id: 'gid://shopify/Metafield/123'}], userErrors: []}}});
  };
  try {
    const initial = f.store.mutationVersion?.() ?? 0;
    const pending = attachShopifyCustomizer(f.shop, f.product, f.store.forStoreIdentity(f.shop), {endpoint: 'https://fixture.example', token: 'fixture-publication', beforeDispatch() {
      checked++;
      if (f.store.mutationVersion() !== initial) throw Object.assign(new Error('Attachment proof changed'), {status: 409});
    }});
    await entered.promise;
    await f.store.upsert('mockups', {id: 'proof', productId: f.product.id, status: 'draft'});
    release.resolve();
    await assert.rejects(pending, error => error.status === 409);
    assert.equal(checked, 1);
    assert.equal(dispatched, 0);
    assert.equal(oauth, phase === 'oauth' ? 1 : 0);
  } finally {release.resolve(); globalThis.fetch = nativeFetch;}
});

test('synchronous mutation version advances for accepted proof writes and ignores failed CAS and unrelated history', async t => {
  const f = await fixture(t);
  assert.equal(typeof f.store.mutationVersion(), 'number');
  const scoped = f.store.forStoreIdentity(f.shop);
  let previous = f.store.mutationVersion();
  const pending = f.store.upsert('mockups', {id: 'proof', productId: 'product', revision: 1});
  assert.ok(f.store.mutationVersion() > previous, 'SQL mutation invalidates proof before persistence awaits');
  assert.equal(scoped.mutationVersion(), f.store.mutationVersion());
  await pending;
  previous = f.store.mutationVersion();
  await f.store.upsert('orders', {id: 'history'});
  assert.equal(f.store.mutationVersion(), previous);
  await assert.rejects(f.store.upsertRevision('products', {...f.product, revision: 2}, 999), /Revision conflict/);
  assert.equal(f.store.mutationVersion(), previous);
  await f.store.upsertRevision('products', {...f.product, revision: 2}, 1);
  assert.ok(f.store.mutationVersion() > previous);
  previous = f.store.mutationVersion();
  const current = await f.store.get('products', f.product.id);
  await f.store.upsertSnapshot('products', {...current, title: 'Updated'}, current);
  assert.ok(f.store.mutationVersion() > previous);
  previous = f.store.mutationVersion();
  await f.store.delete('mockups', 'proof');
  assert.ok(f.store.mutationVersion() > previous);
});

test('atomic sync rollback preserves the proof version while accepted pair, identity cleanup and store deletion advance it', async t => {
  const f = await fixture(t);
  let previous = f.store.mutationVersion();
  await assert.rejects(f.store.commitProductSync({...f.product, revision: 2}, f.product, {storeId: f.shop.id, expectedMapping: f.mapping, fingerprint: 1n}), /BigInt/);
  assert.equal(f.store.mutationVersion(), previous);
  await f.store.commitProductSync({...f.product, revision: 2}, f.product, {storeId: f.shop.id, expectedMapping: f.mapping, fingerprint: 'new'});
  assert.ok(f.store.mutationVersion() > previous);
  previous = f.store.mutationVersion();
  await f.store.upsertCredential('stores', {...f.shop, domain: 'replacement.myshopify.com'}, {secret: 'replacement-fixture', expectedRecord: f.shop});
  assert.ok(f.store.mutationVersion() > previous);
  previous = f.store.mutationVersion();
  await f.store.delete('stores', f.shop.id);
  assert.ok(f.store.mutationVersion() > previous);
});
