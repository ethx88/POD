import test from 'node:test';
import assert from 'node:assert/strict';
import {createProductType, createCatalogProduct, validateProductType, validateCatalogProduct} from '../shared/catalog.mjs';

test('poster validation rejects a second same-view panel before artwork can be omitted', () => {
  const type = createProductType('poster');
  assert.doesNotThrow(() => validateProductType(type));
  const front = type.surfaces.find(surface => surface.views.includes('front'));
  type.surfaces.push({...structuredClone(front), id: 'second-poster-front'});
  assert.throws(() => validateProductType(type), /Poster views must belong to one print surface/);
  assert.throws(() => createCatalogProduct(type, {id: 'design', title: 'Poster', imageUrl: '/samples/bloom.svg'}, {id: 'product'}), /Poster views/);
});

test('photo products retain multiple same-view panels and calendars retain their pages', () => {
  for (const kind of ['backpack', 'calendar']) {
    const type = createProductType(kind);
    assert.doesNotThrow(() => validateProductType(type));
    const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: '/samples/bloom.svg'}, {id: 'product'});
    assert.doesNotThrow(() => validateCatalogProduct(product));
  }
});
