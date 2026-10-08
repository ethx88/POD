import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createProductType, validateProductType} from '../shared/catalog.mjs';
import {defaultPrintZone, resolveSurfaceZone} from '../shared/print-layout.mjs';
import {PRODUCT_SURFACES} from '../src/lib/product-surfaces.mjs';

// The stacked feature branch supports multiple independent panels per view.
const probe = createProductType('tshirt');
probe.surfaces[0].views.push('back');
let multiplePanels = true;
try { validateProductType(probe); } catch { multiplePanels = false; }

const text = readFileSync(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const SAMPLE_PLACEMENT = Function(`return (${ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]).find(node => node.name.getText(ast) === 'SAMPLE_PLACEMENT').initializer.getText(ast)});`)();
function harness(source) {
  const names = ['typePreviewCatalog', 'surfaceView', 'surfaceZone', 'SurfacesTab'], declarations = [], components = new Set();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) declarations.push(node.getText(ast));
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {const name = node.tagName.getText(ast); if (/^[A-Z]\w*$/.test(name)) components.add(name);}
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.equal(declarations.length, names.length);
  const bindings = {SAMPLE_PLACEMENT,
    ...Object.fromEntries([...components].map(name => [name, name])), PRODUCT_SURFACES, defaultPrintZone, resolveSurfaceZone,
    React: {createElement(type, props, ...children) {return {type: typeof type === 'function' ? type.name : type, props: {...props, children}};}},
    useState: initial => [initial, () => {}], useMemo: recipe => recipe(), useCallback: callback => callback, uid: () => 'new-surface',
  };
  const compiled = ts.transpileModule(`${declarations.join('\n')}\nreturn {${names.join(',')}};`, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  const render = Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
  let draft = structuredClone(source), mutations = 0, selected = draft.surfaces[0]?.id ?? '';
  const notices = [];
  return {get draft() {return draft;}, get mutations() {return mutations;}, notices,
    controls() {
      const tree = render.SurfacesTab({draft, selectedId: selected, setSelectedId: value => {selected = value;}, previewColor: '#123456',
        update(recipe) {mutations++; draft = recipe(draft);}, notify(...notice) {notices.push(notice);}});
      const buttons = elements(tree, 'button');
      return {add: buttons.find(button => button.props.className === 'pt-add-surface'), front: buttons.find(button => button.props.key === 'front' && Object.hasOwn(button.props, 'aria-pressed')), back: buttons.find(button => button.props.key === 'back' && Object.hasOwn(button.props, 'aria-pressed'))};
    },
  };
}
function elements(tree, type) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(child => elements(child, type));
  return [...(tree.type === type ? [tree] : []), ...elements(tree.props?.children, type)];
}

test('toggling the back view onto an existing front owner is disabled and callback guarded', {skip: multiplePanels ? 'Single-owner contract applies to the base branch' : false}, () => {
  const source = createProductType('tshirt'), before = structuredClone(source), state = harness(source);
  const back = state.controls().back;
  assert.equal(back.props.disabled, true); assert.match(back.props.title, /đã thuộc vùng in khác/);
  back.props.onClick();
  assert.equal(state.mutations, 0); assert.deepEqual(state.draft, before); assert.deepEqual(source, before);
  assert.equal(state.notices[0][1].error, true); validateProductType(state.draft);
});

test('adding a third surface or another wrap owner cannot create duplicate front/back views', {skip: multiplePanels ? 'Single-owner contract applies to the base branch' : false}, () => {
  for (const kind of ['tshirt', 'mug']) {
    const source = createProductType(kind), state = harness(source), add = state.controls().add;
    assert.equal(add.props.disabled, true, kind); assert.match(add.props.title, /mỗi góc xem chỉ dùng cho một vùng in/);
    add.props.onClick(); assert.equal(state.mutations, 0); assert.deepEqual(state.draft, source);
    validateProductType(state.draft);
  }
});

test('a free back view can be assigned to a new surface, then adding further surfaces is disabled', {skip: multiplePanels ? 'Single-owner contract applies to the base branch' : false}, () => {
  const source = createProductType('tshirt'); source.surfaces = [source.surfaces[0]];
  const state = harness(source), add = state.controls().add;
  assert.equal(add.props.disabled, false); add.props.onClick();
  assert.equal(state.mutations, 1); assert.deepEqual(state.draft.surfaces[1].views, ['back']);
  validateProductType(JSON.parse(JSON.stringify(state.draft)));
  const controls = state.controls();
  assert.equal(controls.add.props.disabled, true); assert.equal(controls.front.props.disabled, true, 'new back owner cannot steal the front');
  controls.add.props.onClick(); controls.front.props.onClick();
  assert.equal(state.mutations, 1); validateProductType(state.draft);
});

test('a free view can join the current surface and prevents a duplicate add', {skip: multiplePanels ? 'Single-owner contract applies to the base branch' : false}, () => {
  const source = createProductType('tshirt'); source.surfaces = [source.surfaces[0]];
  const state = harness(source), back = state.controls().back;
  assert.equal(back.props.disabled, false); back.props.onClick();
  assert.deepEqual(state.draft.surfaces[0].views, ['front', 'back']); validateProductType(state.draft);
  assert.equal(state.controls().add.props.disabled, true);
});

test('an existing duplicated view can be removed to repair a saved type', {skip: multiplePanels ? 'Single-owner contract applies to the base branch' : false}, () => {
  const source = createProductType('tshirt'); source.surfaces[0].views.push('back');
  assert.throws(() => validateProductType(source), /Each view must belong/);
  const state = harness(source), back = state.controls().back;
  assert.equal(back.props.disabled, false, 'the current duplicate remains removable'); back.props.onClick();
  assert.deepEqual(state.draft.surfaces[0].views, ['front']); assert.deepEqual(state.draft.surfaces[1].views, ['back']);
  assert.equal(state.mutations, 1); validateProductType(state.draft);
});

test('unsupported runtime back restrictions keep priority and callbacks leave the type clean', () => {
  const source = createProductType('mousepad'), state = harness(source), controls = state.controls();
  assert.equal(controls.add.props.disabled, true); assert.equal(controls.back.props.disabled, true);
  assert.match(controls.add.props.title, /không hỗ trợ in mặt sau/); assert.match(controls.back.props.title, /không hỗ trợ in mặt sau/);
  controls.add.props.onClick(); controls.back.props.onClick();
  assert.equal(state.mutations, 0); assert.deepEqual(state.draft, source); validateProductType(state.draft);
});

test('multi-panel catalog editor retains additional same-view surfaces', {skip: !multiplePanels}, () => {
  const source = createProductType('backpack'), before = structuredClone(source), state = harness(source);
  validateProductType(source);
  assert.equal(source.surfaces.filter(surface => surface.views.includes('front')).length, 2);
  assert.equal(state.controls().add.props.disabled, false);
  state.controls().add.props.onClick();
  assert.equal(state.draft.surfaces.length, source.surfaces.length + 1);
  const front = state.controls().front;
  assert.equal(front.props.disabled, false); front.props.onClick();
  assert.throws(() => validateProductType(state.draft), /Print panel budget: at most two surfaces may share the front view/);
  assert.equal(state.draft.surfaces.filter(surface => surface.views.includes('front')).length, 3);
  assert.deepEqual(source, before);
  assert.deepEqual(source.surfaces, state.draft.surfaces.slice(0, source.surfaces.length));
});
