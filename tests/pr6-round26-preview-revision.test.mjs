import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'vite';
import ts from 'typescript';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createProductType, createCatalogProduct, variantSku, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {createCalendarLayers, normalizeCalendarYear} from '../shared/calendar.mjs';

const source = await fs.readFile(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Products.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(root, predicate) {let found; function visit(node) {if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit);} visit(root); assert.ok(found); return found;}
function execute(node, bindings) {const code = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText; return Function(...Object.keys(bindings), `${code}\nreturn action;`)(...Object.values(bindings));}
const modal = find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'UpdateTypeModal');
const apply = find(modal, node => ts.isFunctionDeclaration(node) && node.name?.text === 'apply');
const projectTypeUpdateGroups = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'projectTypeUpdateGroups'), {});
const stableSuffix = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'stableSuffix'), {});
const variantsForTypeUpdate = execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'variantsForTypeUpdate'), {stableSuffix, variantSku});

for (const kind of ['tshirt', 'pet-bowl']) test(`actual type-update callback saves ${kind} without stale legacy top-level revision and preserves approved bytes/history`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round26-kind-'));
  let app = await startServer({dataDir: root}); t.after(async () => {await app.close(); await fs.rm(root, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 12, height: 12, channels: 4, background: '#ff0000'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'approved.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const type = createProductType('pet-bowl', 'captured-type');
  const product = {...createCatalogProduct(type, {id: 'design', title: 'Design', imageUrl: ''}, {id: 'product'}), templateAssetRevision: 'pet-bowl-r2'};
  const post = value => fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const initial = await post(product); assert.equal(initial.status, 200, await initial.clone().text()); const saved = await initial.json();
  const before = structuredClone(saved), history = {id: 'approved-history', productId: saved.id, status: 'approved', imageUrl: asset.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: before}};
  await app.store.upsert('mockups', history);
  const target = {...createProductType(kind, type.id), revision: type.revision + 1};
  let result; const notices = [];
  await execute(apply, {product: saved, target, current: saved.catalog.typeSnapshot, palette: true, prices: true, surfaces: true,
    storePrices: {}, missingForeignPrices: [], projectTypeUpdateGroups, variantsForTypeUpdate, createCalendarLayers, normalizeCalendarYear, fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface,
    validateCatalogProduct, validateStoreOverrides, setBusy: () => {}, studio: {state: {stores: [], mockups: []}, notify: (...args) => notices.push(args)}, onSaved: () => {},
    saveRecord: async (collection, value) => {assert.equal(collection, 'products'); const response = await post(value); if (!response.ok) throw new Error(await response.text()); result = await response.json();}
  })();
  assert.ok(result, JSON.stringify(notices));
  assert.equal(result.kind, kind); assert.equal(result.templateAssetRevision, undefined);
  assert.equal(result.catalog.typeSnapshot.templateAssetRevision, kind === 'pet-bowl' ? 'pet-bowl-r2' : undefined);
  assert.deepEqual(saved, before); assert.deepEqual(await app.store.get('mockups', history.id), history);
  await app.close(); app = await startServer({dataDir: root});
  assert.deepEqual(await app.store.get('products', result.id), result);
  assert.deepEqual(await app.store.get('mockups', history.id), history);
  assert.deepEqual(await fs.readFile((await app.store.assetById(asset.id)).path), bytes);
});

test('actual ProductPreview canvas honors legacy captured r2, refreshes revision-only changes and keeps catalog authority', {timeout: 60000}, async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round26-preview-')); let vite;
  t.after(async () => {await vite?.close(); await fs.rm(tmp, {recursive: true, force: true});});
  vite = await createServer({configFile: false, logLevel: 'silent', cacheDir: path.join(tmp, 'vite-cache'), esbuild: {jsx: 'automatic'}, plugins: [{name: 'preview-react-fixture', enforce: 'pre', resolveId(id) {if (id.endsWith('/__round26-react.ts')) return id;}, load(id) {if (id.endsWith('/__round26-react.ts')) return "export {default as React} from 'react';export {createRoot} from 'react-dom/client';";}}], optimizeDeps: {include: ['react', 'react-dom/client', 'react-dom', 'react/jsx-runtime']}, server: {host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null}});
  vite.middlewares.use((req, res, next) => {if (req.url === '/__round26') {res.setHeader('content-type', 'text/html'); res.end('<!doctype html><div id="root"></div>');} else next();}); await vite.listen();
  const browser = `(async()=>{
    const {React,createRoot}=await import('/src/__round26-react.ts');
    const {ProductPreview}=await import('/src/editor/ProductPreview.tsx');
    const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
    const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
    const {getSurfaceConfig}=await import('/src/lib/product-surfaces.mjs');
    Object.defineProperty(window,'devicePixelRatio',{value:1});
    const root=createRoot(document.getElementById('root'));
    const base={id:'preview',title:'Preview',kind:'pet-bowl',color:'#cba0bc',mockupBackgroundColor:'#e8e6e2',price:0,artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:2400,createdAt:'',status:'draft'};
    const props={kind:base.kind,color:base.color,mockupBackgroundColor:base.mockupBackgroundColor,artworkUrl:'',placement:base.placement,width:430,height:500,view:'back'};
    async function capture(extra){root.render(React.createElement(ProductPreview,{...props,...extra})); await new Promise(resolve=>setTimeout(resolve,200)); for(let i=0;i<100;i++){if(!document.querySelector('.pod-preview-state'))break;await new Promise(resolve=>setTimeout(resolve,50));} const error=document.querySelector('.pod-preview-error');if(error)throw new Error(error.textContent);return document.querySelector('canvas').toDataURL();}
    async function expected(extra){const canvas=await renderProductMockup({...base,...extra},{view:'back',maxDimension:500});return canvas.toDataURL();}
    const old=await capture({}),oldExpected=await expected({});
    const r2=await capture({templateAssetRevision:'pet-bowl-r2'}),r2Expected=await expected({templateAssetRevision:'pet-bowl-r2'});
    const oldAgain=await capture({templateAssetRevision:undefined});
    const type=createProductType('pet-bowl','captured');delete type.templateAssetRevision;
    const catalog=createCatalogProduct(type,{id:'d',title:'D',imageUrl:''},{id:'p'}).catalog;
    const authoritative=await capture({catalog,templateAssetRevision:'pet-bowl-r2'}),authoritativeExpected=await expected({catalog,templateAssetRevision:'pet-bowl-r2'});
    const urls={old:getSurfaceConfig('pet-bowl','front').templateUrl,r2:getSurfaceConfig('pet-bowl','front','pet-bowl-r2').templateUrl};
    root.unmount();return {old,oldExpected,r2,r2Expected,oldAgain,authoritative,authoritativeExpected,urls};
  })()`;
  const script = path.join(tmp, 'fixture.cjs'), result = path.join(tmp, 'result.json');
  await fs.writeFile(script, `const {app,BrowserWindow}=require('electron');const fs=require('node:fs/promises');app.whenReady().then(async()=>{try{const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});await w.loadURL(process.env.POD_PREVIEW_URL);const value=await w.webContents.executeJavaScript(${JSON.stringify(browser)});await fs.writeFile(process.env.POD_PREVIEW_RESULT,JSON.stringify(value));w.destroy();app.exit(0);}catch(e){console.error(e);app.exit(1);}});`);
  const require = createRequire(import.meta.url), env = {...process.env, NODE_PATH: path.resolve('node_modules'), POD_PREVIEW_URL: `http://127.0.0.1:${vite.httpServer.address().port}/__round26`, POD_PREVIEW_RESULT: result}; delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(require('electron'), [script], {env, timeout: 50000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024});
  const raw = JSON.parse(await fs.readFile(result, 'utf8'));
  const images = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, typeof value === 'string' ? createHash('sha256').update(value).digest('hex') : value]));
  assert.equal(images.old, images.oldExpected); assert.equal(images.r2, images.r2Expected); assert.notEqual(images.oldExpected, images.r2Expected);
  assert.equal(images.oldAgain, images.oldExpected); assert.equal(images.authoritative, images.authoritativeExpected);
  assert.match(images.urls.r2, /revisions\/pet-bowl-r2/); assert.doesNotMatch(images.urls.old, /pet-bowl-r2/);
});

