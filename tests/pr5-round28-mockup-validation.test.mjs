import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {createCatalogProduct, createProductType, hasCatalogSnapshot, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import ts from 'typescript';
import {hasValidCalendarMockupPage, LIFESTYLE_PROJECTION} from '../shared/mockup-readiness.mjs';
import {layoutDrawsInk, resolvePrintSurface} from '../shared/print-layout.mjs';
const lifestyleSource = await fs.readFile(new URL('../src/lib/lifestyle-catalog.ts', import.meta.url), 'utf8');
const lifestyleAst = ts.createSourceFile('lifestyle-catalog.ts', lifestyleSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const producer = lifestyleAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createCatalogLifestyleRecipe');
assert.ok(producer, 'actual UI lifestyle recipe producer exists');
const producerCode = ts.transpileModule(producer.getText(lifestyleAst).replace(/^export /, ''), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const surfaceProducer = lifestyleAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'lifestyleSurface');
assert.ok(surfaceProducer, 'actual UI lifestyle surface selector exists');
const surfaceCode = ts.transpileModule(surfaceProducer.getText(lifestyleAst).replace(/^export /, ''), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const createCatalogLifestyleRecipe = Function('hasCatalogSnapshot', 'MOCKUP_COMPOSITOR', 'LIFESTYLE_PROJECTION', 'resolvePrintSurface', 'hasValidCalendarMockupPage', 'layoutDrawsInk', `${surfaceCode};${producerCode};return createCatalogLifestyleRecipe;`)(hasCatalogSnapshot, MOCKUP_COMPOSITOR, LIFESTYLE_PROJECTION, resolvePrintSurface, hasValidCalendarMockupPage, layoutDrawsInk);

const createdAt = '2020-01-01T00:00:00.000Z';
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round28-mockup-'));
  let app = await startServer({dataDir});
  t.after(async () => {if (app) await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#194cee'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'proof.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
  product.status = 'ready'; product.mockupIds = ['proof'];
  const proof = {id: 'proof', title: 'Proof', productId: product.id, imageUrl: asset.url, createdAt, status: 'approved', source: 'product-template', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}};
  await app.store.upsert('products', product); await app.store.upsert('mockups', proof);
  const post = (record) => fetch(`http://127.0.0.1:${app.port}/api/records/mockups`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(record)});
  return {get app() {return app;}, asset, bytes, product, proof, dataDir, post, async restart() {await app.close(); app = null; app = await startServer({dataDir});}};
}
async function snapshot(f) {return {mockups: await f.app.store.list('mockups'), products: await f.app.store.list('products'), mutationVersion: f.app.store.mutationVersion(), bytes: await fs.readFile((await f.app.store.assetById(f.asset.id)).path)};}
async function rejectsUnchanged(f, record) {
  const before = await snapshot(f), response = await f.post(record);
  assert.equal(response.status, 400, await response.clone().text());
  assert.deepEqual(await snapshot(f), before, 'invalid body never reaches mockup/proof mutation');
}
function composition(asset) {return {backgroundUrl: asset.url, backgroundName: 'Background', maskUrl: '', quad: [{x: .1, y: .1}, {x: .9, y: .1}, {x: .9, y: .9}, {x: .1, y: .9}], texture: 25, shadow: 18, opacity: 92, displacement: 10};}
function manualRecipe(f, version = 2) {return {version, ...composition(f.asset), productSnapshot: {title: f.product.title, artworkUrl: f.asset.url, placement: {...f.product.placement}, exportWidth: 1800, exportHeight: 2400}};}

test('public mockup API rejects missing required fields, unsafe URLs and malformed timestamps before storage mutation', async t => {
  const f = await fixture(t);
  await rejectsUnchanged(f, {id: 'bad', createdAt: 1});
  for (const patch of [{title: ''}, {title: 1}, {title: 'X'.repeat(241)}, {productId: ''}, {productId: {}}, {imageUrl: ''}, {imageUrl: 'https://external.example/private.png'}, {imageUrl: '/samples/../secret.png'}, {createdAt: 1}, {createdAt: 'invalid-date'}, {createdAt: null}, {status: 'synced'}, {status: null}, {source: {}}, {updatedAt: 1}]) {
    await rejectsUnchanged(f, {...f.proof, id: 'invalid-new', ...patch});
  }
  const state = await (await fetch(`http://127.0.0.1:${f.app.port}/api/state`)).json();
  assert.doesNotThrow(() => state.mockups.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)));
});

