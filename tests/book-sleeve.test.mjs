import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createSeedProductTypes, createCatalogProduct, validateCatalogProduct} from '../shared/catalog.mjs';
import {getSurfaceConfig} from '../src/lib/product-surfaces.mjs';

test('padded book sleeve has independent flat layouts calibrated to both native views', async () => {
  const spec = JSON.parse(await readFile(new URL('../scripts/product-templates/specs/book-sleeve.json', import.meta.url)));
  const type = createSeedProductTypes().find(t => t.id === 'generic-book-sleeve');
  assert.equal(type.templateKind, spec.kind);
  const product = createCatalogProduct(type, {id:'night-reader', title:'Night Reader', imageUrl:'/assets/art'}, {id:'sleeve'});
  assert.deepEqual(product.catalog.layouts.map(l => l.surfaceId), ['front', 'back']);
  assert.equal(product.catalog.layouts[1].artworkUrl, '');
  for (const variant of product.catalog.variants) {
    product.catalog.selectedColorId = variant.colorId;
    assert.equal(validateCatalogProduct(product), product);
  }
  for (const surface of type.surfaces) {
    assert.deepEqual([surface.kind, surface.widthMm, surface.heightMm, surface.dpi], ['flat', 152, 190, 300]);
    const view = surface.views[0];
    const {left, top, right, bottom} = spec.views[view].printQuad;
    assert.ok(Math.abs((right-left)/(bottom-top) - surface.widthMm/surface.heightMm) < 1e-6);
    assert.deepEqual(getSurfaceConfig(spec.kind, view).quad, [
      {x:left,y:top}, {x:right,y:top}, {x:right,y:bottom}, {x:left,y:bottom},
    ]);
  }
});
