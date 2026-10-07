import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType, createCatalogProduct, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {getPrintableRect} from '../shared/print-layout.mjs';

function source(file) {
  return ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function find(root, predicate) {
  let found;
  function visit(node) {if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit);}
  visit(root);
  assert.ok(found, 'actual operation exists');
  return found;
}
function execute(node, ast, bindings = {}) {
  const code = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));
}
const ast = source('../src/pages/Products.tsx');
const named = name => find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name);
const projectTypeUpdateGroups = execute(named('projectTypeUpdateGroups'), ast);
const stableSuffix = execute(named('stableSuffix'), ast);
const variantsForTypeUpdate = execute(named('variantsForTypeUpdate'), ast, {stableSuffix});
const modal = named('UpdateTypeModal');
const apply = find(modal, node => ts.isFunctionDeclaration(node) && node.name?.text === 'apply');
async function update(product, target, options = {}, persist) {
  let saved, complete = 0;
  const busy = [], messages = [];
  await execute(apply, ast, {
    product, target, current: product.catalog.typeSnapshot,
    palette: true, prices: true, surfaces: true, ...options,
    storePrices: {}, missingForeignPrices: [], variantsForTypeUpdate, projectTypeUpdateGroups,
    fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface, validateCatalogProduct, validateStoreOverrides,
    setBusy: value => busy.push(value), studio: {state: {stores: []}, notify: (...args) => messages.push(args)},
    saveRecord: async (collection, value) => {assert.equal(collection, 'products'); saved = persist ? await persist(value) : structuredClone(value);},
    onSaved: () => complete++,
  })();
  assert.ok(saved, JSON.stringify(messages));
  assert.equal(complete, 1);
  assert.deepEqual(busy, [true, false]);
  return saved;
}

function fixture(kind = 'tshirt') {
  const type = createProductType(kind, `surface-type-${kind}`);
  if (kind === 'tshirt') type.surfaces = [type.surfaces.find(surface => surface.views.includes('front'))];
  const product = createCatalogProduct(type, {id: 'd', title: 'D', imageUrl: '/stale-flat.png'}, {id: `surface-product-${kind}`});
  const layout = product.catalog.layouts[0];
  layout.artworkUrl = '/authored-photo.png';
  layout.designId = 'authored-design';
  layout.layers = [
    {id: 'photo', type: 'image', name: 'Photo', visible: true, locked: false, src: '/authored-photo.png', designId: 'photo-design', x: .2, y: .2, width: .6, height: .6, rotation: 0},
    {id: 'name', type: 'text', name: 'Name', text: 'Personal name', font: 'Lora', weight: 400, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .3, y: .3, width: .4, height: .1, rotation: 0},
  ];
  layout.colorArtworks = {[type.colors[0].id]: '/personal-color-photo.png'};
  product.slots = [{id: 'slot-name', type: 'text', label: 'Name', x: .2, y: .3, width: .5, height: .1, defaultValue: 'Original name'}];
  const target = structuredClone(type);
  target.revision++;
  return {product, target};
}
function layerContent(layer) {
  const {x, y, width, height, ...content} = layer;
  return content;
}
function assertLayerFits(layer, surface) {
  const rect = getPrintableRect(surface);
  const aspect = surface.widthMm / surface.heightMm;
  const radians = layer.rotation * Math.PI / 180;
  const ex = (layer.width * Math.abs(Math.cos(radians)) + layer.height * Math.abs(Math.sin(radians)) / aspect) / 2;
  const ey = (layer.width * Math.abs(Math.sin(radians)) * aspect + layer.height * Math.abs(Math.cos(radians))) / 2;
  const cx = layer.x + layer.width / 2, cy = layer.y + layer.height / 2;
  assert.ok(cx - ex >= rect.x - 1e-9 && cx + ex <= rect.x + rect.width + 1e-9, 'rotated horizontal bounds fit');
  assert.ok(cy - ey >= rect.y - 1e-9 && cy + ey <= rect.y + rect.height + 1e-9, 'rotated vertical bounds fit');
}
function assertFits(product) {
  for (const layout of product.catalog.layouts) {
    const surface = product.catalog.typeSnapshot.surfaces.find(item => item.id === layout.surfaceId);
    const rect = getPrintableRect(surface);
    assert.ok(layout.placement.x >= rect.x - 1e-9);
    assert.ok(layout.placement.y >= rect.y - 1e-9);
    assert.ok(layout.placement.x + layout.placement.width <= rect.x + rect.width + 1e-9);
    assert.ok(layout.placement.y + layout.placement.height <= rect.y + rect.height + 1e-9);
    const sizeIds = [...new Set(product.catalog.variants.filter(variant => variant.enabled).map(variant => variant.sizeId))];
    if (!sizeIds.length) sizeIds.push(product.catalog.selectedSizeId);
    for (const sizeId of sizeIds) {
      const resolved = {...surface, ...product.catalog.typeSnapshot.sizes.find(size => size.id === sizeId)?.surfaceOverrides?.[surface.id]};
      for (const layer of layout.layers ?? []) assertLayerFits(layer, resolved);
    }
  }
  assert.equal(validateCatalogProduct(product), product);
}

