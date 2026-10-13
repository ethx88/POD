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

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'round54-local-content-'));
  let store = await createStorage({dataDir: root, encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()});
  let handler = createStorefrontHandler({store, adminToken: 'round54-disposable-admin-token-32chars'});
  const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await store.close(); await fs.rm(root, {recursive: true, force: true});});
  const origin = `http://127.0.0.1:${server.address().port}`;
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ee4477'}}).png().toBuffer();
  const asset = await store.saveAsset({name: 'original.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
  const product = createCatalogProduct(createProductType('tshirt', 'round54-type'), {id: 'design', title: 'Base title', imageUrl: asset.url}, {id: 'product'});
  Object.assign(product, {description: 'Base plain', descriptionHtml: '<p>Base HTML</p>', exportWidth: 320, exportHeight: 320,
    slots: [{id: 'name', type: 'text', label: 'Name', required: false, x: .2, y: .2, width: .3, height: .1, fontSize: 24, maxLength: 100}]});
  await store.upsert('remoteMaps', {id: 'shop:' + product.id, remoteId: 'gid://shopify/Product/1', catalogVariantIds: {[product.catalog.variants[0].id]: 'gid://shopify/ProductVariant/1'}});
  return {get store(){return store;}, origin, product, asset, bytes,
    async restart(){await store.close(); store = await createStorage({dataDir: root, encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()}); handler = createStorefrontHandler({store, adminToken: 'round54-disposable-admin-token-32chars'});}, post: (pathname, body) => fetch(origin + pathname, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})};
}

for (const mode of ['plain', 'clear-plain', 'html', 'clear-html', 'inherit', 'null-inherit', 'unbound']) {
  test(`local SQLite publication uses selected store ${mode} content and keeps snapshot/history bytes immutable`, async t => {
    const f = await fixture(t);
    const override = {currency: 'USD', prices: {}, ...(mode.includes('inherit') ? {} : {title: 'Shop title'}),
      ...(mode === 'plain' ? {description: 'Shop plain'} : mode === 'clear-plain' ? {description: ''} :
        mode === 'html' ? {descriptionHtml: '<p>Shop HTML</p>'} : mode === 'clear-html' ? {descriptionHtml: ''} :
          mode === 'null-inherit' ? {title: null, description: null, descriptionHtml: null} : {})};
    f.product.storeOverrides = {shop: override, foreign: {title: 'Foreign title', description: 'Foreign plain', descriptionHtml: '<p>Foreign HTML</p>', currency: 'USD', prices: {}}};
    await f.store.upsert('products', f.product);
    const before = structuredClone(f.product), bound = mode !== 'unbound';
    const response = await f.post('/api/customize/publish', {productId: f.product.id, ...(bound ? {storeId: 'shop'} : {})});
    assert.equal(response.status, 201, await response.clone().text());
    const receipt = await response.json(); assert.equal(receipt.mode, 'local-preview');
    const templateId = await f.store.getSecret('storefront-publish', createHash('sha256').update(receipt.token).digest('hex'));
    const publication = await f.store.get('customizations', templateId);
    const title = mode.includes('inherit') || !bound ? before.title : 'Shop title';
    assert.equal(publication.template.product.title, title);
    const source = ['plain', 'clear-plain', 'html', 'clear-html'].includes(mode) ? override : before;
    for (const field of ['description', 'descriptionHtml']) assert.equal(publication.template.product[field], source[field]);
    const customer = await fetch(f.origin + '/api/customize/template/' + receipt.token).then(result => result.json());
    assert.equal(customer.title, title); assert.equal(customer.product.title, title);
    assert.equal(Object.hasOwn(customer.product, 'descriptionHtml'), false, 'public template does not render private HTML content');
    if (bound) assert.equal((await f.post('/api/customize/admin/activate-publication', {token: receipt.token, shopifyBinding: receipt.shopifyBinding})).status, 200);
    const saved = await f.post('/api/customize/snapshots', {token: receipt.token, values: [], ...(bound ? {variantId: '1'} : {})});
    assert.equal(saved.status, 201, await saved.clone().text()); const result = await saved.json();
    const id = await f.store.getSecret('storefront-snapshot', createHash('sha256').update(result.customizationToken).digest('hex'));
    const history = await f.store.get('customizations', id), preview = await f.store.assetById(history.previewAssetId), png = await fs.readFile(preview.path);
    assert.equal(history.template.product.title, title);
    for (const field of ['description', 'descriptionHtml']) assert.equal(history.template.product[field], source[field]);
    assert.deepEqual(await f.store.get('products', before.id), before);
    f.product.title = 'Changed base'; f.product.storeOverrides.shop = {title: 'Changed shop', description: 'Changed content', currency: 'USD', prices: {}};
    await f.store.upsert('products', f.product);
    assert.deepEqual(await f.store.get('customizations', id), history);
    assert.deepEqual(await fs.readFile(preview.path), png);
    assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
    assert.equal((await fetch(f.origin + '/api/customize/template/' + receipt.token).then(result => result.json())).title, title);
  });
}

test('local content bounds reject malformed descriptions before publication while raw historical product and original PNG remain unchanged', async t => {
  const f = await fixture(t);
  for (const field of ['description', 'descriptionHtml']) for (const value of [{bad: true}, 'x'.repeat(50001)]) {
    const product = {...f.product, [field]: value};
    await f.store.upsert('products', product);
    const response = await f.post('/api/customize/publish', {productId: product.id});
    assert.equal(response.status, 400);
    assert.deepEqual(await f.store.get('products', product.id), product);
    assert.deepEqual(await f.store.list('customizations'), []);
    assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
  }
  const product = {...f.product, description: 'x'.repeat(50000), descriptionHtml: ''};
  await f.store.upsert('products', product);
  const accepted = await f.post('/api/customize/publish', {productId: product.id});
  assert.equal(accepted.status, 201);
  const receipt = await accepted.json(), id = await f.store.getSecret('storefront-publish', createHash('sha256').update(receipt.token).digest('hex'));
  assert.equal((await f.store.get('customizations', id)).template.product.description.length, 50000);
  assert.equal((await f.store.get('customizations', id)).template.product.descriptionHtml, '');
  const before = await f.store.list('customizations');
  assert.equal((await f.post('/api/customize/publish', {productId: product.id, storeId: 'missing-store'})).status, 409);
  assert.deepEqual(await f.store.list('customizations'), before);
});


test('historical local bound preview reopens without the new standalone marker and keeps original bytes', async t => {
  const f = await fixture(t);
  await f.store.upsert('products', f.product);
  const receipt = await (await f.post('/api/customize/publish', {productId: f.product.id, storeId: 'shop'})).json();
  const id = await f.store.getSecret('storefront-publish', createHash('sha256').update(receipt.token).digest('hex'));
  const historical = await f.store.get('customizations', id);
  assert.equal(Object.hasOwn(historical, 'importOwnership'), false);
  delete historical.publication.standalonePreview;
  await f.store.upsert('customizations', historical);
  await f.restart();
  for (const route of ['/api/customize/template/', '/customize/']) assert.equal((await fetch(f.origin + route + receipt.token)).status, 200);
  assert.equal((await f.post('/api/customize/snapshots', {token: receipt.token, values: [], variantId: '1'})).status, 201);
  assert.deepEqual(await f.store.get('customizations', id), historical);
  assert.deepEqual(await f.store.get('products', f.product.id), f.product);
  assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});
