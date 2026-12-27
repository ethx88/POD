import assert from 'node:assert/strict';
import test from 'node:test';
import {createCatalogProduct, createSeedProductTypes, validateCatalogProduct, validateProductType} from '../shared/catalog.mjs';
import {getSurfaceConfig} from '../src/lib/product-surfaces.mjs';

test('pet food mat keeps the name panel clear of the binding and the rubber back unprinted', () => {
  const type = createSeedProductTypes().find(item => item.id === 'generic-pet-food-mat');
  assert.equal(type.kind, 'pet-food-mat');
  assert.equal(type.surfaces.length, 1);
  const [panel] = type.surfaces;
  assert.deepEqual(panel.views, ['front']);
  assert.deepEqual([panel.widthMm, panel.heightMm, panel.safeInsetMm, panel.dpi], [420, 150, 5, 300]);
  const {quad} = getSurfaceConfig(type.kind, 'front');
  assert.deepEqual(quad, [{x:.164,y:.38},{x:.836,y:.38},{x:.836,y:.62},{x:.164,y:.62}]);
  const mat = createCatalogProduct(type, {id:'name', title:'Milo', imageUrl:''}, {id:'food-mat'});
  assert.equal(mat.catalog.variants.length, 3);
  mat.catalog.layouts[0].layers = [{
    id:'pet', name:'Pet name', visible:true, locked:false, type:'text', text:'MILO',
    x:.12, y:.2, width:.76, height:.6, rotation:0, font:'Montserrat', weight:700,
    sizePt:165, color:'#223456', align:'center', tracking:2,
  }];
  const restored = JSON.parse(JSON.stringify(mat));
  validateCatalogProduct(restored);
  assert.equal(restored.catalog.layouts[0].layers[0].text, 'MILO');
  panel.views = ['back'];
  assert.throws(() => validateProductType(type), /Back print surfaces are unsupported/);
});
