import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct} from '../shared/catalog.mjs';
import {getSurfaceConfig} from '../src/lib/product-surfaces.mjs';

test('luggage strap selection survives reload and keeps ink clear of the clasp', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pod-luggage-strap-'));
  let app = await startServer({dataDir});
  t.after(async () => {
    await app.close();
    await rm(dataDir, {recursive:true, force:true});
  });
  const state = async () => (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
  const type = (await state()).productTypes.find(item => item.id === 'generic-luggage-strap');
  assert.equal(type.kind, 'luggage-strap');
  const product = createCatalogProduct(type, {id:'route', title:'Route', imageUrl:'/samples/sunrise.png'}, {id:'trip'});
  const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(product),
  });
  assert.equal(response.status, 200);
  const saved = await response.json();
  await app.close();
  app = await startServer({dataDir});
  const loaded = (await state()).products.find(item => item.id === product.id);
  assert.deepEqual(loaded.catalog, saved.catalog);
  assert.equal(loaded.catalog.variants.length, 3);
  for (const surface of loaded.catalog.typeSnapshot.surfaces) {
    const [view] = surface.views;
    const {quad, kind} = getSurfaceConfig(loaded.kind, view);
    assert.equal(kind, 'luggage-strap');
    if (view === 'front') assert.ok(quad.every(point => point.x >= .35));
    assert.ok(quad.every(point => point.y >= .45 && point.y <= .541));
    const aspect = (quad[1].x - quad[0].x) / (quad[3].y - quad[0].y);
    assert.ok(Math.abs(aspect - surface.widthMm / surface.heightMm) < .001);
  }
});