test('invalid updates cannot revoke current approval, demote Ready, increment revision or corrupt an immutable historical recipe', async t => {
  const f = await fixture(t);
  for (const patch of [{createdAt: 1}, {imageUrl: []}, {title: null}, {productId: 7}, {status: 'invalid'}, {templateRecipe: null}, {templateRecipe: {version: 2, view: 'side'}}]) await rejectsUnchanged(f, {id: 'proof', ...patch});
  await f.restart();
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof);
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path), f.bytes);
});

test('all recipe families reject malformed known shapes without mutating proof or assets', async t => {
  const f = await fixture(t);
  const manual = manualRecipe(f);
  const lifestyle = createCatalogLifestyleRecipe(f.product, 'front', composition(f.asset));
  const shapes = [
    {recipe: []}, {recipe: {...manual, version: 3}}, {recipe: {...manual, backgroundUrl: 1}}, {recipe: {...manual, quad: [{x: 0, y: 0}]}}, {recipe: {...manual, quad: [null, ...manual.quad.slice(1)]}}, {recipe: {...manual, texture: '25'}}, {recipe: {...manual, opacity: 101}}, {recipe: {...manual, productSnapshot: null}}, {recipe: {...manual, productSnapshot: {...manual.productSnapshot, title: 'X'.repeat(50001)}}}, {recipe: {...manual, productSnapshot: {...manual.productSnapshot, placement: {x: 0}}}},
    {templateRecipe: {...f.proof.templateRecipe, version: 3}}, {templateRecipe: {...f.proof.templateRecipe, templateRevision: 'unknown'}}, {templateRecipe: {...f.proof.templateRecipe, product: []}}, {templateRecipe: {...f.proof.templateRecipe, product: {...f.product, title: 'X'.repeat(50001)}}}, {templateRecipe: {...f.proof.templateRecipe, product: {...f.product, id: null}}}, {templateRecipe: {...f.proof.templateRecipe, compositor: {}}},
    {lifestyleRecipe: {...lifestyle, version: 2}}, {lifestyleRecipe: {...lifestyle, projection: 'unknown'}}, {lifestyleRecipe: {...lifestyle, product: null}}, {lifestyleRecipe: {...lifestyle, shadow: -1}},
  ];
  for (const shape of shapes) await rejectsUnchanged(f, {...f.proof, id: 'bad-recipe', ...shape});
});

test('valid UI recipe families, legacy optional status and partial updates round-trip through API and restart exactly', async t => {
  const f = await fixture(t);
  const {status, source, templateRecipe, ...legacy} = f.proof;
  const records = [
    {...legacy, id: 'legacy-no-recipe'},
    {...legacy, id: 'manual-v1', status: 'ready', source: 'sample', recipe: manualRecipe(f, 1)},
    {...legacy, id: 'manual-v2', status: 'draft', source: 'upload', recipe: manualRecipe(f, 2)},
    {...legacy, id: 'template-v1', status: 'draft', source: 'product-template', templateRecipe: {version: 1, view: 'back', product: structuredClone(f.product)}},
    {...legacy, id: 'template-v3', status: 'draft', source: 'product-template', templateRecipe: {...templateRecipe, templateRevision: 'native-alpha-v3'}},
    {...legacy, id: 'template-v4', status: 'draft', source: 'product-template', templateRecipe},
    {...legacy, id: 'lifestyle', status: 'draft', source: 'upload', lifestyleRecipe: createCatalogLifestyleRecipe(f.product, 'front', composition(f.asset))},
  ];
  for (const record of records) {const response = await f.post(record); assert.equal(response.status, 200, await response.clone().text()); assert.deepEqual(await response.json(), record);}
  const partial = await f.post({id: 'legacy-no-recipe', title: 'Retained metadata'});
  assert.equal(partial.status, 200); assert.deepEqual(await partial.json(), {...records[0], title: 'Retained metadata'});
  const before = await f.app.store.list('mockups');
  await f.restart();
  assert.deepEqual(await f.app.store.list('mockups'), before);
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof, 'historical proof is never rewritten');
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path), f.bytes);
});

