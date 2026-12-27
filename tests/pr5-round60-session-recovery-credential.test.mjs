import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {publishRemoteTemplate} from '../server/storefront.mjs';
import {storefrontImportIdentity} from '../server/publication-recovery.mjs';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
const require = createRequire(import.meta.url);
const SQL = await initSqlJs({locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm')});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'round60-session-'));
  const dataDir = path.join(root, 'desktop');
  const remote = {origin: 'https://session-recovery.example', token: 'disposable-storefront-token-at-least-32'};
  const backend = await startStorefrontServer({dataDir: path.join(root, 'backend'), port: 0, publicBaseUrl: remote.origin, adminToken: remote.token, encryptionKey: 'ab'.repeat(32)});
  let app = await startServer({dataDir});
  const owner = {id: 'shop', name: 'Session store', domain: 'fixture.myshopify.com', authMode: 'token'};
  const secret = 'original-session-shopify-secret';
  const nativeFetch = globalThis.fetch;
  let shopifyReads = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith(remote.origin)) {
      if (String(url).endsWith('/import-publish')) throw new Error('Fixture transport lost before remote dispatch');
      return nativeFetch(String(url).replace(remote.origin, `http://127.0.0.1:${backend.port}`), options);
    }
    if (String(url).startsWith('https://fixture.myshopify.com/')) {
      assert.equal(new Headers(options.headers).get('x-shopify-access-token'), secret);
      shopifyReads++;
      return Response.json({data: {shop: {id: 'gid://shopify/Shop/1', name: 'Fixture', myshopifyDomain: owner.domain}}});
    }
    return nativeFetch(url, options);
  };
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await backend.close(); await fs.rm(root, {recursive: true, force: true});});
  await app.store.upsert('stores', owner);
  await app.store.setSecret('store', owner.id, secret);
  const bytes = await sharp({create: {width: 2, height: 2, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'art.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
  product.slots = [{id: 'name', type: 'text', label: 'Name', required: false, x: .2, y: .2, width: .3, height: .1, fontSize: 24, maxLength: 100}];
  const mapping = {id: 'shop:product', storeId: owner.id, productId: product.id, remoteId: 'gid://shopify/Product/1', catalogVariantIds: {[product.catalog.variants[0].id]: 'gid://shopify/ProductVariant/1'}};
  await app.store.upsert('products', product);
  await app.store.upsert('remoteMaps', mapping);
  const intent = (state = 'pending', extra = {}) => ({id: 'bridge-import-intent-fixture', kind: 'bridge-import-intent', attemptId: 'fixture-attempt', state, productId: product.id, shopifyBinding: {storeId: owner.id, remoteProductId: mapping.remoteId}, remoteIdentity: storefrontImportIdentity(remote), attachmentPhase: 'attaching', ...extra});
  return {owner, secret, remote, product, mapping, intent, dataDir, get app(){return app;}, get shopifyReads(){return shopifyReads;},
    post(route, body) {return fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});},
    async seedRecoveryDigest(intentId, secret) {
      await app.close();
      const db = new SQL.Database(await fs.readFile(path.join(dataDir, 'pod-studio.sqlite')));
      try {
        const proof = db.prepare('SELECT salt FROM store_recovery_verifiers WHERE intent_id = ?');
        proof.bind([intentId]); assert.equal(proof.step(), true); const salt = proof.getAsObject().salt; proof.free();
        const digest = crypto.scryptSync(secret, Buffer.from(salt, 'hex'), 32, {N: 16384, r: 8, p: 1}).toString('hex');
        db.run('UPDATE store_recovery_verifiers SET digest = ? WHERE intent_id = ?', [digest, intentId]);
        await fs.writeFile(path.join(dataDir, 'pod-studio.sqlite'), db.export());
      } finally {db.close();}
      app = await startServer({dataDir});
    },
    async restart() {await app.close(); app = await startServer({dataDir}); await app.store.setSecret('settings', 'storefront', JSON.stringify({url: remote.origin, secret: remote.token}));},
  };
}

