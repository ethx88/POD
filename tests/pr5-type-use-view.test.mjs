import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createProductType, validateProductType} from '../shared/catalog.mjs';
import {defaultPrintZone, resolveSurfaceZone, resolveSurfaceProjection} from '../shared/print-layout.mjs';
import {PRODUCT_SURFACES} from '../src/lib/product-surfaces.mjs';

const text = readFileSync(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const SAMPLE_PLACEMENT = Function(`return (${ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]).find(node => node.name.getText(ast) === 'SAMPLE_PLACEMENT').initializer.getText(ast)});`)();
function declarations(names) {
  const found = [];
  function visit(node) {if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) found.push(node.getText(ast)); ts.forEachChild(node, visit);}
  visit(ast);
  assert.equal(found.length, names.length);
  return found.join('\n');
}
function instantiate(names, bindings) {
  const compiled = ts.transpileModule(`${declarations(names)}\nreturn {${names.join(',')}};`, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  return Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
}
function harness(failure = '') {
  let draft = createProductType('tshirt', 'edited-type', 'Unsaved title');
  draft.status = 'ready'; draft.sizes[0].price = 39;
  const initial = structuredClone(draft), events = [], notices = [];
  let dirty = true, conflict = false, revision = 1;
  const action = instantiate(['save', 'useTemplate'], {
    draft, baseRevision: 1, dirty: true, saving: false, savingRef: {current:false}, generationRef: {current:0}, activeTypeRef: {current:draft.id}, clone: structuredClone,
    setSaving() {}, setDraft(value) {draft = typeof value === 'function' ? value(draft) : value;}, setBaseRevision(value) {revision = value;},
    setDirty(value) {dirty = value;}, setConflict(value) {conflict = value;},
    async saveRecord(collection, value) {
      events.push(['save', collection, value]);
      if (failure === 'save') throw new Error('revision conflict');
      validateProductType(value);
      return {...value, revision: 2};
    },
    studio: {async refresh() {events.push(['refresh-start']); await Promise.resolve(); if (failure === 'refresh') throw new Error('refresh failed'); events.push(['refresh-complete']);}, notify(...notice) {notices.push(notice);}},
    onUse(id) {events.push(['use', id, draft.revision]);},
  });
  return {action, initial, events, notices, get draft() {return draft;}, get dirty() {return dirty;}, get conflict() {return conflict;}, get revision() {return revision;}};
}

test('Use template saves current edits with the revision, completes refresh, then navigates', async () => {
  const state = harness();
  await state.action.useTemplate();
  assert.deepEqual(state.events.map(event => event[0]), ['save', 'refresh-start', 'refresh-complete', 'use']);
  const submitted = state.events[0][2];
  assert.equal(submitted.title, 'Unsaved title'); assert.equal(submitted.sizes[0].price, 39); assert.equal(submitted.revision, 1);
  assert.deepEqual(state.events.at(-1), ['use', 'edited-type', 2]);
  assert.equal(state.dirty, false); assert.equal(state.revision, 2);
});

test('Use template never navigates after save or refresh failure', async () => {
  for (const failure of ['save', 'refresh']) {
    const state = harness(failure);
    await state.action.useTemplate();
    assert.equal(state.events.some(event => event[0] === 'use'), false);
    assert.equal(state.notices.at(-1)[1].error, true);
    if (failure === 'save') {assert.deepEqual(state.draft, state.initial); assert.equal(state.dirty, true); assert.equal(state.conflict, true);}
    else {assert.equal(state.draft.revision, 2); assert.equal(state.revision, 2);}
  }
});

test('Use template rejects an in-flight save, unavailable action or non-ready template', async () => {
  for (const patch of [{savingRef: {current:true}}, {onUse: undefined}, {draft: {...createProductType('tshirt'), status: 'draft'}}]) {
    let saveCalls = 0, useCalls = 0;
    const action = instantiate(['useTemplate'], {draft: {...createProductType('tshirt'), status: 'ready'}, dirty: true, saving: false, savingRef: {current:false}, onUse() {useCalls++;}, async save() {saveCalls++; return true;}, ...patch});
    await action.useTemplate(); assert.equal(saveCalls, 0); assert.equal(useCalls, 0);
  }
});

function renderHarness() {
  const components = new Set();
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(ast); if (/^[A-Z]\w*$/.test(name)) components.add(name);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const bindings = Object.fromEntries([...components].map(name => [name, name]));
  return instantiate(['typePreviewCatalog', 'surfaceView', 'surfaceZone', 'SurfacesTab', 'ZoneStage', 'MockupsTab'], {
    ...bindings, PRODUCT_SURFACES,
    React: {createElement(type, props, ...children) {return {type: typeof type === 'function' ? type.name : type, props: {...props, children}};}},
    useState: initial => [initial, () => {}], useMemo: recipe => recipe(), useCallback: callback => callback, useRef: () => ({current: null}), useEffect() {},
    useDisplaySettings: () => ({snapPx: 8}), resolveSurfaceZone, resolveSurfaceProjection, defaultPrintZone,
    SAMPLE_PLACEMENT, SAMPLE_ARTWORK: 'sample-artwork', HANDLES: [],
  });
}
function elements(tree, type) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(child => elements(child, type));
  return [...(tree.type === type ? [tree] : []), ...elements(tree.props?.children, type)];
}

