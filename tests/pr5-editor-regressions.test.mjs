import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface} from '../shared/print-layout.mjs';

// Execute the actual component callbacks with controlled state and I/O.
function callback(file, name, bindings) {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name && ts.isCallExpression(node.initializer)) {
      expression = node.initializer.arguments[0].getText(source);
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) expression = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(expression, `component callback ${name} exists`);
  const code = ts.transpileModule(`const result = ${expression};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}

function customizeHarness() {
  let current = {id: 'product', revision: 1, status: 'synced', slots: [{id: 'slot', label: 'Name'}]};
  let serverRevision = 1;
  const submissions = [];
  const calls = [];
  const notices = [];
  const controls = {saveError: false, downstreamError: false, duringSave: null};
  const busyRef = {current: false};
  return {
    get current() { return current; }, submissions, calls, notices, controls,
    action(name, ...args) {
      const preview = callback('../src/pages/Customize.tsx', 'customizationArtwork', {
        constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface,
      })(current);
      return callback('../src/pages/Customize.tsx', name, {
        preview,
        product: current, slots: current.slots, storeId: 'store', busyRef,
        setBusy() {}, setPublished() {},
        setDraft(update) { current = typeof update === 'function' ? update(current) : update; },
        async saveRecord(collection, value) {
          submissions.push(value);
          if (controls.saveError) throw new Error('save failed');
          assert.equal(value.revision, serverRevision, 'every request uses the current server revision');
          controls.duringSave?.(() => { current = {...current, slots: [{id: 'slot', label: 'Edited while saving'}]}; });
          return {...value, revision: ++serverRevision};
        },
        async api(url) {
          calls.push(url);
          if (controls.downstreamError) throw new Error('publish failed');
          return {url: '/preview', mode: 'remote'};
        },
        studio: {async refresh() {}, notify(...notice) { notices.push(notice); }},
      })(...args);
    },
  };
}

test('Customize save, preview and attach reuse every server-returned revision', async () => {
  const harness = customizeHarness();
  await harness.action('save');
  await harness.action('save', true);
  await harness.action('attachToShopify');
  await harness.action('save');
  assert.deepEqual(harness.submissions.map((item) => item.revision), [1, 2, 3, 4]);
  assert.equal(harness.current.revision, 5);
  assert.equal(harness.calls.length, 2);
});

test('downstream preview or attach failure retains the saved revision for retry', async () => {
  for (const action of ['save', 'attachToShopify']) {
    const harness = customizeHarness();
    harness.controls.downstreamError = true;
    await harness.action(action, true);
    assert.equal(harness.current.revision, 2);
    assert.equal(harness.notices.at(-1)[1].error, true);
    harness.controls.downstreamError = false;
    await harness.action(action, true);
    assert.equal(harness.current.revision, 3);
  }
});

test('save failure preserves draft, while successful save preserves in-flight slot edits', async () => {
  const harness = customizeHarness();
  const original = harness.current;
  harness.controls.saveError = true;
  await harness.action('save');
  assert.equal(harness.current, original);
  harness.controls.saveError = false;
  harness.controls.duringSave = (edit) => edit();
  await harness.action('save');
  assert.equal(harness.current.revision, 2);
  assert.equal(harness.current.slots[0].label, 'Edited while saving');
  harness.controls.duringSave = null;
  await harness.action('save');
  assert.equal(harness.submissions.at(-1).slots[0].label, 'Edited while saving');
});

test('Customize deletion undo preserves the latest saved revision and subsequent slot edits', () => {
  const removed = {id: 'removed', label: 'Deleted'};
  const product = {id: 'product', revision: 1, slots: [removed]};
  let current = product;
  let undo;
  const busyRef = {current: false};
  callback('../src/pages/Customize.tsx', 'removeSlot', {
    product, slots: product.slots, busyRef,
    setDraft(update) { current = typeof update === 'function' ? update(current) : update; },
    setSlotId() {}, setPublished() {},
    studio: {notify(message, options) { undo = options.undo; }},
  })(removed);
  current = {...current, revision: 2, slots: [{id: 'added', label: 'Added after saving'}]};
  undo();
  assert.equal(current.revision, 2);
  assert.deepEqual(current.slots.map((slot) => slot.id), ['added', 'removed']);
});

function layerHarness(layers) {
  const writes = [];
  let sideEffects = 0;
  const bindings = {
    layers, printAspect: 1, selectedId: layers[0].id,
    fitLayer: (layer) => layer,
    writeLayers: (...args) => writes.push(args),
    setSelectedId() { sideEffects++; }, setUndoDelete() { sideEffects++; },
    undoTimerRef: {current: 0}, window: {clearTimeout() {}, setTimeout() { sideEffects++; }},
    crypto: {randomUUID: () => 'copy'},
  };
  return {writes, get sideEffects() { return sideEffects; }, action(name, ...args) {
    return callback('../src/editor/ProductEditor.tsx', name, bindings)(...args);
  }};
}
const locked = {id: 'locked', locked: true, x: .2, name: 'Text', text: 'Original', visible: true};
const open = {id: 'open', locked: false, x: .3, name: 'Image'};

test('locked layers reject text, geometry, visibility, mixed unlock patches, deletion and duplication', () => {
  const harness = layerHarness([locked, open]);
  for (const patch of [{text: 'Changed'}, {x: .5}, {visible: false}, {locked: false, text: 'Changed'}]) {
    harness.action('patchLayer', locked.id, patch);
  }
  harness.action('removeLayer', locked.id);
  harness.action('duplicateLayer', locked.id);
  assert.equal(harness.writes.length, 0, 'rejected edits never enter the history/dirty write path');
  assert.equal(harness.sideEffects, 0, 'rejected removal preserves selection and undo state');
  harness.action('patchLayer', locked.id, {locked: false});
  assert.equal(harness.writes.length, 1);
  assert.equal(harness.writes[0][0][0].locked, false);
});

test('reordering cannot move a locked layer or swap an unlocked layer across it', () => {
  const harness = layerHarness([locked, open, {...open, id: 'other'}]);
  harness.action('moveLayer', locked.id, 1);
  harness.action('moveLayer', open.id, -1);
  assert.equal(harness.writes.length, 0);
  harness.action('moveLayer', open.id, 1);
  assert.deepEqual(harness.writes[0][0].map((item) => item.id), ['locked', 'other', 'open']);
});

test('unlocked layers remain editable, removable and duplicable', () => {
  const harness = layerHarness([open]);
  harness.action('patchLayer', open.id, {x: .5});
  harness.action('duplicateLayer', open.id);
  harness.action('removeLayer', open.id);
  assert.equal(harness.writes[0][0][0].x, .5);
  assert.equal(harness.writes[1][0][1].id, 'copy');
  assert.deepEqual(harness.writes[2][0], []);
});