test('actual revision callback adds a blank back without copying front photo or personal layers', async () => {
  const {product, target} = fixture();
  const back = createProductType('tshirt').surfaces.find(surface => surface.views.includes('back'));
  target.surfaces.push(back);
  const before = structuredClone(product);
  const result = await update(product, target);
  const front = result.catalog.layouts.find(layout => layout.surfaceId === product.catalog.layouts[0].surfaceId);
  const added = result.catalog.layouts.find(layout => layout.surfaceId === back.id);
  assert.deepEqual(front.layers, before.catalog.layouts[0].layers);
  assert.deepEqual(front.colorArtworks, before.catalog.layouts[0].colorArtworks);
  assert.equal(added.artworkUrl, '');
  assert.equal(added.layers, undefined);
  assert.equal(added.colorArtworks, undefined);
  assert.deepEqual(result.slots, before.slots);
  assert.deepEqual(product, before);
  assertFits(result);
});

for (const [from, to] of [['tshirt', 'mug'], ['mug', 'tshirt']]) {
  test(`actual revision callback propagates ${from} to ${to} and transfers the authored stack to the new primary surface`, async () => {
    const {product, target} = fixture(from);
    const geometry = createProductType(to);
    target.kind = geometry.kind;
    target.templateKind = geometry.templateKind;
    target.surfaces = structuredClone(geometry.surfaces);
    target.surfaces[0].widthMm = 100;
    target.surfaces[0].heightMm = 100;
    target.surfaces[0].safeInsetMm = 30;
    const before = structuredClone(product);
    const result = await update(product, target);
    assert.equal(result.kind, to);
    assert.equal(result.catalog.typeSnapshot.kind, to);
    assert.equal(result.catalog.typeSnapshot.templateKind, to);
    assert.equal(result.catalog.typeRevision, target.revision);
    const primary = result.catalog.layouts.find(layout => layout.surfaceId === target.surfaces[0].id);
    assert.equal(primary.artworkUrl, '/authored-photo.png');
    assert.equal(primary.designId, 'authored-design');
    assert.deepEqual(primary.layers.map(layerContent), before.catalog.layouts[0].layers.map(layerContent));
    assert.notDeepEqual(primary.layers, before.catalog.layouts[0].layers, 'oversized authored geometry must change');
    assert.ok(primary.layers[0].width < before.catalog.layouts[0].layers[0].width);
    for (let index = 0; index < primary.layers.length; index++) {
      assert.ok(Math.abs(primary.layers[index].width / primary.layers[index].height - before.catalog.layouts[0].layers[index].width / before.catalog.layouts[0].layers[index].height) < 1e-9, 'fitting preserves layer aspect ratio');
    }
    assert.deepEqual(primary.colorArtworks, before.catalog.layouts[0].colorArtworks);
    assert.deepEqual(result.slots, before.slots);
    for (const secondary of result.catalog.layouts.slice(1)) assert.equal(secondary.artworkUrl, '');
    assert.deepEqual(product, before);
    assertFits(result);
  });
}

for (const kind of ['flat', 'wrap']) {
  test(`a new sole ${kind} back surface receives the actual authored stack`, async () => {
    const {product, target} = fixture();
    target.surfaces = [{...target.surfaces[0], id: `sole-${kind}-back`, kind, views: ['back'], ...(kind === 'wrap' ? {handleGapMm: 10} : {})}];
    const result = await update(product, target);
    const layout = result.catalog.layouts[0];
    assert.equal(layout.artworkUrl, '/authored-photo.png');
    assert.notEqual(layout.artworkUrl, product.artworkUrl);
    assert.deepEqual(layout.layers, product.catalog.layouts[0].layers);
    assert.deepEqual(layout.colorArtworks, product.catalog.layouts[0].colorArtworks);
    assert.equal(layout.mode, kind === 'wrap' ? 'single' : undefined);
    assertFits(result);
  });
}

test('retained surface ID preserves authored layers across a flat-to-wrap geometry change', async () => {
  const {product, target} = fixture();
  const prior = structuredClone(product.catalog.layouts[0]);
  target.kind = 'mug';
  target.templateKind = 'mug';
  target.surfaces[0] = {...createProductType('mug').surfaces[0], id: prior.surfaceId};
  const result = await update(product, target);
  assert.deepEqual(result.catalog.layouts[0].layers, prior.layers);
  assert.deepEqual(result.catalog.layouts[0].colorArtworks, prior.colorArtworks);
  assert.equal(result.catalog.layouts[0].designId, prior.designId);
  assert.equal(result.kind, 'mug');
  assertFits(result);
});