test('back-only surface uses the back template and its unchanged zone in both tabs', () => {
  const render = renderHarness();
  const draft = createProductType('tshirt');
  draft.surfaces = [{...draft.surfaces[1], zone: [.22, .24, .7, .71]}];
  const before = structuredClone(draft);
  const surfaces = render.SurfacesTab({draft, update() {throw new Error('preview must not recalibrate');}, previewColor: '#123456', selectedId: draft.surfaces[0].id, setSelectedId() {}, notify() {}});
  const stage = elements(surfaces, 'ZoneStage')[0];
  assert.equal(stage.props.view, 'back'); assert.deepEqual(stage.props.zone, draft.surfaces[0].zone);
  const stagePreview = elements(render.ZoneStage(stage.props), 'ProductPreview')[0];
  assert.equal(stagePreview.props.view, 'back'); assert.equal(stagePreview.props.kind, draft.templateKind);
  const mockupPreviews = elements(render.MockupsTab({draft}), 'ProductPreview');
  assert.equal(mockupPreviews.length, draft.colors.length);
  for (const preview of mockupPreviews) {assert.equal(preview.props.view, 'back'); assert.equal(preview.props.surfaceId, draft.surfaces[0].id); assert.deepEqual(preview.props.catalog.typeSnapshot.surfaces, draft.surfaces);}
  assert.deepEqual(draft, before);
});

test('front and shared front/back surfaces retain front preview without modifying calibration', () => {
  const render = renderHarness();
  const draft = createProductType('mug');
  const before = structuredClone(draft);
  assert.equal(render.surfaceView(draft.surfaces[0]), 'front');
  for (const preview of elements(render.MockupsTab({draft}), 'ProductPreview')) assert.equal(preview.props.view, 'front');
  assert.deepEqual(draft, before);
});


test('the rendered Use button invokes the save workflow and is disabled during saving', async () => {
  let button;
  function visit(node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === 'button' && node.children.some(child => ts.isJsxText(child) && child.text.includes('Dùng mẫu này'))) button = node;
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(button);
  const props = button.openingElement.attributes.properties;
  const click = props.find(prop => prop.name?.getText(ast) === 'onClick').initializer.expression;
  const disabled = props.find(prop => prop.name?.getText(ast) === 'disabled').initializer.expression;
  const state = harness();
  const evaluate = (expression, bindings) => Function(...Object.keys(bindings), ts.transpileModule(`return (${expression.getText(ast)});`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText)(...Object.values(bindings));
  evaluate(click, {useTemplate: state.action.useTemplate})();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.events.at(-1)[0], 'use');
  assert.equal(evaluate(disabled, {draft: {status: 'ready'}, saving: true}), true);
  assert.equal(evaluate(disabled, {draft: {status: 'ready'}, saving: false}), false);
});