test('all captured product and type preview callers forward the optional revision, including both LivePreview levels', async () => {
  const expected = [
    ['src/pages/Products.tsx', 'ProductPreview', ['catalog:preview.catalog', 'product.templateAssetRevision']],
    ['src/pages/Mockups.tsx', 'ProductPreview', ['templateProduct.templateAssetRevision']],
    ['src/pages/ApplyDesign.tsx', 'ProductPreview', ['preview.templateAssetRevision']],
    ['src/editor/ProductEditor.tsx', 'LivePreview', ['draft.templateAssetRevision']],
    ['src/editor/ProductEditor.tsx', 'ProductPreview', ['templateAssetRevision']],
  ];
  for (const [file, tag, expressions] of expected) {
    const text = await fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const actual = [];
    function visit(node) {
      if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === tag) {
        const revision = node.attributes.properties.find(attr => ts.isJsxAttribute(attr) && attr.name.getText(tree) === 'templateAssetRevision');
        const catalog = node.attributes.properties.find(attr => ts.isJsxAttribute(attr) && attr.name.getText(tree) === 'catalog');
        actual.push(revision?.initializer?.expression?.getText(tree) ?? (catalog ? `catalog:${catalog.initializer?.expression?.getText(tree)}` : undefined));
      }
      ts.forEachChild(node, visit);
    }
    visit(tree); assert.deepEqual(actual, expressions, file);
  }
});


test('partial legacy edits preserve captured revision while explicit invalid revisions reject without storage mutation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round26-revision-api-'));
  const app = await startServer({dataDir: root}); t.after(async () => {await app.close(); await fs.rm(root, {recursive: true, force: true});});
  const legacy = {id: 'legacy-bowl', title: 'Saved bowl', kind: 'pet-bowl', templateAssetRevision: 'pet-bowl-r2', color: '#ffffff', price: 20, artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, createdAt: '2026-01-01T00:00:00Z', status: 'draft'};
  const post = value => fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(value)});
  const initial = await post(legacy); assert.equal(initial.status, 200); const saved = await initial.json();
  const partial = await post({id: saved.id, revision: saved.revision, title: 'Explicit title edit'}); assert.equal(partial.status, 200, await partial.clone().text());
  const current = await partial.json(); assert.equal(current.templateAssetRevision, 'pet-bowl-r2'); assert.equal(current.catalog, undefined);
  const catalogProduct = createCatalogProduct(createProductType('pet-bowl'), {id: 'design', title: 'Design', imageUrl: ''}, {id: saved.id});
  for (const invalid of [null, 'unknown-revision']) {
    const response = await post({...current, catalog: catalogProduct.catalog, templateAssetRevision: invalid});
    assert.equal(response.status, 400); assert.deepEqual(await app.store.get('products', saved.id), current);
  }
  const wrongKind = {...createCatalogProduct(createProductType('tshirt'), {id: 'd', title: 'D', imageUrl: ''}, {id: 'invalid-new'}), templateAssetRevision: 'pet-bowl-r2'};
  assert.equal((await post(wrongKind)).status, 400); assert.equal(await app.store.get('products', wrongKind.id), null);
});
