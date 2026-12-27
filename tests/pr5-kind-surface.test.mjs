import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createCatalogProduct, createProductType, validateProductType} from '../shared/catalog.mjs';
import {PRODUCT_KINDS} from '../shared/product-kinds.mjs';
import {PRODUCT_LABELS} from '../shared/types.ts';
import {defaultPrintZone, fitLayerToSurfaces, resolveSurfaceZone} from '../shared/print-layout.mjs';
import {createCalendarLayers} from '../shared/calendar.mjs';
import {PRODUCT_SURFACES} from '../src/lib/product-surfaces.mjs';

const text = readFileSync(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const SAMPLE_PLACEMENT = Function(`return (${ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]).find(node => node.name.getText(ast) === 'SAMPLE_PLACEMENT').initializer.getText(ast)});`)();
function renderers() {
  const names = ['typePreviewCatalog', 'metadataText', 'surfaceView', 'surfaceZone', 'InfoTab', 'SurfacesTab'], declarations = [], components = new Set();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) declarations.push(node.getText(ast));
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {const name = node.tagName.getText(ast); if (/^[A-Z]\w*$/.test(name)) components.add(name);}
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.equal(declarations.length, names.length);
  const samples = ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
    .filter(node => ['SAMPLE_ARTWORK', 'STRAP_SAMPLE'].includes(node.name.getText(ast)));
  const bindings = {SAMPLE_PLACEMENT,
    ...Object.fromEntries(samples.map(node => [node.name.getText(ast), Function(`return (${node.initializer.getText(ast)});`)()])),
    ...Object.fromEntries([...components].map(name => [name, name])),
    PRODUCT_SURFACES, PRODUCT_LABELS, KINDS: Object.keys(PRODUCT_LABELS), clone: structuredClone, createProductType, createCalendarLayers, defaultPrintZone, fitLayerToSurfaces, resolveSurfaceZone,
    React: {createElement(type, props, ...children) {return {type: typeof type === 'function' ? type.name : type, props: {...props, children}};}},
    useState: initial => [initial, () => {}], useMemo: recipe => recipe(), useCallback: callback => callback,
    uid: () => 'new-surface',
  };
  const compiled = ts.transpileModule(`${declarations.join('\n')}\nreturn {${names.join(',')}};`, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  return Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
}
function elements(tree, type) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(child => elements(child, type));
  return [...(tree.type === type ? [tree] : []), ...elements(tree.props?.children, type)];
}
function harness(initial) {
  let draft = structuredClone(initial), mutations = 0, selectedId = 'removed-old-surface';
  const notices = [], render = renderers();
  const update = recipe => {mutations++; draft = recipe(draft);};
  const notify = (...notice) => notices.push(notice);
  return {get draft() {return draft;}, get mutations() {return mutations;}, notices,
    kind(kind) {
      const tree = render.InfoTab({draft, issues: [], update, notify});
      const control = elements(tree, 'select').find(element => element.props.value === draft.kind);
      assert.ok(control); assert.ok(elements(control, 'option').some(option => option.props.value === kind)); control.props.onChange({target: {value: kind}});
    },
    surfaces() {return render.SurfacesTab({draft, update, notify, selectedId, setSelectedId: value => {selectedId = value;}, previewColor: '#123456'});},
  };
}

test('changing tshirt to mug replaces all physical geometry, clears overrides and leaves saved products untouched', () => {
  const source = createProductType('tshirt', 'my-type', 'My type');
  const product = createCatalogProduct(source, {id: 'design', title: 'Design', imageUrl: '/assets/original'}, {id: 'product'});
  const savedProduct = structuredClone(product);
  source.surfaces = source.surfaces.map(surface => ({...surface, widthMm: 700, heightMm: 800, dpi: 72, safeInsetMm: 12}));
  source.sizes[0].surfaceOverrides = {front: {widthMm: 400, heightMm: 500}, back: {widthMm: 600, heightMm: 700}};
  const savedType = structuredClone(source), state = harness(source);
  state.kind('mug');
  assert.deepEqual(state.draft.surfaces, createProductType('mug', source.id).surfaces);
  assert.deepEqual(state.draft.surfaces[0], {id: 'wrap', name: 'Quanh thân', kind: 'wrap', widthMm: 220, heightMm: 95, dpi: 300, safeInsetMm: 5, handleGapMm: 20, views: ['front', 'back']});
  assert.equal(state.draft.kind, 'mug'); assert.equal(state.draft.templateKind, 'mug');
  for (const size of state.draft.sizes) assert.equal(Object.hasOwn(size, 'surfaceOverrides'), false);
  assert.deepEqual(state.draft.colors, source.colors); assert.deepEqual(state.draft.combinations, source.combinations);
  assert.deepEqual(state.draft.sizes.map(size => size.price), source.sizes.map(size => size.price));
  assert.equal(state.draft.revision, source.revision); assert.equal(state.draft.id, source.id); assert.equal(state.mutations, 1);
  validateProductType(JSON.parse(JSON.stringify(state.draft)));
  assert.deepEqual(source, savedType); assert.deepEqual(product, savedProduct);
  const stage = elements(state.surfaces(), 'ZoneStage')[0];
  assert.equal(stage.props.kind, 'mug'); assert.equal(stage.props.widthMm, 220); assert.equal(stage.props.heightMm, 95); assert.equal(stage.props.view, 'front');
});

