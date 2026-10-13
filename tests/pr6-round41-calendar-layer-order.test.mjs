import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
const digest = value => createHash('sha256').update(value).digest('hex');
import {startServer} from '../server/index.mjs';
import {renderArtwork, renderPrintArtworkView} from '../server/storefront.mjs';
import {createProductType, createCatalogProduct, variantSku, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {createCalendarLayers, normalizeCalendarYear} from '../shared/calendar.mjs';

const source = readFileSync(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Products.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(root, predicate) {
  let found;
  function visit(node) {if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit);}
  visit(root);
  assert.ok(found, 'actual component callback exists');
  return found;
}
function execute(node, bindings) {
  const code = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));
}
const modal = find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'UpdateTypeModal');
const apply = find(modal, node => ts.isFunctionDeclaration(node) && node.name?.text === 'apply');
const projectTypeUpdateGroups = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'projectTypeUpdateGroups'), {});
const stableSuffix = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'stableSuffix'), {});
const variantsForTypeUpdate = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'variantsForTypeUpdate'), {stableSuffix, variantSku});

async function update(product, target, options = {}, persist) {
  let saved, savedCalls = 0;
  const busy = [], notifications = [];
  await execute(apply, {
    product, target, current: product.catalog.typeSnapshot,
    palette: true, prices: true, surfaces: true, ...options,
    storePrices: {}, missingForeignPrices: [],
    projectTypeUpdateGroups, variantsForTypeUpdate, createCalendarLayers, normalizeCalendarYear, fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface,
    validateCatalogProduct, validateStoreOverrides,
    setBusy: value => busy.push(value),
    studio: {state: {stores: []}, notify: (...args) => notifications.push(args)},
    saveRecord: async (collection, value) => {assert.equal(collection, 'products'); saved = persist ? await persist(value) : structuredClone(value);},
    onSaved: () => savedCalls++,
  })();
  assert.ok(saved, JSON.stringify(notifications));
  assert.equal(savedCalls, 1);
  assert.deepEqual(busy, [true, false]);
  return saved;
}



