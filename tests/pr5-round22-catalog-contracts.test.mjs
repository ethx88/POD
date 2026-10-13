import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, validateProductType, validateCatalogProduct} from '../shared/catalog.mjs';
import {TEXT_FONTS, normalizeFont, normalizeWeight} from '../shared/fonts.mjs';
import {resolveSurfaceZone} from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
const design = {id: 'design', title: 'Design', imageUrl: ''};
function product() {
  const type = createProductType('tshirt', 'type');
  return createCatalogProduct(type, design, {id: 'product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]});
}
function layer(font = 'Be Vietnam Pro', weight = 400) {
  return {id: 'text', type: 'text', text: 'Việt Nam', font, weight, sizePt: 30, color: '#ff0000', align: 'center', x: .2, y: .2, width: .6, height: .2, rotation: 0};
}
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-catalog-contracts-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(collection, record) {
    return fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});
  }};
}

test('kind/template pairs must match before API persistence, preserving valid types and historical reads', async t => {
  const f = await fixture(t), type = createProductType('mug', 'mug-type');
  let response = await f.post('productTypes', type);
  assert.equal(response.status, 200); const saved = await response.json();
  for (const status of ['ready', 'draft', 'archived']) {
    const invalid = {...saved, templateKind: 'tshirt', status};
    assert.throws(() => validateProductType(invalid), /kind.*template|template.*kind/i);
    response = await f.post('productTypes', invalid);
    assert.equal(response.status, 400);
    assert.deepEqual(await f.app.store.get('productTypes', type.id), saved);
  }
  const historical = {...saved, id: 'historical-mismatch', templateKind: 'tshirt'};
  await f.app.store.upsert('productTypes', historical);
  await f.restart();
  assert.deepEqual(await f.app.store.get('productTypes', historical.id), historical);
  assert.deepEqual(await f.app.store.get('productTypes', type.id), saved);
});

test('surface zones stay ordered inside the image and retain renderer minimum dimensions', async t => {
  const f = await fixture(t), type = createProductType('tshirt', 'zone-type');
  const valid = [[0, 0, 1, 1], [.98, .98, 1, 1], [.1, .2, .12, .22]];
  for (const zone of valid) {
    type.surfaces[0].zone = zone;
    assert.doesNotThrow(() => validateProductType(type));
    assert.ok(resolveSurfaceZone(type.surfaces[0], type.kind, 'front').every((value, index) => Math.abs(value - zone[index]) < 1e-12));
  }
  delete type.surfaces[0].zone;
  const response = await f.post('productTypes', type); assert.equal(response.status, 200);
  const saved = await response.json();
  for (const zone of [[1, 0, 1, 1], [0, 0, .019, 1], [0, 0, 1, .019], [.8, 0, .2, 1], [0, -.1, 1, 1], [0, 0, 1.1, 1], [0, 0, 1], ['0', 0, 1, 1], null]) {
    const invalid = structuredClone(saved); invalid.surfaces[0].zone = zone;
    const result = await f.post('productTypes', invalid);
    assert.equal(result.status, 400, JSON.stringify(zone));
    assert.deepEqual(await f.app.store.get('productTypes', type.id), saved);
  }
});

test('description and material reject nonstrings and excessive text without changing stored metadata', async t => {
  const f = await fixture(t), type = createProductType('tshirt', 'metadata-type');
  type.description = ''; type.material = '';
  let response = await f.post('productTypes', type); assert.equal(response.status, 200);
  const saved = await response.json();
  for (const [field, max] of [['description', 50000], ['material', 1000]]) {
    const boundary = {...saved, [field]: 'é'.repeat(max)};
    assert.doesNotThrow(() => validateProductType(boundary));
    for (const value of [{bad: true}, 7, true, [], null, 'x'.repeat(max + 1)]) {
      response = await f.post('productTypes', {...saved, [field]: value});
      assert.equal(response.status, 400, `${field}: ${JSON.stringify(value).slice(0, 80)}`);
      assert.deepEqual(await f.app.store.get('productTypes', type.id), saved);
    }
  }
});