test('mug to tshirt and back restores target defaults without stale wrap overrides or state leaking into saved data', () => {
  const source = createProductType('mug', 'my-type');
  source.sizes[0].surfaceOverrides = {wrap: {widthMm: 400, heightMm: 120}};
  source.surfaces[0].handleGapMm = 50;
  const state = harness(source);
  state.kind('tshirt');
  assert.deepEqual(state.draft.surfaces, createProductType('tshirt', source.id).surfaces);
  assert.equal(state.draft.surfaces.every(surface => surface.kind === 'flat' && surface.handleGapMm === 0), true);
  validateProductType(JSON.parse(JSON.stringify(state.draft)));
  state.kind('mug');
  assert.deepEqual(state.draft.surfaces, createProductType('mug', source.id).surfaces);
  assert.equal(Object.hasOwn(state.draft.sizes[0], 'surfaceOverrides'), false);
  validateProductType(JSON.parse(JSON.stringify(state.draft)));
  state.kind('mug'); assert.equal(state.mutations, 2, 'selecting the same kind leaves edited geometry alone');
  assert.equal(source.surfaces[0].handleGapMm, 50); assert.ok(source.sizes[0].surfaceOverrides.wrap);
});

test('back controls are disabled for nonprintable backs and guarded callbacks do not dirty the draft', () => {
  const blocked = Object.entries(PRODUCT_SURFACES).filter(([, views]) => views.back?.preserveSourceColor).map(([kind]) => kind).sort();
  assert.deepEqual(blocked, ['bath-mat', 'canvas', 'doormat', 'garden-kneeling-pad', 'mousepad', 'pet-food-mat', 'picnic-blanket', 'wall-clock', 'yoga-mat']);
  for (const kind of [...blocked, 'sleep-mask', 'saddle-cover', 'slide-sandals']) {
    const source = createProductType(kind), before = structuredClone(source), state = harness(source);
    const tree = state.surfaces();
    const add = elements(tree, 'button').find(button => button.props.className === 'pt-add-surface');
    const back = elements(tree, 'button').find(button => button.props.key === 'back');
    assert.equal(add.props.disabled, true, kind); assert.equal(back.props.disabled, true, kind);
    assert.match(add.props.title, /không hỗ trợ in mặt sau/); assert.match(back.props.title, /không hỗ trợ in mặt sau/);
    add.props.onClick(); back.props.onClick();
    assert.equal(state.mutations, 0); assert.deepEqual(state.draft, before);
    assert.equal(state.notices.length, 2); assert.ok(state.notices.every(([, options]) => options.error));
    validateProductType(JSON.parse(JSON.stringify(state.draft)));
  }
});

test('unsupported kind or templateKind both block back, while printable backs still work', () => {
  for (const patch of [{kind: 'mousepad', templateKind: 'tshirt'}, {kind: 'tshirt', templateKind: 'canvas'}]) {
    const source = createProductType('tshirt'); source.surfaces = [source.surfaces[0]]; Object.assign(source, patch);
    const state = harness(source), tree = state.surfaces();
    const back = elements(tree, 'button').find(button => button.props.key === 'back');
    assert.equal(back.props.disabled, true); back.props.onClick(); assert.equal(state.mutations, 0);
  }
  const source = createProductType('tshirt'); source.surfaces = [source.surfaces[0]];
  const state = harness(source), tree = state.surfaces();
  const add = elements(tree, 'button').find(button => button.props.className === 'pt-add-surface');
  assert.equal(add.props.disabled, false); add.props.onClick();
  assert.deepEqual(state.draft.surfaces[1].views, ['back']); validateProductType(state.draft);
});


