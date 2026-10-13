import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer, catalogSyncFingerprint} from '../server/index.mjs';
import {startStorefrontServer} from '../server/storefront-cli.mjs';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {publishRemoteTemplate} from '../server/storefront.mjs';
import {attachShopifyCustomizer} from '../server/shopify.mjs';

const secret = 'publication-fixture-admin-token-32-characters';
const binding = {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pod-publication-'));
  const remote = await startStorefrontServer({dataDir: path.join(root, 'remote'), port: 0, publicBaseUrl: 'https://publication.example', adminToken: secret, encryptionKey: 'ab'.repeat(32)});
  const app = await startServer({dataDir: path.join(root, 'desktop')});
  const nativeFetch = globalThis.fetch;
  const base = `http://127.0.0.1:${app.port}`, remoteBase = `http://127.0.0.1:${remote.port}`;
  let failMetafield = false, loseActivation = 0, failBeforeActivation = 0, drift = false, legacy = false, metafieldBarrier, activationResponse;
  const operations = [], activationTokens = [], metafieldTokens = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://publication.example/')) {
      const isActivation = String(url).endsWith('/activate-publication');
      if (isActivation) {
        operations.push('activate'); activationTokens.push(JSON.parse(options.body).token);
        if (failBeforeActivation > 0) {failBeforeActivation--; throw new Error('Fixture transport failed before activation reached remote');}
        if (activationResponse) return activationResponse();
      }
      const response = await nativeFetch(String(url).replace('https://publication.example', remoteBase), options);
      if (String(url).endsWith('/import-publish')) {
        operations.push('publish');
        if (drift) {const mapping = await app.store.get('remoteMaps', 'shop:product'); await app.store.upsert('remoteMaps', {...mapping, remoteId: 'gid://shopify/Product/2'});}
        if (legacy) {const value = await response.json(); delete value.activationRequired; return Response.json(value, {status: response.status});}
      }
      if (isActivation && loseActivation > 0) {loseActivation--; throw new Error('Fixture lost activation response');}
      return response;
    }
    if (String(url).startsWith('https://fixture.myshopify.com/')) {
      const {query} = JSON.parse(options.body);
      if (query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {id: binding.remoteProductId, options: [{name: 'Color'}, {name: product.catalog.typeSnapshot.sizeLabel}], variants: {nodes: product.catalog.variants.filter(v => v.enabled).map((v, i) => ({id: `gid://shopify/ProductVariant/${i+1}`, selectedOptions: [{name: 'Color', value: v.colorName}, {name: product.catalog.typeSnapshot.sizeLabel, value: v.sizeName}]})), pageInfo: {hasNextPage: false}}}}});
      if (query.includes('PodStudioStorefrontOrigins')) return Response.json({data: {shop: {myshopifyDomain: 'fixture.myshopify.com', primaryDomain: {url: 'https://fixture.example'}}}});
      assert.ok(query.includes('mutation PodStudioCustomizer'));
      operations.push('metafield');
      metafieldTokens.push(JSON.parse(JSON.parse(options.body).variables.metafields[0].value).token);
      if (metafieldBarrier) {const barrier = metafieldBarrier; metafieldBarrier = undefined; await barrier();}
      return Response.json({data: {metafieldsSet: {metafields: failMetafield ? [] : [{id: 'gid://shopify/Metafield/1'}], userErrors: failMetafield ? [{message: 'Fixture rejected metafield'}] : []}}});
    }
    return nativeFetch(url, options);
  };
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await remote.close(); await rm(root, {recursive: true, force: true});});
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://publication.example', secret}));
  await app.store.upsert('stores', {id: 'shop', domain: 'fixture.myshopify.com', authMode: 'token'});
  await app.store.setSecret('store', 'shop', 'fixture-key');
  const png = await sharp({create: {width: 12, height: 12, channels: 4, background: '#eeddcc'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'art.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt', 'publication-type'), {id: 'design', title: 'Fixture', imageUrl: asset.url}, {id: 'product'});
  Object.assign(product, {status: 'synced', exportWidth: 600, exportHeight: 600, slots: [{id: 'name', label: 'Name', type: 'text', required: false, x: .2, y: .3, width: .5, height: .12, fontSize: 24, color: '#111111', maxLength: 12}]});
  product.mockupIds = ['approved'];
  await app.store.upsert('products', product);
  await app.store.upsert('mockups', {id: 'approved', productId: product.id, imageUrl: asset.url, status: 'approved',
    templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}});
  await app.store.upsert('remoteMaps', {id: 'shop:product', remoteId: binding.remoteProductId, localProductFingerprint: catalogSyncFingerprint(product), catalogVariantIds: Object.fromEntries(product.catalog.variants.filter(v => v.enabled).map((v, i) => [v.id, `gid://shopify/ProductVariant/${i+1}`]))});
  const post = (route, body, authorized = true) => fetch(remoteBase + route, {method: 'POST', headers: {'content-type': 'application/json', ...(authorized ? {authorization: `Bearer ${secret}`} : {})}, body: JSON.stringify(body)});
  return {root, app, remote, product, remoteBase, operations, activationTokens, metafieldTokens, post,
    async publish() {return publishRemoteTemplate(app.store, product, {origin: 'https://publication.example', token: secret}, {storeId: 'shop'});},
    activate: token => post('/api/customize/admin/activate-publication', {token, shopifyBinding: {...binding}}),
    snapshot: (token, attemptId) => post('/api/customize/snapshots', {token, values: [], variantId: '1', ...(attemptId ? {attemptId} : {})}, false),
    attach: (productId = 'product') => fetch(base + '/api/stores/shop/customize', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId})}),
    setFailure: value => {failMetafield = value;}, loseActivation: (count = 1) => {loseActivation = count;}, failBeforeActivation: (count = 1) => {failBeforeActivation = count;}, driftMapping: () => {drift = true;}, setLegacy: () => {legacy = true;}, pauseMetafield: barrier => {metafieldBarrier = barrier;}, setActivationResponse: response => {activationResponse = response;}};
}
async function expectJson(response, status) {assert.equal(response.status, status, await response.clone().text()); return response.json();}

