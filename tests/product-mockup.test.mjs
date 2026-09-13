import assert from 'node:assert/strict';
import test from 'node:test';
import {
  edgeOpacity,
  fitArtworkWindow,
  getSurfaceConfig,
  inverseBilinear,
  mapArtworkPoint,
  normalizeView,
  samplePremultipliedBilinear,
} from '../src/lib/product-surfaces.mjs';

test('each photo surface keeps its calibrated print quad inside one square view', () => {
  for (const kind of ['tshirt', 'sweatshirt', 'hoodie', 'mug', 'tote']) {
    for (const view of ['front', 'back']) {
      const surface = getSurfaceConfig(kind, view);
      assert.equal(surface.templateView.x, view === 'front' ? 0 : 0.5);
      assert.equal(surface.templateView.width, 0.5);
      assert.equal(surface.templateView.height, 1);
      for (const point of surface.quad) {
        assert.ok(point.x >= 0 && point.x <= 1, `${kind} ${view} x is contained`);
        assert.ok(point.y >= 0 && point.y <= 1, `${kind} ${view} y is contained`);
      }
    }
  }
});

test('front and back are explicit views and never alias an invalid side', () => {
  assert.equal(normalizeView('back'), 'back');
  assert.equal(normalizeView('front'), 'front');
  assert.equal(normalizeView('profile'), 'front');
  assert.notDeepEqual(getSurfaceConfig('hoodie', 'front').quad, getSurfaceConfig('hoodie', 'back').quad);
});

test('bilinear mapping and its inverse preserve interior artwork coordinates', () => {
  const quad = [
    { x: 0.25, y: 0.2 },
    { x: 0.76, y: 0.24 },
    { x: 0.7, y: 0.84 },
    { x: 0.3, y: 0.8 },
  ];
  const mapped = mapArtworkPoint(quad, 0.23, 0.68);
  const inverse = inverseBilinear(quad, mapped.x, mapped.y);
  assert.ok(inverse);
  assert.ok(Math.abs(inverse.u - 0.23) < 1e-5);
  assert.ok(Math.abs(inverse.v - 0.68) < 1e-5);
  assert.equal(inverseBilinear(quad, 0.02, 0.02), null);
});

test('print boundary clips outside pixels and softly feathers only the inner edge', () => {
  assert.equal(edgeOpacity(-0.01, 0.5), 0);
  assert.equal(edgeOpacity(0.5, 1.01), 0);
  assert.equal(edgeOpacity(0.5, 0.5), 1);
  assert.ok(edgeOpacity(0.005, 0.5) > 0 && edgeOpacity(0.005, 0.5) < 1);
});

test('artwork window preserves portrait and landscape pixel aspect before surface warp', () => {
  const quad = [
    { x: 0.3, y: 0.2 },
    { x: 0.7, y: 0.2 },
    { x: 0.7, y: 0.8 },
    { x: 0.3, y: 0.8 },
  ];
  for (const aspect of [0.5, 2]) {
    const window = fitArtworkWindow(quad, 1000, 1000, aspect);
    const renderedWidth = (window.uMax - window.uMin) * 400;
    const renderedHeight = (window.vMax - window.vMin) * 600;
    assert.ok(Math.abs(renderedWidth / renderedHeight - aspect) < 1e-9);
    assert.ok(Math.abs((window.uMin + window.uMax) / 2 - 0.5) < 1e-9);
    assert.ok(Math.abs((window.vMin + window.vMax) / 2 - 0.5) < 1e-9);
  }
});

test('bilinear sampling keeps opaque red at a transparent black edge without a dark fringe', () => {
  const image = {
    width: 2,
    height: 1,
    data: new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 0, 0, 0,
    ]),
  };
  assert.deepEqual(samplePremultipliedBilinear(image, 0.5, 0.5), { r: 255, g: 0, b: 0, a: 128 });
});

test('cordless hoodie does not erase artwork with obsolete cord occlusions', () => {
  assert.deepEqual(getSurfaceConfig('hoodie', 'front').occlusions, []);
  assert.deepEqual(getSurfaceConfig('hoodie', 'back').occlusions, []);
});

test('every product view uses one fixed material overlay independent of selected color', () => {
  for (const kind of ['tshirt', 'sweatshirt', 'hoodie', 'mug', 'tote']) {
    const front = getSurfaceConfig(kind, 'front');
    const back = getSurfaceConfig(kind, 'back');
    assert.equal(front.materialLayerUrl, `/mockup-templates/v4/layers/${kind}-optical.png`);
    assert.equal(back.materialLayerUrl, front.materialLayerUrl);
  }
});
