import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {createCatalogProduct, createProductType, validateCatalogProduct, validateProductType} from '../shared/catalog.mjs';
import {loadStaticArtwork} from '../server/storefront.mjs';
import {createStorage} from '../server/storage.mjs';
import {startServer} from '../server/index.mjs';

function fixture(imageUrl = '/assets/a11') {
  const type = createProductType('tshirt', 'round15-type');
  const product = createCatalogProduct(type, {id: 'round15-design', title: 'Design', imageUrl}, {
    id: 'round15-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id],
  });
  return {type, product};
}
const fields = {
  primary: (product, source) => {product.artworkUrl = source;},
  back: (product, source) => {product.backArtworkUrl = source;},
  layout: (product, source) => {product.catalog.layouts[0].artworkUrl = source;},
  secondary: (product, source) => {product.catalog.layouts[0].secondaryArtworkUrl = source;},
  color: (product, source) => {product.catalog.layouts[0].colorArtworks = {[product.catalog.selectedColorId]: source};},
  layer: (product, source) => {product.catalog.layouts[0].layers = [{id: 'source-layer', type: 'image', name: 'Image', visible: true, locked: false, src: source, x: .2, y: .2, width: .3, height: .3, rotation: 0}];},
};
const invalidSources = ['../samples/design.png', '/samples/../design.png', '/samples/%2e%2e/design.png', '/samples/%252e%252e/design.png', '/samples/%5cdesign.png', '/samples/%00design.png', '/samples/%ZZ.png', ' /samples/design.png', '/samples/design.png ', '\\samples\\design.png', '//external.test/design.png', '/%2fexternal.test/design.png', '/api/private.png', '/assets/invalid/nested.png'];

for (const [field, set] of Object.entries(fields)) {
  test(`persistent ${field} source rejects the backend's unsafe path forms`, () => {
    for (const source of invalidSources) {
      const {product} = fixture();
      set(product, source);
      assert.throws(() => validateCatalogProduct(product), /source|origin|packaged|portable/, `${field}: ${source}`);
    }
  });
}
for (const value of ['transparent', '#abc', '#12345678', 'red', '', null]) {
  test(`type and product backgrounds reject ${JSON.stringify(value)} before persistence`, () => {
    const {type, product} = fixture();
    type.defaultBackground = value;
    assert.throws(() => validateProductType(type), /background/i);
    product.mockupBackgroundColor = value;
    assert.throws(() => validateCatalogProduct(product), /background/i);
  });
}

test('normalized packaged paths match the actual static loader while data sources, assets and legacy empty remain valid', async t => {
  const publicRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-safe-static-'));
  t.after(async () => {await fs.rm(publicRoot, {recursive: true, force: true});});
  await fs.mkdir(path.join(publicRoot, 'samples'));
  const png = await sharp({create: {width: 4, height: 4, channels: 4, background: '#123456'}}).png().toBuffer();
  await fs.writeFile(path.join(publicRoot, 'samples/design.png'), png);
  for (const source of ['/samples/design.png', 'samples/design.png', './samples/design.png', '/samples/%64esign.png', '/samples/design.png?preview=1#image']) {
    assert.deepEqual(await loadStaticArtwork(source, publicRoot), png);
    for (const set of Object.values(fields)) {
      const {product} = fixture(); set(product, source);
      assert.equal(validateCatalogProduct(product), product);
    }
  }
  for (const source of invalidSources) assert.equal(await loadStaticArtwork(source, publicRoot), null, source);
  const jpeg = await sharp(png).jpeg().toBuffer();
  const webp = await sharp(png).webp().toBuffer();
  for (const source of ['', '/assets/a11', '/assets/upload_1.png', `data:image/png;base64,${png.toString('base64')}`, `data:image/jpeg;base64,${jpeg.toString('base64')}`, `data:image/webp;base64,${webp.toString('base64')}`]) {
    for (const set of Object.values(fields)) {
      const {product} = fixture(); set(product, source);
      assert.equal(validateCatalogProduct(product), product);
    }
  }
  for (const value of [undefined, '#123456', '#AbCdEf']) {
    const {type, product} = fixture(); type.defaultBackground = value; product.mockupBackgroundColor = value;
    assert.equal(validateProductType(type), type);
    assert.equal(validateCatalogProduct(product), product);
  }
});

test('disposable API rejects unsafe sources and backgrounds without altering valid saved records or image bytes', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round15-api-'));
  const storage = await createStorage({dataDir});
  const bytes = await sharp({create: {width: 4, height: 4, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await storage.saveAsset({name: 'saved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  await storage.close();
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const url = `http://127.0.0.1:${app.port}`;
  const save = (collection, record) => fetch(`${url}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});
  const {type, product} = fixture(asset.url);
  type.defaultBackground = '#AbCdEf';
  let response = await save('productTypes', type);
  assert.equal(response.status, 200);
  const savedType = await response.json();
  product.catalog.typeSnapshot = savedType;
  product.catalog.typeRevision = savedType.revision;
  product.mockupBackgroundColor = '#123456';
  response = await save('products', product);
  assert.equal(response.status, 200);
  let savedProduct = await response.json();
  const portable = structuredClone(savedProduct);
  fields.layer(portable, `data:image/png;base64,${bytes.toString('base64')}`);
  response = await save('products', portable);
  assert.equal(response.status, 200, 'portable data PNG layer persists through the real API');
  savedProduct = await response.json();
  const legacy = {...savedProduct, id: 'round15-legacy', catalog: undefined, mockupBackgroundColor: '#AbCdEf'};
  response = await save('products', legacy);
  assert.equal(response.status, 200);
  const savedLegacy = await response.json();
  for (const set of Object.values(fields)) {
    const invalid = structuredClone(savedProduct); set(invalid, '../samples/design.png');
    assert.equal((await save('products', invalid)).status, 400);
  }
  for (const value of ['transparent', '#abc', '#12345678', 'red', '', null]) {
    assert.equal((await save('productTypes', {...savedType, defaultBackground: value})).status, 400);
    assert.equal((await save('products', {...savedProduct, mockupBackgroundColor: value})).status, 400);
    assert.equal((await save('products', {...savedLegacy, mockupBackgroundColor: value})).status, 400, 'legacy products enforce the same optional background contract');
  }
  const state = await (await fetch(`${url}/api/state`)).json();
  assert.deepEqual(state.productTypes.find(record => record.id === savedType.id), savedType);
  assert.deepEqual(state.products.find(record => record.id === savedProduct.id), savedProduct);
  assert.deepEqual(state.products.find(record => record.id === savedLegacy.id), savedLegacy);
  assert.deepEqual(await fs.readFile(asset.path), bytes);
});
