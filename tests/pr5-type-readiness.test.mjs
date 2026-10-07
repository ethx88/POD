import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createCatalogProduct, createProductType, validateProductType} from '../shared/catalog.mjs';
import {PRODUCT_LABELS} from '../shared/types.ts';

const text = readFileSync(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function actions(names, bindings) {
  const found = [];
  function visit(node) {if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) found.push(node.getText(ast)); ts.forEachChild(node, visit);}
  visit(ast); assert.equal(found.length, names.length);
  const compiled = ts.transpileModule(`${found.join('\n')}\nreturn {${names.join(',')}};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
}

test('changing a ready kind resets readiness and requires an explicit review before catalog creation', () => {
  const saved = createProductType('tshirt', 'type');
  let draft = structuredClone(saved), mutations = 0;
  const operation = actions(['setKind', 'setStatus'], {draft, issues: [], createProductType, PRODUCT_LABELS, clone: structuredClone, notify() {},
    update(recipe) {mutations++; draft = recipe(draft);}});
  operation.setKind('mug');
  assert.equal(draft.status, 'draft'); assert.equal(saved.status, 'ready'); assert.equal(saved.kind, 'tshirt');
  assert.equal(draft.revision, saved.revision); validateProductType(draft);
  assert.throws(() => createCatalogProduct(draft, {id: 'design', title: 'Design', imageUrl: '/assets/art'}, {id: 'product'}), /must be ready/);
  operation.setStatus('ready');
  assert.equal(draft.status, 'ready'); assert.equal(mutations, 2);
  assert.doesNotThrow(() => createCatalogProduct(draft, {id: 'design', title: 'Design', imageUrl: '/assets/art'}, {id: 'product'}));
});

test('reselecting the same kind does not demote the already reviewed ready type', () => {
  const draft = createProductType('mug');
  let mutations = 0;
  actions(['setKind'], {draft, update() {mutations++;}, notify() {}}).setKind('mug');
  assert.equal(mutations, 0); assert.equal(draft.status, 'ready');
});

test('drafts retain reserved labels, but ready validation and product creation reject case and whitespace variants', () => {
  for (const sizeLabel of ['Color', ' color ', '\tCoLoR\n', 'COLOR']) {
    const draft = {...createProductType('tshirt'), status: 'draft', sizeLabel};
    assert.doesNotThrow(() => validateProductType(draft));
    const ready = {...draft, status: 'ready'};
    assert.throws(() => validateProductType(ready), /size option label must be different from Color/);
    assert.throws(() => createCatalogProduct(ready, {id: 'design', title: 'Design', imageUrl: '/assets/art'}, {id: 'product'}), /different from Color/);
  }
  for (const sizeLabel of ['Size', ' Color size ', 'Kích cỡ']) assert.doesNotThrow(() => validateProductType({...createProductType('tshirt'), sizeLabel}));
});

test('UI reports a clear Vietnamese label issue and refuses the Ready transition without dirtying the draft', () => {
  const draft = {...createProductType('tshirt'), status: 'draft', sizeLabel: ' cOlOr '};
  let mutations = 0; const notices = [];
  const operation = actions(['validation', 'setStatus'], {draft, issues: [], update() {mutations++;}, notify(...notice) {notices.push(notice);}});
  const issues = operation.validation(draft);
  assert.ok(issues.some(issue => issue.includes('Nhãn option phải khác Color')));
  operation.setStatus('ready'); assert.equal(mutations, 0); assert.equal(draft.status, 'draft');
  assert.equal(notices[0][1].error, true); assert.match(notices[0][0], /Color đã dành cho màu sản phẩm/);
  operation.setStatus('archived'); assert.equal(mutations, 1, 'a draft label does not prevent archival');
});
