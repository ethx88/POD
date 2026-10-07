import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {migrateCatalog} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round32-design-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(collection, value) {const response = await fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)}); assert.equal(response.status, 200, await response.clone().text()); return response.json();}};
}
function legacy(id, artworkUrl = '') {return {id, title: `Legacy ${id}`, kind: 'mug', color: '#ffffff', price: 19, sizes: ['11oz'], artworkUrl, placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, exportWidth: 1800, exportHeight: 2400, status: 'draft', createdAt: '2026-01-01T00:00:00Z', mockupIds: [`proof-${id}`]};}
function design(id, imageUrl = '', fields = {}) {return {id, title: 'Merchant design', imageUrl, createdAt: '2020-01-01T00:00:00Z', tags: ['merchant'], source: 'merchant', version: 9, ...fields};}
const base = 'legacy-design-a9f37ed7';
const alternate = `${base}-${createHash('sha256').update('foo').digest('hex')}`;
async function artwork(f) {const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ca3456'}}).png().toBuffer(); const asset = await f.app.store.saveAsset({name: 'saved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`}); return {asset, bytes};}
async function history(f, p) {const row = {id: p.mockupIds[0], title: 'Historical approval', productId: p.id, imageUrl: p.artworkUrl, status: 'approved', createdAt: p.createdAt, templateRecipe: {version: 2, product: structuredClone(p)}}; await f.app.store.upsert('mockups', row); return row;}

test('implicit legacy design ID collisions preserve merchant designs and allocate a distinct owned design before actual API/SQLite restart', async t => {
  const f = await fixture(t), {asset, bytes} = await artwork(f), p = legacy('foo', asset.url);
  const foreign = await f.post('designs', design(base, asset.url));
  const occupied = await f.post('designs', design(alternate, asset.url, {source: 'catalog-migration', legacyProductId: 'another-product'}));
  const saved = await f.post('products', p), proof = await history(f, saved);
  await f.restart(); const migrated = await f.app.store.get('products', p.id);
  assert.notEqual(migrated.designId, foreign.id); assert.notEqual(migrated.designId, occupied.id);
  assert.equal(migrated.designId, `${alternate}-1`); assert.equal(migrated.catalog.designVersion, 1);
  assert.ok(migrated.catalog.layouts.every(layout => layout.designId === migrated.designId));
  assert.equal(migrated.artworkUrl, saved.artworkUrl); assert.deepEqual(migrated.placement, saved.placement);
  const generated = await f.app.store.get('designs', migrated.designId); assert.equal(generated.source, 'catalog-migration'); assert.equal(generated.legacyProductId, p.id); assert.equal(generated.imageUrl, p.artworkUrl);
  assert.deepEqual(await f.app.store.get('designs', foreign.id), foreign); assert.deepEqual(await f.app.store.get('designs', occupied.id), occupied);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); assert.deepEqual(backup.products.find(row => row.id === p.id), saved); assert.deepEqual(backup.designs.find(row => row.id === foreign.id), foreign);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), migrated); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup); assert.deepEqual(await f.app.store.get('mockups', proof.id), proof); assert.deepEqual(await fs.readFile(asset.path), bytes);
});

test('unowned old partial generated design is not blessed; newly owned design is reused after final product write failure and restart', async t => {
  const f = await fixture(t), p = legacy('foo');
  const old = {...design(base), title: p.title, imageUrl: p.artworkUrl, createdAt: p.createdAt, source: 'catalog-migration', tags: [], version: 1};
  await f.post('designs', old); const saved = await f.post('products', p);
  const upsert = f.app.store.upsert; f.app.store.upsert = async (collection, row) => {if (collection === 'products' && row.catalog) throw new Error('Disposable final migration write failure'); return upsert(collection, row);};
  try {await assert.rejects(migrateCatalog(f.app.store), /final migration write failure/);} finally {f.app.store.upsert = upsert;}
  const generated = (await f.app.store.list('designs')).find(row => row.legacyProductId === p.id);
  assert.ok(generated); assert.equal(generated.id, alternate); assert.deepEqual(await f.app.store.get('designs', base), old); assert.deepEqual(await f.app.store.get('products', p.id), saved);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1');
  await f.restart(); const migrated = await f.app.store.get('products', p.id);
  assert.equal(migrated.designId, generated.id); assert.deepEqual(await f.app.store.get('designs', generated.id), generated);
  assert.equal((await f.app.store.list('designs')).filter(row => row.legacyProductId === p.id).length, 1);
  assert.deepEqual(await f.app.store.get('designs', base), old); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
});

test('two product IDs with the same legacy hash candidate never share generated design provenance; explicit design IDs still retain merchant intent', async t => {
  const f = await fixture(t), ids = ['probe-28591c5b87c75760', 'probe-e10b29eb18298602'], sources = [];
  for (const id of ids) sources.push(await f.post('products', legacy(id)));
  const explicitDesign = await f.post('designs', design('intentional-design'));
  const explicit = await f.post('products', {...legacy('explicit'), designId: explicitDesign.id});
  await f.restart(); const migrated = await Promise.all(ids.map(id => f.app.store.get('products', id)));
  assert.ok(migrated.some(p => p.designId === 'legacy-design-a5ea5056')); assert.notEqual(migrated[1].designId, migrated[0].designId);
  for (const p of migrated) assert.equal((await f.app.store.get('designs', p.designId)).legacyProductId, p.id);
  assert.equal((await f.app.store.get('products', explicit.id)).catalog.designVersion, explicitDesign.version);
  assert.equal((await f.app.store.get('products', explicit.id)).designId, explicitDesign.id); assert.deepEqual(await f.app.store.get('designs', explicitDesign.id), explicitDesign);
  const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); for (const p of sources) assert.deepEqual(backup.products.find(row => row.id === p.id), p);
  await f.restart(); for (const p of migrated) assert.deepEqual(await f.app.store.get('products', p.id), p);
});

test('bounded design ID exhaustion fails safely with no foreign design write or product replacement', async t => {
  const f = await fixture(t), p = await f.post('products', legacy('foo'));
  const ids = [base, alternate, ...Array.from({length: 63}, (_, i) => `${alternate}-${i + 1}`)];
  const foreign = ids.map(id => design(id)); for (const row of foreign) await f.app.store.upsert('designs', row);
  const upsert = f.app.store.upsert; let designWrites = 0; f.app.store.upsert = async (collection, row) => {if (collection === 'designs') designWrites++; return upsert(collection, row);};
  try {await assert.rejects(migrateCatalog(f.app.store), /could not allocate.*design ID/i);} finally {f.app.store.upsert = upsert;}
  assert.equal(designWrites, 0); assert.deepEqual(await f.app.store.get('products', p.id), p);
  for (const row of foreign) assert.deepEqual(await f.app.store.get('designs', row.id), row);
  assert.deepEqual((await f.app.store.get('catalogBackups', 'catalog-v1')).products.find(row => row.id === p.id), p);
});