for (const state of ['pending', 'known']) test(`session-only restart restores exact ${state} recovery credential through actual API`, async t => {
  const f = await fixture(t), intent = f.intent(state);
  await f.app.store.compareImportAttempt(intent);
  await f.restart();
  assert.equal(await f.app.store.getSecret('store', 'shop'), null);
  for (const patch of [{secret: 'replacement'}, {domain: 'foreign.myshopify.com', secret: f.secret}, {authMode: 'client_credentials', clientId: 'foreign', secret: f.secret}]) {
    const response = await f.post('/api/records/stores', {...f.owner, ...patch});
    assert.equal(response.status, 409, await response.text());
    assert.deepEqual(await f.app.store.get('customizations', intent.id), intent);
    assert.deepEqual(await f.app.store.get('stores', 'shop'), f.owner);
    assert.deepEqual(await f.app.store.get('remoteMaps', f.mapping.id), f.mapping);
    assert.equal(await f.app.store.getSecret('store', 'shop'), null);
  }
  await assert.rejects(f.app.store.upsertCredential('stores', f.owner, {clearSecret: true, expectedRecord: f.owner}), {status: 409});
  const restored = await f.post('/api/records/stores', {...f.owner, secret: f.secret});
  assert.equal(restored.status, 200, await restored.text());
  assert.equal(await f.app.store.getSecret('store', 'shop'), f.secret);
  const connected = await f.post('/api/stores/test/shop', {});
  assert.equal(connected.status, 200, await connected.text());
  assert.equal(f.shopifyReads, 1);
  assert.deepEqual(await f.app.store.get('customizations', intent.id), intent);
  const stateResponse = await (await fetch(`http://127.0.0.1:${f.app.port}/api/state`)).text();
  assert.equal(stateResponse.includes(f.secret), false);
  assert.equal(stateResponse.includes('credential_identity'), false);
  const sqlite = await fs.readFile(path.join(f.dataDir, 'pod-studio.sqlite'));
  assert.equal(sqlite.includes(Buffer.from(f.secret)), false);
});

test('restored session credential unlocks actual pending publication recovery after restart', async t => {
  const f = await fixture(t);
  await assert.rejects(publishRemoteTemplate(f.app.store, f.product, f.remote, {storeId: 'shop'}));
  const pending = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  assert.equal(pending.state, 'pending');
  assert.equal(pending.dispatched, true);
  await f.restart();
  const restored = await f.post('/api/records/stores', {...f.owner, secret: f.secret});
  assert.equal(restored.status, 200, await restored.text());
  const recovered = await f.post('/api/stores/shop/customize/reconcile', {productId: f.product.id});
  assert.equal(recovered.status, 200, await recovered.clone().text());
  assert.equal((await recovered.json()).state, 'abandoned');
  assert.deepEqual(await f.app.store.get('customizations', pending.id), {...pending, state: 'reconciled'});
  const rotated = await f.post('/api/records/stores', {...f.owner, secret: 'replacement'});
  assert.equal(rotated.status, 200, await rotated.text());
});

test('verifier persists through CAS updates and requires every matching recovery owner', async t => {
  const f = await fixture(t), pending = f.intent(), known = {...pending, state: 'known'};
  await f.app.store.compareImportAttempt(pending);
  await f.app.store.compareImportAttempt(known, pending);
  await assert.rejects(f.app.store.compareImportAttempt({...known, attachmentPhase: 'active'}, pending), {status: 409});
  await assert.rejects(f.app.store.setSecret('store', 'shop', 'different-admitted-secret'), {status: 409});
  const second = f.intent('pending', {id: 'bridge-import-intent-second', attemptId: 'second-attempt'});
  await f.app.store.compareImportAttempt(second);
  // Model inconsistent historical owners through a bounded private fixture mutation.
  await f.seedRecoveryDigest(second.id, 'different-admitted-secret');
  await f.restart();
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: f.secret})).status, 409);
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: 'different-admitted-secret'})).status, 409);
  await f.app.store.compareImportAttempt({...second, state: 'reconciled'}, second);
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: f.secret})).status, 200);
});

test('historical intent without private verifier fails closed after session loss', async t => {
  const f = await fixture(t), historical = f.intent();
  await f.app.store.upsert('customizations', historical);
  await f.restart();
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: f.secret})).status, 409);
  assert.deepEqual(await f.app.store.get('customizations', historical.id), historical);
});

test('admission lock fences concurrent credential replacement during async verifier creation', async t => {
  const f = await fixture(t), intent = f.intent();
  const admission = f.app.store.compareImportAttempt(intent);
  const replacement = f.post('/api/records/stores', {...f.owner, secret: 'replacement'});
  await admission;
  const rejected = await replacement;
  assert.equal(rejected.status, 409, await rejected.text());
  await f.restart();
  assert.deepEqual(await f.app.store.get('customizations', intent.id), intent);
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: f.secret})).status, 200);
});

test('new attempt captures rotated credential without reusing terminal verifier', async t => {
  const f = await fixture(t), first = f.intent();
  await f.app.store.compareImportAttempt(first);
  const terminal = {...first, state: 'reconciled'};
  await f.app.store.compareImportAttempt(terminal, first);
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: 'rotated-session-secret'})).status, 200);
  const next = {...first, attemptId: 'next-attempt'};
  await f.app.store.compareImportAttempt(next, terminal);
  await f.restart();
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: f.secret})).status, 409);
  assert.equal((await f.post('/api/records/stores', {...f.owner, secret: 'rotated-session-secret'})).status, 200);
});
