import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import {createSeedProductTypes, createCatalogProduct, validateCatalogProduct, validateProductType} from '../shared/catalog.mjs';
import {resolvePrintSurface, resolvePrintSurfaces} from '../shared/print-layout.mjs';
import {validateShopifyProductCatalog} from '../server/shopify.mjs';

test('slide sandals select independent straps, keep the sole blank and preserve EU variants', async () => {
  const type = createSeedProductTypes().find(item => item.id === 'generic-slide-sandals');
  const product = createCatalogProduct(type, {id:'weekend', title:'Weekend', imageUrl:'/samples/weekend.svg'}, {
    id:'slides', colorIds:['navy'], sizeIds:['40-41','42-43'],
  });
  assert.equal(product.catalog.selectedSurfaceId, 'left-strap');
  product.catalog.selectedSurfaceId = 'right-strap';
  const saved = JSON.parse(JSON.stringify(product));
  validateCatalogProduct(saved);
  validateShopifyProductCatalog(saved);
  assert.deepEqual(saved.catalog.variants.map(v => [v.colorId,v.sizeName,v.cost]), [['navy','40–41',null],['navy','42–43',null]]);
  assert.equal(resolvePrintSurface(saved.catalog, 'front', saved.catalog.selectedSurfaceId).id, 'right-strap');
  assert.deepEqual(resolvePrintSurfaces(saved.catalog, 'back'), []);
  const panels = resolvePrintSurfaces(saved.catalog, 'front');
  assert.equal(panels.length, 2);
  assert.ok(panels[0].quad[1].x < panels[1].quad[0].x);
  const alpha = await sharp('public/mockup-templates/v4/layers/slide-sandals-source.png').extractChannel('alpha').raw().toBuffer();
  for (const panel of panels) {
    const [a,,b] = panel.quad;
    for (let y = Math.floor(a.y * 1024); y <= b.y * 1024; y++) {
      for (let x = Math.floor(a.x * 1024); x <= b.x * 1024; x++) assert.ok(alpha[y * 2048 + x] >= 240);
    }
  }
  type.surfaces[1].views = ['back'];
  assert.throws(() => validateProductType(type), /Back print surfaces are unsupported/);
});
