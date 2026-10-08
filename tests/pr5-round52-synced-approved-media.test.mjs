import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {deriveMockupApprovals, deriveApprovedMockupMediaState} from '../server/shopify.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
async function fixture(t, status = 'synced') {
 const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round52-media-')), app = await startServer({dataDir});
 t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
 const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#cc3355'}}).png().toBuffer(), asset = await app.store.saveAsset({name: 'proof.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
 const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'}); product.status = status; product.mockupIds = ['proof', 'alternate', 'added', 'blank'];
 const proof = {id: 'proof', title: 'Proof', productId: product.id, imageUrl: asset.url, status: 'approved', createdAt: '2026-10-08T00:00:00Z', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}};
 const otherBytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#3355cc'}}).png().toBuffer(), otherAsset = await app.store.saveAsset({name: 'alternate.png', dataUrl: `data:image/png;base64,${otherBytes.toString('base64')}`});
 const addedBytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#33cc55'}}).png().toBuffer(), addedAsset = await app.store.saveAsset({name: 'added.png', dataUrl: `data:image/png;base64,${addedBytes.toString('base64')}`});
 const alternate = {...structuredClone(proof), id: 'alternate', imageUrl: otherAsset.url}; alternate.templateRecipe.product.catalog.selectedSizeId = product.catalog.variants.at(-1).sizeId;
 await app.store.upsert('products', product); await app.store.upsert('mockups', proof); await app.store.upsert('mockups', alternate);
 const backup = {id: 'immutable-media-history', products: [product], mockups: [proof, alternate]}; await app.store.upsert('catalogBackups', backup);
 const api = (body, method = 'POST', id = 'proof') => fetch(`http://127.0.0.1:${app.port}/api/records/mockups${method === 'DELETE' ? '/'+id : ''}`, {method, headers: {'content-type': 'application/json'}, ...(body ? {body: JSON.stringify(body)} : {})});
 return {app, dataDir, product, proof, alternate, backup, asset, bytes, otherAsset, otherBytes, addedAsset, addedBytes, api, async unchangedHistory() {assert.deepEqual(await app.store.get('catalogBackups', backup.id), backup); assert.deepEqual(await fs.readFile(asset.path), bytes); assert.deepEqual(await fs.readFile(otherAsset.path), otherBytes); assert.deepEqual(await fs.readFile(addedAsset.path), addedBytes);}, async reopen(expected) {const store = await createStorage({dataDir}); try {assert.deepEqual(await store.get('products', product.id), expected); assert.deepEqual(await store.get('catalogBackups', backup.id), backup);} finally {await store.close();}}};
}
for (const action of ['add', 'revoke', 'delete']) test(`Synced effective approved media ${action} demotes with alternate proof and preserves history; undo cannot restore Synced`, async t => {
 const f = await fixture(t), before = await deriveMockupApprovals(f.product, await f.app.store.list('mockups'), f.app.store); assert.deepEqual([...before.mockupIds].sort(), ['alternate', 'proof']);
 const response = action === 'add' ? await f.api({...f.proof, id: 'added', imageUrl: f.addedAsset.url}) : action === 'revoke' ? await f.api({id: 'proof', status: 'draft'}) : await f.api(null, 'DELETE'); assert.equal(response.status, 200, await response.clone().text());
 const saved = await f.app.store.get('products', f.product.id); assert.equal(saved.status, 'draft'); assert.equal(saved.revision, f.product.revision + 1);
 const {updatedAt, ...rest} = saved; assert.ok(updatedAt); assert.deepEqual({...rest, status: f.product.status, revision: f.product.revision}, f.product);
 const after = await deriveMockupApprovals(saved, await f.app.store.list('mockups'), f.app.store); assert.ok(after.mockupIds.includes('alternate')); assert.notDeepEqual(after.mockupIds, before.mockupIds);
 if (action !== 'add') {assert.equal((await f.api(f.proof)).status, 200); assert.deepEqual(await f.app.store.get('products', f.product.id), saved);}
 await f.unchangedHistory(); await f.reopen(saved);
});

test('Ready alternate remains byte-identical; no-op metadata and ineffective approvals do not stale Synced', async t => {
 const ready = await fixture(t, 'ready'); assert.equal((await ready.api({id: 'proof', status: 'draft'})).status, 200); assert.deepEqual(await ready.app.store.get('products', ready.product.id), ready.product);
 assert.equal((await ready.api({id: 'alternate', status: 'draft'})).status, 200); assert.equal((await ready.app.store.get('products', ready.product.id)).status, 'draft'); await ready.unchangedHistory();
 const f = await fixture(t); for (const body of [{id: 'proof', status: 'approved'}, {id: 'proof', title: 'Metadata only'}, {...f.proof, id: 'unselected'}, {...f.proof, id: 'foreign', productId: 'another'}, {...f.proof, id: 'added', templateRecipe: {...f.proof.templateRecipe, product: {...f.proof.templateRecipe.product, mockupBackgroundColor: '#000000'}}}]) {const r = await f.api(body); assert.equal(r.status, 200, await r.clone().text()); assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);}
 const denied = await f.api({id: 'proof', imageUrl: '/samples/bloom.png'}); assert.equal(denied.status, 400); assert.match((await denied.json()).error, /Approved mockup visuals/); assert.deepEqual(await f.app.store.get('products', f.product.id), f.product); await f.unchangedHistory();
});


