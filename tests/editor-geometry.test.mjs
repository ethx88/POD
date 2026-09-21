import assert from 'node:assert/strict';
import test from 'node:test';
import {
  constrainPlacement,
  drawFlatArtwork,
  fitArtworkPlacement,
  fitPrintCanvasToZone,
  getExportPlan,
  isPlacementContained,
  mapPlacementToPrintZone,
  placementCorners,
  rotatedExtents,
  textLineOffset,
} from '../src/editor/geometry.mjs';

test('rotated placement remains wholly inside the print area', () => {
  assert.equal(isPlacementContained({ x: 0.82, y: -0.2, width: 0.55, height: 0.7, rotation: 47 }), false);
  const placement = constrainPlacement({ x: 0.82, y: -0.2, width: 0.55, height: 0.7, rotation: 47 });
  assert.equal(isPlacementContained(placement), true);
  for (const corner of placementCorners(placement)) {
    assert.ok(corner.x >= -1e-6 && corner.x <= 1 + 1e-6);
    assert.ok(corner.y >= -1e-6 && corner.y <= 1 + 1e-6);
  }
});

test('aspect-aware constraint keeps rotated corners inside the real output canvas', () => {
  const outputAspect = 1800 / 2400;
  const placement = constrainPlacement({ x: -1, y: 0.3, width: 0.8, height: 0.2, rotation: 45 }, outputAspect);
  const corners = placementCorners(placement, outputAspect);
  const pixelCorners = corners.map(({ x, y }) => ({ x: x * 1800, y: y * 2400 }));
  assert.ok(Math.min(...pixelCorners.map(({ x }) => x)) >= -1e-6);
  assert.ok(Math.max(...pixelCorners.map(({ x }) => x)) <= 1800 + 1e-6);
  assert.ok(Math.min(...pixelCorners.map(({ y }) => y)) >= -1e-6);
  assert.ok(Math.max(...pixelCorners.map(({ y }) => y)) <= 2400 + 1e-6);
});

test('auto-fit preserves source ratio and containment across portrait and landscape output rotations', () => {
  for (const [outputWidth, outputHeight] of [[1800, 2400], [2400, 1800]]) {
    const outputAspect = outputWidth / outputHeight;
    for (const rotation of [45, 90]) {
      const placement = fitArtworkPlacement(1600, 900, outputWidth, outputHeight, rotation);
      const renderedAspect = (placement.width * outputWidth) / (placement.height * outputHeight);
      assert.ok(Math.abs(renderedAspect - (1600 / 900)) < 1e-5);
      assert.equal(isPlacementContained(placement, outputAspect), true);
    }
  }
});

test('print canvas zone preserves export aspect in each calibrated physical surface', () => {
  const dimensions = {
    tshirt: [2.48, 3.64],
    sweatshirt: [2.95, 3.05],
    hoodie: [2.95, 3.05],
    tote: [2.56, 2.85],
    mug: [Math.PI * 1.35, 2.91],
  };
  for (const [kind, [surfaceWidth, surfaceHeight]] of Object.entries(dimensions)) {
    for (const outputAspect of [3 / 4, 4 / 3]) {
      const zone = fitPrintCanvasToZone(kind, 'front', outputAspect);
      const physicalAspect = (zone.width * surfaceWidth) / (zone.height * surfaceHeight);
      assert.ok(Math.abs(physicalAspect - outputAspect) < 1e-5, `${kind} preserves ${outputAspect}`);
    }
  }
});

test('flat export draws only the transformed source image on a transparent canvas', () => {
  const calls = [];
  const context = {
    save: () => calls.push(['save']),
    translate: (...args) => calls.push(['translate', ...args]),
    rotate: (...args) => calls.push(['rotate', ...args]),
    drawImage: (...args) => calls.push(['drawImage', ...args]),
    restore: () => calls.push(['restore']),
  };
  const image = { source: 'artwork' };
  drawFlatArtwork(context, image, { x: 0.2, y: 0.25, width: 0.4, height: 0.3, rotation: -15 }, 1000, 2000);
  assert.deepEqual(calls.map(([name]) => name), ['save', 'translate', 'rotate', 'drawImage', 'restore']);
  assert.deepEqual(calls[3], ['drawImage', image, -200, -300, 400, 600]);
  assert.equal('fill' in context || 'fillRect' in context, false);
});

test('oversized rotated artwork scales proportionally instead of clipping', () => {
  const placement = constrainPlacement({ x: 0, y: 0, width: 1, height: 0.8, rotation: 45 });
  const ratio = placement.width / placement.height;
  assert.ok(Math.abs(ratio - 1.25) < 1e-5);
  assert.equal(isPlacementContained(placement), true);
  const extent = rotatedExtents(placement.width, placement.height, placement.rotation);
  assert.ok(extent.x <= 0.5 + 1e-6 && extent.y <= 0.5 + 1e-6);
});

test('auto-fit preserves source aspect in output pixel coordinates', () => {
  const placement = fitArtworkPlacement(1200, 600, 1800, 2400);
  const renderedAspect = (placement.width * 1800) / (placement.height * 2400);
  assert.ok(Math.abs(renderedAspect - 2) < 1e-5);
  assert.equal(isPlacementContained(placement), true);
});

test('product print zones keep constrained artwork away from garment exclusions', () => {
  const fullArea = { x: 0, y: 0, width: 1, height: 1, rotation: 0 };
  const hoodieFront = mapPlacementToPrintZone('hoodie', 'front', fullArea);
  assert.deepEqual(hoodieFront, { x: 0.22, y: 0.2, width: 0.56, height: 0.42, rotation: 0 });
  assert.ok(hoodieFront.y > 0.15, 'print starts below the neckline');
  assert.ok(hoodieFront.y + hoodieFront.height < 0.65, 'print ends above the kangaroo pocket');
  const tote = mapPlacementToPrintZone('tote', 'front', fullArea);
  assert.ok(tote.x > 0.1 && tote.x + tote.width < 0.9, 'print stays inside tote seams');
  const poster = mapPlacementToPrintZone('poster', 'front', fullArea);
  assert.deepEqual(poster, fullArea);
});

test('export plan preserves exact output pixels and normalized placement', () => {
  const plan = getExportPlan({ x: 0.25, y: 0.1, width: 0.5, height: 0.4, rotation: 30 }, 3600, 4200);
  assert.equal(plan.outputWidth, 3600);
  assert.equal(plan.outputHeight, 4200);
  assert.equal(plan.centerX, 1800);
  assert.ok(Math.abs(plan.centerY - 1260) < 1e-9);
  assert.equal(plan.drawWidth, 1800);
  assert.equal(plan.drawHeight, 1680);
  assert.ok(Math.abs(plan.rotationRadians - Math.PI / 6) < 1e-9);
});

test('a line of text is aligned inside the block of lines, and the block is centered in its box', () => {
  const block = 80;
  // The editor stage is a flex box that centers the text item, so one line lands in the middle of the box whatever
  // its alignment and the box edge anchors nothing.
  for (const align of ['left', 'center', 'right']) {
    assert.equal(textLineOffset(block, block, align), -block / 2, `a single line stays centered when aligned ${align}`);
  }
  // A shorter line moves inside the block: to its left edge, to its middle, to its right edge.
  assert.equal(textLineOffset(30, block, 'left'), -40);
  assert.equal(textLineOffset(30, block, 'center'), -15);
  assert.equal(textLineOffset(30, block, 'right'), 10);
  // An unknown alignment reads as the left of the block, the way the stage falls back to the start of the text.
  assert.equal(textLineOffset(30, block, undefined), -40);
});
