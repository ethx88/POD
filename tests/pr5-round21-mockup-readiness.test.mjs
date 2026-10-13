import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

async function fixture(t, status = 'ready') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round21-proof-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const request = async (route, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(`http://127.0.0.1:${app.port}${route}`, {method, headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    return {status: response.status, value: await response.json()};
  };
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#194cee'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'proof.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
  const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
  product.status = status; product.mockupIds = ['proof'];
  const proof = {id: 'proof', title: 'Proof', productId: product.id, imageUrl: asset.url, status: 'approved', createdAt: '2026-01-01T00:00:00Z', source: 'product-template', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}};
  await app.store.upsert('products', product); await app.store.upsert('mockups', proof);
  return {app, request, product, proof, asset, bytes, dataDir};
}
for (const status of ['ready', 'synced']) for (const action of ['delete', 'draft', 'move', 'recipe']) {
  test(`direct mockup ${action} atomically demotes ${status} after losing its last current proof`, async t => {
    const f = await fixture(t, status);
    const candidate = {...f.proof};
    if (action === 'draft') candidate.status = 'draft';
    if (action === 'move') candidate.productId = 'another-product';
    if (action === 'recipe') {candidate.templateRecipe = structuredClone(candidate.templateRecipe); candidate.templateRecipe.product.catalog.layouts[0].artworkUrl = '';}
    if (action === 'move' || action === 'recipe') {
      const history = {id: 'visual-history', products: [structuredClone(f.product)], mockups: [structuredClone(f.proof)]};
      await f.app.store.upsert('catalogBackups', history);
      const epoch = f.app.store.mutationVersion();
      const blocked = await f.request('/api/records/mockups', candidate);
      assert.equal(blocked.status, 400); assert.match(blocked.value.error, /Approved mockup visuals cannot be replaced/);
      assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
      assert.deepEqual(await f.app.store.get('mockups', f.proof.id), f.proof);
      assert.deepEqual(await f.app.store.get('catalogBackups', history.id), history);
      assert.equal(f.app.store.mutationVersion(), epoch); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
      assert.equal((await f.request('/api/records/mockups', {id: f.proof.id, status: 'draft'})).status, 200);
      const revoked = await f.app.store.get('mockups', f.proof.id);
      assert.deepEqual(revoked, {...f.proof, status: 'draft'});
      candidate.status = 'draft';
      assert.deepEqual(await f.app.store.get('catalogBackups', history.id), history);
    }
    const result = action === 'delete' ? await f.request('/api/records/mockups/proof', undefined, 'DELETE') : await f.request('/api/records/mockups', candidate);
    assert.equal(result.status, 200, JSON.stringify(result.value));
    const saved = await f.app.store.get('products', f.product.id);
    assert.equal(saved.status, 'draft'); assert.equal(saved.revision, f.product.revision + 1);
    const {updatedAt, ...unchanged} = saved; assert.ok(updatedAt); assert.deepEqual({...unchanged, status: f.product.status, revision: f.product.revision}, f.product);
    assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
    if (action !== 'delete') assert.deepEqual(await f.app.store.get('mockups', 'proof'), candidate);
    if (action === 'move' || action === 'recipe') assert.deepEqual(await f.app.store.get('catalogBackups', 'visual-history'), {id: 'visual-history', products: [f.product], mockups: [f.proof]});
    const reopened = await createStorage({dataDir: f.dataDir});
    try {assert.deepEqual(await reopened.get('products', f.product.id), saved); assert.deepEqual(await reopened.get('mockups', 'proof'), action === 'delete' ? null : candidate); assert.deepEqual(await fs.readFile((await reopened.assetById(f.asset.id)).path), f.bytes);} finally {await reopened.close();}
  });
}
test('another enabled variant genuine proof preserves readiness and revision; stale approval does not', async t => {
  const f = await fixture(t);
  const variantProduct = structuredClone(f.product); variantProduct.catalog.selectedSizeId = variantProduct.catalog.variants.at(-1).sizeId;
  const second = {...f.proof, id: 'second', templateRecipe: {...f.proof.templateRecipe, product: variantProduct}};
  f.product.mockupIds.push('second'); await f.app.store.upsert('products', f.product); await f.app.store.upsert('mockups', second);
  assert.equal((await f.request('/api/records/mockups/proof', undefined, 'DELETE')).status, 200);
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.equal((await f.request('/api/records/mockups', {...second, status: 'draft'})).status, 200);
  assert.equal((await f.app.store.get('products', f.product.id)).status, 'draft');
});
test('concurrent product edit during proof derivation rejects mutation without losing the edit or approval', async t => {
  const f = await fixture(t);
  const original = f.app.store.assetById; let edited = false;
  f.app.store.assetById = async id => {if (!edited) {edited = true; await f.app.store.upsertRevision('products', {...f.product, revision: f.product.revision + 1, title: 'Concurrent title'}, f.product.revision);} return original(id);};
  // A retained proof forces the prospective proof matcher to await its asset read.
  const second = {...f.proof, id: 'second'}; f.product.mockupIds.push('second');
  await f.app.store.upsert('products', f.product); await f.app.store.upsert('mockups', second);
  const result = await f.request('/api/records/mockups', {...f.proof, status: 'draft'});
  assert.equal(result.status, 409, JSON.stringify(result.value));
  assert.equal((await f.app.store.get('products', f.product.id)).title, 'Concurrent title');
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof);
});

