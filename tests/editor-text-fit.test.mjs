import assert from 'node:assert/strict';
import test from 'node:test';
import {drawTextLayer, textBlockEmWidth, textFitScale, textLineWidths} from '../src/editor/layer-composite.ts';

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

// A canvas that spaces the glyphs itself, recording what the compositor asked of it in the order it asked.
function spacingContext() {
  const calls = [];
  const context = {
    font: '', fillStyle: '', textAlign: '', textBaseline: '', letterSpacing: '0px',
    measureText: (text) => ({width: [...text].length * .1 * parseFloat(context.font.match(/(\d+(?:\.\d+)?)px/)[1])}),
    fillText: (text) => calls.push({text, letterSpacing: context.letterSpacing}),
    save: () => {}, restore: () => {}, translate: () => {}, scale: () => {},
    calls,
  };
  return context;
}

test('a tracked line is drawn with the spacing it was measured with, and the layer leaves none behind', () => {
  const context = spacingContext();
  drawTextLayer(context, textLayer({text: 'Slow\nmorning', tracking: 10}), 1e4, 1e4, 200);
  // Measuring reads the tracking off the same context, so without putting it back the glyphs would fill a width the
  // measurement never gave them.
  assert.deepEqual(context.calls, [{text: 'Slow', letterSpacing: '20px'}, {text: 'morning', letterSpacing: '20px'}]);
  assert.equal(context.letterSpacing, '0px', 'the tracking of a layer never reaches the next one');

  const plain = spacingContext();
  drawTextLayer(plain, textLayer({text: 'Slow'}), 1e4, 1e4, 200);
  assert.deepEqual(plain.calls, [{text: 'Slow', letterSpacing: '0px'}], 'an untracked line asks the canvas for no spacing');
});

test('a canvas that cannot space the glyphs draws the clusters of a tracked line one at a time', () => {
  const calls = [];
  const context = {
    font: '', fillStyle: '', textAlign: '', textBaseline: '',
    measureText: (text) => ({width: [...text].length * .1 * parseFloat(context.font.match(/(\d+(?:\.\d+)?)px/)[1])}),
    fillText: (text, x) => calls.push([text, x]),
    save: () => {}, restore: () => {}, translate: () => {}, scale: () => {},
  };
  drawTextLayer(context, textLayer({text: 'né\u0301', tracking: 10}), 1e4, 1e4, 200);
  // The mark stays on the letter it belongs to: the fallback walks grapheme clusters, not code points.
  assert.deepEqual(calls, [['n', 0], ['é\u0301', 40]]);
});
