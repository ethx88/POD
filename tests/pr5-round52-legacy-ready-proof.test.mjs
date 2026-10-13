import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {deriveMockupApprovals} from '../server/shopify.mjs';
async function fixture(t) {
 const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round52-legacy-')), app = await startServer({dataDir}); t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
 const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#cc3355'}}).png().toBuffer(), asset = await app.store.saveAsset({name: 'proof.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
 const product = {id: 'legacy', title: 'Legacy', kind: 'tshirt', color: '#ffffff', price: 20, artworkUrl: asset.url, placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, exportWidth: 1800, exportHeight: 2400, sizes: ['S'], createdAt: '2026-01-01T00:00:00Z', status: 'draft', mockupIds: ['proof']};
 const proof = {id: 'proof', title: 'Proof', productId: product.id, status: 'approved', imageUrl: asset.url, createdAt: product.createdAt, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: structuredClone(product)}};
 await app.store.upsert('products', product); const backup = {id: 'legacy-history', products: [product], mockups: [proof]}; await app.store.upsert('catalogBackups', backup);
 return {app, dataDir, product, proof, backup, bytes, asset, async post(body) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});}, async verify(expected) {const reopened = await createStorage({dataDir}); try {assert.deepEqual(await reopened.get('products', product.id), expected); assert.deepEqual(await reopened.get('catalogBackups', backup.id), backup); assert.deepEqual(await fs.readFile(asset.path), bytes);} finally {await reopened.close();}}};
}
for (const reason of ['missing', 'stale', 'unselected', 'foreign', 'missing-file']) test(`legacy Ready rejects ${reason} proof without changing product/history`, async t => {
 const f = await fixture(t), proof = structuredClone(f.proof);
 if (reason === 'stale') proof.templateRecipe.product.placement.rotation = 12;
 if (reason === 'unselected') proof.id = 'unselected'; if (reason === 'foreign') proof.productId = 'foreign';
 if (reason !== 'missing') await f.app.store.upsert('mockups', proof);
 if (reason === 'missing-file') {proof.imageUrl = '/assets/nonexistent'; await f.app.store.upsert('mockups', proof);}
 assert.equal((await deriveMockupApprovals(f.product, await f.app.store.list('mockups'), f.app.store)).mockupIds.length, 0);
 const r = await f.post({...f.product, status: 'ready'}); assert.equal(r.status, 400, await r.clone().text()); await f.verify(f.product);
});
test('legacy Ready accepts current selected local proof and preserves raw record and historical bytes', async t => {
 const f = await fixture(t); await f.app.store.upsert('mockups', {...f.proof, status: 'ready'});
 const readyStatus = await f.post({...f.product, status: 'ready'}); assert.equal(readyStatus.status, 200); assert.deepEqual(await readyStatus.json(), {...f.product, status: 'ready'});
 await f.app.store.upsert('mockups', f.proof);
 const r = await f.post({...f.product, status: 'ready'}); assert.equal(r.status, 200, await r.clone().text()); const saved = await r.json(); assert.deepEqual(saved, {...f.product, status: 'ready'}); assert.deepEqual((await deriveMockupApprovals(saved, [f.proof], f.app.store)).mockupIds, ['proof']); await f.verify(saved);
});

test('current legacy proof does not bypass invalid currency or changed artwork; direct sync rejects missing proof before transport', async t => {
 const f = await fixture(t); await f.app.store.upsert('mockups', f.proof); await f.app.store.upsert('stores', {id: 'shop', name: 'Shop', domain: 'round52.myshopify.com'});
 for (const change of [{storeOverrides: {shop: {currency: 'US', prices: {}}}}, {artworkUrl: '/samples/bloom.png'}]) {const r = await f.post({...f.product, ...change, status: 'ready'}); assert.equal(r.status, 400, await r.clone().text()); assert.deepEqual(await f.app.store.get('products', f.product.id), f.product);}
 await f.app.store.delete('mockups', 'proof'); const direct = {...f.product, status: 'ready'}; await f.app.store.upsert('products', direct);
 const nativeFetch = globalThis.fetch; let transports = 0; globalThis.fetch = async (url, options) => {if (String(url).startsWith('https:')) {transports++; throw new Error('Unexpected Shopify dispatch');} return nativeFetch(url, options);}; t.after(() => {globalThis.fetch = nativeFetch;});
 const response = await nativeFetch(`http://127.0.0.1:${f.app.port}/api/stores/shop/sync`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({productId: direct.id})}); assert.equal(response.status, 400, await response.clone().text()); assert.equal(transports, 0); await f.verify(direct);
});
