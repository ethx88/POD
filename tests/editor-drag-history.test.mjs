import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Exercise the exact component callbacks with controlled state, as in
// pr5-editor-regressions.test.mjs. Trusted pointer/keyboard coverage belongs
// to the separate React/Chromium component integration fixture.
const source = ts.createSourceFile(
  'ProductEditor.tsx',
  readFileSync(new URL('../src/editor/ProductEditor.tsx', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX,
);
function callback(name, bindings) {
  const found = [];
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name &&
        node.initializer && ts.isCallExpression(node.initializer)) {
      found.push(node.initializer.arguments[0].getText(source));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(found.length, 1, name);
  const code = ts.transpileModule(`const result = ${found[0]};`, {
    compilerOptions: {target: ts.ScriptTarget.ES2022},
  }).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}

const a = {id: 'a', type: 'image', visible: true, locked: false, x: .15, y: .18, width: .22, height: .20, rotation: 0};
const b = {...a, id: 'b', x: .65};
const c = {...a, id: 'c', y: .65, locked: true};
const original = {revision: 1, layers: [a, b, c]};
const redoDraft = {...original, layers: [{...a, x: .25}, b, c]};
function harness({past = [], future = []} = {}) {
  let current = original, selected = a.id, dragging = false, dirty = false, message = 'existing';
  let pastWrites = 0, futureWrites = 0, writes = 0;
  const classes = new Set(), captured = [], cancelled = [];
  const stageRef = {current: {
    getBoundingClientRect: () => ({left: 10, top: 20, width: 500, height: 500}),
    classList: {add: value => classes.add(value), remove: value => classes.delete(value)},
  }};
  const nodeRefs = {current: new Map([[a.id, {style: {}}], [b.id, {style: {}}]])};
  const guideXRef = {current: {style: {opacity: '1'}}}, guideYRef = {current: {style: {opacity: '1'}}};
  const dragRef = {current: null}, rafRef = {current: 0}, localEditGenerationRef = {current: 0};
  const pushHistory = callback('pushHistory', {
    draft: original,
    setPast(updater) { pastWrites++; past = updater(past); },
    setFuture(value) { futureWrites++; future = value; },
  });
  const applyDraft = callback('applyDraft', {
    pushHistory, localEditGenerationRef,
    setDraft(next) { current = next; },
    setDirty(value) { dirty = value; },
    setMessage(value) { message = value; },
  });
  const patchLayer = callback('patchLayer', {
    layers: original.layers, printAspect: 1,
    fitLayer: layer => layer,
    writeLayers(layers, withHistory) { writes++; applyDraft({...current, layers}, withHistory); },
  });
  const setDragging = value => { dragging = value; };
  const begin = callback('beginDrag', {
    stageRef, nodeRefs, dragRef, layers: original.layers, pushHistory,
    deleteOwner: JSON.stringify(['product', 'tshirt', 'surface', 'front']),
    setSelectedId: id => { selected = id; }, setDragging,
  });
  const end = callback('endDrag', {
    stageRef, nodeRefs, dragRef, rafRef, guideXRef, guideYRef, setDragging, patchLayer,
    cancelAnimationFrame: id => cancelled.push(id),
    setPast(updater) { pastWrites++; past = updater(past); },
  });
  const event = {
    pointerId: 7, clientX: 200, clientY: 210,
    preventDefault() {}, stopPropagation() {},
    currentTarget: {setPointerCapture: id => captured.push(id)},
  };
  return {
    begin: (layer, mode = 'move') => begin(event, layer, mode), end: () => end(event), captured, cancelled,
    classes, dragRef, rafRef, nodeRefs, guideXRef, guideYRef,
    get state() { return {current, selected, dragging, dirty, message, past, future, pastWrites, futureWrites, writes, generation: localEditGenerationRef.current}; },
  };
}
function unchanged(h, past, future) {
  const s = h.state;
  assert.equal(s.current, original);
  assert.equal(s.past, past);
  assert.equal(s.future, future);
  assert.equal(s.pastWrites, 0);
  assert.equal(s.futureWrites, 0);
  assert.equal(s.writes, 0);
  assert.equal(s.generation, 0);
  assert.equal(s.dirty, false);
  assert.equal(s.message, 'existing');
}
function ended(h, layer = a) {
  assert.equal(h.dragRef.current, null);
  assert.equal(h.state.dragging, false);
  assert.deepEqual([...h.classes], []);
  assert.equal(h.rafRef.current, 0);
  assert.equal(h.nodeRefs.current.get(layer.id).style.willChange, '');
  assert.equal(h.guideXRef.current.style.opacity, '0');
  assert.equal(h.guideYRef.current.style.opacity, '0');
}

test('selecting another unmodified layer leaves the redo branch and draft untouched', () => {
  const past = [], future = [redoDraft], h = harness({past, future});
  h.begin(b);
  assert.equal(h.state.selected, b.id);
  assert.equal(h.state.dragging, true);
  assert.deepEqual(h.captured, [7]);
  unchanged(h, past, future);
  h.end();
  unchanged(h, past, future);
  ended(h, b);
});

test('a drag returned to exact start leaves redo and history untouched and cleans the transient state', () => {
  const past = [], future = [redoDraft], h = harness({past, future});
  h.begin(a);
  unchanged(h, past, future);
  h.dragRef.current.next = {...a, x: .25};
  h.dragRef.current.next = {...a};
  h.rafRef.current = 9;
  h.end();
  unchanged(h, past, future);
  assert.deepEqual(h.cancelled, [9]);
  ended(h);
});

test('an unchanged resize handle at the 40-entry cap does not evict any history', () => {
  const past = Array.from({length: 40}, (_, i) => ({...original, marker: i})), future = [];
  const h = harness({past, future});
  h.begin(a, 'e');
  unchanged(h, past, future);
  h.end();
  unchanged(h, past, future);
  assert.deepEqual(h.state.past.map(item => item.marker), Array.from({length: 40}, (_, i) => i));
  ended(h);
});

test('a changed move commits one history entry through patchLayer and clears redo once', () => {
  const past = [], future = [redoDraft], h = harness({past, future});
  h.begin(a);
  unchanged(h, past, future);
  h.dragRef.current.next = {...a, x: .25};
  h.end();
  assert.deepEqual(h.state.past, [original]);
  assert.deepEqual(h.state.future, []);
  assert.deepEqual(h.state.current.layers, [{...a, x: .25}, b, c]);
  assert.equal(h.state.pastWrites, 1);
  assert.equal(h.state.futureWrites, 1);
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.generation, 1);
  assert.equal(h.state.dirty, true);
  assert.equal(h.state.message, '');
  ended(h);
  h.end();
  assert.equal(h.state.generation, 1, 'an already ended lease has no second commit');
  assert.equal(h.state.pastWrites, 1);
});

test('a changed resize at the cap evicts exactly one entry and preserves the others', () => {
  const past = Array.from({length: 40}, (_, i) => ({...original, marker: i})), future = [];
  const h = harness({past, future});
  h.begin(a, 'e');
  unchanged(h, past, future);
  h.dragRef.current.next = {...a, width: .3};
  h.end();
  assert.deepEqual(h.state.past, [...past.slice(1), original]);
  assert.deepEqual(h.state.current.layers, [{...a, width: .3}, b, c]);
  assert.equal(h.state.pastWrites, 1);
  assert.equal(h.state.futureWrites, 1);
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.generation, 1);
  ended(h);
});

test('a locked layer never starts a geometry lease or touches either history stack', () => {
  const past = [], future = [redoDraft], h = harness({past, future});
  h.begin(c);
  unchanged(h, past, future);
  assert.equal(h.dragRef.current, null);
  assert.equal(h.state.dragging, false);
  assert.deepEqual(h.captured, []);
});
