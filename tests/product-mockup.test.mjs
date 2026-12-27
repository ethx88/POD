import assert from 'node:assert/strict';
import test from 'node:test';
import {
  edgeOpacity,
  fitArtworkWindow,
  getSurfaceConfig,
  inverseBilinear,
  inverseSurfaceProjection,
  mapArtworkPoint,
  normalizeView,
  samplePremultipliedBilinear,
} from '../src/lib/product-surfaces.mjs';
import { NEW_PRODUCT_PROFILES, PHOTO_PRODUCT_KINDS, PRODUCT_KINDS } from '../shared/product-kinds.mjs';

const photoKinds = [...PHOTO_PRODUCT_KINDS];
const views = ['front', 'back'];

function expectedMaterial(kind, view) {
  if (view === 'back' && (kind === 'mousepad' || ['doormat', 'pet-food-mat', 'garden-kneeling-pad', 'bath-mat', 'yoga-mat'].includes(kind))) return 'rubber';
  return NEW_PRODUCT_PROFILES[kind]?.profile ?? (kind === 'mug' ? 'ceramic' : 'cloth');
}

test('each photo surface keeps its calibrated print quad inside one square view', () => {
  assert.equal(photoKinds.length, 50);
  assert.deepEqual(photoKinds, PRODUCT_KINDS.filter(kind => kind !== 'poster'));
  assert.equal(new Set(photoKinds).size, photoKinds.length, 'Photo kinds must be unique');
  for (const kind of photoKinds) {
    for (const view of views) {
      const surface = getSurfaceConfig(kind, view);
      assert.equal(surface.kind, kind, `${kind} ${view} must not use the T-shirt fallback`);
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
  for (const kind of photoKinds) {
    const front = getSurfaceConfig(kind, 'front');
    const back = getSurfaceConfig(kind, 'back');
    assert.equal(front.materialLayerUrl, `/mockup-templates/v4/layers/${kind}-optical.png`);
    assert.equal(back.materialLayerUrl, front.materialLayerUrl);
  }
});

test('every product view uses its physical material profile and selected backs preserve source color', () => {
  for (const kind of photoKinds) {
    for (const view of views) {
      const surface = getSurfaceConfig(kind, view);
      assert.equal(surface.material, expectedMaterial(kind, view), `${kind} ${view} material`);
      assert.equal(surface.preserveSourceColor, view === 'back' && ['mousepad', 'doormat', 'canvas', 'bath-mat', 'pet-food-mat', 'garden-kneeling-pad', 'yoga-mat', 'picnic-blanket', 'wall-clock'].includes(kind), `${kind} ${view} preserveSourceColor`);
    }
  }
});


test('mug cylinder bends horizontal rings and compresses the sides without mirroring', () => {
  for (const view of ['front', 'back']) {
    const {cylindricalArc: arc, cylindricalSag: sag} = getSurfaceConfig('mug', view);
    const project = (u, v) => {
      const theta = (u - .5) * arc;
      return {
        u: .5 + Math.sin(theta) / (2 * Math.sin(arc / 2)),
        v: v * (1 - sag) + sag * (Math.cos(theta) - Math.cos(arc / 2)) / (1 - Math.cos(arc / 2)),
      };
    };
    const middle = project(.5, .5);
    assert.ok(middle.v > project(.1, .5).v + .01, 'a horizontal line visibly bows toward the camera');
    assert.ok(project(.2, .5).u - project(.1, .5).u < project(.6, .5).u - project(.5, .5).u, 'equal ink widths compress near the sides');
    let previousX = -1;
    for (const u of [0, .1, .25, .5, .75, .9, 1]) {
      for (const v of [0, .1, .5, .9, 1]) {
        const p = project(u, v);
        const restored = inverseSurfaceProjection(p.u, p.v, arc, sag);
        assert.ok(Math.abs(restored.u - u) < 1e-9 && Math.abs(restored.v - v) < 1e-9);
        assert.ok(p.v >= 0 && p.v <= 1, 'curved print remains inside the calibrated quad');
      }
      const x = project(u, .5).u;
      assert.ok(x > previousX, 'text order remains left to right on both views');
      previousX = x;
    }
  }
});

test('non-cylindrical surfaces retain their original coordinates', () => {
  for (const kind of ['tshirt', 'sweatshirt', 'hoodie', 'tote']) {
    const s = getSurfaceConfig(kind);
    assert.deepEqual(inverseSurfaceProjection(.23, .67, s.cylindricalArc, s.cylindricalSag), {u:.23,v:.67});
  }
});

test('cap uses negative sag and pillow bends artwork across both surface axes', () => {
  const cap = getSurfaceConfig('cap', 'front');
  assert.ok(cap.cylindricalSag < 0, 'cap front keeps its upward crown sag');
  assert.ok(cap.cylindricalArc > 0);
  const capPoint = inverseSurfaceProjection(.72, .58, cap.cylindricalArc, cap.cylindricalSag, cap.verticalArc);
  assert.ok(Number.isFinite(capPoint.u) && Number.isFinite(capPoint.v));
  assert.notEqual(capPoint.v, .58);

  for (const view of views) {
    const pillow = getSurfaceConfig('pillow', view);
    assert.ok(pillow.cylindricalArc > 0 && pillow.verticalArc > 0, `pillow ${view} needs two-axis curvature`);
    const pillowPoint = inverseSurfaceProjection(.72, .68, pillow.cylindricalArc, pillow.cylindricalSag, pillow.verticalArc);
    assert.notEqual(pillowPoint.u, .72);
    assert.notEqual(pillowPoint.v, .68);
  }
});

test('tumbler and water bottle compress side ink and bow horizontal rings', () => {
  for (const kind of ['tumbler', 'water-bottle']) {
    for (const view of views) {
      const surface = getSurfaceConfig(kind, view);
      assert.ok(surface.cylindricalArc > 1, `${kind} ${view} curvature`);
      assert.ok(surface.cylindricalSag > 0, `${kind} ${view} horizontal bow`);
      const projected = inverseSurfaceProjection(.78, .52, surface.cylindricalArc, surface.cylindricalSag, surface.verticalArc);
      assert.ok(projected.u < .78 && projected.u > .5, `${kind} ${view} compresses its side`);
      assert.notEqual(projected.v, .52, `${kind} ${view} bends horizontal rings`);
    }
  }
});
