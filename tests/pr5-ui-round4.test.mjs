import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType, createCatalogProduct, validateProductType} from '../shared/catalog.mjs';
import {constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface} from '../shared/print-layout.mjs';
import {composeLayers} from '../src/editor/layer-composite.ts';

function source(file) {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function find(ast, predicate) {
  let found;
  function visit(node) { if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit); }
  visit(ast);
  assert.ok(found, 'actual component operation exists');
  return found;
}
function execute(node, ast, bindings) {
  const expression = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${expression}\nreturn action;`)(...Object.values(bindings));
}
function named(file, name, bindings) {
  const ast = source(file);
  return execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name), ast, bindings);
}

test('surface deletion atomically removes every size override and saves a valid type', () => {
  let current = createProductType('tshirt');
  const removed = current.surfaces[1], retained = current.surfaces[0];
  current.sizes.forEach(size => {size.surfaceOverrides = {[removed.id]: {widthMm: 100, heightMm: 150}, [retained.id]: {widthMm: 200, heightMm: 150}};});
  let mutations = 0;
  named('../src/pages/ProductTypes.tsx', 'removeSurface', {
    draft: current, surface: removed, setSelectedId() {},
    update(change) { mutations++; current = change(current); validateProductType(current); },
  })();
  assert.equal(mutations, 1);
  assert.equal(current.surfaces.some(item => item.id === removed.id), false);
  current.sizes.forEach(size => assert.deepEqual(size.surfaceOverrides, {[retained.id]: {widthMm: 200, heightMm: 150}}));
});

test('dirty editor continues polling, observes external revision and preserves the draft until reload', () => {
  const ast = source('../src/editor/ProductEditor.tsx');
  const pause = find(ast, node => ts.isCallExpression(node) && node.expression.getText(ast) === 'usePollPause');
  const active = execute(pause.arguments[0], ast, {dirty: true, dragging: false});
  assert.equal(active, false, 'an unsaved draft cannot stop external revision observation');
  assert.equal(execute(pause.arguments[0], ast, {dirty: true, dragging: true}), true);
  const effect = find(ast, node => ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes('product.revision === sourceRevisionRef.current'));
  const original = {id: 'p', revision: 1, title: 'My draft'};
  const latest = {id: 'p', revision: 2, title: 'External change'};
  let draft = original, dirty = true, conflict = false;
  const revision = {current: 1};
  const bindings = {product: latest, draft, dirty, sourceRevisionRef: revision, sanitizeProduct: value => value,
    setDraft: value => {draft = value;}, setDirty: value => {dirty = value;}, setExternalConflict: value => {conflict = value;}};
  execute(effect.arguments[0], ast, bindings)();
  assert.equal(draft, original); assert.equal(conflict, true); assert.equal(revision.current, 1);
  const reload = find(ast, node => ts.isJsxAttribute(node) && node.name.getText(ast) === 'onClick' && node.initializer?.getText(ast).includes('sourceRevisionRef.current = product.revision'));
  execute(reload.initializer.expression, ast, bindings)();
  assert.equal(draft, latest); assert.equal(conflict, false); assert.equal(dirty, false); assert.equal(revision.current, 2);
});

function preview(product) {
  return named('../src/pages/Customize.tsx', 'customizationArtwork', {resolvePrintSurface, resolveLayoutArtwork, layersForColor, layersFromLayout, constrainSurfacePlacement})(product);
}

test('personalization canvas resolves the selected stack and physical size without changing locked manual text', async () => {
  const type = createProductType('tshirt');
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: 'base'}, {id: 'p'});
  const surface = type.surfaces[0];
  product.catalog.typeSnapshot.sizes[0].surfaceOverrides = {[surface.id]: {widthMm: 120, heightMm: 240}};
  product.catalog.selectedSizeId = type.sizes[0].id;
  const text = {id: 'text', type: 'text', name: 'Manual', visible: true, locked: true, text: 'My Name', font: 'Lora', weight: 700, color: '#123456', align: 'center', tracking: 0, sizePt: 32, x: .1, y: .4, width: .8, height: .2, rotation: 0};
  const image = {id: 'additional', type: 'image', name: 'Extra', visible: true, locked: false, src: 'additional', x: .4, y: .1, width: .2, height: .2, rotation: 0};
  const layout = product.catalog.layouts[0];
  layout.layers = [{...image, id: 'base', src: 'base', ...layout.placement}, text, image];
  layout.colorArtworks = {[product.catalog.selectedColorId]: 'override'};
  const before = structuredClone(product);
  const resolved = preview(product);
  assert.ok(Math.abs(resolved.width / resolved.height - .5) < .001);
  assert.equal(resolved.zoneHeightMm, 240);
  assert.deepEqual(resolved.layers.map(layer => layer.type === 'image' ? layer.src : layer.text), ['override', 'My Name', 'additional']);
  assert.deepEqual(resolved.layers[1], text);
  assert.deepEqual(product, before);

  // Run the real compositor, recording canvas calls to check ordered text/image painting and physical font scale.
  const calls = [], context = {font: '', fillStyle: '', textAlign: '', textBaseline: '', letterSpacing: '0px',
    clearRect() {}, save() {}, restore() {}, translate() {}, rotate() {}, beginPath() {}, rect() {}, clip() {}, scale() {},
    measureText(value) {return {width: value.length * 2};},
    drawImage(image, ...rect) {calls.push(['image', image.src, ...rect]);},
    fillText(value) {calls.push(['text', value, this.fillStyle, this.font]);},
  };
  const priorCanvas = globalThis.OffscreenCanvas, priorImage = globalThis.Image;
  globalThis.OffscreenCanvas = class {getContext() {return context;}};
  globalThis.Image = class {set src(value) {this._src = value; this.onload();} get src() {return this._src;}};
  try {await composeLayers(resolved.layers, {width: 360, height: 720, zoneHeightMm: resolved.zoneHeightMm, strict: true});}
  finally {globalThis.OffscreenCanvas = priorCanvas; globalThis.Image = priorImage;}
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [['image', 'override'], ['text', 'My Name'], ['image', 'additional']]);
  assert.deepEqual(calls[2].slice(2), [-36, -72, 72, 144], 'authored image in a mixed text stack fills its box');
  assert.equal(calls[1][2], '#123456');
  assert.match(calls[1][3], /^700 33\.866/);
  assert.match(calls[1][3], /Lora/);
});

test('personalization canvas repeats the full opposed stack and supports legacy products', () => {
  const type = createProductType('mug');
  const product = createCatalogProduct(type, {id: 'd', title: 'D', imageUrl: 'base'}, {id: 'p'});
  product.catalog.layouts[0].mode = 'opposed';
  product.catalog.layouts[0].layers = layersFromLayout(product.catalog.layouts[0]);
  const result = preview(product);
  assert.equal(result.layers.length, 3);
  assert.deepEqual(result.layers.map(layer => layer.x), [product.catalog.layouts[0].placement.x, product.catalog.layouts[0].placement.x + .5, product.catalog.layouts[0].placement.x - .5]);
  delete product.catalog;
  const legacy = preview(product);
  assert.equal(legacy.layers[0].src, product.artworkUrl);
  assert.equal(legacy.width, product.exportWidth ?? 1800);
});

test('preview effect waits for fonts and revokes late and replaced composite URLs', async () => {
  const ast = source('../src/pages/Customize.tsx');
  const effect = find(ast, node => ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes('ensureFontsReady(preview.layers)'));
  let fontsReady, compositeReady;
  const calls = [], revoked = [], rendered = [];
  const preview = {layers: [], width: 1200, height: 2400, zoneHeightMm: 240, imageFit: 'contain'};
  const bindings = {preview, URL: {revokeObjectURL: url => revoked.push(url)},
    ensureFontsReady() {calls.push('fonts'); return new Promise(resolve => {fontsReady = resolve;});},
    composeObjectUrl(layers, options) {calls.push(['compose', options]); return new Promise(resolve => {compositeReady = resolve;});},
    setArtwork: value => rendered.push(value), studio: {notify() {}},
  };
  let cleanup = execute(effect.arguments[0], ast, bindings)();
  assert.deepEqual(calls, ['fonts']);
  fontsReady(); await Promise.resolve();
  assert.deepEqual(calls[1], ['compose', {width: 360, height: 720, zoneHeightMm: 240, strict: true, imageFit: 'contain'}]);
  cleanup(); compositeReady('blob:late'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(rendered, []); assert.deepEqual(revoked, ['blob:late']);
  cleanup = execute(effect.arguments[0], ast, bindings)();
  fontsReady(); await Promise.resolve(); compositeReady('blob:current'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(rendered[0].source, preview); assert.equal(rendered[0].url, 'blob:current');
  cleanup(); assert.deepEqual(revoked, ['blob:late', 'blob:current']);
});


test('flat color artwork can supply or deliberately clear the base without changing other layers', () => {
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'd', title: 'D', imageUrl: 'base'}, {id: 'p'});
  const layout = product.catalog.layouts[0];
  layout.artworkUrl = '';
  layout.colorArtworks = {[product.catalog.selectedColorId]: 'color-only'};
  assert.equal(preview(product).layers[0].src, 'color-only');
  layout.artworkUrl = 'base';
  layout.colorArtworks[product.catalog.selectedColorId] = '';
  assert.deepEqual(preview(product).layers, []);
});

async function imageDrawCalls(resolved, options = {}) {
  const calls = [], transforms = [];
  const context = {clearRect() {}, save() {}, restore() {},
    translate(x, y) {transforms.push(['translate', x, y]);}, rotate(angle) {transforms.push(['rotate', angle]);},
    drawImage(image, ...rect) {calls.push({src: image.src, rect, transforms: transforms.splice(0)});},
  };
  const priorCanvas = globalThis.OffscreenCanvas, priorImage = globalThis.Image;
  globalThis.OffscreenCanvas = class {getContext() {return context;}};
  globalThis.Image = class {
    naturalWidth = 200; naturalHeight = 100;
    set src(value) {this._src = value; this.onload();} get src() {return this._src;}
  };
  try {await composeLayers(resolved.layers, {width: 400, height: 400, zoneHeightMm: 100, strict: true, imageFit: resolved.imageFit, ...options});}
  finally {globalThis.OffscreenCanvas = priorCanvas; globalThis.Image = priorImage;}
  return calls;
}

test('flat and legacy 2:1 images are contained and centered before rotation, including opposed secondary', async () => {
  const product = createCatalogProduct(createProductType('mug'), {id: 'd', title: 'D', imageUrl: 'flat-wide'}, {id: 'p'});
  const layout = product.catalog.layouts[0];
  layout.placement = {x: .1, y: .2, width: .4, height: .4, rotation: 30};
  layout.mode = 'opposed';
  layout.secondaryArtworkUrl = 'secondary-wide';
  layout.secondaryPlacement = {x: .55, y: .3, width: .2, height: .2, rotation: -20};
  const resolved = preview(product);
  const draws = await imageDrawCalls(resolved);
  assert.equal(resolved.imageFit, 'contain');
  assert.deepEqual(draws[0].rect, [-80, -40, 160, 80]);
  assert.deepEqual(draws[0].transforms[0], ['translate', 120.00000000000001, 160]);
  assert.deepEqual(draws[0].transforms[1], ['rotate', Math.PI / 6]);
  assert.deepEqual(draws[1].rect, [-40, -20, 80, 40]);
  assert.deepEqual(draws[1].transforms[1], ['rotate', 340 * Math.PI / 180]);
  delete layout.secondaryArtworkUrl;
  const repeated = await imageDrawCalls(preview(product));
  assert.deepEqual(repeated.map(draw => draw.src), ['flat-wide', 'flat-wide']);
  assert.deepEqual(repeated[1].rect, [-40, -20, 80, 40], 'flat repetition uses the explicit secondary box');
  delete product.catalog;
  product.artworkUrl = 'legacy-wide';
  product.placement = {...layout.placement};
  assert.deepEqual((await imageDrawCalls(preview(product)))[0].rect, [-80, -40, 160, 80]);
});

test('authored stack images remain filled while its explicit opposed secondary is contained', async () => {
  const product = createCatalogProduct(createProductType('mug'), {id: 'd', title: 'D', imageUrl: 'authored-wide'}, {id: 'p'});
  const layout = product.catalog.layouts[0];
  layout.placement = {x: .1, y: .2, width: .4, height: .4, rotation: 30};
  layout.layers = layersFromLayout(layout);
  layout.mode = 'opposed';
  layout.secondaryArtworkUrl = 'authored-secondary-wide';
  layout.secondaryPlacement = {x: .55, y: .3, width: .2, height: .2, rotation: -20};
  const resolved = preview(product);
  const draws = await imageDrawCalls(resolved);
  assert.deepEqual(draws[0].rect, [-80, -80, 160, 160]);
  assert.deepEqual(draws[1].rect, [-40, -20, 80, 40]);
  assert.deepEqual((await imageDrawCalls(resolved, {imageFit: undefined})).map(draw => draw.rect), [[-80, -80, 160, 160], [-40, -40, 80, 80]], 'existing compositor callers default to fill');
});


test('personalization canvas applies opt-in contrast for selected variant color and preserves manual text', () => {
  const type = createProductType('tshirt');
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: 'base'}, {id: 'p'});
  const pair = product.catalog.variants.find(variant => variant.colorId === product.catalog.selectedColorId && variant.sizeId === product.catalog.selectedSizeId);
  const manual = {id: 'manual', type: 'text', text: 'Manual', color: '#123456', autoContrast: false};
  const automatic = {id: 'automatic', type: 'text', text: 'Auto', color: '#123456', autoContrast: true};
  product.catalog.layouts[0].layers = [manual, automatic];
  pair.colorHex = '#000000';
  product.color = '#ffffff';
  assert.equal(preview(product).layers[1].color, '#ffffff');
  assert.equal(preview(product).layers[0].color, '#123456');
  pair.colorHex = '#ffffff';
  assert.equal(preview(product).layers[1].color, '#292d27');
  assert.equal(preview(product).layers[0].color, '#123456');
  assert.deepEqual(product.catalog.layouts[0].layers, [manual, automatic]);
});

test('personalization preview selects backpack pocket geometry and safely falls back from a back-only selection', () => {
  const type = createProductType('backpack', 'selected-pocket-type', 'Backpack');
  const product = createCatalogProduct(type, {id: 'selected-design', title: 'Design', imageUrl: 'main-art'}, {id: 'selected-backpack'});
  const pocket = product.catalog.layouts.find(layout => layout.surfaceId === 'front-pocket');
  pocket.artworkUrl = '';
  pocket.layers = [];
  product.catalog.selectedSurfaceId = 'front-pocket';
  let resolved = preview(product);
  assert.ok(Math.abs(resolved.width / resolved.height - 200 / 110) < .001);
  assert.equal(resolved.zoneHeightMm, 110);
  assert.deepEqual(resolved.layers, [], 'blank selected pocket does not inherit main artwork');
  product.catalog.typeSnapshot.sizes.find(size => size.id === product.catalog.selectedSizeId).surfaceOverrides = {'front-pocket': {widthMm: 160, heightMm: 100}};
  resolved = preview(product);
  assert.ok(Math.abs(resolved.width / resolved.height - 1.6) < .001);
  assert.equal(resolved.zoneHeightMm, 100);
  const backOnly = {...product.catalog.typeSnapshot.surfaces[0], id: 'back-only', views: ['back']};
  product.catalog.typeSnapshot.surfaces.push(backOnly);
  product.catalog.selectedSurfaceId = 'back-only';
  resolved = preview(product);
  assert.ok(Math.abs(resolved.width / resolved.height - 200 / 220) < .001, 'front slots safely fall back to first front panel');
  assert.equal(resolved.zoneHeightMm, 220);
  assert.equal(resolved.layers[0].src, 'main-art');
});
