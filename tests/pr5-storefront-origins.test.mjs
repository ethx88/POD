import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {startServer, catalogSyncFingerprint} from '../server/index.mjs';
import {startStorefrontServer} from '../server/storefront-cli.mjs';

const secret = 'origins-fixture-admin-token-with-32-characters';
const product = {id: 'origins-product', title: 'Fixture', kind: 'tshirt', color: '#f4eee4', artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, exportWidth: 320, exportHeight: 320, slots: [{id: 'name', label: 'Name', type: 'text', required: false, x: .2, y: .3, width: .5, height: .12, fontSize: 24, color: '#111111', maxLength: 12}]};
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pod-origins-'));
  let remote = await startStorefrontServer({dataDir: path.join(root, 'remote'), port: 0, publicBaseUrl: 'https://custom.example', adminToken: secret, encryptionKey: 'ab'.repeat(32)});
  const app = await startServer({dataDir: path.join(root, 'desktop')});
  t.after(async () => {await app.close(); await remote.close(); await rm(root, {recursive: true, force: true});});
  const base = `http://127.0.0.1:${app.port}`;
  let remoteBase = `http://127.0.0.1:${remote.port}`;
  const nativeFetch = globalThis.fetch;
  const calls = [], attachmentReads = [];
  let legacy = false, primary = '';
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://custom.example/')) {
      const response = await nativeFetch(String(url).replace('https://custom.example', remoteBase), options);
      if (legacy && String(url).endsWith('/import-publish')) {const body = await response.json(); delete body.registeredOrigins; return Response.json(body, {status: response.status});}
      return response;
    }
    if (/^https:\/\/shop[12]\.myshopify\.com\//.test(String(url))) {
      const query = JSON.parse(options.body).query, domain = new URL(url).hostname;
      if (query.includes('PodStudioRemoteProduct')) {
        attachmentReads.push(query);
        const id = domain === 'shop1.myshopify.com' ? 1 : 2, variants = catalogProduct.catalog.variants.filter(variant => variant.enabled);
        return Response.json({data: {product: {id: `gid://shopify/Product/${id}`, options: [{name: 'Color'}, {name: catalogProduct.catalog.typeSnapshot.sizeLabel}], variants: {nodes: variants.map((variant, index) => ({id: `gid://shopify/ProductVariant/${index ? id * 100 + index : id}`, selectedOptions: [{name: 'Color', value: variant.colorName}, {name: catalogProduct.catalog.typeSnapshot.sizeLabel, value: variant.sizeName}]})), pageInfo: {hasNextPage: false}}}}});
      }
      calls.push(query.includes('PodStudioStorefrontOrigins') ? 'origins' : 'metafield');
      if (query.includes('PodStudioStorefrontOrigins')) return Response.json({data: {shop: {myshopifyDomain: domain, primaryDomain: {url: primary || `https://${domain.replace('.myshopify.com', '.example')}`}}}});
      return Response.json({data: {metafieldsSet: {metafields: [{id: 'gid://shopify/Metafield/1'}], userErrors: []}}});
    }
    return nativeFetch(url, options);
  };
  t.after(() => {globalThis.fetch = nativeFetch;});
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://custom.example', secret}));
  const image = await sharp({create:{width:8,height:8,channels:4,background:'#19c8e5'}}).png().toBuffer();
  const artwork = await app.store.saveAsset({name:'origins-design.png',dataUrl:'data:image/png;base64,'+image.toString('base64')});
  const catalogProduct = createCatalogProduct(createProductType('tshirt', 'origins-type'), {id: 'design', title: 'Fixture', imageUrl: artwork.url}, {id: product.id});
  Object.assign(catalogProduct, {slots: product.slots, status: 'synced', exportWidth: 320, exportHeight: 320});
  catalogProduct.mockupIds = ['origins-approved'];
  await app.store.upsert('products', catalogProduct);
  await app.store.upsert('mockups', {id:'origins-approved',productId:catalogProduct.id,status:'approved',imageUrl:artwork.url,
    templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(catalogProduct)}});
  for (const id of [1, 2]) {
    await app.store.upsert('stores', {id: `shop${id}`, name: 'Fixture', domain: `shop${id}.myshopify.com`, authMode: 'token'});
    await app.store.setSecret('store', `shop${id}`, 'fixture-shop-key');
    await app.store.upsert('remoteMaps', {id: `shop${id}:${product.id}`, remoteId: `gid://shopify/Product/${id}`, localProductFingerprint: catalogSyncFingerprint(catalogProduct), catalogVariantIds: Object.fromEntries(catalogProduct.catalog.variants.filter(variant => variant.enabled).map((variant, index) => [variant.id, `gid://shopify/ProductVariant/${index ? id * 100 + index : id}`])) });
  }
  return {app, get remote() {return remote;}, base, get remoteBase() {return remoteBase;}, async restartRemote() {await remote.close(); remote = await startStorefrontServer({dataDir: path.join(root, 'remote'), port: 0, publicBaseUrl: 'https://custom.example', adminToken: secret, encryptionKey: 'ab'.repeat(32)}); remoteBase = `http://127.0.0.1:${remote.port}`;}, calls, attachmentReads, setLegacy(value) {legacy = value;}, setPrimary(value) {primary = value;}, async attach(id) {return fetch(`${base}/api/stores/shop${id}/customize`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId: product.id})});}};
}

