import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {createStorefrontHandler} from '../server/storefront.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';

const adminToken = 'round60-disposable-admin-token-32chars';
const tokenKey = token => createHash('sha256').update(token).digest('hex');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'round60-preview-'));
  const options = {dataDir: root, encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()};
  let store = await createStorage(options), handler = createStorefrontHandler({store, adminToken});
  const server = http.createServer(async (req, res) => {
    if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await store.close(); await fs.rm(root, {recursive: true, force: true});});
  const origin = `http://127.0.0.1:${server.address().port}`;
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ee4477'}}).png().toBuffer();
  const dataUrl = 'data:image/png;base64,' + bytes.toString('base64');
  const asset = await store.saveAsset({name: 'original.png', dataUrl});
  const product = createCatalogProduct(createProductType('tshirt', 'round60-type'), {id: 'design', title: 'Original product', imageUrl: asset.url}, {id: 'product'});
  Object.assign(product, {exportWidth: 320, exportHeight: 320, slots: [{id: 'name', type: 'text', label: 'Name', required: false, x: .2, y: .2, width: .3, height: .1, fontSize: 24, maxLength: 100}]});
  const binding = {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'};
  const mapping = {id: 'shop:product', remoteId: binding.remoteProductId, catalogVariantIds: {[product.catalog.variants[0].id]: 'gid://shopify/ProductVariant/1'}};
  const history = {id: 'original-history', productId: product.id, note: 'Historical record'};
  await store.upsert('products', product); await store.upsert('remoteMaps', mapping); await store.upsert('catalogBackups', history);
  const post = (pathname, body) => fetch(origin + pathname, {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${adminToken}`}, body: JSON.stringify(body)});
  return {get store(){return store;}, product, binding, post,
    async publish(imported) {
      const bridged = structuredClone(product);
      bridged.artworkUrl = '/assets/catalog-0';
      for (const layout of bridged.catalog.layouts) if (layout.artworkUrl) layout.artworkUrl = '/assets/catalog-0';
      const response = await post(imported ? '/api/customize/admin/import-publish' : '/api/customize/publish', imported ?
        {product: bridged, assets: {'catalog-0': {name: 'imported.png', dataUrl}}, shopifyVariants: {'1': product.catalog.variants[0].id}, shopifyBinding: binding} :
        {productId: product.id, storeId: 'shop'});
      assert.equal(response.status, 201, await response.clone().text());
      const receipt = await response.json(), id = await store.getSecret('storefront-publish', tokenKey(receipt.token));
      const record = await store.get('customizations', id);
      // Reproduce the persisted shape before the standalone and ownership markers existed.
      delete record.publication.standalonePreview; delete record.importOwnership;
      await store.upsert('customizations', record);
      const assetIds = new Set([record.template.product.artworkUrl, ...record.template.product.catalog.layouts.map(layout => layout.artworkUrl)].filter(Boolean).map(url => url.slice('/assets/'.length)));
      const originals = await Promise.all([...assetIds].map(async assetId => {const item = await store.assetById(assetId); return {path: item.path, bytes: await fs.readFile(item.path)};}));
      return {receipt, record, originals};
    },
    async restart(){await store.close(); store = await createStorage(options); handler = createStorefrontHandler({store, adminToken});},
    async publicStatus(receipt, status) {
      const before = status === 409 ? await store.list('customizations') : null;
      for (const route of ['/api/customize/template/', '/customize/']) assert.equal((await fetch(origin + route + receipt.token)).status, status, route);
      const response = await post('/api/customize/snapshots', {token: receipt.token, values: [], variantId: '1'});
      assert.equal(response.status, status === 200 ? 201 : status, await response.clone().text());
      if (before) assert.deepEqual(await store.list('customizations'), before, 'denied snapshots do not create persisted records');
    },
    async preserved(published) {
      assert.deepEqual(await store.get('products', product.id), product);
      assert.deepEqual(await store.get('remoteMaps', mapping.id), mapping);
      assert.deepEqual(await store.get('catalogBackups', history.id), history);
      assert.deepEqual(await store.get('customizations', published.record.id), published.record);
      assert.equal(await store.getSecret('storefront-publish', tokenKey(published.receipt.token)), published.record.id);
      assert.deepEqual(await fs.readFile(asset.path), bytes);
      for (const original of published.originals) assert.deepEqual(await fs.readFile(original.path), original.bytes);
    },
  };
}

test('historical local preview has positive local product provenance across SQLite restart', async t => {
  const f = await fixture(t), published = await f.publish(false);
  assert.equal(published.record.template.product.designId, 'design');
  await f.publicStatus(published.receipt, 200); await f.preserved(published);
  await f.restart(); await f.publicStatus(published.receipt, 200); await f.preserved(published);
});

test('historical staged import stays private even with colliding local product and mapping', async t => {
  const f = await fixture(t), published = await f.publish(true);
  assert.equal(Object.hasOwn(published.record.template.product, 'designId'), false, 'the import allowlist strips client-supplied local provenance');
  await f.publicStatus(published.receipt, 409); await f.preserved(published);
  await f.restart(); await f.publicStatus(published.receipt, 409); await f.preserved(published);
  const response = await f.post('/api/customize/admin/activate-publication', {token: published.receipt.token, shopifyBinding: f.binding});
  assert.equal(response.status, 200, await response.clone().text());
  await f.publicStatus(published.receipt, 200); await f.preserved(published);
  await f.restart(); await f.publicStatus(published.receipt, 200); await f.preserved(published);
});

test('ambiguous historical preview requires explicit activation without mutating its record', async t => {
  const f = await fixture(t), published = await f.publish(false);
  delete published.record.template.product.designId;
  await f.store.upsert('customizations', published.record);
  await f.restart(); await f.publicStatus(published.receipt, 409); await f.preserved(published);
  assert.equal((await f.post('/api/customize/admin/activate-publication', {token: published.receipt.token, shopifyBinding: f.binding})).status, 200);
  await f.restart(); await f.publicStatus(published.receipt, 200); await f.preserved(published);
});