test('validated blank supplementary additions and deletions stale Synced while duplicate aliases with unchanged upload coverage do not', async t => {
 const f = await fixture(t); const before = await deriveApprovedMockupMediaState(f.product, await f.app.store.list('mockups'), f.app.store);
 const alias = {...f.proof, id: 'added'}; assert.equal((await f.api(alias)).status, 200); assert.deepEqual(await f.app.store.get('products', f.product.id), f.product); assert.deepEqual(await deriveApprovedMockupMediaState(f.product, await f.app.store.list('mockups'), f.app.store), before);
 const blank = {...structuredClone(f.proof), id: 'blank', imageUrl: f.addedAsset.url}; blank.templateRecipe.view = 'back';
 assert.equal((await deriveMockupApprovals(f.product, [blank], f.app.store)).mockupIds.length, 0);
 assert.equal((await f.api(blank)).status, 200); let saved = await f.app.store.get('products', f.product.id); assert.equal(saved.status, 'draft');
 const media = await deriveApprovedMockupMediaState(f.product, await f.app.store.list('mockups'), f.app.store); assert.equal(media.length, before.length + 1);
 await f.app.store.upsert('products', {...saved, status: 'synced'}); assert.equal((await f.api(null, 'DELETE', 'blank')).status, 200); saved = await f.app.store.get('products', f.product.id); assert.equal(saved.status, 'draft'); await f.unchangedHistory(); await f.reopen(saved);
});

test('distinct current media with changed color coverage stales Synced', async t => {
 const f = await fixture(t), changed = {...structuredClone(f.proof), id: 'added', imageUrl: f.addedAsset.url};
 // Enabled variant color is authoritative in the frozen recipe.
 const other = f.product.catalog.typeSnapshot.colors.find(c => c.id !== f.product.catalog.selectedColorId); assert.ok(other);
 changed.templateRecipe.product.catalog.selectedColorId = other.id; changed.templateRecipe.product.color = other.hex;
 const before = await deriveApprovedMockupMediaState(f.product, await f.app.store.list('mockups'), f.app.store); assert.equal((await f.api(changed)).status, 200); const saved = await f.app.store.get('products', f.product.id); assert.equal(saved.status, 'draft');
 const after = await deriveApprovedMockupMediaState(saved, await f.app.store.list('mockups'), f.app.store); assert.notDeepEqual(after, before); await f.unchangedHistory();
});

test('unexpected storage failure aborts approved media mutation without product or proof writes', async t => {
 const second = await fixture(t); const readFile = fs.readFile; fs.readFile = async (file, ...args) => {if (file === second.asset.path) throw Object.assign(new Error('Storage failed'), {code: 'EIO'}); return readFile(file, ...args);};
 try {const response = await second.api({id: 'proof', status: 'draft'}); assert.equal(response.status, 500); assert.deepEqual(await second.app.store.get('products', second.product.id), second.product); assert.deepEqual(await second.app.store.get('mockups', 'proof'), second.proof);}
 finally {fs.readFile = readFile;} await second.unchangedHistory(); await second.reopen(second.product);
});

test('concurrent product winner during upload signature derivation rejects the entire approval mutation', async t => {
 const f = await fixture(t), assetById = f.app.store.assetById; let reads = 0, winner;
 f.app.store.assetById = async id => {if (++reads === 2) {winner = {...f.product, title: 'Concurrent merchant winner', revision: f.product.revision + 1}; await f.app.store.upsertRevision('products', winner, f.product.revision);} return assetById(id);};
 const response = await f.api({id: 'proof', status: 'draft'}); assert.equal(response.status, 409, await response.clone().text()); assert.ok(winner); assert.deepEqual(await f.app.store.get('products', f.product.id), winner); assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof); await f.unchangedHistory(); await f.reopen(winner);
});

test('queued commit rechecks epoch after completed media reads, and durable EIO rolls back mockup and product together', async t => {
 const f = await fixture(t); let release, entered;
 const gate = new Promise(resolve => {release = resolve;}), reached = new Promise(resolve => {entered = resolve;}), commit = f.app.store.commitMockupMutation;
 f.app.store.commitMockupMutation = async (...args) => {entered(); await gate; return commit(...args);}; t.after(() => release());
 const pending = f.api({id: 'proof', status: 'draft'}); await reached;
 const winner = {...f.product, title: 'Queued winner', revision: f.product.revision + 1}; await f.app.store.upsertRevision('products', winner, f.product.revision); release(); assert.equal((await pending).status, 409); assert.deepEqual(await f.app.store.get('products', f.product.id), winner); assert.deepEqual(await f.app.store.get('mockups', 'proof'), f.proof); await f.reopen(winner);
 const second = await fixture(t), rename = fs.rename; let failed = false;
 fs.rename = async (source, target) => {if (!failed && target === path.join(second.dataDir, 'pod-studio.sqlite')) {failed = true; throw Object.assign(new Error('Persistence failed'), {code: 'EIO'});} return rename(source, target);};
 try {const response = await second.api({id: 'proof', status: 'draft'}); assert.equal(response.status, 500); assert.equal(failed, true); assert.deepEqual(await second.app.store.get('products', second.product.id), second.product); assert.deepEqual(await second.app.store.get('mockups', 'proof'), second.proof);}
 finally {fs.rename = rename;}
 await second.app.store.upsert('catalogBackups', {id: 'queue-recovered'}); await second.unchangedHistory(); await second.reopen(second.product);
});
