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
async function fixture(t, {session = false} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pod-publication-'));
  const remote = await startStorefrontServer({dataDir: path.join(root, 'remote'), port: 0, publicBaseUrl: 'https://publication.example', adminToken: secret, encryptionKey: 'ab'.repeat(32)});
  const secure = session ? {} : {encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()};
  let app = await startServer({dataDir: path.join(root, 'desktop'), ...secure});
  const nativeFetch = globalThis.fetch;
  const base = `http://127.0.0.1:${app.port}`, remoteBase = `http://127.0.0.1:${remote.port}`;
  let attachment = null, loseMetafield = 0;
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
      if (query.includes('query PodStudioCustomizerAttachment')) return Response.json({data: {product: {id: binding.remoteProductId, metafield: attachment}}});
      assert.ok(query.includes('mutation PodStudioCustomizer'));
      operations.push('metafield');
      metafieldTokens.push(JSON.parse(JSON.parse(options.body).variables.metafields[0].value).token);
      if (metafieldBarrier) {const barrier = metafieldBarrier; metafieldBarrier = undefined; await barrier();}
      if (!failMetafield) attachment = {id: 'gid://shopify/Metafield/1', type: 'json', value: JSON.parse(options.body).variables.metafields[0].value};
      if (loseMetafield > 0) {loseMetafield--; throw new Error('Fixture lost committed metafield response');}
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
  return {root, asset, png, get app(){return app;}, remote, product, remoteBase, operations, activationTokens, metafieldTokens, post,
    async publish() {return publishRemoteTemplate(app.store, product, {origin: 'https://publication.example', token: secret}, {storeId: 'shop'});},
    activate: token => post('/api/customize/admin/activate-publication', {token, shopifyBinding: {...binding}}),
    snapshot: (token, attemptId) => post('/api/customize/snapshots', {token, values: [], variantId: '1', ...(attemptId ? {attemptId} : {})}, false),
    attach: (productId = 'product') => fetch(`http://127.0.0.1:${app.port}` + '/api/stores/shop/customize', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId})}),
    async restart(){await app.close(); app=await startServer({dataDir:path.join(root,'desktop'), ...secure});},
    reconcile: () => fetch(`http://127.0.0.1:${app.port}/api/stores/shop/customize/reconcile`, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({productId:product.id})}),
    loseMetafield: () => {loseMetafield++;},
    setAttachment: value => {attachment=value;},
    setFailure: value => {failMetafield = value;}, loseActivation: (count = 1) => {loseActivation = count;}, failBeforeActivation: (count = 1) => {failBeforeActivation = count;}, driftMapping: () => {drift = true;}, setLegacy: () => {legacy = true;}, pauseMetafield: barrier => {metafieldBarrier = barrier;}, setActivationResponse: response => {activationResponse = response;}};
}
async function expectJson(response, status) {assert.equal(response.status, status, await response.clone().text()); return response.json();}


for (const recover of ['retry', 'reconcile']) test(`lost Shopify attachment acknowledgement recovers same publication after reopen via ${recover}`, async t => {
  const f = await fixture(t), product = await f.app.store.get('products', 'product'), mapping = await f.app.store.get('remoteMaps', 'shop:product');
  const proof = await f.app.store.get('mockups', 'approved');
  const backup = {id: 'history', products: [product], mockups: [proof]};
  await f.app.store.upsert('catalogBackups', backup);
  const asset = f.asset;
  const rowsBefore = await f.remote.store.list('customizations');
  f.loseMetafield(); await expectJson(await f.attach(), 500);
  const known = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  assert.equal(known.attachmentPhase, 'attaching'); assert.equal(known.state, 'known');
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.equal(f.operations.includes('activate'), false);
  await f.restart();
  assert.deepEqual(await f.app.store.get('customizations', known.id), known);
  const recovered = await expectJson(await f[recover === 'retry' ? 'attach' : 'reconcile'](), 200);
  assert.equal(new URL(recovered.url).pathname.split('/').pop(), known.receipt.token); assert.equal(recovered.templateId, known.receipt.templateId);
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.equal(f.operations.filter(op => op === 'metafield').length, 1);
  assert.deepEqual(f.activationTokens, [known.receipt.token]);
  assert.equal((await f.app.store.get('customizations', known.id)).attachmentPhase, 'active');
  assert.equal((await f.remote.store.list('customizations')).filter(row => row.kind === 'template').length, rowsBefore.filter(row => row.kind === 'template').length + 1);
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), mapping);
  assert.deepEqual(await f.app.store.get('mockups', proof.id), proof);
  assert.deepEqual(await f.app.store.get('catalogBackups', backup.id), backup);
  assert.equal(await f.app.store.getSecret('store', 'shop'), 'fixture-key');
  assert.deepEqual(await readFile(asset.path), f.png);
});