test('activation retires old public templates while preserving completed snapshots, asset grants, bindings, and completed attempt recovery', async t => {
  const f = await fixture(t), old = await f.publish();
  const initial = await expectJson(await f.snapshot(old.token, '00000000-0000-4000-8000-000000000001'), 201);
  await expectJson(await f.activate(old.token), 200);
  const next = await f.publish();
  await expectJson(await f.snapshot(next.token), 409);
  assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${old.token}`)).status, 200);
  await expectJson(await f.activate(next.token), 200);
  for (const route of ['/api/customize/template/', '/customize/']) assert.equal((await fetch(f.remoteBase + route + old.token)).status, 409);
  await expectJson(await f.snapshot(old.token), 409);
  const replay = await expectJson(await f.snapshot(old.token, '00000000-0000-4000-8000-000000000001'), 201);
  assert.equal(replay.customizationToken, initial.customizationToken);
  assert.equal((await fetch(f.remoteBase + new URL(initial.previewUrl).pathname)).status, 200);
  const admin = await fetch(`${f.remoteBase}/api/customize/admin/snapshot-binding/${initial.customizationToken}`, {headers: {authorization: `Bearer ${secret}`}});
  assert.deepEqual((await expectJson(admin, 200)).template.shopifyBinding, binding);
  const history = await fetch(`${f.remoteBase}/api/customize/snapshots/${initial.customizationToken}`, {headers: {authorization: `Bearer ${secret}`}});
  await expectJson(history, 200);
  assert.equal((await f.remote.store.list('customizations')).filter(record => record.kind === 'snapshot').length, 1);
});

test('a render paused before activation cannot commit a superseded snapshot or issue snapshot, attempt, or grant secrets', async t => {
  const f = await fixture(t), old = await f.publish(); await expectJson(await f.activate(old.token), 200);
  const next = await f.publish();
  const originalAsset = f.remote.store.assetById;
  let resume, started;
  const paused = new Promise(resolve => {started = resolve;});
  const release = new Promise(resolve => {resume = resolve;});
  let stop = true;
  f.remote.store.assetById = async (...args) => {if (stop) {stop = false; started(); await release;} return originalAsset(...args);};
  const pending = f.snapshot(old.token, '00000000-0000-4000-8000-000000000002');
  await paused;
  await expectJson(await f.activate(next.token), 200);
  resume();
  await expectJson(await pending, 409);
  assert.equal((await f.remote.store.list('customizations')).filter(record => record.kind === 'snapshot').length, 0);
  assert.equal(await f.remote.store.getSecret('storefront-attempt', hash(`${old.token}:00000000-0000-4000-8000-000000000002`)), null);
  const SQL = (await import('sql.js')).default;
  const sql = await SQL(); const db = new sql.Database(await readFile(path.join(f.root, 'remote', 'pod-studio.sqlite')));
  try {assert.equal(db.exec("SELECT COUNT(*) FROM secrets WHERE scope IN ('storefront-snapshot', 'storefront-attempt', 'storefront-asset-access')")[0].values[0][0], 0);}
  finally {db.close();}
});

test('activation compares captured prior generation, is idempotent only for current target, and rejects superseded retry', async t => {
  const f = await fixture(t), first = await f.publish(); await expectJson(await f.activate(first.token), 200);
  const a = await f.publish(), b = await f.publish();
  const activated = await expectJson(await f.activate(a.token), 200);
  assert.deepEqual(await expectJson(await f.activate(a.token), 200), activated);
  await expectJson(await f.activate(b.token), 409);
  const c = await f.publish(); await expectJson(await f.activate(c.token), 200);
  await expectJson(await f.activate(a.token), 409);
  assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${c.token}`)).status, 200);
  const unauthorized = await f.post('/api/customize/admin/activate-publication', {token: c.token, shopifyBinding: binding}, false);
  await expectJson(unauthorized, 403);
});

