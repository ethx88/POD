import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct, createProductType, hasCatalogSnapshot, validateCatalogProduct} from '../shared/catalog.mjs';
const at = '2026-10-08T00:00:00Z';
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round41-catalog-null-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});},
    async post(body) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});}};
}
function product(id) {return createCatalogProduct(createProductType('tshirt', `type-${id}`), {id: 'design', title: 'Design', imageUrl: ''}, {id});}
async function history(f, p) {
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ff3355'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  p.artworkUrl = asset.url; p.mockupIds = [`history-${p.id}`];
  const mockup = {id: p.mockupIds[0], title: 'Approved history', productId: p.id, imageUrl: asset.url, status: 'approved', createdAt: at, templateRecipe: {version: 2, product: structuredClone(p)}};
  await f.app.store.upsert('mockups', mockup);
  return {asset, bytes, mockup, async unchanged() {assert.deepEqual(await f.app.store.get('mockups', mockup.id), mockup); assert.deepEqual(await fs.readFile(asset.path), bytes);}};
}

test('valid catalog cannot be cleared by partial POST or stale revision; normal partial catalog edits still enforce CAS', async t => {
  const f = await fixture(t), p = product('valid-catalog'), h = await history(f, p);
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  let r = await f.post(p); assert.equal(r.status, 200); let saved = await r.json();
  const backup = {id: 'catalog-v1', createdAt: at, products: [structuredClone(saved)], mockups: [h.mockup]}; await f.app.store.upsert('catalogBackups', backup);
  for (const body of [{id: p.id, catalog: null}, {id: p.id, catalog: null, revision: saved.revision},
    {id: p.id, catalog: null, revision: 0}, {id: p.id, catalog: false}, {id: p.id, catalog: ''}, {id: p.id, catalog: 0}]) {
    r = await f.post(body); assert.equal(r.status, 400, await r.clone().text());
    assert.deepEqual(await f.app.store.get('products', p.id), saved); await h.unchanged();
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  }
  r = await f.post({id: p.id, title: 'Missing revision'}); assert.equal(r.status, 409);
  r = await f.post({id: p.id, title: 'Explicit current edit', revision: saved.revision}); assert.equal(r.status, 200); const updated = await r.json();
  assert.deepEqual(updated.catalog, saved.catalog); assert.equal(updated.revision, saved.revision + 1);
  r = await f.post({...saved, title: 'Stale overwrite'}); assert.equal(r.status, 409); saved = updated;
  await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), saved); await h.unchanged();
  assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
});

test('usable historical shape remains protected even when latest semantics require explicit repair', async t => {
  const f = await fixture(t), p = product('historic-catalog'); p.catalog.typeSnapshot.sizeLabel = 'Color';
  p.catalog.layouts[0].layers = [{id: 'old-font', type: 'text', text: 'History', font: 'Retired font', weight: 999, sizePt: 18, color: '#123456', x: .2, y: .2, width: .4, height: .2, rotation: 0}];
  assert.equal(hasCatalogSnapshot(p), true); assert.throws(() => validateCatalogProduct(p));
  const h = await history(f, p); await f.app.store.upsert('products', p);
  const r = await f.post({id: p.id, catalog: null}); assert.equal(r.status, 400, await r.clone().text());
  await f.restart(); assert.deepEqual(await f.app.store.get('products', p.id), p); await h.unchanged();
});

test('explicit null repair remains available only for already malformed historical snapshots and resumes migration without rewriting evidence', async t => {
  for (const [index, catalogValue] of [{}, {version: 1, typeSnapshot: {colors: {}}}].entries()) {
    const f = await fixture(t), p = product(`malformed-${index}`); p.catalog = catalogValue;
    const h = await history(f, p); await f.app.store.upsert('products', p); await f.restart();
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); assert.deepEqual(backup.products.find(row => row.id === p.id), p);
    const r = await f.post({id: p.id, catalog: null}); assert.equal(r.status, 200, await r.clone().text()); const repaired = await r.json();
    assert.equal(repaired.catalog, null); for (const [field, value] of Object.entries(p)) if (field !== 'catalog') assert.deepEqual(repaired[field], value);
    await f.restart(); const migrated = await f.app.store.get('products', p.id); validateCatalogProduct(migrated);
    assert.equal(hasCatalogSnapshot(migrated), true); assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup); await h.unchanged();
  }
});