for (const reachedRemote of [false, true]) test(`lost activation acknowledgement recovers same token after reopen, reachedRemote=${reachedRemote}`, async t => {
  const f = await fixture(t);
  if (reachedRemote) f.loseActivation(2); else f.failBeforeActivation(2);
  await expectJson(await f.attach(), 409);
  const known = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  assert.equal(known.attachmentPhase, 'activating');
  await f.restart();
  const recovered = await expectJson(await f.reconcile(), 200);
  assert.equal(new URL(recovered.url).pathname.split('/').pop(), known.receipt.token); assert.equal(recovered.templateId, known.receipt.templateId);
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.equal(f.operations.filter(op => op === 'metafield').length, 1);
  assert.equal(new Set(f.activationTokens).size, 1);
  const active = (await f.remote.store.list('customizations')).find(row => row.kind === 'publication');
  assert.equal(active.templateId, known.receipt.templateId); assert.equal(active.version, 1);
});

test('foreign Shopify attachment blocks uncertain recovery without overwrite, cleanup or activation', async t => {
  const f = await fixture(t); f.loseMetafield(); await expectJson(await f.attach(), 500);
  const known = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  f.setAttachment({id:'gid://shopify/Metafield/2',type:'json',value:JSON.stringify({endpoint:'https://publication.example/',token:'z'.repeat(40)})});
  await expectJson(await f.reconcile(), 409); await expectJson(await f.attach(), 409);
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.equal(f.operations.filter(op => op === 'metafield').length, 1);
  assert.equal(f.operations.includes('activate'), false);
  assert.deepEqual(await f.app.store.get('customizations', known.id), known);
  assert.ok(await f.remote.store.get('customizations', known.receipt.templateId));
});

test('absent Shopify attachment retries the existing token after uncertain dispatch', async t => {
  const f = await fixture(t); f.loseMetafield(); await expectJson(await f.attach(), 500);
  const known = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  f.setAttachment(null);
  assert.equal(new URL((await expectJson(await f.reconcile(), 200)).url).pathname.split('/').pop(), known.receipt.token);
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.deepEqual(f.metafieldTokens, [known.receipt.token, known.receipt.token]);
});

test('uncertain attachment rejects changed content and alternate publish without allocating a new template', async t => {
  const f = await fixture(t); f.loseMetafield(); await expectJson(await f.attach(), 500);
  const known = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  await assert.rejects(f.publish(), {status: 409});
  const original = await f.app.store.get('products', 'product');
  await f.app.store.upsert('products', {...original, slots: [{...original.slots[0], label: 'Changed name'}]});
  await expectJson(await f.reconcile(), 409); await expectJson(await f.attach(), 409);
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.deepEqual(await f.app.store.get('customizations', known.id), known);
});

test('invalid durable publication receipt fails closed before recovery dispatch', async t => {
  const f = await fixture(t); f.loseMetafield(); await expectJson(await f.attach(), 500);
  const known = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  const invalid = {...known, receipt: {...known.receipt, token: 'invalid'}};
  await f.app.store.compareImportAttempt(invalid, known);
  const before = [...f.operations];
  await expectJson(await f.reconcile(), 409); await expectJson(await f.attach(), 409);
  assert.deepEqual(f.operations, before);
  assert.deepEqual(await f.app.store.get('customizations', known.id), invalid);
});