test('verified attached shops and custom domains pass preflight and widget requests; unknown origins fail', async t => {
  const f = await fixture(t);
  const attached = [];
  for (const id of [1, 2]) {const response = await f.attach(id); assert.equal(response.status, 200); const result = await response.json(); attached.push({...result, token: new URL(result.url).pathname.split('/').pop()});}
  assert.deepEqual(f.calls, ['origins', 'metafield', 'origins', 'metafield']);
  assert.match(attached[0].token, /^[A-Za-z0-9_-]{32,}$/);
  const templateId = await f.remote.store.getSecret('storefront-publish', crypto.createHash('sha256').update(attached[0].token).digest('hex'));
  assert.ok(templateId);
  assert.equal((await f.remote.store.get('customizations', templateId)).kind, 'template');
  await f.restartRemote();
  let listCalls = 0, recoveryCalls = 0, snapshotRecoveryLists = 0;
  const originalList = f.remote.store.list;
  f.remote.store.list = async (...args) => {listCalls++; return originalList(...args);};
  const originalRecoveryQuery = f.remote.store.listSnapshotWriteJournals;
  const expectedScope = `publication-${crypto.createHash('sha256').update(JSON.stringify(['shop1', 'gid://shopify/Product/1'])).digest('hex')}`;
  f.remote.store.listSnapshotWriteJournals = async (...args) => {
    assert.deepEqual(args, [expectedScope], 'recovery queries only the published Shopify binding');
    recoveryCalls++;
    return originalRecoveryQuery(...args);
  };
  for (const origin of ['https://shop1.myshopify.com', 'https://shop1.example', 'https://shop2.myshopify.com', 'https://shop2.example']) {
    const preflight = await fetch(`${f.remoteBase}/api/customize/snapshots`, {method: 'OPTIONS', headers: {origin, 'access-control-request-method': 'POST'}});
    assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    const template = await fetch(`${f.remoteBase}/api/customize/template/${attached[0].token}`, {headers: {origin}});
    assert.equal(template.status, 200); assert.equal(template.headers.get('access-control-allow-origin'), origin);
    assert.equal(listCalls, 0, 'CORS and template receipt lookup do not scan records');
    assert.equal(recoveryCalls, 0, 'CORS and template receipt lookup do not query recovery journals');
    const snapshot = await fetch(`${f.remoteBase}/api/customize/snapshots`, {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify({token: attached[0].token, values: [], variantId: '1'})});
    assert.equal(snapshot.status, 201);
    snapshotRecoveryLists += recoveryCalls;
    recoveryCalls = 0;
    assert.equal(listCalls, 0, 'snapshot recovery never enumerates historical customizations');
  }
  for (const origin of ['https://unknown.example', 'http://shop1.example', 'https://user@shop1.example', 'https://shop1.example/path']) {
    assert.equal((await fetch(`${f.remoteBase}/api/customize/snapshots`, {method: 'OPTIONS', headers: {origin}})).status, 403);
    assert.equal((await fetch(`${f.remoteBase}/api/customize/template/${attached[0].token}`, {headers: {origin}})).status, 403);
  }
  assert.equal(listCalls, 0, 'CORS uses an origin receipt lookup without scanning records');
  assert.equal(snapshotRecoveryLists, 4, 'each snapshot independently checks its owned write journals for recovery');
  const templates = await f.remote.store.list('customizations');
  assert.deepEqual(templates.filter(r => r.kind === 'template').map(r => r.template.storefrontOrigins).sort((a, b) => a[0].localeCompare(b[0])), [['https://shop1.example', 'https://shop1.myshopify.com'], ['https://shop2.example', 'https://shop2.myshopify.com']]);
});

test('older remote without registration proof fails before metafield attachment', async t => {
  const f = await fixture(t); f.setLegacy(true);
  const response = await f.attach(1); assert.equal(response.status, 502);
  assert.match((await response.json()).error, /nâng cấp backend/);
  assert.deepEqual(f.calls, ['origins']);
});

test('unsafe Shopify origins fail before publish; untrusted imports cannot register origins', async t => {
  const f = await fixture(t);
  for (const value of ['http://shop.example', 'https://user@shop.example', 'https://shop.example/path']) {f.setPrimary(value); assert.equal((await f.attach(1)).status, 500);}
  assert.equal((await f.remote.store.list('customizations')).length, 0);
  const body = {product, assets: {}, storefrontOrigins: ['https://injected.example']};
  const options = {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)};
  assert.equal((await fetch(`${f.remoteBase}/api/customize/admin/import-publish`, options)).status, 403);
  for (const value of ['http://shop.example', 'https://user@shop.example', 'https://shop.example/path']) {
    const response = await fetch(`${f.remoteBase}/api/customize/admin/import-publish`, {...options, headers: {...options.headers, authorization: `Bearer ${secret}`}, body: JSON.stringify({...body, storefrontOrigins: [value]})});
    assert.equal(response.status, 400);
  }
  assert.equal((await f.remote.store.list('customizations')).length, 0);
});
