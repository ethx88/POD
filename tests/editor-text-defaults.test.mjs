import assert from 'node:assert/strict';
import test from 'node:test';
import {createProductType} from '../shared/catalog.mjs';
import {drawTextLayer, textPixelSize} from '../src/editor/layer-composite.ts';
import {
  DEFAULT_TEXT_LAYER_HEIGHT,
  DEFAULT_TEXT_VERTICAL_ALLOWANCE,
  defaultTextLayerSizePt,
  textLineHeightMm,
} from '../src/editor/text-layer-defaults.mjs';

function surfaceHeightMm(kind) {
  return createProductType(kind, `type-${kind}`).surfaces[0].heightMm;
}

function assertDefaultTextFits(kind) {
  const zoneHeightMm = surfaceHeightMm(kind);
  const sizePt = defaultTextLayerSizePt(zoneHeightMm);
  const availableHeightMm = zoneHeightMm * DEFAULT_TEXT_LAYER_HEIGHT * DEFAULT_TEXT_VERTICAL_ALLOWANCE;
  assert.ok(
    textLineHeightMm(sizePt) <= availableHeightMm + Number.EPSILON,
    `${kind} default line height must fit inside its text box allowance`,
  );
  return sizePt;
}

function measuredDefaultGlyph(kind) {
  const zoneHeightMm = surfaceHeightMm(kind);
  const zoneHeightPx = 1000;
  const sizePt = defaultTextLayerSizePt(zoneHeightMm);
  const layer = {
    id: 'new-text', type: 'text', name: 'New text', visible: true, locked: false,
    x: .15, y: .38, width: .7, height: DEFAULT_TEXT_LAYER_HEIGHT, rotation: 0,
    text: 'A', font: 'Inter', weight: 700, sizePt, color: '#292d27', align: 'center', tracking: 0,
  };
  const glyphs = [];
  let scale = 1;
  const context = {
    font: '', fillStyle: '', textAlign: '', textBaseline: '', letterSpacing: '0px',
    measureText(text) {
      const sizePx = Number.parseFloat(this.font.match(/(\d+(?:\.\d+)?)px/)[1]);
      return {
        width: [...text].length * sizePx * .55,
        actualBoundingBoxAscent: sizePx * .82,
        actualBoundingBoxDescent: sizePx * .22,
      };
    },
    fillText(text) {
      const metrics = this.measureText(text);
      glyphs.push({height: (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) * scale});
    },
    save() {}, restore() {}, translate() {},
    scale(next) { scale *= next; },
  };
  drawTextLayer(context, layer, layer.width * zoneHeightPx, layer.height * zoneHeightPx, textPixelSize(layer, zoneHeightPx, zoneHeightMm));
  assert.equal(glyphs.length, 1, `${kind} default renders one measured glyph`);
  assert.ok(glyphs[0].height <= layer.height * zoneHeightPx, `${kind} measured glyph bounds must stay inside the default layer`);
  return {glyphHeightPx: glyphs[0].height, layerHeightPx: layer.height * zoneHeightPx, sizePt};
}

test('small print surfaces get a default text size whose glyph line fits the layer box', () => {
  const ornamentSize = assertDefaultTextFits('ornament');
  const capSize = assertDefaultTextFits('cap');

  measuredDefaultGlyph('ornament');
  measuredDefaultGlyph('cap');

  assert.ok(ornamentSize < capSize, 'the shorter ornament surface needs a smaller default than the cap');
  assert.ok(capSize < 42, 'the cap cannot safely use the legacy 42pt default');
});

test('large print surfaces preserve the established 42pt text default', () => {
  assert.equal(assertDefaultTextFits('tshirt'), 42);
  assert.equal(assertDefaultTextFits('blanket'), 42);
  assert.equal(measuredDefaultGlyph('tshirt').sizePt, 42);
  assert.equal(measuredDefaultGlyph('blanket').sizePt, 42);
});

test('the default size grows with the surface and never exceeds the established maximum', () => {
  const kinds = ['ornament', 'cap', 'coaster', 'cosmetic-pouch', 'tshirt'];
  const sizes = kinds.map((kind) => defaultTextLayerSizePt(surfaceHeightMm(kind)));
  assert.deepEqual([...sizes].sort((left, right) => left - right), sizes);
  assert.ok(sizes.every((size) => size <= 42));
});

test('missing surface dimensions keep the established 42pt fallback', () => {
  assert.equal(defaultTextLayerSizePt(0), 42);
  assert.equal(defaultTextLayerSizePt(Number.NaN), 42);
});

test('every finite positive custom surface gets a valid positive integer text size', () => {
  assert.equal(defaultTextLayerSizePt(1), 1);
  assert.equal(defaultTextLayerSizePt(10), 3);

  for (const heightMm of [Number.MIN_VALUE, .001, 1, 2.88, 2.89, 10, 55, 400, 1e9]) {
    const sizePt = defaultTextLayerSizePt(heightMm);
    assert.ok(Number.isInteger(sizePt), `${heightMm}mm must produce an integer point size`);
    assert.ok(sizePt > 0, `${heightMm}mm must produce a positive point size`);
  }
});
