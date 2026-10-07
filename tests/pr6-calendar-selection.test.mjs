import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType, createCatalogProduct, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {createCalendarLayers, normalizeCalendarYear} from '../shared/calendar.mjs';

const source = readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Products.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(root, predicate) {
  let found;
  function visit(node) {if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit);}
  visit(root);
  assert.ok(found, 'actual component callback exists');
  return found;
}
function execute(node, bindings) {
  const code = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));
}
const modal = find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'UpdateTypeModal');
const apply = find(modal, node => ts.isFunctionDeclaration(node) && node.name?.text === 'apply');
const projectTypeUpdateGroups = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'projectTypeUpdateGroups'), {});
const stableSuffix = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'stableSuffix'), {});
const variantsForTypeUpdate = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'variantsForTypeUpdate'), {stableSuffix});

async function update(product, target, options = {}) {
  let saved, savedCalls = 0;
  const busy = [], notifications = [];
  await execute(apply, {
    product, target, current: product.catalog.typeSnapshot,
    palette: true, prices: true, surfaces: true, ...options,
    storePrices: {}, missingForeignPrices: [],
    projectTypeUpdateGroups, variantsForTypeUpdate, createCalendarLayers, normalizeCalendarYear, fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface,
    validateCatalogProduct, validateStoreOverrides,
    setBusy: value => busy.push(value),
    studio: {state: {stores: []}, notify: (...args) => notifications.push(args)},
    saveRecord: async (collection, value) => {assert.equal(collection, 'products'); saved = structuredClone(value);},
    onSaved: () => savedCalls++,
  })();
  assert.ok(saved, JSON.stringify(notifications));
  assert.equal(savedCalls, 1);
  assert.deepEqual(busy, [true, false]);
  return saved;
}

function calendarFixture(selection) {
  const type = createProductType('calendar', 'calendar-selection-type');
  type.calendarYear = 2028;
  const product = createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: '/calendar-photo.png'}, {id: 'calendar-product'});
  product.catalog.selectedSurfaceId = selection;
  for (const layout of product.catalog.layouts) {
    layout.layers.push({id: `personal-${layout.surfaceId}`, type: 'text', name: 'Personal text', text: `Custom ${layout.surfaceId}`, font: 'Lora', weight: 400, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .1, y: .1, width: .7, height: .1, rotation: 0});
  }
  const target = structuredClone(type);
  target.revision++;
  target.calendarYear = 2040;
  target.surfaces = target.surfaces.map(surface => ({...surface, id: `renamed-${surface.id}`}));
  // Put the cover first but reorder every month so position cannot identify June.
  target.surfaces = [target.surfaces[0], ...target.surfaces.slice(1).reverse()];
  if (selection === 'cover') target.surfaces.push(target.surfaces.shift());
  return {product, target};
}

for (const selected of ['month-06', 'cover']) {
  test(`actual type-update callback retains selected ${selected} across renamed and reordered calendar pages`, async () => {
    const {product, target} = calendarFixture(selected);
    const before = structuredClone(product);
    const result = await update(product, target);
    assert.equal(result.catalog.selectedSurfaceId, `renamed-${selected}`);
    assert.equal(result.catalog.typeSnapshot.calendarYear, 2028, 'printed product year is preserved');
    assert.equal(result.catalog.layouts.length, 13);
    for (const original of before.catalog.layouts) {
      const retained = result.catalog.layouts.find(layout => layout.surfaceId === `renamed-${original.surfaceId}`);
      assert.deepEqual(retained.layers, original.layers, 'all generated and personal layers retain exact content');
      let placement = original.placement;
      const surface = target.surfaces.find(item => item.id === retained.surfaceId);
      for (const sizeId of new Set(result.catalog.variants.map(variant => variant.sizeId))) {
        const dimensions = result.catalog.typeSnapshot.sizes.find(size => size.id === sizeId)?.surfaceOverrides?.[surface.id];
        placement = constrainSurfacePlacement(placement, dimensions ? {...surface, ...dimensions} : surface);
      }
      assert.deepEqual(retained, {...original, surfaceId: surface.id, placement}, 'retained layout only changes ID and applies existing placement constraints');
    }
    assert.deepEqual(product, before, 'original product remains unchanged');
    assert.equal(validateCatalogProduct(result), result);
  });
}

test('actual callback gives an existing selected surface ID priority', async () => {
  const {product, target} = calendarFixture('month-06');
  target.surfaces.find(surface => surface.month === 6).id = 'month-06';
  const result = await update(product, target);
  assert.equal(result.catalog.selectedSurfaceId, 'month-06');
});

test('unselected surface updates preserve calendar selection, year and layouts', async () => {
  const {product, target} = calendarFixture('month-06');
  const result = await update(product, target, {surfaces: false});
  assert.equal(result.catalog.selectedSurfaceId, 'month-06');
  assert.equal(result.catalog.typeSnapshot.calendarYear, 2028);
  assert.deepEqual(result.catalog.layouts, product.catalog.layouts);
  assert.deepEqual(result.catalog.typeSnapshot.surfaces, product.catalog.typeSnapshot.surfaces);
});

test('missing calendar selection retains the first-surface fallback', async () => {
  const {product, target} = calendarFixture('missing-page');
  assert.equal((await update(product, target)).catalog.selectedSurfaceId, target.surfaces[0].id);
});

test('noncalendar surface updates keep exact IDs and the first-surface fallback', async () => {
  const type = createProductType('tshirt', 'shirt-selection-type');
  const product = createCatalogProduct(type, {id: 'd', title: 'D', imageUrl: '/shirt.png'}, {id: 'p'});
  product.catalog.selectedSurfaceId = type.surfaces[1].id;
  const target = structuredClone(type);
  target.revision++;
  assert.equal((await update(product, target)).catalog.selectedSurfaceId, type.surfaces[1].id);
  target.surfaces = target.surfaces.map(surface => ({...surface, id: `renamed-${surface.id}`}));
  assert.equal((await update(product, target)).catalog.selectedSurfaceId, target.surfaces[0].id);
});
