import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as printLayout from '../shared/print-layout.mjs';
import * as catalogHelpers from '../shared/catalog.mjs';
import * as geometry from '../src/editor/geometry.mjs';
import * as projection from '../src/lib/product-surfaces.mjs';

// Run the actual renderer with a disposable Canvas adapter. Pixel projection remains
// real; the adapter records source decoding, ink composition and coverage operations.
function harness(overrides = {}) {
  const loads = [], operations = [], composites = [];
  class Canvas {
    width = 1; height = 1;
    context = {
      canvas: this,
      createImageData: (width, height) => ({width, height, data: new Uint8ClampedArray(width * height * 4)}),
      getImageData: (x, y, width, height) => {
        const image = this.context.createImageData(width, height);
        image.data.fill(255);
        return image;
      },
      drawImage: (source) => operations.push({source: source.src ?? source, mode: this.context.globalCompositeOperation, target: this}),
      putImageData: (image) => { this.pixels = image; },
      fillRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {},
      translate() {}, rotate() {}, scale() {}, rect() {},
    };
    getContext() { return this.context; }
  }
  class Image {
    naturalWidth = 64; naturalHeight = 32;
    set src(url) {
      this.url = url; loads.push(url);
      queueMicrotask(() => url.includes('missing') ? this.onerror() : this.onload());
    }
    get src() { return this.url; }
  }
  const base = {templateUrl: 'source', materialLayerUrl: 'optical', coverageLayerUrl: 'coverage', shadowLayerUrl: 'shadow', templateView: {x: 0, y: 0, width: .5, height: 1}, quad: printLayout.zoneToQuad([.1, .1, .9, .9]), displacement: 0, occlusions: [], ...overrides};
  const requires = {
    '../../shared/print-layout.mjs': printLayout,
    '../../shared/catalog.mjs': catalogHelpers,
    '../editor/geometry.mjs': geometry,
    '../editor/layer-composite': {
      ensureFontsReady: async () => {},
      composeLayers: async (layers, options) => {
        composites.push({layers, options});
        if (options.strict && layers.some((layer) => layer.src?.includes('missing'))) throw new Error('Missing layer');
        const canvas = new Canvas(); canvas.width = options.width; canvas.height = options.height; return canvas;
      },
    },
    './product-surfaces.mjs': {...projection, getSurfaceConfig: () => base},
  };
  const source = fs.readFileSync(new URL('../src/lib/product-mockup.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {exports, require: (id) => {
    assert.ok(requires[id], `Unexpected renderer dependency ${id}`); return requires[id];
  }, Image, document: {createElement: () => new Canvas()}, queueMicrotask, Uint8ClampedArray});
  return {render: exports.renderProductMockup, loads, operations, composites};
}

const placement = {x: 0, y: 0, width: 1, height: 1, rotation: 0};
const surface = (id, zone, extra = {}) => ({id, name: id, kind: 'rect', widthMm: 25.4, heightMm: 25.4, dpi: 32, views: ['front'], zone, ...extra});
function product(kind, surfaces, layouts, selectedSurfaceId) {
  return {kind, color: '#ffffff', artworkUrl: 'flat-current', placement, catalog: {typeSnapshot: {templateKind: kind, surfaces, sizes: []}, selectedColorId: 'white', selectedSizeId: 'one', selectedSurfaceId, variants: [], layouts}};
}
const layout = (id, url) => ({surfaceId: id, artworkUrl: url, placement});

test('editor panel bounds preserve the native trapezoid projection used by export', async () => {
  const quad=[{x:.3,y:.55},{x:.7,y:.57},{x:.75,y:.9},{x:.25,y:.88}];
  const panel=surface('pocket', undefined, {quad});
  const zone=printLayout.resolveSurfaceZone(panel,'backpack','front');
  assert.deepEqual(zone,[.25,.55,.75,.9]);
  const fixture=product('backpack',[panel],[layout('pocket','pocket-art')]);
  const editor=harness();await editor.render(fixture,{surfaceId:'pocket',zone});
  const exported=harness();await exported.render(fixture,{surfaceId:'pocket'});
  const pixels=h=>h.operations.find(operation=>operation.source?.pixels?.data.some(value=>value>0)).source.pixels.data;
  assert.deepEqual(pixels(editor),pixels(exported));
});

test('backpack renders both same-view independent panels and applies coverage once', async () => {
  const h = harness();
  await h.render(product('backpack', [surface('main', [.1, .1, .4, .4]), surface('pocket', [.5, .5, .9, .9])], [layout('main', 'main-art'), layout('pocket', 'pocket-art')]));
  assert.ok(h.loads.includes('main-art'));
  assert.ok(h.loads.includes('pocket-art'));
  const projected = h.operations.filter((operation) => operation.source?.pixels?.data.some((value) => value > 0));
  assert.equal(projected.length, 2);
  assert.notDeepEqual(Array.from(projected[0].source.pixels.data), Array.from(projected[1].source.pixels.data));
  assert.equal(h.operations.filter((operation) => operation.mode === 'destination-in').length, 1);
});

