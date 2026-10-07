import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';

const source = await readFile(new URL('../src/pages/ApplyDesign.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ApplyDesign.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const helper = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'batchPriceRange');
assert.ok(helper, 'review uses an executable price helper');
const compiled = ts.transpileModule(helper.getText(ast), {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText;
const context = vm.createContext({exports: {}});
vm.runInContext(compiled, context);
const batchPriceRange = context.exports.batchPriceRange;

function priceType() {
  const type = createProductType('tshirt', 'price-type', 'Price type');
  type.status = 'ready';
  type.sizes.forEach((size, index) => {size.price = 20 + index * 5;});
  const [first, second, disabled] = type.combinations;
  first.price = 37.5;
  second.price = 52;
  disabled.price = 999;
  disabled.enabled = false;
  return type;
}

test('batch review range matches created variants with selected combination overrides and disabled combinations', () => {
  const type = priceType();
  const selections = [
    {colorIds: type.colors.map(color => color.id), sizeIds: type.sizes.map(size => size.id)},
    {colorIds: [type.combinations[0].colorId], sizeIds: [type.combinations[0].sizeId]},
    {colorIds: [type.combinations[1].colorId], sizeIds: [type.combinations[1].sizeId]},
    {colorIds: [type.colors.at(-1).id], sizeIds: [type.sizes.at(-1).id]},
  ];
  for (const [index, selection] of selections.entries()) {
    const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: '/assets/design'}, {id: `product-${index}`, ...selection});
    const prices = product.catalog.variants.filter(variant => variant.enabled).map(variant => variant.price);
    const low = Math.min(...prices), high = Math.max(...prices);
    const expected = low === high ? `${low} ${type.currency}` : `${low} - ${high} ${type.currency}`;
    assert.equal(batchPriceRange(type, selection), expected, JSON.stringify(selection));
  }
  assert.equal(batchPriceRange(type, selections[1]), `37.5 ${type.currency}`);
  assert.equal(batchPriceRange(type, selections[2]), `52 ${type.currency}`);
  assert.doesNotMatch(batchPriceRange(type, selections[0]), /999/);
  assert.match(source, /<td>\{t\?batchPriceRange\(t,item\):''\}<\/td>/, 'actual review cell calls this helper');
});

test('batch review does not display unselected or disabled-only prices and handles no valid variants', () => {
  const type = priceType();
  const disabled = type.combinations[2];
  assert.equal(batchPriceRange(type, {colorIds: [disabled.colorId], sizeIds: [disabled.sizeId]}), 'Chưa có biến thể hợp lệ');
  assert.equal(batchPriceRange(type, {colorIds: [], sizeIds: []}), 'Chưa có biến thể hợp lệ');
});

const liquid = await readFile(new URL('../extensions/pod-customizer/blocks/pod-customizer.liquid', import.meta.url), 'utf8');
// Deterministic text-contract evaluator for this gate only, not a Shopify Liquid runtime.
// Shopify documents right-to-left operators at https://shopify.dev/docs/api/liquid/basics#order-of-operations.
function renderGate(endpoint, token, designMode) {
  const program = liquid.match(/assign pod_configured = false([\s\S]*?)%\}/)?.[0].replace(/%\}$/, '').trim().split('\n').map(line => line.trim());
  assert.deepEqual(program, [
    'assign pod_configured = false', 'if pod_endpoint != blank', 'if pod_token != blank',
    'assign pod_configured = true', 'endif', 'endif', 'assign pod_show_customizer = pod_configured',
    'if request.design_mode', 'assign pod_show_customizer = true', 'endif',
  ]);
  const state = {pod_configured: false, pod_show_customizer: false};
  const conditions = {'pod_endpoint != blank': Boolean(endpoint.trim()), 'pod_token != blank': Boolean(token.trim()), 'request.design_mode': designMode};
  const active = [true];
  for (const instruction of program) {
    if (instruction.startsWith('if ')) active.push(active.at(-1) && conditions[instruction.slice(3)]);
    else if (instruction === 'endif') active.pop();
    else {
      const [, name, value] = /^assign (\w+) = (\w+)$/.exec(instruction);
      if (active.at(-1)) state[name] = value === 'true' ? true : value === 'false' ? false : state[value];
    }
  }
  assert.equal(active.length, 1, 'nested gate is balanced');
  return state;
}

test('Liquid gate truth matrix renders configured storefronts and all design-mode setup states', () => {
  for (const endpoint of ['', 'https://custom.example']) for (const token of ['', 'public-token']) for (const designMode of [false, true]) {
    const state = renderGate(endpoint, token, designMode);
    assert.equal(state.pod_configured, Boolean(endpoint && token));
    assert.equal(state.pod_show_customizer, designMode || Boolean(endpoint && token), JSON.stringify({endpoint, token, designMode}));
  }
  assert.equal(renderGate('  ', '', true).pod_show_customizer, true);
  assert.match(liquid, /{% if pod_show_customizer %}\s*\{\{ 'pod-customizer\.css'/);
  assert.doesNotMatch(liquid, /{% if [^%]*(?:\band\b[^%]*\bor\b|\bor\b[^%]*\band\b)/);
  assert.match(liquid, /role="status"{% if pod_configured %} hidden{% endif %}/);
  assert.match(liquid, /{% unless pod_configured %}Chủ shop cần cấu hình HTTPS endpoint và public template token/);
});