async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round41-layer-order-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 20, height: 28, channels: 4, background: '#dd3355'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'opaque.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const type = createProductType('tshirt', 'order-type'); type.surfaces[0].id = 'cover'; type.surfaces[1].id = 'month-01';
  const product = createCatalogProduct(type, {id: 'design', title: 'Opaque photo', imageUrl: asset.url}, {id: 'order-product'});
  const photo = {id: 'authored-photo', type: 'image', name: 'Base photo', src: asset.url, designId: 'design', visible: true, locked: false, x: .04, y: .04, width: .92, height: .92, rotation: 0};
  const overlay = {...photo, id: 'same-source-overlay', name: 'User overlay', x: .2, y: .2, width: .1, height: .1};
  const text = {id: 'personal-note', type: 'text', name: 'Personal', text: 'My note', font: 'Lora', weight: 400, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .2, y: .2, width: .4, height: .1, rotation: 0};
  for (const layout of product.catalog.layouts) {layout.artworkUrl = asset.url; layout.designId = 'design'; layout.layers = [structuredClone(photo), structuredClone(overlay), structuredClone(text)]; layout.placement = {x: photo.x, y: photo.y, width: photo.width, height: photo.height, rotation: 0};}
  product.catalog.selectedSurfaceId = 'month-01'; product.exportWidth = 400; product.exportHeight = 600;
  const target = structuredClone(type), calendar = createProductType('calendar');
  Object.assign(target, {kind: 'calendar', templateKind: 'calendar', calendarYear: 2028, surfaces: calendar.surfaces, revision: type.revision + 1});
  const before = structuredClone(product), history = {id: 'order-history', title: 'Saved proof', createdAt: '2026-01-01T00:00:00Z', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, product: before}};
  await app.store.upsert('products', product); await app.store.upsert('mockups', history);
  const post = value => fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
  const saved = await update(product, target, {}, async value => {const r = await post(value); assert.equal(r.status, 200, await r.clone().text()); return r.json();});
  return {get app() {return app;}, product, before, target, saved, asset, bytes, history, post,
    async restart() {await app.close(); app = await startServer({dataDir});}};
}
function withoutGenerated(product) {
  const result = structuredClone(product);
  for (const layout of result.catalog.layouts) layout.layers = layout.layers.filter(layer => !/^calendar-(?:date-|weekday-|month-title|cover-title)/.test(layer.id));
  return result;
}
test('actual callback/API places only the retained base photo below calendar text, preserving overlays, year, all pages and immutable history across restart', async t => {
  const f = await fixture(t), saved = f.saved;
  const actual = await renderPrintArtworkView(f.app.store, {product: saved, slots: []}, {}, 'front', 'month-01');
  const noDates = await renderPrintArtworkView(f.app.store, {product: withoutGenerated(saved), slots: []}, {}, 'front', 'month-01');
  assert.notEqual(digest(await sharp(actual).raw().toBuffer()), digest(await sharp(noDates).raw().toBuffer()), 'opaque base photo must not occlude generated monthly dates');
  assert.equal(saved.catalog.layouts.length, 13); assert.equal(saved.catalog.typeSnapshot.calendarYear, 2028);
  assert.equal(saved.catalog.layouts.find(l => l.surfaceId === 'month-02').layers.filter(l => l.id.startsWith('calendar-date-')).length, 29);
  for (const original of f.before.catalog.layouts) {
    const layers = saved.catalog.layouts.find(l => l.surfaceId === original.surfaceId).layers;
    assert.equal(layers[0].id, 'authored-photo');
    const title = layers.findIndex(l => l.id === (original.surfaceId === 'cover' ? 'calendar-cover-title' : 'calendar-month-title'));
    assert.ok(title > 0); assert.ok(layers.findIndex(l => l.id === 'same-source-overlay') > title);
    assert.deepEqual(layers.filter(l => original.layers.some(o => o.id === l.id)), original.layers);
  }
  assert.deepEqual(f.product, f.before);
  const collision = structuredClone(saved); collision.catalog.layouts[1].layers.find(l => l.id === 'personal-note').id = 'calendar-month-title';
  const r = await f.post(collision); assert.equal(r.status, 400); assert.deepEqual(await f.app.store.get('products', saved.id), saved);
  await f.restart(); assert.deepEqual(await f.app.store.get('products', saved.id), saved); assert.deepEqual(await f.app.store.get('mockups', f.history.id), f.history); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});
test('actual Electron browser canvas keeps monthly text visible above an opaque retained base photo', async t => {
  const f = await fixture(t), {createServer} = await import('vite'), {createRequire} = await import('node:module');
  const {execFile} = await import('node:child_process'), {promisify} = await import('node:util');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'round41-browser-'));
  const vite = await createServer({configFile: false, logLevel: 'silent', cacheDir: path.join(tmp, 'cache'), server: {host: '127.0.0.1', port: 0, hmr: false, watch: null, proxy: {'/assets': {target: `http://127.0.0.1:${f.app.port}`}}}});
  t.after(async () => {await vite.close(); await fs.rm(tmp, {recursive: true, force: true});});
  vite.middlewares.use('/__round41', (_req, res) => {res.setHeader('content-type', 'text/html'); res.end('<html><body></body></html>');}); await vite.listen();
  const browser = `(async()=>{const {renderCatalogArtwork}=await import('/src/lib/product-mockup.ts');const outputs=[];for(const p of ${JSON.stringify([f.saved, withoutGenerated(f.saved)])}){const s=p.catalog.typeSnapshot.surfaces.find(s=>s.id==='month-01');const l=p.catalog.layouts.find(l=>l.surfaceId===s.id);const image=await renderCatalogArtwork(undefined,l,s,p.catalog.selectedColorId,true);const c=document.createElement('canvas');c.width=image.width;c.height=image.height;c.getContext('2d').putImageData(image,0,0);outputs.push(c.toDataURL('image/png'));}return outputs;})()`;
  const script = path.join(tmp, 'fixture.cjs'), result = path.join(tmp, 'result.json');
  await fs.writeFile(script, `const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
  const env = {...process.env, POD_URL: `http://127.0.0.1:${vite.httpServer.address().port}/__round41`, POD_RESULT: result}; delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(createRequire(import.meta.url)('electron'), [script], {env, timeout: 50000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024});
  const [actual, noDates] = JSON.parse(await fs.readFile(result, 'utf8'));
  assert.notEqual(digest(actual), digest(noDates), 'actual browser PNG must contain generated text above the photo');
});

