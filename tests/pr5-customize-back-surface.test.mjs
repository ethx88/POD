import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface} from '../shared/print-layout.mjs';
import {composeLayers} from '../src/editor/layer-composite.ts';

const source = readFileSync(new URL('../src/pages/Customize.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Customize.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(root, predicate) {
  let result;
  function visit(node) {if (!result && predicate(node)) result = node; if (!result) ts.forEachChild(node, visit);}
  visit(root);
  assert.ok(result, 'actual UI expression exists');
  return result;
}
function execute(node, bindings) {
  const compiled = ts.transpileModule(`const expression = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${compiled}\nreturn expression;`)(...Object.values(bindings));
}
function preview(product) {
  const helper = find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'customizationArtwork');
  return execute(helper, {resolvePrintSurface, resolveLayoutArtwork, layersForColor, layersFromLayout, constrainSurfacePlacement})(product);
}
function soleBackProduct() {
  const type = createProductType('tshirt', 'sole-back-type', 'Sole back');
  const back = type.surfaces.find(surface => surface.views.includes('back'));
  type.surfaces = [back];
  type.sizes[0].surfaceOverrides = {[back.id]: {widthMm: 160, heightMm: 320}};
  const product = createCatalogProduct(type, {id: 'back-design', title: 'Back design', imageUrl: 'unused-front'}, {id: 'back-product', sizeIds: [type.sizes[0].id]});
  product.catalog.layouts[0].layers = [
    {id: 'back-image', type: 'image', src: 'back-artwork', x: .2, y: .2, width: .3, height: .3, rotation: 0},
    {id: 'back-text', type: 'text', text: 'Back name', font: 'Arial', weight: 700, color: '#123456', align: 'center', tracking: 0, sizePt: 24, x: .2, y: .6, width: .6, height: .15, rotation: 0},
  ];
  product.slots = [{id: 'name', type: 'text', label: 'Name', x: .2, y: .7, width: .6, height: .12, fontSize: 24, color: '#0011ff', maxLength: 20, required: true}];
  return product;
}

test('sole-back personalization UI paints the back stack with selected-size geometry and keeps slot callback coordinates', async () => {
  const product = soleBackProduct();
  const before = structuredClone(product);
  const resolved = preview(product);
  assert.deepEqual(product, before, 'resolving back geometry preserves the product and slots');
  assert.equal(resolved.view, 'back');
  const caption = find(ast, node => ts.isConditionalExpression(node) && node.condition.getText(ast) === "preview.view === 'back'");
  assert.equal(execute(caption, {preview: resolved}), 'Mặt sau');
  assert.ok(Math.abs(resolved.width / resolved.height - .5) < .001);
  assert.equal(resolved.zoneHeightMm, 320);
  assert.deepEqual(resolved.layers.map(layer => layer.type === 'image' ? layer.src : layer.text), ['back-artwork', 'Back name']);
  const canvas = find(ast, node => ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => attribute.name?.getText(ast) === 'className' && attribute.initializer?.getText(ast) === '"customize-canvas checker"'));
  const canvasStyle = canvas.openingElement.attributes.properties.find(attribute => attribute.name?.getText(ast) === 'style');
  const style = execute(canvasStyle.initializer.expression, {preview: resolved});
  assert.equal(style.aspectRatio, `${resolved.width} / ${resolved.height}`);
  const slotButton = find(canvas, node => ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => attribute.name?.getText(ast) === 'className' && attribute.initializer?.getText(ast).includes('custom-slot')));
  const props = slotButton.openingElement.attributes.properties;
  const item = product.slots[0];
  const slotStyle = execute(props.find(attribute => attribute.name?.getText(ast) === 'style').initializer.expression, {item});
  assert.deepEqual(slotStyle, {left: '20%', top: '70%', width: '60%', height: '12%', color: '#0011ff'});
  let selected;
  execute(props.find(attribute => attribute.name?.getText(ast) === 'onClick').initializer.expression, {item, setSlotId: id => {selected = id;}})();
  assert.equal(selected, 'name');
  const calls = [];
  const ctx = {font: '', fillStyle: '', textAlign: '', textBaseline: '', letterSpacing: '0px',
    clearRect() {}, save() {}, restore() {}, translate() {}, rotate() {}, beginPath() {}, rect() {}, clip() {}, scale() {},
    measureText(text) {return {width: text.length * 2};}, drawImage(image) {calls.push(['image', image.src]);}, fillText(text) {calls.push(['text', text]);},
  };
  const priorCanvas = globalThis.OffscreenCanvas, priorImage = globalThis.Image;
  globalThis.OffscreenCanvas = class {getContext() {return ctx;}};
  globalThis.Image = class {
    width = 100; height = 100; naturalWidth = 100; naturalHeight = 100;
    set src(value) {this._src = value; this.onload();} get src() {return this._src;}
  };
  try {await composeLayers(resolved.layers, {width: 360, height: 720, zoneHeightMm: resolved.zoneHeightMm, strict: true, imageFit: resolved.imageFit});}
  finally {globalThis.OffscreenCanvas = priorCanvas; globalThis.Image = priorImage;}
  assert.deepEqual(calls, [['image', 'back-artwork'], ['text', 'Back name']]);
});

