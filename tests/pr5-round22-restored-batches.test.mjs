import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import {createCatalogProduct,createProductType} from '../shared/catalog.mjs';
import {resolveSurfaceProjection} from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';
const KEY = 'pod-studio-catalog-batch-v1';
const React = {createElement(type, props, ...children) {return {type, props: {...props, children}};}};
function find(node, predicate) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {for (const child of node) {const found = find(child, predicate); if (found) return found;} return;}
  return predicate(node) ? node : find(node.props?.children, predicate);
}
function harness(studio, saved, api = async () => ({products: [], errors: []})) {
  const source = ts.createSourceFile('ApplyDesign.tsx', readFileSync(new URL('../src/pages/ApplyDesign.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'ApplyDesignPage');
  const code = ts.transpileModule('const component = ' + declaration.getText(source).replace(/^export /, ''), {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  const values = [], dependencies = [], pending = [], storage = new Map([[KEY, JSON.stringify(saved)]]);
  let stateIndex, effectIndex, changed = false, ids = 0;
  const bindings = {React, createCatalogProduct, resolveSurfaceProjection, KEY, useStudio: () => studio, useState(initial) {
    const index = stateIndex++;
    if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial;
    return [values[index], update => {const next = typeof update === 'function' ? update(values[index]) : update; if (next !== values[index]) changed = true; values[index] = next;}];
  }, useEffect(callback, deps) {
    const index = effectIndex++;
    if (!dependencies[index] || deps.some((value, i) => value !== dependencies[index][i])) {dependencies[index] = deps; pending.push(callback);}
  }, localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)}, newId: () => `new-${++ids}`, api,
  ArrowLeft: 'left', ArrowRight: 'right', Check: 'check', Layers: 'layers', LoaderCircle: 'loader', ProductPreview: 'preview', PRODUCT_LABELS: {tshirt: 'Tshirt'}, frontZone: () => [], batchPriceRange: () => ''};
  const component = Function(...Object.keys(bindings), code + ';return component;')(...Object.values(bindings));
  return {get draft() {return values[0];}, get saved() {return JSON.parse(storage.get(KEY) || 'null');}, render() {
    let tree, turns = 0;
    do {changed = false; stateIndex = effectIndex = 0; tree = component({onBack() {}}); while (pending.length) pending.shift()(); assert.ok(++turns < 10, 'effects settle');} while (changed);
    return tree;
  }};
}
const item = (type, id = type.id) => ({typeId: type.id, productId: id, colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]});
function setup(items, completed = []) {
  const type = createProductType('tshirt', 'valid');
  const archived = {...createProductType('tshirt', 'archived'), status: 'archived'};
  const saved = {id: 'retry-batch', designId: 'design', step: 1, items: items(type, archived), completed};
  const studio = {state: {productTypes: [type, archived], designs: [{id: 'design', title: 'Design', imageUrl: ''}, {id: 'other', title: 'Other', imageUrl: ''}], products: []}, refresh: async () => {}, notify() {}, openEditor() {}};
  return {type, archived, saved, studio};
}
function next(tree) {return find(tree, node => node.type === 'button' && node.props.children?.includes('Tiếp tục'));}
test('actual restored wizard removes archived/deleted selections and preserves valid retry IDs, options and completed history', () => {
  const f = setup((type, archived) => [item(type, 'created-valid'), item(archived, 'created-archived'), {...item(type), typeId: 'deleted', productId: 'failed-deleted'}], ['created-valid', 'created-archived']);
  const original = structuredClone(f.saved), h = harness(f.studio, f.saved);
  const tree = h.render();
  assert.deepEqual(h.draft, {...original, items: [original.items[0]]});
  assert.deepEqual(h.saved, h.draft); assert.deepEqual(f.saved, original);
  assert.equal(next(tree).props.disabled, false);
});
test('all unavailable restored selections can choose a ready type and navigate again', () => {
  const f = setup((type, archived) => [item(archived)]), h = harness(f.studio, f.saved);
  let tree = h.render(); assert.deepEqual(h.draft.items, []);
  const card = find(tree, node => node.type === 'button' && node.props.children?.some(child => child?.type === 'strong' && child.props.children.includes(f.type.title)));
  card.props.onClick(); tree = h.render(); assert.equal(next(tree).props.disabled, false);
  next(tree).props.onClick(); h.render(); assert.equal(h.draft.step, 2); assert.equal(h.draft.id, f.saved.id);
});
test('authoritative empty ready list removes unavailable selections without recreating the batch', () => {
  const f = setup(type => [item(type)]); f.studio.state.productTypes = [];
  const h = harness(f.studio, f.saved); h.render();
  assert.deepEqual(h.draft.items, []); assert.equal(h.draft.id, f.saved.id); assert.equal(h.draft.designId, f.saved.designId);
});
test('refresh reconciliation retains empty user options and removes only types that cease being ready', () => {
  const f = setup(type => [{...item(type), colorIds: []}]), h = harness(f.studio, f.saved);
  assert.equal(next(h.render()).props.disabled, true); assert.deepEqual(h.draft.items, f.saved.items);
  f.studio.state.productTypes = [{...f.type, status: 'archived'}]; h.render(); assert.deepEqual(h.draft.items, []);
});
test('restored batch retry uses the original valid product identity through the actual API and leaves created history intact', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-restored-batch-')), app = await startServer({dataDir: dir});
  t.after(async () => {await app.close(); await fs.rm(dir, {recursive: true, force: true});});
  const f = setup(type => [item(type, 'created-valid'), {...item(type), typeId: 'deleted', productId: 'failed'}], ['created-valid']);
  await app.store.upsert('productTypes', f.type); await app.store.upsert('designs', f.studio.state.designs[0]);
  const call = async (route, body) => {const response = await fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}); assert.equal(response.status, 200); return response.json();};
  const initial = await call('/api/catalog/batch', {batchId: f.saved.id, designId: f.saved.designId, items: f.saved.items});
  assert.equal(initial.products.length, 1); assert.equal(initial.errors.length, 1);
  const history = initial.products[0]; f.studio.state.products = [history]; f.saved.step = 3;
  const h = harness(f.studio, f.saved, call), tree = h.render();
  const create = find(tree, node => node.type === 'button' && node.props.onClick?.constructor.name === 'AsyncFunction');
  assert.equal(create.props.disabled, false); await create.props.onClick(); h.render();
  assert.deepEqual(await app.store.get('products', history.id), history); assert.equal((await app.store.list('products')).length, 1);
  assert.deepEqual(h.draft.completed, ['created-valid']); assert.equal(h.draft.id, f.saved.id);
});
test('refresh while creation is pending preserves its payload, then reconciles unavailable items without losing completed IDs', async () => {
  const f = setup(type => [item(type, 'inflight-product')]); f.saved.step = 3;
  let release, payload;
  const pending = new Promise(resolve => {release = resolve;});
  const h = harness(f.studio, f.saved, async (route, body) => {payload = structuredClone(body); return pending;});
  const tree = h.render(), create = find(tree, node => node.type === 'button' && node.props.onClick?.constructor.name === 'AsyncFunction');
  const work = create.props.onClick(); h.render();
  f.studio.state.productTypes = []; h.render();
  assert.deepEqual(h.draft.items, f.saved.items, 'inflight selections are not rewritten');
  assert.deepEqual(payload, {batchId: f.saved.id, designId: f.saved.designId, items: f.saved.items});
  release({products: [{id: 'inflight-product'}], errors: []}); await work; h.render();
  assert.deepEqual(h.draft.items, []); assert.deepEqual(h.draft.completed, ['inflight-product']); assert.equal(h.draft.id, f.saved.id);
});
test('choosing another design after restoration cannot carry unavailable selections into the fresh batch', () => {
  const f = setup((type, archived) => [item(type), item(archived)]); f.saved.step = 0;
  const h = harness(f.studio, f.saved), tree = h.render();
  find(tree, node => node.type === 'button' && node.props.children?.some(child => child?.type === 'strong' && child.props.children.includes('Other'))).props.onClick();
  h.render(); assert.equal(h.draft.items.length, 1); assert.equal(h.draft.items[0].typeId, f.type.id);
  assert.notEqual(h.draft.id, f.saved.id); assert.notEqual(h.draft.items[0].productId, f.saved.items[0].productId);
  assert.equal(h.draft.designId, 'other'); assert.deepEqual(h.draft.completed, []);
});
test('actual App consumer gates the wizard behind initial state loading', () => {
  const source = ts.createSourceFile('App.tsx', readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let gate;
  function visit(node) {if (ts.isConditionalExpression(node) && node.condition.getText(source) === 'loading' && node.whenFalse.getText(source).includes('<ApplyDesignPage')) gate = node; ts.forEachChild(node, visit);}
  visit(source); assert.ok(gate, 'filtering only begins after the App state load completes');
  assert.ok(!gate.whenTrue.getText(source).includes('<ApplyDesignPage'));
});
for (const step of [2, 3]) test(`restored all-unavailable step ${step} can navigate back and select a valid replacement`, () => {
  const f = setup((type, archived) => [item(archived)]); f.saved.step = step;
  const h = harness(f.studio, f.saved); let tree = h.render();
  assert.deepEqual(h.draft.items, []);
  while (h.draft.step > 1) {
    const back = find(tree, node => node.type === 'button' && node.props.children?.includes('Quay lại'));
    assert.equal(back.props.disabled, false); back.props.onClick(); tree = h.render();
  }
  find(tree, node => node.type === 'button' && node.props.children?.some(child => child?.type === 'strong' && child.props.children.includes(f.type.title))).props.onClick();
  tree = h.render(); assert.equal(next(tree).props.disabled, false); next(tree).props.onClick(); h.render(); assert.equal(h.draft.step, 2);
});