test('proof reassignment evaluates both the old and new ready products without modifying recipes', async t => {
  const f = await fixture(t);
  const other = {...structuredClone(f.product), id: 'other', mockupBackgroundColor: '#123456'};
  await f.app.store.upsert('products', other);
  const history = {id: 'reassignment-history', products: [structuredClone(f.product), structuredClone(other)], mockups: [structuredClone(f.proof)]};
  await f.app.store.upsert('catalogBackups', history);
  const moved = {...f.proof, productId: other.id};
  const epoch = f.app.store.mutationVersion(), blocked = await f.request('/api/records/mockups', moved);
  assert.equal(blocked.status, 400); assert.match(blocked.value.error, /Approved mockup visuals cannot be replaced/);
  for (const product of [f.product, other]) assert.deepEqual(await f.app.store.get('products', product.id), product);
  assert.deepEqual(await f.app.store.get('mockups', f.proof.id), f.proof);
  assert.deepEqual(await f.app.store.get('catalogBackups', history.id), history);
  assert.equal(f.app.store.mutationVersion(), epoch); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
  assert.equal((await f.request('/api/records/mockups', {id: f.proof.id, status: 'draft'})).status, 200);
  assert.deepEqual(await f.app.store.get('products', other.id), other);
  moved.status = 'draft';
  assert.equal((await f.request('/api/records/mockups', moved)).status, 200);
  for (const product of [f.product, other]) {
    const saved = await f.app.store.get('products', product.id);
    assert.equal(saved.status, 'draft'); assert.equal(saved.revision, product.revision + 1);
  }
  assert.deepEqual((await f.app.store.get('mockups', moved.id)).templateRecipe, f.proof.templateRecipe);
  assert.deepEqual(await f.app.store.get('catalogBackups', history.id), history);
  assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});
