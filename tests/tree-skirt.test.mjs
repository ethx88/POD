import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {createCatalogProduct, createSeedProductTypes, validateCatalogProduct} from '../shared/catalog.mjs';
import {getSurfaceConfig} from '../src/lib/product-surfaces.mjs';
import {validateShopifyProductCatalog} from '../server/shopify.mjs';
import {createStorage} from '../server/storage.mjs';

test('reversible tree skirt keeps the trunk opening and slit clear on both faces', async () => {
  const alpha = await sharp('public/mockup-templates/v4/layers/tree-skirt-source.png').extractChannel('alpha').raw().toBuffer();
  for (const view of ['front', 'back']) {
    const offset = view === 'front' ? 0 : 1024;
    const coverage = (x, y) => alpha[y * 2048 + offset + x];
    for (let y = 0; y <= 540; y++) assert.ok(coverage(512, y) < 8, view);
    for (const x of [475, 548]) assert.ok(coverage(x, 510) < 8, view);
    const {quad} = getSurfaceConfig('tree-skirt', view);
    for (let y = Math.floor(quad[0].y * 1024); y <= quad[2].y * 1024; y++) {
      for (let x = Math.floor(quad[0].x * 1024); x <= quad[2].x * 1024; x++) {
        assert.ok(coverage(x, y) >= 245, view);
      }
    }
  }
});

test('tree skirt selection retains both flat panels and variants on reopen', async t => {
  const type = createSeedProductTypes().find(item => item.id === 'generic-tree-skirt');
  assert.deepEqual(type.surfaces.map(s => [s.kind, s.views, s.widthMm, s.heightMm, s.dpi]),
    ['front', 'back'].map(view => ['flat', [view], 500, 250, 150]));
  const product = createCatalogProduct(type, {id:'holiday', title:'Holiday', imageUrl:'/samples/sunrise.png'}, {id:'skirt'});
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'tree-skirt-'));
  let store = await createStorage({dataDir});
  t.after(async () => {await store.close(); await rm(dataDir, {recursive:true, force:true});});
  await store.upsert('products', product);
  await store.close();
  store = await createStorage({dataDir});
  const saved = await store.get('products', product.id);
  validateCatalogProduct(saved);
  validateShopifyProductCatalog(saved);
  assert.equal(saved.kind, 'tree-skirt');
  assert.deepEqual(saved.catalog.variants, product.catalog.variants);
  assert.deepEqual(saved.catalog.layouts, product.catalog.layouts);
});
