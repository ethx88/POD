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
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round42-front-calendar-')); let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 20, height: 28, channels: 4, background: '#cc3355'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'photo.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const type = createProductType('tshirt', 'front-type'), product = createCatalogProduct(type, {id: 'design', title: 'Front design', imageUrl: asset.url}, {id: 'front-product'});
  const layout = product.catalog.layouts.find(l => l.surfaceId === 'front');
  const photo = {id: 'front-base', type: 'image', name: 'Base', src: asset.url, designId: 'design', visible: true, locked: false, x: .04, y: .04, width: .92, height: .92, rotation: 0};
  const overlay = {...photo, id: 'extra-photo', x: .1, y: .2, width: .15, height: .15, rotation: 5};
  const text = {id: 'personal-note', type: 'text', name: 'Personal', text: 'MY CUSTOM NOTE', font: 'Lora', weight: 600, sizePt: 18, color: '#123456', align: 'center', tracking: 0, visible: true, locked: false, x: .3, y: .12, width: .5, height: .15, rotation: 7};
  layout.layers = [photo, overlay, text]; layout.placement = {x: photo.x, y: photo.y, width: photo.width, height: photo.height, rotation: 0};
  layout.colorArtworks = {[type.colors[0].id]: asset.url};
  const target = structuredClone(type), calendar = createProductType('calendar');
  Object.assign(target, {kind: 'calendar', templateKind: 'calendar', calendarYear: 2028, surfaces: calendar.surfaces, revision: type.revision + 1});
  const before = structuredClone(product), history = {id: 'front-history', title: 'Approved history', productId: product.id, status: 'approved', imageUrl: asset.url, createdAt: '2026-01-01T00:00:00Z', templateRecipe: {version: 2, product: before}};
  await app.store.upsert('products', product); await app.store.upsert('mockups', history);
  const post = value => fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
  const saved = await update(product, target, {}, async value => {const r = await post(value); assert.equal(r.status, 200, await r.clone().text()); return r.json();});
  return {get app() {return app;}, product, before, target, saved, asset, bytes, history, post,
    async restart() {await app.close(); app = await startServer({dataDir});}};
}

test('ordinary front enters calendar cover with all authored layers, per-color sources and generated dates through actual callback/API/PNG/restart', async t => {
  const f = await fixture(t), cover = f.saved.catalog.layouts.find(l => l.surfaceId === 'cover'), original = f.before.catalog.layouts.find(l => l.surfaceId === 'front');
  for (const layer of original.layers) assert.deepEqual(cover.layers.find(l => l.id === layer.id), layer);
  assert.deepEqual(cover.colorArtworks, original.colorArtworks);
  for (const field of ['x', 'y', 'width', 'height', 'rotation']) assert.ok(Math.abs(cover.placement[field] - original.placement[field]) < 1e-12, `retained placement ${field} differs only by floating point clamp rounding`);
  assert.equal(cover.layers[0].id, 'front-base');
  assert.ok(cover.layers.findIndex(l => l.id === 'calendar-cover-title') < cover.layers.findIndex(l => l.id === 'extra-photo'));
  assert.equal(f.saved.catalog.layouts.length, 13); assert.equal(f.saved.catalog.typeSnapshot.calendarYear, 2028);
  assert.equal(f.saved.catalog.layouts.find(l => l.surfaceId === 'month-02').layers.filter(l => l.id.startsWith('calendar-date-')).length, 29);
  const png = await renderPrintArtworkView(f.app.store, {product: f.saved, slots: []}, {}, 'front', 'cover');
  const blank = structuredClone(f.saved); blank.catalog.layouts.find(l => l.surfaceId === 'cover').layers = cover.layers.filter(l => !original.layers.some(o => o.id === l.id));
  assert.notEqual(digest(png), digest(await renderPrintArtworkView(f.app.store, {product: blank, slots: []}, {}, 'front', 'cover')), 'native PNG retains authored user content');
  const collision = structuredClone(f.before); collision.catalog.layouts.find(l => l.surfaceId === 'front').layers.find(l => l.id === 'personal-note').id = 'calendar-cover-title';
  let writes = 0; await assert.rejects(update(collision, f.target, {}, async value => {writes++; return value;}), /layer ids must be unique/i); assert.equal(writes, 0);
  const explicitPhoto = structuredClone(f.before); const first = explicitPhoto.catalog.layouts[0].layers[0]; first.id = 'calendar-photo'; first.designId = 'independent-image';
  const retained = await update(explicitPhoto, f.target); assert.equal(retained.catalog.layouts[0].layers.filter(l => l.id === 'calendar-photo').length, 1); assert.deepEqual(retained.catalog.layouts[0].layers.find(l => l.id === first.id), first);
  assert.deepEqual(f.product, f.before); await f.restart(); assert.deepEqual(await f.app.store.get('products', f.saved.id), f.saved); assert.deepEqual(await f.app.store.get('mockups', f.history.id), f.history); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});