test('first-image source binding distinguishes base from overlays without changing IDs, hidden state or authored overlay order', async t => {
  const f = await fixture(t);
  for (const mode of ['hidden-base', 'same-source-overlays', 'different-source-overlay', 'unbound-first-image', 'retained-calendar-photo-id']) {
    const input = structuredClone(f.before), layout = input.catalog.layouts.find(l => l.surfaceId === 'month-01');
    if (mode === 'hidden-base') layout.layers[0].visible = false;
    if (mode === 'different-source-overlay') layout.layers[1].src = '/samples/bloom.png';
    if (mode === 'unbound-first-image') layout.layers[0].designId = 'independent-image';
    if (mode === 'retained-calendar-photo-id') layout.layers[0].id = 'calendar-photo';
    const result = await update(input, f.target), layers = result.catalog.layouts.find(l => l.surfaceId === layout.surfaceId).layers;
    const generatedTitle = layers.findIndex(l => l.id === 'calendar-month-title');
    if (mode === 'unbound-first-image') {
      assert.equal(layers[0].id, 'calendar-photo', 'a genuine overlay must not suppress the generated base photo');
      assert.ok(layers.findIndex(l => l.id === layout.layers[0].id) > generatedTitle);
    } else {
      assert.equal(layers[0].id, layout.layers[0].id, mode);
      assert.equal(layers.filter(l => l.type === 'image').length, 2, 'only bound base suppresses the generated photo');
    }
    assert.ok(layers.findIndex(l => l.id === 'same-source-overlay') > generatedTitle);
    assert.ok(layers.findIndex(l => l.id === 'personal-note') > layers.findIndex(l => l.id === 'same-source-overlay'));
    for (const original of layout.layers) assert.deepEqual(layers.find(l => l.id === original.id), original, mode);
    assert.deepEqual(input.catalog.layouts.find(l => l.surfaceId === layout.surfaceId), layout);
  }
  const collision = structuredClone(f.before);
  collision.catalog.layouts[1].layers.find(l => l.id === 'personal-note').id = 'calendar-month-title';
  let writes = 0;
  await assert.rejects(update(collision, f.target, {}, async value => {writes++; return value;}), /layer ids must be unique/i);
  assert.equal(writes, 0, 'reserved generated text collision still aborts before save');
});

test('existing calendar-to-calendar updates keep authored layer order even when a late opaque photo covers generated text', async t => {
  const f = await fixture(t), product = structuredClone(f.saved), layout = product.catalog.layouts.find(l => l.surfaceId === 'month-01');
  const photo = layout.layers.shift(); layout.layers.push(photo);
  const target = structuredClone(product.catalog.typeSnapshot); target.revision++;
  const before = structuredClone(product), saved = await update(product, target);
  assert.deepEqual(saved.catalog.layouts, before.catalog.layouts, 'the fix applies only to entering calendar');
  assert.deepEqual(product, before);
});

test('an explicitly retained calendar-photo image remains valid even without the flat source binding', async t => {
  const f = await fixture(t), input = structuredClone(f.before), layout = input.catalog.layouts.find(l => l.surfaceId === 'month-01');
  layout.layers[0].id = 'calendar-photo'; layout.layers[0].designId = 'independent-image';
  const saved = await update(input, f.target), layers = saved.catalog.layouts.find(l => l.surfaceId === 'month-01').layers;
  assert.equal(layers.filter(l => l.id === 'calendar-photo').length, 1);
  assert.deepEqual(layers.find(l => l.id === 'calendar-photo'), layout.layers[0]);
  assert.ok(layers.findIndex(l => l.id === 'calendar-photo') > layers.findIndex(l => l.id === 'calendar-month-title'), 'unbound authored image retains its overlay intent');
});