test('text family and weight must be supported together, including hidden authored layers', async t => {
  const f = await fixture(t), p = product();
  p.catalog.layouts[0].layers = [layer()];
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  let response = await f.post('products', p); assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  for (const [font, weight] of [['Definitely Missing', 400], ['Pacifico', 700], ['Lora', 500], ['be vietnam pro', 400]]) {
    for (const visible of [true, false]) {
      const invalid = structuredClone(saved); Object.assign(invalid.catalog.layouts[0].layers[0], {font, weight, visible});
      response = await f.post('products', invalid);
      assert.equal(response.status, 400, `${font}/${weight}`);
      assert.deepEqual(await f.app.store.get('products', p.id), saved);
    }
  }
});

test('every supported family/weight keeps browser font selection unchanged and renders actual PNG ink', async t => {
  const f = await fixture(t);
  for (const font of TEXT_FONTS) for (const weight of font.weights) {
    const p = product(); p.catalog.typeSnapshot.surfaces[0].dpi = 36;
    p.catalog.layouts[0].layers = [layer(font.id, weight)];
    assert.doesNotThrow(() => validateCatalogProduct(p));
    assert.equal(normalizeFont(font.id), font.id);
    assert.equal(normalizeWeight(font.id, weight), weight);
    const png = await renderPrintArtworkView(f.app.store, {product: p, slots: []}, {}, 'front');
    const {data, info} = await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject: true});
    assert.ok(info.width > 0 && info.height > 0);
    assert.ok(data.some((value, index) => index % 4 === 3 && value > 0), `${font.id}/${weight} must draw ink`);
  }
});