// Browser probes import actual React components and both preview renderers through Vite.
test('actual shared ProductCard canvas uses selected pocket and calendar page while stale/back selections fail closed; calendar entry retains browser user pixels', {timeout: 60000}, async t => {
  const f = await fixture(t), {createServer} = await import('vite'), {createRequire} = await import('node:module');
  const {execFile} = await import('node:child_process'), {promisify} = await import('node:util');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'round42-card-browser-'));
  const vite = await createServer({configFile: false, logLevel: 'silent', cacheDir: path.join(tmp, 'cache'), esbuild: {jsx: 'automatic'},
    plugins: [{name: 'fixture-react', resolveId(id) {if (id === '/__react') return id;}, load(id) {if (id === '/__react') return "export {default as React} from 'react';export {createRoot} from 'react-dom/client';";}}],
    optimizeDeps: {include: ['react', 'react-dom/client', 'react-dom', 'react/jsx-runtime', 'lucide-react']},
    server: {host: '127.0.0.1', port: 0, hmr: false, watch: null, proxy: {'/assets': {target: `http://127.0.0.1:${f.app.port}`}}}});
  t.after(async () => {await vite.close(); await fs.rm(tmp, {recursive: true, force: true});});
  vite.middlewares.use('/__card', (_req, res) => {res.setHeader('content-type', 'text/html'); res.end('<html><body><div id="root"></div></body></html>');}); await vite.listen();
  const browser = `(async()=>{
    const {React,createRoot}=await import('/__react'); const {ProductCard}=await import('/src/pages/Products.tsx'); const {StudioContext}=await import('/src/studio.tsx');
    const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs'); const {renderProductMockup,renderCatalogArtwork}=await import('/src/lib/product-mockup.ts');
    Object.defineProperty(window,'devicePixelRatio',{value:1}); const root=createRoot(document.getElementById('root')); const studio={state:{stores:[]}};
    const wait=()=>new Promise(r=>setTimeout(r,50));
    async function capture(p){root.render(React.createElement(StudioContext.Provider,{value:studio},React.createElement(ProductCard,{product:p,approved:0,onOpen(){},onStatus(){},onDuplicate(){},onDelete(){}})));await wait();for(let i=0;i<150;i++){if(document.querySelector('.pod-preview-error'))return {error:document.querySelector('.pod-preview-error').textContent};const canvas=document.querySelector('.pod-product-preview');if(canvas&&!document.querySelector('.pod-preview-state'))return {png:canvas.toDataURL()};await wait();}throw Error('preview timeout');}
    const pocket=createCatalogProduct(createProductType('backpack'),{id:'design',title:'Pocket',imageUrl:''},{id:'pocket'});pocket.catalog.selectedSurfaceId='front-pocket';pocket.catalog.layouts=pocket.catalog.layouts.filter(l=>l.surfaceId!=='front-pocket');pocket.artworkUrl=${JSON.stringify(f.asset.url)};
    const original=JSON.stringify(pocket);const actual=await capture(pocket);const expected=(await renderProductMockup(pocket,{view:'front',surfaceId:'front-pocket',maxDimension:620})).toDataURL();
    const bad=structuredClone(pocket);bad.catalog.selectedSurfaceId='missing-page';const stale=await capture(bad);
    const back=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Back',imageUrl:''},{id:'back'});back.catalog.selectedSurfaceId='back';const invalidBack=await capture(back);
    const calendar=${JSON.stringify(f.saved)};calendar.catalog.selectedSurfaceId='month-06';const page=await capture(calendar);const pageExpected=(await renderProductMockup(calendar,{view:'front',surfaceId:'month-06',maxDimension:620})).toDataURL();
    const surface=calendar.catalog.typeSnapshot.surfaces.find(s=>s.id==='cover'),layout=calendar.catalog.layouts.find(l=>l.surfaceId==='cover');
    async function print(l){const image=await renderCatalogArtwork(undefined,l,surface,calendar.catalog.selectedColorId,true);const c=document.createElement('canvas');c.width=image.width;c.height=image.height;c.getContext('2d').putImageData(image,0,0);return c.toDataURL();}
    const authored=await print(layout),without=await print({...layout,layers:layout.layers.filter(l=>!['front-base','extra-photo','personal-note'].includes(l.id))});root.unmount();return {actual,expected,stale,invalidBack,page,pageExpected,authored,without,unchanged:JSON.stringify(pocket)===original};})()`;
  const script = path.join(tmp, 'fixture.cjs'), result = path.join(tmp, 'result.json');
  await fs.writeFile(script, `const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
  const env = {...process.env, POD_URL: `http://127.0.0.1:${vite.httpServer.address().port}/__card`, POD_RESULT: result}; delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(createRequire(import.meta.url)('electron'), [script], {env, timeout: 50000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024});
  const captured = JSON.parse(await fs.readFile(result, 'utf8'));
  assert.equal(digest(captured.actual.png), digest(captured.expected), 'shared card must paint the selected layoutless pocket');
  assert.ok(captured.stale.error); assert.ok(captured.invalidBack.error); assert.equal(digest(captured.page.png), digest(captured.pageExpected));
  assert.notEqual(digest(captured.authored), digest(captured.without), 'browser PNG retains authored content on ordinary front-to-cover transition'); assert.equal(captured.unchanged, true);
});