test('metafield failure keeps old active publication; retry of a lost activation response recovers idempotently', async t => {
  const f = await fixture(t);
  const first = await expectJson(await f.attach(), 200); first.token = new URL(first.url).pathname.split('/').pop();
  assert.deepEqual(f.operations, ['publish', 'metafield', 'activate']);
  f.setFailure(true); await expectJson(await f.attach(), 500);
  assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${first.token}`)).status, 200);
  assert.equal(f.operations.filter(op => op === 'activate').length, 1);
  f.setFailure(false); f.loseActivation();
  await expectJson(await f.attach(), 200);
  assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${first.token}`)).status, 409);
  const active = (await f.remote.store.list('customizations')).find(record => record.kind === 'publication');
  assert.equal(active.version, 2);
  assert.deepEqual(f.activationTokens.slice(-2), [f.metafieldTokens.at(-1), f.metafieldTokens.at(-1)]);
});

test('mapping drift and missing activation capability fail before Shopify metafield writes', async t => {
  const f = await fixture(t); f.driftMapping();
  await expectJson(await f.attach(), 409); assert.deepEqual(f.operations, ['publish']);
  let writes = 0; const currentFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {writes++; return currentFetch(...args);};
  await assert.rejects(attachShopifyCustomizer({id: 'shop'}, f.product, f.app.store, {endpoint: 'https://publication.example', token: 'valid-token', expectedRemoteProductId: binding.remoteProductId}), error => error.status === 409);
  assert.equal(writes, 0);
});

test('older backend without activation proof is rejected before attaching', async t => {
  const f = await fixture(t); f.setLegacy();
  await expectJson(await f.attach(), 502); assert.deepEqual(f.operations, ['publish']);
});

