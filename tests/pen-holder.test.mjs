import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { createSeedProductTypes } from '../shared/catalog.mjs';
import { getSurfaceConfig } from '../src/lib/product-surfaces.mjs';

test('pen holder has two independent print faces and opaque wells across the divider', async () => {
  const type = createSeedProductTypes().find(item => item.id === 'generic-pen-holder');
  assert.deepEqual(type.surfaces.map(s => [s.kind, s.views, s.widthMm, s.heightMm]), [
    ['flat', ['front'], 60, 70], ['flat', ['back'], 60, 70],
  ]);
  for (const [index, view] of ['front', 'back'].entries()) {
    const surface = getSurfaceConfig(type.templateKind, view);
    const alpha = await sharp('public' + surface.coverageLayerUrl)
      .extract({left: index * 1024 + 220, top: 135, width: 584, height: 90})
      .extractChannel(3).raw().toBuffer();
    assert.ok(alpha.every(value => value === 255), view + ' leaks background inside a well');
    assert.ok(surface.quad.every(point => point.y > .25 && point.y < .85));
  }
});