for (const recover of ['retry', 'reconcile']) test(`lost discard acknowledgement completes cleanup before fresh attachment via ${recover}`, async t => {
  const f = await fixture(t), product = await f.app.store.get('products', 'product'), mapping = await f.app.store.get('remoteMaps', 'shop:product');
  const forward = globalThis.fetch;
  let loseDiscard = true;
  globalThis.fetch = async (url, options) => {
    const response = await forward(url, options);
    if (String(url).endsWith('/abandon-publication') && loseDiscard) {
      loseDiscard = false;
      throw new Error('Fixture lost committed discard acknowledgement');
    }
    return response;
  };
  f.setFailure(true);
  await expectJson(await f.attach(), 503);
  const known = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  assert.equal(known.attachmentPhase, 'discarding');
  assert.equal(await f.remote.store.get('customizations', known.receipt.templateId), null);
  await f.restart();
  assert.deepEqual(await f.app.store.get('customizations', known.id), known);
  f.setFailure(false);
  const before = [...f.operations];
  const cleaned = await expectJson(await f[recover === 'retry' ? 'attach' : 'reconcile'](), recover === 'retry' ? 409 : 200);
  if (recover === 'reconcile') {assert.equal(cleaned.discarded, true); assert.equal(cleaned.state, 'discarded');}
  assert.deepEqual(f.operations, before, 'cleanup recovery must not mutate Shopify or activate the discarded token');
  const terminal = await f.app.store.get('customizations', known.id);
  assert.equal(terminal.state, 'reconciled');
  assert.equal(terminal.attachmentPhase, 'discarded');
  const fresh = await expectJson(await f.attach(), 200);
  const freshToken = new URL(fresh.url).pathname.split('/').pop();
  assert.notEqual(freshToken, known.receipt.token);
  assert.notEqual(fresh.templateId, known.receipt.templateId);
  assert.deepEqual(f.metafieldTokens, [known.receipt.token, freshToken]);
  assert.deepEqual(f.activationTokens, [freshToken]);
  assert.equal(f.operations.filter(op => op === 'publish').length, 2);
  assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.deepEqual(await f.app.store.get('remoteMaps', mapping.id), mapping);
  assert.deepEqual(await readFile(f.asset.path), f.png);
});


test('first listing with attachment committed stays private until activation succeeds after reopen', async t => {
  const f = await fixture(t);
  f.failBeforeActivation(2);
  await expectJson(await f.attach(), 409);
  const intent = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  assert.equal(intent.attachmentPhase, 'activating');
  assert.deepEqual(f.metafieldTokens, [intent.receipt.token]);
  const rows = await f.remote.store.list('customizations');
  for (const route of ['/api/customize/template/', '/customize/']) {
    assert.equal((await fetch(f.remoteBase + route + intent.receipt.token)).status, 409);
  }
  await expectJson(await f.snapshot(intent.receipt.token), 409);
  assert.deepEqual(await f.remote.store.list('customizations'), rows, 'denied public access must not allocate snapshots');
  await f.restart();
  const recovered = await expectJson(await f.reconcile(), 200);
  assert.equal(new URL(recovered.url).pathname.split('/').pop(), intent.receipt.token);
  for (const route of ['/api/customize/template/', '/customize/']) {
    assert.equal((await fetch(f.remoteBase + route + intent.receipt.token)).status, 200);
  }
  await expectJson(await f.snapshot(intent.receipt.token), 201);
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.deepEqual(f.metafieldTokens, [intent.receipt.token]);
});


test('session-only credentials restore the same attached publication after application restart', async t => {
  const f = await fixture(t, {session: true});
  f.loseMetafield();
  await expectJson(await f.attach(), 500);
  const intent = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent');
  await f.restart();
  assert.equal(await f.app.store.getSecret('store', 'shop'), null);
  const base = `http://127.0.0.1:${f.app.port}`;
  const request = (route, body) => fetch(base + route, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  await expectJson(await request('/api/storefront/connection', {url: 'https://publication.example', secret}), 200);
  const owner = await f.app.store.get('stores', 'shop');
  await expectJson(await request('/api/records/stores', {...owner, name: 'Fixture store', secret: 'different-fixture-key'}), 409);
  await expectJson(await request('/api/records/stores', {...owner, name: 'Fixture store', secret: 'fixture-key'}), 200);
  const recovered = await expectJson(await f.reconcile(), 200);
  assert.equal(new URL(recovered.url).pathname.split('/').pop(), intent.receipt.token);
  assert.deepEqual(f.metafieldTokens, [intent.receipt.token]);
  assert.deepEqual(f.activationTokens, [intent.receipt.token]);
  assert.equal(f.operations.filter(op => op === 'publish').length, 1);
  assert.equal((await f.app.store.get('customizations', intent.id)).attachmentPhase, 'active');
  assert.equal((await fetch(f.remoteBase + '/api/customize/template/' + intent.receipt.token)).status, 200);
  assert.deepEqual(await readFile(f.asset.path), f.png);
});
