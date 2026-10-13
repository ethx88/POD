import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import {startServer, catalogSyncFingerprint} from '../server/index.mjs';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';

function callback(name, bindings) {
  const source = ts.createSourceFile('Mockups.tsx', readFileSync(new URL('../src/pages/Mockups.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {if (ts.isFunctionDeclaration(node) && node.name?.text === name) expression = node.getText(source); ts.forEachChild(node, visit);}
  visit(source);
  assert.ok(expression);
  const code = ts.transpileModule(`const result = ${expression};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round19-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const base = `http://127.0.0.1:${app.port}`;
  const request = async (route, body) => {
    const response = await fetch(base + route, {method: body === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    return {status: response.status, value: await response.json()};
  };
  const api = async (route, body) => {const result = await request(route, body); assert.ok(result.status >= 200 && result.status < 300, JSON.stringify(result.value)); return result.value;};
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#194cee'}}).png().toBuffer();
  const asset = await api('/api/assets', {name: 'ink.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  return {app, request, api, product, asset, bytes};
}
for (const location of ['primary', 'back', 'layout', 'secondary', 'color', 'layer']) {
  test(`product API rejects backend-unsupported static SVG at ${location} without changing saved revision`, async t => {
    const {app, request, api, product} = await fixture(t);
    const saved = await api('/api/records/products', product);
    const candidate = structuredClone(saved);
    const layout = candidate.catalog.layouts[0];
    if (location === 'primary') candidate.artworkUrl = '/samples/bloom.svg';
    if (location === 'back') candidate.backArtworkUrl = '/samples/bloom.svg';
    if (location === 'layout') layout.artworkUrl = '/samples/bloom.svg';
    if (location === 'secondary') layout.secondaryArtworkUrl = '/samples/bloom.svg';
    if (location === 'color') layout.colorArtworks = {[candidate.catalog.selectedColorId]: '/samples/bloom.svg'};
    if (location === 'layer') layout.layers = [{id: 'art', type: 'image', name: 'Art', src: '/samples/bloom.svg', visible: true, locked: false, x: .2, y: .2, width: .2, height: .2, rotation: 0}];
    const result = await request('/api/records/products', candidate);
    assert.equal(result.status, 400, JSON.stringify(result.value));
    assert.deepEqual(await app.store.get('products', saved.id), saved);
  });
}
test('raster static draft paths remain accepted without claiming their files exist; layer data and asset sources remain valid', async t => {
  const {api, product, asset, bytes} = await fixture(t);
  product.artworkUrl = '/samples/not-installed.PNG';
  product.catalog.layouts[0].artworkUrl = '/samples/not-installed.PNG';
  product.catalog.layouts[0].layers = [{id: 'art', type: 'image', name: 'Art', src: 'data:image/png;base64,' + bytes.toString('base64'), visible: true, locked: false, x: .2, y: .2, width: .2, height: .2, rotation: 0}];
  const saved = await api('/api/records/products', product);
  assert.equal(saved.artworkUrl, product.artworkUrl);
  saved.catalog.layouts[0].layers[0].src = asset.url;
  assert.equal((await api('/api/records/products', saved)).catalog.layouts[0].layers[0].src, asset.url);
});
function proof(product, asset, id) {
  return {id, title: id, productId: product.id, imageUrl: asset.url, status: 'approved', createdAt: '2026-01-01T00:00:00Z', source: 'product-template', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}};
}
for (const status of ['ready', 'synced']) {
  for (const remaining of [false, true]) {
    test(`actual approval callback ${status}: ${remaining ? 'preserves another genuine proof' : 'demotes after last proof'} and preserves recipe/bytes`, async t => {
      const {app, api, product, asset, bytes} = await fixture(t);
      const first = proof(product, asset, 'first');
      const secondProduct = structuredClone(product);
      secondProduct.catalog.selectedSizeId = secondProduct.catalog.variants.at(-1).sizeId;
      const second = proof(secondProduct, asset, 'second');
      product.mockupIds = remaining ? ['first', 'second'] : ['first'];
      product.status = status;
      await app.store.upsert('products', product);
      await app.store.upsert('mockups', first);
      if (remaining) await app.store.upsert('mockups', second);
      const state = await api('/api/state');
      const notices = [];
      const env = {state, products: state.products, countCurrentApprovedMockups, isApproved: mockup => ['ready', 'approved'].includes(mockup.status), setBusy() {}, saveRecord: (collection, record) => api('/api/records/' + collection, record), studio: {refresh: async () => {}, notify: (message, options) => notices.push({message, options})}};
      await callback('toggleApproval', env)(state.mockups.find(item => item.id === first.id));
      assert.equal(notices.some(item => item.options?.error), false, JSON.stringify(notices));
      const updated = await app.store.get('products', product.id);
      assert.equal(updated.status, remaining ? status : 'draft');
      const historical = await app.store.get('mockups', first.id);
      assert.deepEqual(historical.templateRecipe, first.templateRecipe);
      assert.equal(historical.status, 'draft');
      assert.deepEqual(Buffer.from(await (await fetch(`http://127.0.0.1:${app.port}` + asset.url)).arrayBuffer()), bytes);
      if (remaining) assert.deepEqual(await app.store.get('mockups', second.id), second);
    });
  }
}
test('customizer attach rechecks genuine current approvals even when synced status and listing fingerprint survive direct revocation', async t => {
  const {app, request, product, asset} = await fixture(t);
  product.status = 'synced'; product.mockupIds = ['first'];
  await app.store.upsert('products', product);
  const mockup = proof(product, asset, 'first');
  await app.store.upsert('mockups', {...mockup, status: 'draft'});
  await app.store.upsert('stores', {id: 'store', name: 'Store', domain: 'fixture.myshopify.com'});
  await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://customizer.invalid', secret: 'disposable-secret-for-local-tests-only'}));
  await app.store.upsert('remoteMaps', {id: 'store:product', remoteId: 'gid://shopify/Product/123', localProductFingerprint: catalogSyncFingerprint(product)});
  const result = await request('/api/stores/store/customize', {productId: product.id});
  assert.equal(result.status, 409, JSON.stringify(result.value));
  assert.match(result.value.error, /mockup/i);
  assert.equal((await app.store.list('customizations')).length, 0);
});
