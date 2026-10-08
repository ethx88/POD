import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {startServer} from '../server/index.mjs';
import {createProductType, createCatalogProduct, validateCatalogProduct} from '../shared/catalog.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
const at = '2026-10-08T00:00:00Z';
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round40-calendar-placement-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir});},
    async post(p) {return fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(p)});}};
}
const geometry = layer => Object.fromEntries(['x', 'y', 'width', 'height', 'rotation'].map(field => [field, layer[field]]));
async function photoPixels(store, product, surfaceId) {
  const isolated = structuredClone(product);
  if (isolated.catalog) for (const layout of isolated.catalog.layouts) for (const layer of layout.layers) if (layer.id !== 'calendar-photo') layer.visible = false;
  return renderPrintArtworkView(store, {product: isolated, slots: []}, {}, 'front', surfaceId);
}
test('catalogless calendar migration preserves authored image placement/rotation on all thirteen semantic pages in actual print pixels and SQLite restart', async t => {
  const f = await fixture(t);
  const bytes = await sharp({create: {width: 12, height: 12, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'saved-photo.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  for (const rotation of [0, 17]) {
    const placement = {x: .12, y: .18, width: .3, height: .2, rotation, ...(rotation ? {id: 'raw-placement-note', src: '/saved-unknown-source'} : {})};
    const personal = {id: 'saved-user-layer', type: 'image', src: asset.url, x: .4, y: .4, width: .1, height: .1, rotation: 4};
    const input = {id: `legacy-calendar-${rotation}`, title: 'Saved calendar', kind: 'calendar', calendarYear: 2032, color: '#ffffff', price: 29,
      sizes: ['Saved size'], artworkUrl: asset.url, placement, exportWidth: 400, exportHeight: 600, status: 'draft', createdAt: at,
      layers: [personal], layouts: [{surfaceId: 'saved-unknown-page', layers: [personal]}], mockupIds: [`history-${rotation}`]};
    let r = await f.post(input); assert.equal(r.status, 200, await r.clone().text()); const saved = await r.json();
    const before = await photoPixels(f.app.store, saved);
    const history = {id: input.mockupIds[0], title: 'Approved history', productId: saved.id, imageUrl: asset.url, createdAt: at, status: 'approved', templateRecipe: {version: 2, product: structuredClone(saved)}};
    await f.app.store.upsert('mockups', history); await f.restart();
    const migrated = await f.app.store.get('products', saved.id); validateCatalogProduct(migrated);
    assert.equal(migrated.catalog.typeSnapshot.calendarYear, 2032); assert.equal(migrated.catalog.layouts.length, 13);
    assert.deepEqual(migrated.catalog.typeSnapshot.surfaces.map(s => s.id), ['cover', ...Array.from({length: 12}, (_, i) => `month-${String(i + 1).padStart(2, '0')}`)]);
    for (const layout of migrated.catalog.layouts) {
      assert.deepEqual(layout.placement, placement);
      const photo = layout.layers.find(layer => layer.id === 'calendar-photo'); assert.ok(photo);
      assert.equal(createHash('sha256').update(await photoPixels(f.app.store, migrated, layout.surfaceId)).digest('hex'), createHash('sha256').update(before).digest('hex'), `${layout.surfaceId} preserves actual photo pixels`);
      assert.deepEqual(geometry(photo), geometry(placement));
      assert.equal(photo.src, asset.url); assert.equal(photo.locked, false);
      assert.deepEqual(await photoPixels(f.app.store, migrated, layout.surfaceId), before, `${layout.surfaceId} preserves actual photo pixels`);
    }
    const february = migrated.catalog.layouts.find(layout => layout.surfaceId === 'month-02');
    assert.equal(february.layers.filter(layer => /^calendar-date-/.test(layer.id)).length, 29);
    assert.equal(february.layers.find(layer => layer.id === 'calendar-month-title').text, 'THÁNG 2 · 2032');
    const full = await renderPrintArtworkView(f.app.store, {product: migrated, slots: []}, {}, 'front', 'month-02');
    assert.notDeepEqual(full, before, 'generated date text remains visible alongside the preserved photo');
    for (const [field, value] of Object.entries(saved)) assert.deepEqual(migrated[field], value);
    const backup = await f.app.store.get('catalogBackups', 'catalog-v1'); assert.deepEqual(backup.products.find(p => p.id === saved.id), saved);
    assert.deepEqual(backup.mockups.find(p => p.id === history.id), history); assert.deepEqual(await fs.readFile(asset.path), bytes);
    await f.restart(); assert.deepEqual(await f.app.store.get('products', saved.id), migrated); assert.deepEqual(await f.app.store.get('mockups', history.id), history);
    assert.deepEqual(await f.app.store.get('catalogBackups', 'catalog-v1'), backup);
  }
});

test('new calendars and already authored calendar layer geometry remain unchanged by migration', async t => {
  const f = await fixture(t), type = createProductType('calendar', 'authored-type');
  const p = createCatalogProduct(type, {id: 'design', title: 'Photo', imageUrl: '/samples/bloom.png'}, {id: 'authored-calendar'});
  const originalPhoto = structuredClone(p.catalog.layouts[0].layers.find(l => l.id === 'calendar-photo'));
  assert.equal(originalPhoto.x, .04); assert.equal(originalPhoto.y, .04);
  Object.assign(p.catalog.layouts[0].layers.find(l => l.id === 'calendar-photo'), {x: .2, y: .2, width: .3, height: .2, rotation: 7});
  await f.app.store.upsert('productTypes', p.catalog.typeSnapshot);
  const r = await f.post(p); assert.equal(r.status, 200, await r.clone().text()); const saved = await r.json();
  await f.restart(); assert.deepEqual(await f.app.store.get('products', saved.id), saved);
});

test('actual Electron canvas preserves authored browser pixels for mismatched photo aspect while native contain/fill limitation stays explicit', async t => {
  const {createServer} = await import('vite'); const {createRequire} = await import('node:module');
  const {execFile} = await import('node:child_process'); const {promisify} = await import('node:util');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'round40-calendar-browser-')); let vite;
  t.after(async () => {if (vite) await vite.close(); await fs.rm(tmp, {recursive: true, force: true});});
  const f = await fixture(t), bytes = await sharp({create: {width: 24, height: 12, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await f.app.store.saveAsset({name: 'wide-photo.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const imageUrl = asset.url, rows = [];
  for (const rotation of [0, 17]) {
    const p = {id: `wide-calendar-${rotation}`, title: 'Wide photo calendar', kind: 'calendar', color: '#ffffff', price: 29,
      sizes: ['Saved'], artworkUrl: imageUrl, placement: {x: .12, y: .18, width: .3, height: .2, rotation}, exportWidth: 400, exportHeight: 600, status: 'draft', createdAt: at};
    const r = await f.post(p); assert.equal(r.status, 200, await r.clone().text()); const raw = await r.json(); await f.restart(); const migrated = await f.app.store.get('products', p.id);
    rows.push({raw, migrated});
    assert.notDeepEqual(await photoPixels(f.app.store, raw), await photoPixels(f.app.store, migrated, 'cover'), 'native legacy contain and image-layer fill differ for mismatched aspect');
  }
  vite = await createServer({configFile: false, logLevel: 'silent', cacheDir: path.join(tmp, 'vite-cache'), server: {host: '127.0.0.1', port: 0, hmr: false, watch: null, proxy: {'/assets': {target: `http://127.0.0.1:${f.app.port}`}}}});
  vite.middlewares.use('/__round40', (_req, res) => {res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html><body></body></html>');}); await vite.listen();
  const browser = `(async()=>{const {drawFlatArtwork}=await import('/src/editor/geometry.mjs');const {renderCatalogArtwork}=await import('/src/lib/product-mockup.ts');const results=[];for(const {raw,migrated} of ${JSON.stringify(rows)}){const image=new Image();image.src=raw.artworkUrl;await image.decode();const before=document.createElement('canvas');before.width=400;before.height=600;drawFlatArtwork(before.getContext('2d'),image,raw.placement,400,600);const surface=migrated.catalog.typeSnapshot.surfaces.find(s=>s.id==='cover');const source=migrated.catalog.layouts.find(l=>l.surfaceId==='cover');const layout={...source,layers:source.layers.filter(l=>l.id==='calendar-photo')};const after=await renderCatalogArtwork(undefined,layout,surface,migrated.catalog.selectedColorId,true);const afterCanvas=document.createElement('canvas');afterCanvas.width=after.width;afterCanvas.height=after.height;afterCanvas.getContext('2d').putImageData(after,0,0);results.push({before:before.toDataURL('image/png'),after:afterCanvas.toDataURL('image/png')});}return results;})()`;
  const script = path.join(tmp, 'fixture.cjs'), result = path.join(tmp, 'result.json');
  await fs.writeFile(script, `const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_CALENDAR_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_CALENDAR_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
  const require = createRequire(import.meta.url), env = {...process.env, POD_CALENDAR_URL: `http://127.0.0.1:${vite.httpServer.address().port}/__round40`, POD_CALENDAR_RESULT: result}; delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(require('electron'), [script], {env, timeout: 50000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024});
  const rendered = JSON.parse(await fs.readFile(result, 'utf8')); assert.equal(rendered.length, 2);
  for (const row of rendered) assert.equal(createHash('sha256').update(row.after).digest('hex'), createHash('sha256').update(row.before).digest('hex'), 'actual browser authored fill geometry remains identical');
});
