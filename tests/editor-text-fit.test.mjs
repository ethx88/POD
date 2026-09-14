import assert from 'node:assert/strict';
import test from 'node:test';
import {textBlockEmWidth, textFitScale, textLineWidths} from '../src/editor/layer-composite.ts';

// Every glyph of this stand in context is a tenth of the font size wide, so a measured width reads back as a count
// of characters and the assertions below say what the measurement did rather than what a real font happens to be.
const context = {
  font: '',
  measureText: (text) => ({width: [...text].length * .1 * parseFloat(context.font.match(/(\d+(?:\.\d+)?)px/)[1])}),
};

function textLayer(overrides = {}) {
  return {
    id: 'text-1', type: 'text', name: 'Dòng chữ', visible: true, locked: false, text: 'Slow', font: 'Inter', weight: 600,
    color: '#111111', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .4, width: .6, height: .2, rotation: 0, ...overrides,
  };
}

test('a line is measured on the glyphs of its own font and size, tracked between characters only', () => {
  const widths = textLineWidths(textLayer({text: 'Slow\nmorning'}), 200, context);
  assert.match(context.font, /^600 200px /, 'the measurement runs on the font the layer names');
  assert.deepEqual(widths, [4 * 20, 7 * 20]);
  // Tracking sits between characters, so four glyphs carry three gaps.
  assert.deepEqual(textLineWidths(textLayer({text: 'Slow', tracking: 10}), 200, context), [4 * 20 + 3 * 20]);
});

test('a block of text shrinks only far enough to fit across its box', () => {
  assert.equal(textFitScale([100, 200], 100), .5);
  assert.equal(textFitScale([50], 100), 1, 'a block narrower than its box keeps its size');
  assert.equal(textFitScale([], 100), 1, 'a layer without a line needs no fitting');
});

test('the em width of a block falls back to an estimate where no canvas can measure a glyph', () => {
  // node has no canvas, so textBlockEmWidth reads the estimate the stage used before it shared the measurement.
  assert.equal(textBlockEmWidth(textLayer({text: 'Slow'})), .58 * 4);
  assert.equal(textBlockEmWidth(textLayer({text: 'Slow', tracking: 10})), .58 * 4 + .1 * 3);
  assert.equal(textBlockEmWidth(textLayer({text: 'Slow\nmorning'})), .58 * 7, 'the widest line sets the width of the block');
  assert.equal(textBlockEmWidth(textLayer({text: ''})), .01, 'an empty layer never divides by zero');
});