test('attach serializes aliases and rejects concurrent mutation epochs before activation', async t => {
  const f = await fixture(t);
  const alias = {...structuredClone(f.product), id: 'alias'};
  await f.app.store.upsert('products', alias);
  const mapping = await f.app.store.get('remoteMaps', 'shop:product');
  await f.app.store.upsert('remoteMaps', {...mapping, id: 'shop:alias', localProductFingerprint: catalogSyncFingerprint(alias)});
  let release, entered;
  const paused = new Promise(resolve => {entered = resolve;});
  const gate = new Promise(resolve => {release = resolve;});
  f.pauseMetafield(async () => {entered(); await gate;});
  const first = f.attach(); await paused;
  let queued;
  const read = new Promise(resolve => {queued = resolve;});
  const originalGet = f.app.store.get;
  f.app.store.get = async (collection, id) => {const value = await originalGet(collection, id); if (collection === 'remoteMaps' && id === 'shop:alias') queued(); return value;};
  const second = f.attach('alias'); await read;
  await f.app.store.upsert('products', {...alias, status: 'draft'});
  release();
  await expectJson(await first, 409);
  await expectJson(await second, 409);
  assert.deepEqual(f.operations, ['publish', 'metafield']);
  assert.deepEqual(f.activationTokens, []);
});

