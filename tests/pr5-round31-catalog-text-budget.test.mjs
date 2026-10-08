import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProductType, createCatalogProduct, validateCatalogProduct} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';
function text(value = 'Safe text', sizePt = 18) {return {id: 'text', type: 'text', name: 'Text', text: value, font: 'Be Vietnam Pro', weight: 400, sizePt, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .2, y: .2, width: .5, height: .2, rotation: 0};}
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round31-budget-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});}, async post(value) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});}};
}

test('current catalog API refuses excessive text raster work before mutation, while safe text and raw historical recipes survive restart', async t => {
  const f = await fixture(t), p = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: ''}, {id: 'text-budget'});
  p.catalog.layouts[0].layers = [text()];
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const response = await f.post(p); assert.equal(response.status, 200, await response.clone().text()); const saved = await response.json();
  for (const layer of [text(Array(65).fill('x').join('\n')), text('W'.repeat(200), 5000), text('a' + '\u0301'.repeat(400), 100)]) {
    const candidate = structuredClone(saved); candidate.catalog.layouts[0].layers = [layer];
    const result = await f.post(candidate); assert.equal(result.status, 400, await result.clone().text()); assert.deepEqual(await f.app.store.get('products', p.id), saved);
    assert.throws(() => validateCatalogProduct(candidate), /Text raster budget exceeded/);
  }
  const historical = structuredClone(saved); historical.id = 'historical-text'; historical.catalog.layouts[0].layers = [text(Array(65).fill('x').join('\n'))];
  const proof = {id: 'historical-proof', title: 'Historical', createdAt: '2026-01-01T00:00:00Z', productId: historical.id, status: 'approved', imageUrl: '', templateRecipe: {product: structuredClone(historical)}};
  await f.app.store.upsert('products', historical); await f.app.store.upsert('mockups', proof);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', saved.id), saved); assert.deepEqual(await f.app.store.get('products', historical.id), historical); assert.deepEqual(await f.app.store.get('mockups', proof.id), proof);
});