test('unselected surface revision preserves kind and all layouts', async () => {
  const {product, target} = fixture();
  target.kind = 'mug';
  target.templateKind = 'mug';
  target.surfaces = createProductType('mug').surfaces;
  const result = await update(product, target, {surfaces: false});
  assert.equal(result.kind, product.kind);
  assert.equal(result.catalog.typeSnapshot.kind, product.catalog.typeSnapshot.kind);
  assert.deepEqual(result.catalog.layouts, product.catalog.layouts);
});

test('only the initial target front panel inherits the authored stack when adding multiple front panels', async () => {
  const {product, target} = fixture();
  const geometry = createProductType('backpack');
  target.kind = geometry.kind;
  target.templateKind = geometry.templateKind;
  target.surfaces = structuredClone(geometry.surfaces);
  const fronts = target.surfaces.filter(surface => surface.views.includes('front'));
  assert.ok(fronts.length > 1, 'fixture exercises multiple panels on the same view');
  const result = await update(product, target);
  const initial = result.catalog.layouts.find(layout => layout.surfaceId === fronts[0].id);
  assert.deepEqual(initial.layers, product.catalog.layouts[0].layers);
  assert.deepEqual(initial.colorArtworks, product.catalog.layouts[0].colorArtworks);
  for (const secondary of fronts.slice(1)) {
    const layout = result.catalog.layouts.find(item => item.surfaceId === secondary.id);
    assert.equal(layout.artworkUrl, '');
    assert.equal(layout.layers, undefined);
    assert.equal(layout.colorArtworks, undefined);
  }
  assertFits(result);
});

test('same-kind surface revision fits rotated authored layers to every retained enabled size while preserving content', async () => {
  const {product, target} = fixture();
  const surface = target.surfaces[0];
  product.catalog.layouts[0].layers[0].rotation = 37;
  product.catalog.layouts[0].layers[1].rotation = -25;
  product.catalog.variants.forEach(variant => {variant.enabled = variant.sizeId !== target.sizes.at(-1).id;});
  const before = structuredClone(product);
  const enabledSizes = [...new Set(product.catalog.variants.filter(variant => variant.enabled).map(variant => variant.sizeId))];
  assert.ok(enabledSizes.length >= 2, 'fixture tests more than selected size');
  target.sizes.find(size => size.id === enabledSizes[0]).surfaceOverrides = {[surface.id]: {widthMm: 180, heightMm: 60}};
  target.sizes.find(size => size.id === enabledSizes[1]).surfaceOverrides = {[surface.id]: {widthMm: 60, heightMm: 180}};
  target.sizes.at(-1).surfaceOverrides = {[surface.id]: {widthMm: 11, heightMm: 11}};
  const result = await update(product, target, {palette: false});
  const layers = result.catalog.layouts[0].layers;
  assert.equal(result.kind, product.kind);
  assert.deepEqual(layers.map(layerContent), before.catalog.layouts[0].layers.map(layerContent));
  assert.notDeepEqual(layers, before.catalog.layouts[0].layers);
  assert.deepEqual(result.catalog.layouts[0].colorArtworks, before.catalog.layouts[0].colorArtworks);
  assert.deepEqual(result.slots, before.slots);
  assert.deepEqual(result.catalog.variants.map(variant => [variant.id, variant.enabled]), before.catalog.variants.map(variant => [variant.id, variant.enabled]));
  assert.deepEqual(product, before);
  assertFits(result);
  const disabled = {...surface, ...target.sizes.at(-1).surfaceOverrides[surface.id]};
  assert.throws(() => assertLayerFits(layers[0], disabled), 'disabled size must not needlessly shrink authored layers');
});

test('surface fitting is stable for already fitting authored layers', async () => {
  const {product, target} = fixture();
  const first = await update(product, target);
  const next = structuredClone(target);
  next.revision++;
  const second = await update(first, next);
  assert.deepEqual(second.catalog.layouts, first.catalog.layouts);
  assert.deepEqual(first.catalog.layouts[0].layers, product.catalog.layouts[0].layers);
});


test('all-disabled palette removal fits to the replacement selected size rather than the removed size', async () => {
  const {product, target} = fixture();
  const removed = product.catalog.selectedSizeId;
  product.catalog.variants.forEach(variant => {variant.enabled = false;});
  const before = structuredClone(product);
  target.sizes = target.sizes.filter(size => size.id !== removed);
  target.combinations = target.combinations.filter(combination => combination.sizeId !== removed);
  const replacement = target.sizes[0];
  replacement.surfaceOverrides = {[target.surfaces[0].id]: {widthMm: 20, heightMm: 20}};
  const result = await update(product, target);
  assert.equal(result.catalog.selectedSizeId, replacement.id);
  assert.ok(result.catalog.variants.every(variant => !variant.enabled));
  assert.deepEqual(result.catalog.layouts[0].layers.map(layerContent), before.catalog.layouts[0].layers.map(layerContent));
  assert.notDeepEqual(result.catalog.layouts[0].layers, before.catalog.layouts[0].layers);
  assert.deepEqual(product, before);
  assertFits(result);
});