test('front/back products keep front slot ownership and wrap remains front-applicable', () => {
  for (const kind of ['tshirt', 'mug']) {
    const type = createProductType(kind, `front-${kind}`, kind);
    const product = createCatalogProduct(type, {id: `design-${kind}`, title: 'Design', imageUrl: 'front-artwork'}, {id: `product-${kind}`});
    if (kind === 'tshirt') {
      product.catalog.layouts.find(layout => layout.surfaceId === 'back').artworkUrl = 'back-artwork';
      product.catalog.selectedSurfaceId = 'back';
    }
    const resolved = preview(product);
    assert.equal(resolved.view, 'front');
    assert.equal(resolved.layers[0].src, 'front-artwork');
  }
});


test('calendar personalization falls back only for an omitted front page and keeps selected geometry', () => {
  const type = createProductType('calendar', 'calendar-customize-type', 'Calendar');
  const product = createCatalogProduct(type, {id: 'calendar-design', title: 'Calendar', imageUrl: 'cover-art'}, {id: 'calendar-product'});
  product.catalog.selectedSurfaceId = 'month-03';
  const selectedLayout = product.catalog.layouts.find(layout => layout.surfaceId === 'month-03');
  selectedLayout.artworkUrl = 'march-art';
  selectedLayout.layers = [{id: 'march-image', type: 'image', src: 'march-art', x: .2, y: .2, width: .3, height: .3, rotation: 0}];
  const resolved = preview(product);
  assert.equal(resolved.view, 'front');
  assert.equal(resolved.layers[0].src, 'march-art');
  assert.ok(Math.abs(resolved.width / resolved.height - 210 / 297) < .001);
  product.catalog.typeSnapshot.surfaces.push({...type.surfaces[0], id: 'back-only', views: ['back']});
  product.catalog.selectedSurfaceId = undefined;
  const fallback = preview(product);
  assert.equal(fallback.view, 'front');
  assert.equal(fallback.layers[0].src, 'cover-art');
  assert.ok(Math.abs(fallback.width / fallback.height - 210 / 297) < .001);
  for (const id of ['', 'deleted-page', 'back-only']) {
    product.catalog.selectedSurfaceId = id;
    assert.throws(() => preview(product), /Chọn trang lịch hợp lệ/);
  }
});


test('invalid calendar preview is caught, hides the canvas and blocks both publication callbacks', async () => {
  const type = createProductType('calendar', 'invalid-calendar-type', 'Invalid calendar');
  const product = createCatalogProduct(type, {id: 'invalid-design', title: 'Design', imageUrl: 'cover'}, {id: 'invalid-product'});
  product.catalog.selectedSurfaceId = 'deleted-page';
  product.status = 'synced';
  const memo = find(ast, node => ts.isCallExpression(node) && node.expression.getText(ast) === 'useMemo');
  const state = execute(memo.arguments[0], {product, customizationArtwork: preview})();
  assert.equal(state.preview, null);
  assert.match(state.error, /Chọn trang lịch hợp lệ/);
  const guardedCanvas = find(ast, node => ts.isBinaryExpression(node) && node.left.getText(ast) === 'preview' && ts.isJsxElement(node.right) && node.right.openingElement.attributes.properties.some(attribute => attribute.name?.getText(ast) === 'className' && attribute.initializer?.getText(ast) === '"customize-canvas checker"'));
  assert.equal(execute(guardedCanvas.left, {preview: state.preview}), null, 'invalid geometry cannot leave a stale slot canvas visible');
  const notice = find(ast, node => ts.isBinaryExpression(node) && node.left.getText(ast) === 'previewError');
  assert.equal(execute(notice.left, {previewError: state.error}), state.error);
  const publishButton = find(ast, node => ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => attribute.name?.getText(ast) === 'onClick' && attribute.initializer?.getText(ast) === '{() => save(true)}'));
  const disabled = publishButton.openingElement.attributes.properties.find(attribute => attribute.name?.getText(ast) === 'disabled');
  assert.equal(execute(disabled.initializer.expression, {busy: false, slots: [{}], preview: state.preview}), true);
  let operations = 0;
  const bindings = {product, preview: null, busyRef: {current:false}, slots: [{}], storeId: 'store', setBusy() {operations++;}};
  await execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'save'), bindings)(true);
  await execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'attachToShopify'), bindings)();
  assert.equal(operations, 0, 'publication returns before any save/API side effect');
});