test('catalogless legacy partial updates and explicit null remain compatible until normal startup migration', async t => {
  const f = await fixture(t), p = product('legacy-no-catalog'); delete p.catalog; delete p.revision;
  let r = await f.post(p); assert.equal(r.status, 200); const saved = await r.json(); assert.equal(Object.hasOwn(saved, 'revision'), false);
  r = await f.post({id: p.id, title: 'Legacy partial edit', catalog: null}); assert.equal(r.status, 200); const updated = await r.json();
  assert.equal(updated.catalog, null); assert.equal(updated.title, 'Legacy partial edit'); assert.equal(updated.revision, saved.revision);
  await f.restart(); validateCatalogProduct(await f.app.store.get('products', p.id));
});

for (const [label, catalogValue] of [['malformed', {}], ['null', null], ['false', false], ['zero', 0], ['empty', ''], ['absent', undefined]])
for (const action of ['repair', 'delete']) test(`${label} catalog null repair cannot overwrite concurrent ${action} across store-override validation await`, async t => {
  const f = await fixture(t), p = product('concurrent-repair'), validCatalog = structuredClone(p.catalog);
  await f.app.store.upsert('productTypes', validCatalog.typeSnapshot);
  if (catalogValue === undefined) delete p.catalog; else p.catalog = catalogValue;
  p.storeOverrides = {shop: {currency: 'USD', prices: {}}}; await f.app.store.upsert('stores', {id: 'shop', name: 'Shop', domain: 'fixture.myshopify.com'});
  const h = await history(f, p); await f.app.store.upsert('products', p);
  const backup = {id: 'catalog-v1', createdAt: at, products: [structuredClone(p)], mockups: [h.mockup]}; await f.app.store.upsert('catalogBackups', backup);
  const originalList = f.app.store.list; let reached, release, paused = false;
  const waiting = new Promise(resolve => {reached = resolve;}); const gate = new Promise(resolve => {release = resolve;});
  f.app.store.list = async collection => {const result = await originalList(collection); if (collection === 'stores' && !paused) {paused = true; reached(); await gate;} return result;};
  try {
    const pending = f.post({id: p.id, catalog: null}); await waiting;
    let expected;
    if (action === 'repair') {const r = await f.post({...p, catalog: validCatalog, revision: p.revision}); assert.equal(r.status, 200, await r.clone().text()); expected = await r.json();}
    else {const r = await fetch(`http://127.0.0.1:${f.app.port}/api/records/products/${p.id}`, {method: 'DELETE'}); assert.equal(r.status, 200, await r.clone().text()); expected = null;}
    release(); const stale = await pending; assert.equal(stale.status, 409, await stale.clone().text());
    assert.deepEqual(await f.app.store.get('products', p.id), expected);
    if (action === 'repair') await h.unchanged();
    else {assert.equal(await f.app.store.get('mockups', h.mockup.id), null, 'explicit product deletion retains its existing owned-mockup deletion contract'); assert.deepEqual(await fs.readFile(h.asset.path), h.bytes);}
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  } finally {release(); f.app.store.list = originalList;}
});

for (const [label, catalogValue] of [['null', null], ['absent', undefined]])
test(`new ${label} legacy create cannot overwrite a valid catalog created while store-override validation awaits`, async t => {
  const f = await fixture(t), p = product('create-race'), validCatalog = structuredClone(p.catalog);
  await f.app.store.upsert('productTypes', validCatalog.typeSnapshot);
  if (catalogValue === undefined) delete p.catalog; else p.catalog = catalogValue; delete p.revision;
  p.storeOverrides = {shop: {currency: 'USD', prices: {}}}; await f.app.store.upsert('stores', {id: 'shop', name: 'Shop', domain: 'fixture.myshopify.com'});
  const h = await history(f, p), originalList = f.app.store.list; let reached, release, paused = false;
  const waiting = new Promise(resolve => {reached = resolve;}); const gate = new Promise(resolve => {release = resolve;});
  f.app.store.list = async collection => {const result = await originalList(collection); if (collection === 'stores' && !paused) {paused = true; reached(); await gate;} return result;};
  try {
    const pending = f.post(p); await Promise.race([waiting, pending.then(async r => {throw new Error(`Legacy create completed before the validation gate: ${r.status} ${(await r.clone().text()).slice(0, 200)}`);})]);
    const r = await f.post({...p, catalog: validCatalog}); assert.equal(r.status, 200, await r.clone().text()); const winner = await r.json();
    release(); const stale = await pending; assert.equal(stale.status, 409, await stale.clone().text());
    assert.deepEqual(await f.app.store.get('products', p.id), winner); await h.unchanged();
  } finally {release(); f.app.store.list = originalList;}
});