test('valid proof revocation still atomically demotes Ready with a current revision and preserves recipe bytes', async t => {
  const f = await fixture(t), response = await f.post({id: 'proof', status: 'draft'});
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), {...f.proof, status: 'draft'});
  const saved = await f.app.store.get('products', f.product.id);
  assert.equal(saved.status, 'draft'); assert.equal(saved.revision, f.product.revision + 1);
  const reopened = await createStorage({dataDir: f.dataDir});
  try {assert.deepEqual(await reopened.get('products', f.product.id), saved); assert.deepEqual(await reopened.get('mockups', 'proof'), {...f.proof, status: 'draft'});} finally {await reopened.close();}
});

test('valid mockup updates preserve the concurrent winner and rollback lost persistence acknowledgement', async t => {
  const f = await fixture(t);
  const commit = f.app.store.commitMockupMutation;
  let raced = false;
  f.app.store.commitMockupMutation = async (...args) => {
    if (!raced) {raced = true; await f.app.store.upsert('mockups', {...f.proof, title: 'Concurrent title'});}
    return commit(...args);
  };
  const conflicted = await f.post({id: 'proof', status: 'draft'});
  assert.equal(conflicted.status, 409, await conflicted.clone().text());
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), {...f.proof, title: 'Concurrent title'});
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  f.app.store.commitMockupMutation = commit;
  const rename = fs.rename;
  let failed = false;
  fs.rename = async (...args) => {if (!failed && args[1] === path.join(f.dataDir, 'pod-studio.sqlite')) {failed = true; throw Object.assign(new Error('Fixture EIO'), {code: 'EIO'});} return rename(...args);};
  let response;
  try {response = await f.post({id: 'proof', status: 'draft'});} finally {fs.rename = rename;}
  assert.equal(response.status, 500);
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), {...f.proof, title: 'Concurrent title'});
  const reopened = await createStorage({dataDir: f.dataDir});
  try {assert.deepEqual(await reopened.get('products', f.product.id), f.product); assert.deepEqual(await reopened.get('mockups', 'proof'), {...f.proof, title: 'Concurrent title'});} finally {await reopened.close();}
  await f.app.store.upsert('designs', {id: 'recovery', title: 'Recovery'});
  const recovered = await createStorage({dataDir: f.dataDir});
  try {assert.deepEqual(await recovered.get('products', f.product.id), f.product); assert.deepEqual(await recovered.get('mockups', 'proof'), {...f.proof, title: 'Concurrent title'});} finally {await recovered.close();}
  const retry = await f.post({id: 'proof', status: 'draft'});
  assert.equal(retry.status, 200);
  assert.equal((await f.app.store.get('products', f.product.id)).status, 'draft');
  assert.equal((await f.app.store.get('mockups', 'proof')).status, 'draft');
});

test('valid writes never migrate or rewrite unrelated raw historical records', async t => {
  const f = await fixture(t);
  const historical = {id: 'raw-historical', createdAt: 1, legacyMetadata: {note: 'Retained verbatim'}};
  await f.app.store.upsert('mockups', historical);
  const response = await f.post({...f.proof, id: 'new-valid', status: 'draft'});
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await f.app.store.get('mockups', historical.id), historical);
  await rejectsUnchanged(f, {id: historical.id, title: 'Invalid metadata stays rejected'});
  await f.restart();
  assert.deepEqual(await f.app.store.get('mockups', historical.id), historical);
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof);
});

