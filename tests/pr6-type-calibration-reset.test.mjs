import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createProductType, validateProductType} from '../shared/catalog.mjs';
import {defaultPrintZone, fitLayerToSurfaces, resolveSurfaceZone, zoneToQuad} from '../shared/print-layout.mjs';
import {createCalendarLayers} from '../shared/calendar.mjs';
import {PRODUCT_SURFACES, mapArtworkPoint} from '../src/lib/product-surfaces.mjs';

const text = readFileSync(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const SAMPLE_PLACEMENT = Function(`return (${ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]).find(node => node.name.getText(ast) === 'SAMPLE_PLACEMENT').initializer.getText(ast)});`)();
function harness(source, selectedId = source.surfaces[0].id) {
  const names = ['typePreviewCatalog', 'surfaceView', 'surfaceZone', 'SurfacesTab'], functions = [], components = new Set();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) functions.push(node.getText(ast));
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {const name = node.tagName.getText(ast); if (/^[A-Z]\w*$/.test(name)) components.add(name);}
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.equal(functions.length, names.length);
  const samples = ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
    .filter(node => ['SAMPLE_ARTWORK', 'STRAP_SAMPLE'].includes(node.name.getText(ast)));
  const bindings = {SAMPLE_PLACEMENT,
    ...Object.fromEntries(samples.map(node => [node.name.getText(ast), Function(`return (${node.initializer.getText(ast)});`)()])), createCalendarLayers, fitLayerToSurfaces, ...Object.fromEntries([...components].map(name => [name, name])), createProductType, defaultPrintZone, resolveSurfaceZone, PRODUCT_SURFACES,
    React: {createElement(type, props, ...children) {return {type: typeof type === 'function' ? type.name : type, props: {...props, children}};}},
    useState: initial => [initial, () => {}], useMemo: recipe => recipe(), useCallback: callback => callback,
  };
  const compiled = ts.transpileModule(`${functions.join('\n')}\nreturn SurfacesTab;`, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  const render = Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
  let draft = structuredClone(source), mutations = 0;
  return {get draft() {return draft;}, get mutations() {return mutations;},
    controls() {
      const tree = render({draft, selectedId, setSelectedId() {}, notify() {}, previewColor: '#123456', update(recipe) {mutations++; draft = recipe(draft);}});
      return {reset: elements(tree, 'button').find(button => button.props.children.includes('Đặt lại')), stage: elements(tree, 'ZoneStage')[0]};
    },
  };
}
function elements(tree, type) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(child => elements(child, type));
  return [...(tree.type === type ? [tree] : []), ...elements(tree.props?.children, type)];
}
const customZone = [.1, .2, .7, .9];

test('Reset restores all four native calibration points after manual zone editing, including back views', () => {
  let checked = 0, nonrectangular = 0;
  for (const [kind, views] of Object.entries(PRODUCT_SURFACES)) {
    if (kind === 'calendar' || kind === 'backpack') continue;
    for (const [view, config] of Object.entries(views)) {
      if (config.preserveSourceColor) continue;
      const source = createProductType(kind), before = structuredClone(source);
      source.surfaces = [{...source.surfaces[0], id: 'custom-panel', views: [view], quad: structuredClone(config.quad)}];
      const state = harness(source);
      state.controls().stage.props.onChange(customZone);
      assert.equal(state.draft.surfaces[0].quad, undefined, `${kind}/${view} manual editing removes native projection`);
      assert.deepEqual(state.draft.surfaces[0].zone, customZone);
      state.controls().reset.props.onClick();
      const surface = state.draft.surfaces[0];
      assert.equal(surface.zone, undefined); assert.deepEqual(surface.quad, config.quad, `${kind}/${view} keeps every native point`);
      assert.notEqual(surface.quad, config.quad); assert.notEqual(surface.quad[0], config.quad[0]);
      assert.deepEqual(mapArtworkPoint(surface.quad, .17, .63), mapArtworkPoint(config.quad, .17, .63));
      const bounds = resolveSurfaceZone(surface, kind, view);
      if (JSON.stringify(config.quad) !== JSON.stringify(zoneToQuad(bounds))) {
        nonrectangular++;
        assert.notDeepEqual(mapArtworkPoint(surface.quad, .17, .63), mapArtworkPoint(zoneToQuad(bounds), .17, .63), 'restored projection differs from its bounding rectangle');
      }
      assert.equal(state.mutations, 2);
      if (view === 'back' && ['saddle-cover', 'slide-sandals', 'sleep-mask'].includes(kind)) {
        assert.throws(() => validateProductType(state.draft), /Back print surfaces are unsupported/);
      } else validateProductType(state.draft);
      assert.deepEqual(createProductType(kind).surfaces, before.surfaces, 'registry defaults remain untouched');
      checked++;
    }
  }
  assert.ok(checked >= 30); assert.ok(nonrectangular >= 2);
});

for (const kind of ['backpack', 'slide-sandals']) test(`Reset restores separate ${kind} quads without modifying the other panel`, () => {
  const source = createProductType(kind);
  for (const selected of source.surfaces) {
    const state = harness(source, selected.id), other = source.surfaces.find(surface => surface.id !== selected.id);
    state.controls().stage.props.onChange(customZone);
    state.controls().reset.props.onClick();
    assert.deepEqual(state.draft.surfaces.find(surface => surface.id === selected.id).quad, selected.quad);
    assert.deepEqual(state.draft.surfaces.find(surface => surface.id === other.id), other);
    if (kind === 'backpack') assert.notDeepEqual(selected.quad, PRODUCT_SURFACES.backpack.front.quad, 'panel reset must not expand onto the entire bag');
    validateProductType(state.draft);
  }
});

test('poster and calendar reset preserve the exact factory zone representation', () => {
  for (const kind of ['poster', 'calendar']) {
    const source = createProductType(kind), state = harness(source);
    state.controls().stage.props.onChange(customZone);
    state.controls().reset.props.onClick();
    assert.deepEqual(state.draft.surfaces[0].zone, source.surfaces[0].zone);
    assert.equal(state.draft.surfaces[0].quad, undefined);
    assert.equal(state.draft.surfaces.length, source.surfaces.length); validateProductType(state.draft);
  }
});