test('empty front-only drafts can recover a front surface and unsupported existing back can be removed', () => {
  const empty = createProductType('mousepad'); empty.surfaces = [];
  const state = harness(empty), tree = state.surfaces();
  const recovery = elements(tree, 'Empty')[0];
  assert.ok(recovery); recovery.props.onAction();
  assert.deepEqual(state.draft.surfaces[0].views, ['front']); validateProductType(state.draft);
  const legacy = createProductType('canvas'); legacy.surfaces[0].views = ['front', 'back'];
  const cleanup = harness(legacy), controls = cleanup.surfaces();
  const back = elements(controls, 'button').find(button => button.props.key === 'back');
  assert.equal(back.props.disabled, false, 'removing an unsupported saved back remains possible');
  back.props.onClick(); assert.deepEqual(cleanup.draft.surfaces[0].views, ['front']); validateProductType(cleanup.draft);
});


test('calendar kind reset preserves the year and exactly thirteen protected pages through a roundtrip', () => {
  const state = harness(createProductType('tshirt'));
  state.kind('calendar');
  const defaults = createProductType('calendar');
  assert.equal(state.draft.calendarYear, defaults.calendarYear);
  assert.deepEqual(state.draft.surfaces, defaults.surfaces);
  assert.equal(state.draft.surfaces.length, 13);
  validateProductType(JSON.parse(JSON.stringify(state.draft)));
  const controls = state.surfaces();
  assert.equal(elements(controls, 'button').some(button => button.props.className === 'pt-add-surface'), false);
  assert.equal(elements(controls, 'button').some(button => button.props.key === 'back'), false);
  assert.equal(elements(controls, 'button').some(button => button.props.className === 'button danger-outline small'), false);
  const mode = elements(controls, 'select').find(control => control.props.value === state.draft.surfaces[0].kind);
  assert.equal(mode.props.disabled, true);
  const names = ['addSurface', 'removeSurface', 'toggleView'], declarations = [];
  function visit(node) {if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) declarations.push(node.getText(ast)); ts.forEachChild(node, visit);}
  visit(ast); assert.equal(declarations.length, 3);
  const bindings = {draft: state.draft, surface: state.draft.surfaces[0], notify() {}, update() {throw new Error('Calendar pages cannot be added, removed or reassigned');}};
  const compiled = ts.transpileModule(`${declarations.join('\n')}\nreturn {${names.join(',')}};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  const callbacks = Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
  callbacks.addSurface(); callbacks.removeSurface(); callbacks.toggleView('back');
  assert.equal(state.draft.surfaces.length, 13);
  state.kind('mug'); assert.equal(state.draft.calendarYear, undefined);
  assert.deepEqual(state.draft.surfaces, createProductType('mug').surfaces);
  validateProductType(JSON.parse(JSON.stringify(state.draft)));
});

test('selecting the key rack loads its front plaque without stale shirt surfaces', () => {
  const state = harness(createProductType('tshirt', 'entryway'));
  state.kind('key-rack');
  const type = validateProductType(JSON.parse(JSON.stringify(state.draft)));
  assert.equal(type.templateKind, 'key-rack');
  assert.deepEqual(type.surfaces.map(s => [s.views, s.widthMm, s.heightMm, s.safeInsetMm]), [[['front'], 240, 60, 5]]);
  const stage = elements(state.surfaces(), 'ZoneStage')[0];
  assert.equal(stage.props.kind, 'key-rack');
  assert.equal(stage.props.view, 'front');
});

test('selecting the satin sleep mask replaces wrap geometry with one front panel above the nose', () => {
  const state = harness(createProductType('mug'));
  state.kind('sleep-mask');
  validateProductType(state.draft);
  const stage = elements(state.surfaces(), 'ZoneStage')[0];
  assert.equal(stage.props.kind, 'sleep-mask');
  assert.equal(stage.props.view, 'front');
  assert.deepEqual([stage.props.widthMm, stage.props.heightMm], [144, 36]);
  assert.equal(state.draft.surfaces.length, 1);
  assert.equal(PRODUCT_SURFACES['sleep-mask'].back.preserveSourceColor, false);
});

test('every registered kind can be selected and opens its own calibrated surface editor', () => {
  assert.equal(PRODUCT_KINDS.length, 51);
  assert.deepEqual(Object.keys(PRODUCT_LABELS).sort(), [...PRODUCT_KINDS].sort());
  for (const kind of PRODUCT_KINDS) {
    const state = harness(createProductType(kind === 'tshirt' ? 'mug' : 'tshirt'));
    state.kind(kind);
    assert.equal(state.draft.templateKind, kind);
    assert.deepEqual(state.draft.surfaces, createProductType(kind).surfaces, kind);
    validateProductType(state.draft);
    assert.equal(elements(state.surfaces(), 'ZoneStage')[0].props.kind, kind);
  }
});