test('calendar renders the selected page only and explicit selection overrides catalog', async () => {
  const fixture = product('calendar', [surface('cover', [.1, .1, .9, .9], {pageRole: 'cover'}), surface('month-1', [.2, .2, .8, .8], {pageRole: 'month', month: 1})], [layout('cover', 'cover-art'), layout('month-1', 'january-art')], 'month-1');
  const selected = harness(); await selected.render(fixture);
  assert.ok(selected.loads.includes('january-art')); assert.ok(!selected.loads.includes('cover-art'));
  const explicit = harness(); await explicit.render(fixture, {surfaceId: 'cover'});
  assert.ok(explicit.loads.includes('cover-art')); assert.ok(!explicit.loads.includes('january-art'));
  await assert.rejects(harness().render(fixture, {surfaceId: 'absent', strict: true}));
  await assert.rejects(harness().render({...fixture, catalog: {...fixture.catalog, selectedSurfaceId: 'absent'}}, {strict: true}));
  const first = harness();
  await first.render({...fixture, catalog: {...fixture.catalog, selectedSurfaceId: undefined}});
  assert.ok(first.loads.includes('cover-art'));
  assert.ok(!first.loads.includes('january-art'));
});

test('pre-composited selected panel ignores stale layout URL and preserves other panel text', async () => {
  const h = harness();
  const text = {id: 'label', type: 'text', text: 'Pocket text', visible: true};
  await h.render(product('backpack', [surface('main', [.1, .1, .4, .4]), surface('pocket', [.5, .5, .9, .9])], [layout('main', 'missing-stale'), {...layout('pocket', 'missing-unused'), layers: [text]}]), {surfaceId: 'main', compositedArtwork: true, strict: true});
  assert.ok(h.loads.includes('flat-current'));
  assert.ok(!h.loads.some((url) => url.includes('missing')));
  assert.equal(h.composites.length, 1);
  assert.equal(h.composites[0].layers[0].text, 'Pocket text');
});

test('strict export rejects a missing image on an additional panel', async () => {
  await assert.rejects(harness().render(product('backpack', [surface('main', [.1, .1, .4, .4]), surface('pocket', [.5, .5, .9, .9])], [layout('main', 'main-art'), layout('pocket', 'missing-pocket')]), {strict: true}));
});


test('occlusion restoration happens after all panel ink and before native coverage', async () => {
  const h = harness({occlusions: [[{x: .4, y: .4}, {x: .6, y: .4}, {x: .6, y: .6}]]});
  await h.render(product('backpack', [surface('main', [.1, .1, .4, .4]), surface('pocket', [.5, .5, .9, .9])], [layout('main', 'main-art'), layout('pocket', 'pocket-art')]));
  const inkIndices = h.operations.flatMap((operation, index) => operation.source?.pixels?.data.some((value) => value > 0) ? [index] : []);
  const coverageIndex = h.operations.findIndex((operation) => operation.mode === 'destination-in');
  const opticalIndex = h.operations.findLastIndex((operation) => operation.source?.context && h.operations.some((prior) => prior.target === operation.source && prior.source === 'optical'));
  assert.equal(inkIndices.length, 2);
  assert.ok(opticalIndex > inkIndices[1]);
  assert.equal(coverageIndex, opticalIndex + 2, 'one occlusion restoration separates optical and coverage');
});

test('single-surface catalog projection preserves equivalent legacy placement and zone', async () => {
  const zone = [.2, .2, .8, .8];
  const catalog = harness();
  await catalog.render(product('tshirt', [surface('front', zone)], [layout('front', 'flat-current')]));
  const legacy = harness();
  await legacy.render({kind: 'tshirt', color: '#ffffff', artworkUrl: 'flat-current', placement, exportWidth: 32, exportHeight: 32}, {zone});
  const ink = (h) => h.operations.find((operation) => operation.source?.pixels)?.source.pixels;
  assert.equal(ink(catalog).width, ink(legacy).width);
  assert.deepEqual(Array.from(ink(catalog).data), Array.from(ink(legacy).data));
});

test('editor zone override moves only the selected panel', async () => {
  const fixture = product('backpack', [surface('main', [.1, .1, .4, .4]), surface('pocket', [.5, .5, .9, .9])], [layout('main', 'main-art'), layout('pocket', 'pocket-art')]);
  const original = harness(); await original.render(fixture, {surfaceId: 'main'});
  const changed = harness(); await changed.render(fixture, {surfaceId: 'main', zone: [.1, .5, .4, .8]});
  const inks = (h) => h.operations.filter((operation) => operation.source?.pixels).map((operation) => Array.from(operation.source.pixels.data));
  assert.notDeepEqual(inks(original)[0], inks(changed)[0]);
  assert.deepEqual(inks(original)[1], inks(changed)[1]);
});

test('each panel composes text at its own resolved physical print dimensions', async () => {
  const h = harness();
  const label = (id) => ({...layout(id, ''), layers: [{id, type: 'text', text: id}]});
  const fixture = product('backpack', [surface('main', [.1, .1, .4, .4]), surface('pocket', [.5, .5, .9, .9], {widthMm: 12.7})], [label('main'), label('pocket')]);
  await h.render(fixture, {strict: true});
  assert.deepEqual(h.composites.map(({options}) => [options.width, options.height, options.zoneHeightMm, options.strict]), [[32, 32, 25.4, true], [16, 32, 25.4, true]]);
});
