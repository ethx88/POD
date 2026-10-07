import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createCatalogProduct, createProductType, validateCatalogProduct} from '../shared/catalog.mjs';
import {resolvePrintSurface} from '../shared/print-layout.mjs';

// Run the component's actual mutation and synchronization callbacks, then validate real products.
function callback(file, name, bindings) {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name && ts.isCallExpression(node.initializer)) expression = node.initializer.arguments[0].getText(source);
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) expression = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(expression, `${name} exists`);
  const code = ts.transpileModule(`const result = ${expression};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}
const editorFile = '../src/editor/ProductEditor.tsx';
const syncCatalogProduct = callback(editorFile, 'syncCatalogProduct', {
  resolvePrintSurface,
  getSurfaceLayout: callback(editorFile, 'getSurfaceLayout', {}),
  surfaceExportSize: callback(editorFile, 'surfaceExportSize', {}),
});
function harness() {
  const type = createProductType('tshirt', 'variant-type');
  type.sizes[1].surfaceOverrides = {front: {widthMm: 240, heightMm: 280}};
  let product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: '/samples/design.png'}, {
    id: 'product', colorIds: type.colors.slice(0, 2).map((item) => item.id), sizeIds: type.sizes.slice(0, 2).map((item) => item.id),
  });
  product.status = 'draft';
  product.catalog.variants.forEach((variant, index) => { variant.price = 10 + index; });
  product = syncCatalogProduct(product, product.catalog);
  return {
    get product() { return product; },
    update(id, change) {
      const updateCatalog = callback(editorFile, 'updateCatalog', {
        draft: product, syncCatalogProduct, applyDraft(next) { product = next; },
      });
      callback('../src/editor/CatalogVariants.tsx', 'updateVariant', {catalog: product.catalog, onChange: updateCatalog})(id, (variant) => ({...variant, ...change}));
    },
    bulk(amount) {
      callback('../src/editor/CatalogVariants.tsx', 'applyBulk', {
        catalog: product.catalog, amountNumber: amount, mode: 'set', setAmount() {},
        bulkPrice: () => amount,
        onChange(next) { product = syncCatalogProduct(product, next); },
      })();
    },
  };
}
function selected(product) {
  return product.catalog.variants.find((item) => item.colorId === product.catalog.selectedColorId && item.sizeId === product.catalog.selectedSizeId);
}
function assertConsistent(product) {
  assert.equal(validateCatalogProduct(product), product);
  if (product.catalog.variants.some((item) => item.enabled)) {
    const ready = {...product, status: 'ready'};
    assert.equal(validateCatalogProduct(ready), ready);
  }
  const variant = selected(product);
  assert.equal(product.price, variant.price);
  assert.equal(product.color, variant.colorHex);
  const surface = resolvePrintSurface(product.catalog, 'front');
  assert.equal(product.exportWidth, Math.round(surface.widthMm * surface.dpi / 25.4));
  assert.equal(product.exportHeight, Math.round(surface.heightMm * surface.dpi / 25.4));
}

test('disabling the selected variant selects another size of the same color and updates export dimensions', () => {
  const app = harness();
  const first = selected(app.product);
  const previousWidth = app.product.exportWidth;
  app.update(first.id, {enabled: false});
  assert.equal(selected(app.product).enabled, true);
  assert.equal(selected(app.product).colorId, first.colorId);
  assert.notEqual(selected(app.product).sizeId, first.sizeId);
  assert.notEqual(app.product.exportWidth, previousWidth);
  assertConsistent(app.product);
});

test('disabling all sizes of a color selects a still-enabled color and keeps price/color coherent', () => {
  const app = harness();
  const oldColor = selected(app.product).colorId;
  for (const variant of app.product.catalog.variants.filter((item) => item.colorId === oldColor)) app.update(variant.id, {enabled: false});
  assert.notEqual(selected(app.product).colorId, oldColor);
  assert.equal(selected(app.product).enabled, true);
  assertConsistent(app.product);
});

test('last-enabled off retains a valid all-disabled draft, and re-enabling another pair selects it', () => {
  const app = harness();
  const ids = app.product.catalog.variants.map((item) => item.id);
  for (const id of ids) app.update(id, {enabled: false});
  const disabledSelection = selected(app.product);
  assert.equal(disabledSelection.enabled, false);
  assert.deepEqual(app.product.sizes, []);
  assertConsistent(app.product);
  assert.throws(() => validateCatalogProduct({...app.product, status: 'ready'}), /enabled variant/i);
  const reenabled = ids.find((id) => id !== disabledSelection.id);
  app.update(reenabled, {enabled: true});
  assert.equal(selected(app.product).id, reenabled);
  assertConsistent(app.product);
});

test('nonselected toggle and price edits retain selection, and bulk updates synchronize selected price', () => {
  const app = harness();
  const selectedId = selected(app.product).id;
  const other = app.product.catalog.variants.find((item) => item.id !== selectedId);
  app.update(other.id, {enabled: false});
  app.update(selectedId, {price: 31.5, priceOverride: true});
  assert.equal(selected(app.product).id, selectedId);
  assertConsistent(app.product);
  app.bulk(42);
  assert.equal(selected(app.product).id, selectedId);
  assert.equal(app.product.price, 42);
  assertConsistent(app.product);
});