test('proof revocation during a ready product save rejects the stale approval result', async t => {
  const f = await fixture(t);
  const original = f.app.store.assetById; let revoked = false;
  f.app.store.assetById = async id => {if (!revoked) {revoked = true; await f.app.store.upsert('mockups', {...f.proof, status: 'draft'});} return original(id);};
  const result = await f.request('/api/records/products', {...f.product, title: 'Stale save'});
  assert.equal(result.status, 409, JSON.stringify(result.value));
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
});
test('failed persistence keeps mockup and readiness consistent in memory and in SQLite before shutdown', async t => {
  const f = await fixture(t);
  const rename = fs.rename;
  let failed = false;
  fs.rename = async (...args) => {if (!failed && args[1] === path.join(f.dataDir, 'pod-studio.sqlite')) {failed = true; throw new Error('Fixture persistence failure');} return rename(...args);};
  let result;
  try {result = await f.request('/api/records/mockups/proof', undefined, 'DELETE');} finally {fs.rename = rename;}
  assert.equal(result.status, 500, JSON.stringify(result.value));
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof);
  // Reopen before close: rejected SQL must already be rolled back in both views.
  const reopened = await createStorage({dataDir: f.dataDir});
  try {assert.deepEqual(await reopened.get('products', f.product.id), f.product); assert.deepEqual(await reopened.get('mockups', 'proof'), f.proof); assert.deepEqual(await fs.readFile((await reopened.assetById(f.asset.id)).path), f.bytes);} finally {await reopened.close();}
  await f.app.store.upsert('designs', {id: 'recovery', title: 'Recovery'});
  await f.app.store.close();
  const recovered = await createStorage({dataDir: f.dataDir});
  try {assert.deepEqual(await recovered.get('products', f.product.id), f.product); assert.deepEqual(await recovered.get('mockups', 'proof'), f.proof); assert.deepEqual(await fs.readFile((await recovered.assetById(f.asset.id)).path), f.bytes);} finally {await recovered.close();}
});
test('alternate proof changing during its asset await rejects the entire mockup mutation', async t => {
  const f = await fixture(t);
  const second = {...f.proof, id: 'second'}; f.product.mockupIds.push('second');
  await f.app.store.upsert('products', f.product); await f.app.store.upsert('mockups', second);
  const original = f.app.store.assetById; let revoked = false;
  f.app.store.assetById = async id => {if (!revoked) {revoked = true; await f.app.store.upsert('mockups', {...second, status: 'draft'});} return original(id);};
  const result = await f.request('/api/records/mockups', {...f.proof, status: 'draft'});
  assert.equal(result.status, 409, JSON.stringify(result.value));
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof);
});
test('invalidated image artifact demotes while preserving unrelated proof records and bytes', async t => {
  const f = await fixture(t);
  const unrelated = {...f.proof, id: 'unrelated', productId: 'other'};
  await f.app.store.upsert('mockups', unrelated);
  const history = {id: 'artifact-history', products: [structuredClone(f.product)], mockups: [structuredClone(f.proof), structuredClone(unrelated)]};
  await f.app.store.upsert('catalogBackups', history);
  const changed = {...f.proof, imageUrl: '/assets/00000000-0000-4000-8000-000000000000'};
  const epoch = f.app.store.mutationVersion(), blocked = await f.request('/api/records/mockups', changed);
  assert.equal(blocked.status, 400); assert.match(blocked.value.error, /Approved mockup visuals cannot be replaced/);
  assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);
  assert.deepEqual(await f.app.store.get('mockups', f.proof.id), f.proof);
  assert.deepEqual(await f.app.store.get('mockups', unrelated.id), unrelated);
  assert.deepEqual(await f.app.store.get('catalogBackups', history.id), history);
  assert.equal(f.app.store.mutationVersion(), epoch); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
  assert.equal((await f.request('/api/records/mockups', {id: f.proof.id, status: 'draft'})).status, 200);
  changed.status = 'draft';
  assert.equal((await f.request('/api/records/mockups', changed)).status, 200);
  assert.equal((await f.app.store.get('products', f.product.id)).status, 'draft');
  assert.deepEqual(await f.app.store.get('mockups', unrelated.id), unrelated);
  assert.deepEqual(await f.app.store.get('mockups', changed.id), changed);
  assert.deepEqual(await f.app.store.get('catalogBackups', history.id), history);
  assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});
test('legacy ready product is demoted without inventing a catalog revision', async t => {
  const f = await fixture(t);
  const legacy = {...f.product}; delete legacy.catalog; delete legacy.revision;
  await f.app.store.upsert('products', legacy);
  assert.equal((await f.request('/api/records/mockups/proof', undefined, 'DELETE')).status, 200);
  assert.deepEqual(await f.app.store.get('products', legacy.id), {...legacy, status: 'draft'});
});
