import assert from 'node:assert/strict';
import test from 'node:test';
import {createCatalogProduct, createSeedProductTypes, validateCatalogProduct} from '../shared/catalog.mjs';
import {getSurfaceConfig} from '../src/lib/product-surfaces.mjs';

test('yoga mat keeps portrait artwork at physical scale and a fixed rubber reverse', () => {
  const type = createSeedProductTypes().find(item => item.id === 'generic-yoga-mat');
  const product = createCatalogProduct(type, {
    id: 'mat-art', title: 'Breathe', imageUrl: '/samples/sunrise.png',
  }, {id: 'mat'});
  const saved = JSON.parse(JSON.stringify(product));
  validateCatalogProduct(saved);
  const {variants, layouts, typeSnapshot} = saved.catalog;
  assert.deepEqual(variants.map(v => v.colorId), ['white', 'black', 'navy']);
  assert.equal(new Set(variants.map(v => v.sku)).size, 3);
  assert.ok(variants.every(v => v.enabled && v.sizeName === '61 × 183 cm'));
  assert.deepEqual(layouts.map(layout => layout.surfaceId), ['front']);
  const [{widthMm, heightMm, dpi}] = typeSnapshot.surfaces;
  assert.deepEqual([widthMm, heightMm, dpi], [560, 1680, 150]);
  const [tl, tr, br] = getSurfaceConfig(saved.kind, 'front').quad;
  assert.equal((tr.x - tl.x) / (br.y - tr.y), widthMm / heightMm);
  const back = getSurfaceConfig(saved.kind, 'back');
  assert.equal(back.material, 'rubber');
  assert.equal(back.preserveSourceColor, true);
});
