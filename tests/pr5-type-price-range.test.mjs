import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createProductType} from '../shared/catalog.mjs';
import {PRODUCT_LABELS} from '../shared/types.ts';
import {resolveSurfaceZone, resolveSurfaceProjection} from '../shared/print-layout.mjs';

const text = readFileSync(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const SAMPLE_PLACEMENT = Function(`return (${ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]).find(node => node.name.getText(ast) === 'SAMPLE_PLACEMENT').initializer.getText(ast)});`)();
function actualFunctions() {
  const names = ['typePreviewCatalog', 'priceRange', 'surfaceView', 'surfaceZone', 'ProductTypeRow'], declarations = [], components = new Set();
  let money;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) declarations.push(node.getText(ast));
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'money') money = node.getText(ast);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {const name = node.tagName.getText(ast); if (/^[A-Z]\w*$/.test(name)) components.add(name);}
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.equal(declarations.length, names.length); assert.ok(money);
  const bindings = {SAMPLE_PLACEMENT, ...Object.fromEntries([...components].map(name => [name, name])), PRODUCT_LABELS, resolveSurfaceZone, resolveSurfaceProjection,
    STATUS_TONE: {draft: 'draft', ready: 'ready'}, STATUS_LABEL: {draft: 'Nháp', ready: 'Sẵn sàng'},
    React: {createElement(type, props, ...children) {return {type, props: {...props, children}};}},
  };
  const compiled = ts.transpileModule(`const ${money};\n${declarations.join('\n')}\nreturn {priceRange, ProductTypeRow};`, {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  return Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
}
const actual = actualFunctions();
function fixture() {
  const type = createProductType('tshirt'); type.currency = 'VND'; type.status = 'draft';
  type.combinations.forEach(combination => {combination.enabled = false;});
  type.sizes.forEach((size, index) => {size.price = [25, 40, 999, 888][index];});
  return type;
}
function enable(type, sizeIndex, price) {
  const combination = type.combinations.find(combination => combination.sizeId === type.sizes[sizeIndex].id);
  combination.enabled = true;
  if (price !== undefined) combination.price = price;
  return combination;
}
function cells(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(cells);
  return [...(tree.type === 'td' ? [tree] : []), ...cells(tree.props?.children)];
}

test('table uses enabled combinations only, with default and override prices from the actual component', () => {
  const type = fixture(); enable(type, 0); enable(type, 1, 75);
  const before = structuredClone(type);
  assert.equal(actual.priceRange(type), '25\u00a0₫ - 75\u00a0₫');
  const row = actual.ProductTypeRow({type, usage: 0, onOpen() {}, duplicate() {}, toggleArchive() {}, remove() {}});
  assert.deepEqual(cells(row)[3].props.children, ['25\u00a0₫ - 75\u00a0₫']);
  assert.deepEqual(type, before);
});

test('override zero is preserved for drafts, and disabled or unused sizes do not enter the range', () => {
  const type = fixture(); enable(type, 0, 0); enable(type, 1, 75);
  type.combinations.filter(combination => !combination.enabled).forEach(combination => {combination.price = 2000;});
  type.sizes.push({id: 'unused', name: 'Unused', price: 5000, cost: 100});
  assert.equal(actual.priceRange(type), '0\u00a0₫ - 75\u00a0₫');
  type.combinations.find(combination => combination.enabled && combination.price === 75).enabled = false;
  assert.equal(actual.priceRange(type), '0\u00a0₫');
});

test('no enabled combinations displays unset, even when defaults and disabled overrides have prices', () => {
  const type = fixture(); type.combinations[0].price = 99;
  assert.equal(actual.priceRange(type), 'Chưa đặt giá');
});

test('nonfinite or invalid negative draft prices are ignored without coercing zero or missing prices', () => {
  const type = fixture();
  enable(type, 0, NaN); enable(type, 1, Infinity); enable(type, 2, -1); enable(type, 3, 0);
  assert.equal(actual.priceRange(type), '0\u00a0₫');
  type.combinations.filter(combination => combination.enabled).forEach(combination => {combination.price = NaN;});
  assert.equal(actual.priceRange(type), 'Chưa đặt giá');
  delete type.combinations[0].price; type.sizes[0].price = 25;
  assert.equal(actual.priceRange(type), '25\u00a0₫', 'an absent override falls back to its size price');
});

test('different enabled overrides on the same size establish both ends of the displayed range', () => {
  const type = fixture(), combinations = type.combinations.filter(combination => combination.sizeId === type.sizes[0].id);
  combinations[0].enabled = true; combinations[0].price = 35;
  combinations[1].enabled = true; combinations[1].price = 50;
  assert.equal(actual.priceRange(type), '35\u00a0₫ - 50\u00a0₫');
});