test('frozen historical snapshots retain old fonts, labels, SVG artwork and missing legacy fields on metadata/status writes', async t => {
  const f = await fixture(t), captured = structuredClone(f.product);
  delete captured.status; delete captured.price; delete captured.createdAt;
  captured.artworkUrl = '/samples/historical-artwork.svg';
  captured.catalog.typeSnapshot.colors[0].name = 'Historical label '.repeat(60);
  delete captured.catalog.typeSnapshot.currency;
  captured.catalog.layouts[0].layers = [{id: 'old-text', type: 'text', text: 'Historical text', font: 'Old Custom Font', weight: 500, sizePt: 18, color: '#111111', align: 'left', tracking: 0, x: -.1, y: .1, width: .6, height: .1, rotation: 0}];
  const original = {...f.proof, id: 'historical-shape', status: 'draft', templateRecipe: {...f.proof.templateRecipe, product: captured}};
  await f.app.store.upsert('mockups', original);
  for (const patch of [{title: 'Historical metadata'}, {status: 'approved'}]) {
    const before = await f.app.store.get('mockups', original.id), response = await f.post({id: original.id, ...patch});
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual((await response.json()).templateRecipe, original.templateRecipe);
    assert.deepEqual(await f.app.store.get('mockups', original.id), {...before, ...patch});
  }
  await f.restart();
  assert.deepEqual((await f.app.store.get('mockups', original.id)).templateRecipe, original.templateRecipe);
  const legacyCapture = {title: 'Pre-catalog snapshot', artworkUrl: '/samples/historical-artwork.svg', placement: {...f.product.placement}};
  const legacy = {...f.proof, id: 'historical-v1', status: 'draft', templateRecipe: {version: 1, view: 'front', product: legacyCapture}};
  const saved = await f.post(legacy);
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(await saved.json(), legacy);
});

for (const version of [1, 2]) for (const action of ['title', 'revoke']) {
  test(`historical template v${version} ${action} accepts captured Ready SKU256, sizeName280 and quad-zone metadata`, async t => {
    const f = await fixture(t), captured = structuredClone(f.product);
    captured.catalog.variants[0].sku = 'S'.repeat(256);
    captured.catalog.variants[0].sizeName = 'M'.repeat(280);
    captured.catalog.typeSnapshot.sizes[0].name = 'M'.repeat(280);
    captured.catalog.typeSnapshot.surfaces[0].kind = 'quad';
    captured.catalog.typeSnapshot.surfaces[0].zone = {quad: [{x: .2, y: .2}, {x: .8, y: .2}, {x: .8, y: .8}, {x: .2, y: .8}], legacy: true};
    const recipe = {version, view: 'front', product: captured, ...(version === 2 ? {templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION} : {})};
    const original = {...f.proof, templateRecipe: recipe};
    await f.app.store.upsert('mockups', original);
    const patch = action === 'title' ? {title: 'Historical rename'} : {status: 'draft'};
    const response = await f.post({id: original.id, ...patch});
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await f.app.store.get('mockups', original.id), {...original, ...patch});
    await f.restart();
    assert.deepEqual((await f.app.store.get('mockups', original.id)).templateRecipe, recipe);
  });
}

for (const family of ['template-v1', 'template-v2', 'manual-v1', 'manual-v2']) for (const action of ['rename', 'revoke']) {
  test(`historical ${family} ${action} preserves captured title283 with strict outer title`, async t => {
    const f = await fixture(t), title = `${'D'.repeat(140)} - ${'T'.repeat(140)}`;
    assert.equal(title.length, 283, 'pre-validation batch producer combined two valid labels');
    const version = family.endsWith('v1') ? 1 : 2;
    const captured = {...structuredClone(f.product), title};
    const recipe = family.startsWith('template')
      ? {version, view: 'front', product: captured, ...(version === 2 ? {templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION} : {})}
      : {...manualRecipe(f, version), productSnapshot: {...manualRecipe(f, version).productSnapshot, title}};
    const {templateRecipe, ...base} = f.proof;
    const field = family.startsWith('template') ? 'templateRecipe' : 'recipe';
    const original = {...base, [field]: recipe};
    await f.app.store.upsert('mockups', original);
    const patch = action === 'rename' ? {title: 'Historical mockup rename'} : {status: 'draft'};
    const response = await f.post({id: original.id, ...patch});
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), {...original, ...patch});
    assert.deepEqual((await f.app.store.get('mockups', original.id))[field], recipe);
    await f.restart();
    assert.deepEqual(await f.app.store.get('mockups', original.id), {...original, ...patch});
    assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path), f.bytes);
  });
}