test('actual ProductTypes search and metadata controls tolerate historical values without rewriting SQLite records', async t => {
  const ts = (await import('typescript')).default;
  const text = await fs.readFile(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const studioText = await fs.readFile(new URL('../src/studio.tsx', import.meta.url), 'utf8');
  const studioSource = ts.createSourceFile('studio.tsx', studioText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function locate(root, predicate) {
    let result;
    function visit(node) {if (predicate(node)) result = node.getText(root); ts.forEachChild(node, visit);}
    visit(root); assert.ok(result); return result;
  }
  function evaluate(code, bindings = {}) {
    const js = ts.transpileModule(`const result = ${code};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
    return Function(...Object.keys(bindings), `${js}\nreturn result;`)(...Object.values(bindings));
  }
  const metadataText = evaluate(locate(source, n => ts.isFunctionDeclaration(n) && n.name?.text === 'metadataText'));
  const matches = evaluate(locate(studioSource, n => ts.isVariableDeclaration(n) && n.name.getText(studioSource) === 'matches').replace(/^matches\s*=\s*/, ''));
  const filter = locate(source, n => ts.isArrowFunction(n) && n.body.getText(source).startsWith('matches(studio.search'));
  const controls = ['material', 'description'].map(field => locate(source, n => ts.isJsxExpression(n) && n.expression?.getText(source) === `metadataText(draft.${field})`).slice(1, -1));
  const f = await fixture(t);
  for (const [index, value] of [undefined, {bad: true}, 7, null, [], 'Cotton'].entries()) {
    const historical = {...createProductType('tshirt', `historical-metadata-${index}`), title: 'Historical', description: value, material: value};
    await f.app.store.upsert('productTypes', historical);
    const stored = await f.app.store.get('productTypes', historical.id);
    for (const search of ['historical', 'cotton', 'missing']) {
      const actualFilter = evaluate(filter, {matches, metadataText, studio: {search}, PRODUCT_LABELS: {tshirt: 'Shirt'}});
      assert.equal(actualFilter(stored), search === 'historical' || (search === 'cotton' && value === 'Cotton'));
    }
    for (const control of controls) assert.equal(evaluate(control, {metadataText, draft: stored}), typeof value === 'string' ? value : '');
    assert.deepEqual(await f.app.store.get('productTypes', historical.id), stored);
  }
  const before = await f.app.store.list('productTypes');
  await f.restart();
  assert.deepEqual(await f.app.store.list('productTypes'), before);
});

test('startup preserves historical invalid zones, text fonts, raw snapshot metadata and image bytes', async t => {
  const f = await fixture(t);
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'historical.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const historical = product();
  historical.catalog.typeSnapshot.surfaces[0].zone = [1, 0, 1, 1];
  historical.catalog.typeSnapshot.description = {old: true};
  historical.catalog.typeSnapshot.material = 7;
  historical.catalog.layouts[0].layers = [layer('Definitely Missing', 600)];
  historical.mockupIds = ['historical-mockup'];
  const mockup = {id: 'historical-mockup', productId: historical.id, imageUrl: asset.url, status: 'approved', templateRecipe: {product: structuredClone(historical)}};
  await f.app.store.upsert('products', historical);
  await f.app.store.upsert('productTypes', historical.catalog.typeSnapshot);
  await f.app.store.upsert('mockups', mockup);
  await f.restart();
  assert.deepEqual(await f.app.store.get('products', historical.id), historical);
  assert.deepEqual(await f.app.store.get('productTypes', historical.catalog.typeId), historical.catalog.typeSnapshot);
  assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(asset.id)).path), bytes);
});

test('invalid owned partial legacy types defer only their migration until explicit API repair, preserving raw source and backup on restart', async t => {
  const {migrateCatalog} = await import('../shared/catalog.mjs');
  const f = await fixture(t);
  for (const [field, mutate] of [['kind', type => type.templateKind = 'mug'], ['zone', type => type.surfaces[0].zone = [1, 0, 1, 1]], ['metadata', type => type.material = {old: true}]]) {
    const source = {id: `partial-${field}`, title: 'Legacy source', kind: 'tshirt', color: '#ffffff', price: 29, artworkUrl: '', sizes: ['S'], placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, createdAt: '2026-01-01T00:00:00Z', status: 'draft'};
    await f.app.store.upsert('products', source);
    await migrateCatalog(f.app.store);
    const migrated = await f.app.store.get('products', source.id);
    const originalType = await f.app.store.get('productTypes', migrated.catalog.typeId);
    const invalidType = structuredClone(originalType); mutate(invalidType);
    await f.app.store.upsert('productTypes', invalidType);
    await f.app.store.upsert('products', source);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
    await f.restart();
    assert.deepEqual(await f.app.store.get('products', source.id), source);
    assert.deepEqual(await f.app.store.get('productTypes', invalidType.id), invalidType);
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
    const rejected = await f.post('productTypes', invalidType); assert.equal(rejected.status, 400);
    await f.restart();
    assert.deepEqual(await f.app.store.get('products', source.id), source);
    assert.deepEqual(await f.app.store.get('productTypes', invalidType.id), invalidType);
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
    const repaired = await f.post('productTypes', originalType);
    assert.equal(repaired.status, 200, await repaired.clone().text());
    await f.restart();
    assert.ok((await f.app.store.get('products', source.id)).catalog);
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  }
});

test('a deferred new metadata error cannot hide old fatal surface geometry or unverified nonprintable backs at actual SQLite startup', async t => {
  const {migrateCatalog} = await import('../shared/catalog.mjs');
  for (const [kind, mutate, expected] of [
    ['tshirt', type => type.surfaces[0].widthMm = 0, /surface widthMm/],
    ['tshirt', type => type.surfaces[0].quad = [{x: 0, y: 0}], /surface quad/],
    ['mousepad', type => type.surfaces.push({...type.surfaces[0], id: 'back', views: ['back'], widthMm: 333}), /unverified nonprintable back/],
  ]) {
    const {createStorage} = await import('../server/storage.mjs');
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-mixed-contract-'));
    const store = await createStorage({dataDir});
    t.after(async () => {await fs.rm(dataDir, {recursive: true, force: true});});
    const source = {id: 'partial-mixed', title: 'Source', kind, color: '#ffffff', price: 29, artworkUrl: '', sizes: ['S'], placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, createdAt: '2026-01-01T00:00:00Z', status: 'draft'};
    await store.upsert('products', source); await migrateCatalog(store);
    const migrated = await store.get('products', source.id), type = await store.get('productTypes', migrated.catalog.typeId);
    type.material = {old: true}; mutate(type);
    await store.upsert('productTypes', type); await store.upsert('products', source);
    await store.close();
    const script = `import assert from 'node:assert/strict'; import {startServer} from './server/index.mjs'; await assert.rejects(startServer({dataDir: ${JSON.stringify(dataDir)}}), new RegExp(${JSON.stringify(expected.source)}));`;
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {cwd: new URL('..', import.meta.url), stdio: 'pipe'});
    const reopened = await createStorage({dataDir});
    assert.deepEqual(await reopened.get('products', source.id), source);
    assert.deepEqual(await reopened.get('productTypes', type.id), type);
    await reopened.close();
  }
});