test('persisted supersession blocks an old public template and new snapshot', async t => {
  const f = await fixture(t), old = await f.publish();
  const id = `publication-${hash(JSON.stringify([binding.storeId, binding.remoteProductId]))}`;
  await f.remote.store.upsert('customizations', {id, kind: 'publication', shopifyBinding: binding, templateId: 'replacement-template', version: 2});
  assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${old.token}`)).status, 409);
  await expectJson(await f.snapshot(old.token), 409);
});

for (const conflicting of [false, true]) {
  test(`overlapping active-publication reads ${conflicting ? 'reject conflicting payloads' : 'share the same snapshot'} for one attempt`, async t => {
    const f = await fixture(t), published = await f.publish();
    await expectJson(await f.activate(published.token), 200);
    const templateId = await f.remote.store.getSecret('storefront-publish', hash(published.token));
    const originalGet = f.remote.store.get;
    let entered, release, secondAttemptRead;
    const paused = new Promise(resolve => {entered = resolve;});
    const gate = new Promise(resolve => {release = resolve;});
    const read = new Promise(resolve => {secondAttemptRead = resolve;});
    let pause = true, reads = 0;
    f.remote.store.get = async (collection, id) => {
      const value = await originalGet(collection, id);
      if (collection === 'customizations' && id === templateId && ++reads === 2) secondAttemptRead();
      if (collection === 'customizations' && id.startsWith('publication-') && pause) {pause = false; entered(); await gate;}
      return value;
    };
    const attemptId = '00000000-0000-4000-8000-000000000003';
    const first = f.snapshot(published.token, attemptId);
    await paused;
    const second = conflicting ? f.post('/api/customize/snapshots', {token: published.token, values: [{slotId: 'name', value: 'An'}], variantId: '1', attemptId}, false) : f.snapshot(published.token, attemptId);
    await read;
    await new Promise(resolve => setImmediate(resolve));
    release();
    const a = await expectJson(await first, 201);
    const b = await expectJson(await second, conflicting ? 409 : 201);
    if (!conflicting) assert.equal(a.customizationToken, b.customizationToken);
    const snapshots = (await f.remote.store.list('customizations')).filter(record => record.kind === 'snapshot');
    assert.equal(snapshots.length, 1);
  });
}

test('one activation transport failure before reaching remote retries the staged token and restores storefront availability', async t => {
  const f = await fixture(t);
  const first = await expectJson(await f.attach(), 200);
  const oldToken = new URL(first.url).pathname.split('/').pop();
  f.failBeforeActivation();
  const updated = await expectJson(await f.attach(), 200);
  const token = new URL(updated.url).pathname.split('/').pop();
  assert.equal(token, f.metafieldTokens.at(-1));
  assert.deepEqual(f.activationTokens.slice(-2), [token, token]);
  assert.deepEqual(f.operations.slice(-4), ['publish', 'metafield', 'activate', 'activate']);
  assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${token}`)).status, 200);
  assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${oldToken}`)).status, 409);
  const active = (await f.remote.store.list('customizations')).find(record => record.kind === 'publication');
  assert.equal(active.version, 2);
});

for (const reachedRemote of [false, true]) {
  test(`persistent ${reachedRemote ? 'lost responses' : 'pre-reaching transport failures'} exhaust bounded activation retries and report reconcile without rollback`, async t => {
    const f = await fixture(t);
    const first = await expectJson(await f.attach(), 200);
    const oldToken = new URL(first.url).pathname.split('/').pop();
    if (reachedRemote) f.loseActivation(3); else f.failBeforeActivation(3);
    const failure = await expectJson(await f.attach(), 409);
    assert.match(failure.error, /Shopify đã nhận customizer.*activation chưa được xác nhận.*reconcile/);
    const stagedToken = f.metafieldTokens.at(-1);
    assert.deepEqual(f.activationTokens.slice(1), [stagedToken, stagedToken]);
    assert.deepEqual(f.operations.slice(-4), ['publish', 'metafield', 'activate', 'activate']);
    const active = (await f.remote.store.list('customizations')).find(record => record.kind === 'publication');
    assert.equal(active.version, reachedRemote ? 2 : 1);
    assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${oldToken}`)).status, reachedRemote ? 409 : 200);
    assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${stagedToken}`)).status, reachedRemote ? 200 : 409);
    assert.equal(f.metafieldTokens.length, 2, 'recovery does not write a rollback metafield');
  });
}

for (const fixtureResponse of [
  {label: 'plain-text HTTP 403', response: () => new Response('Forbidden', {status: 403}), attempts: 1},
  {label: 'JSON HTTP 409', response: () => Response.json({error: 'Publication conflict'}, {status: 409}), attempts: 1},
  {label: 'JSON null HTTP 400', response: () => Response.json(null, {status: 400}), attempts: 1},
  {label: 'JSON primitive HTTP 422', response: () => Response.json(true, {status: 422}), attempts: 1},
  {label: 'oversized HTTP 413', response: () => new Response('x'.repeat(1024 * 1024 + 1), {status: 413}), attempts: 1},
  {label: 'body read failure HTTP 401', response: () => new Response(new ReadableStream({start(controller) {controller.error(new Error('Fixture body read failure'));}}), {status: 401}), attempts: 1},
  {label: 'HTTP 500', response: () => Response.json({error: 'Unavailable'}, {status: 500}), attempts: 2},
  {label: 'invalid activation receipt', response: () => Response.json({ok: false}), attempts: 2},
]) {
  test(`activation classifies ${fixtureResponse.label} and makes exactly ${fixtureResponse.attempts} attempt(s)`, async t => {
    const f = await fixture(t);
    const first = await expectJson(await f.attach(), 200);
    const oldToken = new URL(first.url).pathname.split('/').pop();
    f.setActivationResponse(fixtureResponse.response);
    await expectJson(await f.attach(), 409);
    const token = f.metafieldTokens.at(-1);
    assert.deepEqual(f.activationTokens.slice(1), Array(fixtureResponse.attempts).fill(token));
    const active = (await f.remote.store.list('customizations')).find(record => record.kind === 'publication');
    assert.equal(active.version, 1);
    assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${oldToken}`)).status, 200);
    assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${token}`)).status, 409);
    assert.equal(f.metafieldTokens.length, 2, 'response classification does not roll back Shopify metafields');
  });
}
