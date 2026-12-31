import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createCatalogProduct, createProductType, hasCatalogSnapshot, validateCatalogProduct} from '../shared/catalog.mjs';

const text = readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
const source = ts.createSourceFile('Products.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'bulkPriceProduct');
assert.ok(declaration);
const code = ts.transpileModule(declaration.getText(source), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const repairDeclaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'needsCatalogRepair');
const repairCode = ts.transpileModule(repairDeclaration.getText(source), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const bulkPriceProduct = Function('validateCatalogProduct', 'hasCatalogSnapshot', `${repairCode}\n${code}\nreturn bulkPriceProduct;`)(validateCatalogProduct, hasCatalogSnapshot);
function product(status = 'draft') {
  const type = createProductType('tshirt', 'bulk-type');
  return {...createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: '/samples/design.png'}, {id: 'bulk-product'}), status};
}

test('bulk price preserves finite aggregate price when every variant is disabled', () => {
  const before = product();
  before.catalog.variants.forEach(variant => { variant.enabled = false; });
  const next = bulkPriceProduct(before, () => 12);
  assert.equal(next.price, before.price);
  assert.ok(Number.isFinite(next.price));
  assert.deepEqual(next.catalog.variants, before.catalog.variants);
  assert.equal(validateCatalogProduct(next), next);
});

for (const status of ['ready', 'synced']) {
  for (const price of [0, .004]) {
    test(`bulk price rejects ${status} price ${price} without mutating source`, () => {
      const before = product(status);
      const snapshot = structuredClone(before);
      assert.throws(() => bulkPriceProduct(before, () => price), /giá bán lớn hơn 0/);
      assert.deepEqual(before, snapshot);
      const invalid = structuredClone(before);
      invalid.catalog.variants[0].price = price;
      assert.throws(() => validateCatalogProduct(invalid), /positive sale price/);
    });
  }
}

test('bulk price allows zero on draft and preserves IDs and disabled prices', () => {
  const before = product();
  before.catalog.variants[1].enabled = false;
  const next = bulkPriceProduct(before, () => 0);
  assert.equal(next.price, 0);
  assert.deepEqual(next.catalog.variants.map(variant => variant.id), before.catalog.variants.map(variant => variant.id));
  assert.equal(next.catalog.variants[0].priceOverride, true);
  assert.deepEqual(next.catalog.variants[1], before.catalog.variants[1]);
});

test('ready legacy product also rejects rounded zero and valid ready catalog price remains ready', () => {
  assert.throws(() => bulkPriceProduct({id: 'legacy', price: 20, status: 'ready'}, () => .004), /giá bán lớn hơn 0/);
  const next = bulkPriceProduct(product('ready'), () => 18);
  assert.equal(next.status, 'ready');
  assert.equal(next.price, 18);
});

test('bulk apply rejects one invalid product while saving valid siblings', async () => {
  let declaration;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'apply') declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'BulkPriceModal'));
  assert.ok(declaration);
  const code = ts.transpileModule(declaration.getText(source), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  const saved = [];
  const notices = [];
  let refreshed = false;
  const apply = Function('previews', 'busy', 'mode', 'bulkPriceProduct', 'setBusy', 'saveRecord', 'studio', 'onSaved', `${code}\nreturn apply;`)([
    {product: {...product('ready'), title: 'Invalid'}, transform: () => 0, actionable: true},
    {product: {...product('ready'), title: 'Valid'}, transform: () => 18, actionable: true},
  ], false, 'fixed', bulkPriceProduct, () => {}, async (_collection, record) => {saved.push(record);}, {notify: (...args) => notices.push(args)}, () => {refreshed = true;});
  await apply();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, 'Valid');
  assert.equal(saved[0].status, 'ready');
  assert.match(notices[0][0], /Đã lưu 1\/2.*Invalid/);
  assert.equal(notices[0][1].error, true);
  assert.equal(refreshed, true);
});
