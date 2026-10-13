import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {createStorefrontHandler, publishRemoteTemplate} from '../server/storefront.mjs';
import {createCloudStorage} from '../server/cloud-storage.mjs';
import {reconcileRemoteImportAttempt} from '../server/storefront.mjs';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
import ts from 'typescript';
const encrypt = value => Buffer.from(value), decrypt = value => Buffer.from(value).toString();
function gate() {let resolve; const promise = new Promise(done => resolve = done); return {promise, resolve};}
async function fixture(t, cloud = false) {
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'round52-import-'));
 let local = await createStorage({dataDir: path.join(dir, 'local'), encrypt, decrypt});
 const factory = cloud ? await cloudStoreFactory(t) : () => createStorage({dataDir: path.join(dir, 'remote'), encrypt, decrypt});
 let store = await factory(), token = 'round52-authenticated-import-secret';
 let handler = createStorefrontHandler({store, adminToken: token}), dropAck = false, legacy = false;
 const requests = [], payloads = [];
 const server = http.createServer(async (req, res) => {
  requests.push({url: req.url, method: req.method});
  if (legacy && req.url === '/api/customize/admin/import-attempt-capabilities') return res.writeHead(404).end('{}');
  if (req.method === 'POST' && req.url === '/api/customize/admin/import-publish') {
   const chunks = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => payloads.push(JSON.parse(Buffer.concat(chunks))));
   if (dropAck) res.end = () => {res.destroy(); return res;};
  }
  if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();
 });
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await local.close(); await store.close(); await fs.rm(dir, {recursive: true, force: true});});
 const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ee4477'}}).png().toBuffer();
 const asset = await local.saveAsset({name: 'original.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
 const product = createCatalogProduct(createProductType('tshirt', 'type'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
 product.slots = [{id: 'name', type: 'text', label: 'Name', required: false, x: .2, y: .2, width: .3, height: .1, fontSize: 24, maxLength: 100}];
 return {product, asset, bytes, factory, requests, payloads, get local(){return local;}, get store(){return store;},
  get remote(){return {origin: `http://127.0.0.1:${server.address().port}`, token};}, set dropAck(value){dropAck=value;}, set legacy(value){legacy=value;},
  async rotateToken(value){token=value;handler=createStorefrontHandler({store,adminToken:token});},
  async restart(){await local.close();await store.close();local=await createStorage({dataDir:path.join(dir,'local'),encrypt,decrypt});store=await factory();handler=createStorefrontHandler({store,adminToken:token});},
  post(body, pathname='/api/customize/admin/import-publish', auth=token){return fetch(`http://127.0.0.1:${server.address().port}${pathname}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+auth},body:JSON.stringify(body)});}
 };
}
async function cloudStoreFactory(t){
 const require=createRequire(import.meta.url),SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')}),db=new SQL.Database();t.after(()=>db.close());
 for(const name of ['0001_storefront.sql','0002_asset_grant_expiry.sql','0003_snapshot_write_cancellations.sql','0004_customization_recovery_indexes.sql'])db.run(await fs.readFile(new URL('../deploy/cloudflare/migrations/'+name,import.meta.url),'utf8'));
 const source=await fs.readFile(new URL('../deploy/cloudflare/src/index.ts',import.meta.url),'utf8'),assets=await fs.readFile(new URL('../deploy/cloudflare/src/storage-assets.ts',import.meta.url),'utf8');
 const assetCode=ts.transpileModule(assets,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,assetHandler=Function('exports',assetCode+';return exports.handleAssetRequest;')({});
 const code=ts.transpileModule(source.slice(source.indexOf('const COLLECTIONS'),source.indexOf('export class PodStorefrontContainer')),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,handler=Function('env','handleAssetRequest',code+';return storageRequest;')({},assetHandler),objects=new Map();
 const env={POD_STORAGE_ENCRYPTION_KEY:'round47-storage-encryption-key-at-least32',DB:{prepare(sql){return {sql,args:[],bind(...args){this.args=args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v);return this;},async run(){db.run(this.sql,this.args);return {meta:{changes:db.getRowsModified()}};},async first(){const statement=db.prepare(this.sql);statement.bind(this.args);try{return statement.step()?statement.getAsObject():null;}finally{statement.free();}},async all(){const result=db.exec(this.sql,this.args)[0];return {results:(result?.values||[]).map(row=>Object.fromEntries(result.columns.map((name,i)=>[name,row[i]])))};}};},async batch(entries){db.run('BEGIN');try{const results=[];for(const entry of entries)results.push(await entry.run());db.run('COMMIT');return results;}catch(error){db.run('ROLLBACK');throw error;}}},ASSETS:{async put(key,value){if(objects.has(key))return null;objects.set(key,Buffer.from(value));return {key};},async get(key){const bytes=objects.get(key);return bytes?{body:bytes,size:bytes.length}:null;},async delete(key){objects.delete(key);}}};
 return () => createCloudStorage({fetchImpl:(url,init)=>handler(new Request(url,init),env)});
}
for (const cloud of [false, true]) test(`actual lost import ACK survives publisher/backend restart with one owned receipt, cloud=${cloud}`, async t => {
 const f = await fixture(t, cloud), before = structuredClone(f.product);
 f.dropAck = true;
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), error => error.status === 502);
 const committed = (await f.store.list('customizations')).filter(record => record.kind === 'template'); assert.equal(committed.length, 1);
 const owned = committed[0].importOwnership.ownedAssetIds, attempts = (await f.store.list('customizations')).filter(record => record.kind === 'bridge-import-attempt');
 assert.equal(attempts.length, 1); assert.equal(attempts[0].state, 'committed');
 await f.restart(); f.dropAck = false;
 let saves = 0; const saveAsset = f.store.saveAsset; f.store.saveAsset = (...args) => {saves++; return saveAsset(...args);};
 const replay = await publishRemoteTemplate(f.local, f.product, f.remote);
 assert.equal(replay.templateId, committed[0].id); assert.equal(replay.token, attempts[0].receipt.token); assert.equal(saves, 0);
 assert.equal((await f.store.list('customizations')).filter(record => record.kind === 'template').length, 1);
 assert.deepEqual((await f.store.get('customizations', committed[0].id)).importOwnership.ownedAssetIds, owned);
 assert.deepEqual(f.product, before); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
 // A confirmed local acknowledgement ends this intent; a later explicit call may stage a fresh one.
 const next = await publishRemoteTemplate(f.local, f.product, f.remote); assert.notEqual(next.templateId, replay.templateId);
});
test('pending local intent rejects changed payload and remote credential without another HTTP dispatch', async t => {
 const f = await fixture(t); f.dropAck = true;
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 502});
 const count = f.requests.length;
 await assert.rejects(publishRemoteTemplate(f.local, {...f.product, title: 'Changed'}, f.remote), {status: 409});
 await assert.rejects(publishRemoteTemplate(f.local, f.product, {...f.remote, token: 'rotated-credential-at-least32-chars'}), {status: 409});
 assert.equal(f.requests.length, count); assert.equal((await f.store.list('customizations')).filter(row => row.kind === 'template').length, 1);
});
test('dedicated capability is authenticated and default v2 capability stays byte compatible', async t => {
 const f = await fixture(t), epoch = f.store.mutationVersion();
 const denied = await fetch(f.remote.origin + '/api/customize/admin/import-attempt-capabilities'); assert.equal(denied.status, 403);
 const cap = await fetch(f.remote.origin + '/api/customize/admin/import-attempt-capabilities', {headers: {authorization: 'Bearer ' + f.remote.token}});
 assert.deepEqual(await cap.json(), {version: 1, idempotentImport: true});
 const old = await fetch(f.remote.origin + '/api/customize/admin/bridge-capabilities', {headers: {authorization: 'Bearer ' + f.remote.token}});
 assert.deepEqual(await old.json(), {version: 2, topArtworkReferences: true}); assert.equal(f.store.mutationVersion(), epoch);
});
test('old backend unknown receipt blocks a second POST after lost acknowledgement', async t => {
 const f = await fixture(t); f.legacy = true; f.dropAck = true;
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 502});
 assert.equal(f.payloads[0].attemptId, undefined);
 f.dropAck = false;
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 409});
 await assert.rejects(reconcileRemoteImportAttempt(f.local, f.product.id, f.remote), {status: 409});
 assert.equal(f.payloads.length, 1); assert.equal((await f.store.list('customizations')).filter(row => row.kind === 'template').length, 1);
});
for (const cloud of [false, true]) test(`same remote attempt rejects changed payload/auth identity and replays reordered keys, cloud=${cloud}`, async t => {
 const f = await fixture(t, cloud), result = await publishRemoteTemplate(f.local, f.product, f.remote), body = f.payloads[0];
 let saves = 0; const save = f.store.saveAsset; f.store.saveAsset = (...args) => {saves++; return save(...args);};
 const reordered = Object.fromEntries(Object.entries(body).reverse()), replay = await f.post(reordered); assert.equal(replay.status, 201);
 assert.equal((await replay.json()).token, result.token); assert.equal(saves, 0);
 assert.equal((await f.post({...body, product: {...body.product, title: 'Different'}})).status, 409);
 assert.equal((await f.post(body, undefined, 'wrong')).status, 403);
 await f.rotateToken('rotated-round52-authenticated-secret'); assert.equal((await f.post(body)).status, 409);
 assert.equal(saves, 0);
});
test('compiled D1 atomic claim rejects a live duplicate across independent adapters and later replays one owner', async t => {
 const f = await fixture(t, true), original = globalThis.fetch; let body;
 try {
  globalThis.fetch = async (url, options) => {if (String(url).endsWith('/import-publish')) body = JSON.parse(options.body); return original(url, options);};
  await publishRemoteTemplate(f.local, f.product, f.remote);
 } finally {globalThis.fetch = original;}
 body.attemptId = '82ee194a-d38e-4d46-8c3f-d74b65b7e212';
 const secondStore = await f.factory(), secondHandler = createStorefrontHandler({store: secondStore, adminToken: f.remote.token});
 const server = http.createServer(async (req, res) => {if (!await secondHandler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await secondStore.close();});
 const entered = gate(), release = gate(), save = f.store.saveAsset; let writes = 0;
 f.store.saveAsset = async (...args) => {writes++; entered.resolve(); await release.promise; return save(...args);};
 const first = f.post(body); await entered.promise;
 let duplicate;
 try {duplicate = await fetch(`http://127.0.0.1:${server.address().port}/api/customize/admin/import-publish`, {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + f.remote.token}, body: JSON.stringify(body)}); assert.equal(duplicate.status, 409);}
 finally {release.resolve();}
 const response = await first; assert.equal(response.status, 201, await response.clone().text()); const receipt = await response.json();
 assert.equal(writes, 1);
 const replay = await f.post(body); assert.equal(replay.status, 201); assert.equal((await replay.json()).token, receipt.token); assert.equal(writes, 1);
 const attempt = await f.store.get('customizations', 'bridge-import-attempt-' + body.attemptId); assert.equal(attempt.state, 'committed'); assert.equal(attempt.assetIds.length, 1);
});
for (const cloud of [false, true]) test(`explicit reconcile tombstones committed staging before owned cleanup and permits a fresh intent, cloud=${cloud}`, async t => {
 const f = await fixture(t, cloud), history = {id: 'untouched-history', kind: 'snapshot', templateId: 'unrelated', productId: 'old', template: {version: 'old'}};
 await f.store.upsert('customizations', history); f.dropAck = true;
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 502});
 const before = (await f.store.list('customizations')).find(row => row.kind === 'bridge-import-attempt');
 f.dropAck = false;
 assert.equal((await reconcileRemoteImportAttempt(f.local, f.product.id, f.remote)).state, 'abandoned');
 const terminal = await f.store.get('customizations', before.id); assert.equal(terminal.state, 'abandoned'); assert.equal(terminal.cleanupComplete, true);
 assert.equal(await f.store.get('customizations', before.ownerId), null);
 for (const id of before.assetIds) assert.equal(await f.store.assetById(id), null);
 assert.deepEqual(await f.store.get('customizations', history.id), history);
 assert.equal((await f.post(f.payloads[0])).status, 409, 'old attempt cannot resurrect a canceled owner');
 await f.restart(); const fresh = await publishRemoteTemplate(f.local, f.product, f.remote); assert.notEqual(fresh.templateId, before.ownerId);
 assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});
test('failed import owner requires explicit terminal cleanup; unrelated original assets and history survive', async t => {
 const f = await fixture(t), original = f.store.saveAsset;
 const oldAsset = await f.store.saveAsset({name: 'history.png', dataUrl: 'data:image/png;base64,' + f.bytes.toString('base64')});
 f.store.saveAsset = async () => {throw new Error('Injected owned write failure');};
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 502});
 const failed = (await f.store.list('customizations')).find(row => row.kind === 'bridge-import-attempt'); assert.equal(failed.state, 'failed');
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 409});
 f.store.saveAsset = original;
 await reconcileRemoteImportAttempt(f.local, f.product.id, f.remote);
 assert.deepEqual(await fs.readFile(oldAsset.path), f.bytes);
 const fresh = await publishRemoteTemplate(f.local, f.product, f.remote); assert.notEqual(fresh.templateId, failed.ownerId);
});
test('activation or snapshot history refuses reconciliation and retains committed token/assets byte identity', async t => {
 const f = await fixture(t); await publishRemoteTemplate(f.local, f.product, f.remote);
 const base = f.payloads[0], binding = {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'};
 for (const reason of ['activation', 'snapshot']) {
  const body = {...base, attemptId: reason === 'activation' ? '668541ec-9bb7-45b8-82bb-38c66567e912' : '668541ec-9bb7-45b8-82bb-38c66567e913', shopifyBinding: binding};
  const response = await f.post(body); assert.equal(response.status, 201); const receipt = await response.json();
  if (reason === 'activation') assert.equal((await f.post({token: receipt.token, shopifyBinding: binding}, '/api/customize/admin/activate-publication')).status, 200);
  else await f.store.upsert('customizations', {id: 'snapshot-history', kind: 'snapshot', templateId: receipt.templateId, productId: f.product.id, template: {version: 'saved'}});
  const attempt = await f.store.get('customizations', 'bridge-import-attempt-' + body.attemptId), template = await f.store.get('customizations', receipt.templateId);
  const reconcile = await f.post({attemptId: body.attemptId, payloadHash: attempt.payloadHash, shopifyBinding: binding}, '/api/customize/admin/reconcile-import-attempt'); assert.equal(reconcile.status, 409);
  assert.deepEqual(await f.store.get('customizations', attempt.id), attempt); assert.deepEqual(await f.store.get('customizations', template.id), template);
  for (const id of attempt.assetIds) assert.ok(await f.store.assetById(id));
 }
});
test('durable committed receipt survives lost journal acknowledgement without rollback of its owned bytes', async t => {
 const f = await fixture(t), upsert = f.store.upsert; let failed = false;
 f.store.upsert = async (collection, record, ...rest) => {if (!failed && record.kind === 'template-import-write' && record.state === 'committed') {failed = true; throw new Error('Injected journal ACK failure');} return upsert(collection, record, ...rest);};
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 502});
 const attempt = (await f.store.list('customizations')).find(row => row.kind === 'bridge-import-attempt'); assert.equal(attempt.state, 'committed');
 f.store.upsert = upsert; const recovered = await publishRemoteTemplate(f.local, f.product, f.remote); assert.equal(recovered.templateId, attempt.ownerId);
 for (const id of attempt.assetIds) assert.ok(await f.store.assetById(id));
 const next = await publishRemoteTemplate(f.local, f.product, f.remote); assert.notEqual(next.templateId, attempt.ownerId);
 assert.ok(await f.store.get('customizations', attempt.ownerId));
});
test('independent adapter different attempt cannot automatically recover and cancel a live owner in the same binding', async t => {
 const f = await fixture(t, true); await publishRemoteTemplate(f.local, f.product, f.remote);
 const body = {...f.payloads[0], attemptId: '65b1125d-b190-4eb7-bd56-b806e44aa122', shopifyBinding: {storeId: 'same-shop', remoteProductId: 'gid://shopify/Product/52'}};
 const secondStore = await f.factory(), handler = createStorefrontHandler({store: secondStore, adminToken: f.remote.token});
 const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await secondStore.close();});
 const entered = gate(), release = gate(), save = f.store.saveAsset;
 f.store.saveAsset = async (...args) => {entered.resolve(); await release.promise; return save(...args);};
 const first = f.post(body); await entered.promise;
 const secondBody = {...body, attemptId: '65b1125d-b190-4eb7-bd56-b806e44aa123'}; let response;
 try {response = await fetch(`http://127.0.0.1:${server.address().port}/api/customize/admin/import-publish`, {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + f.remote.token}, body: JSON.stringify(secondBody)}); assert.equal(response.status, 409);}
 finally {release.resolve();}
 const committed = await first; assert.equal(committed.status, 201, await committed.clone().text()); const receipt = await committed.json();
 const attempt = await f.store.get('customizations', 'bridge-import-attempt-' + body.attemptId); assert.equal(attempt.state, 'committed');
 for (const id of attempt.assetIds) assert.ok(await f.store.assetById(id));
 const secondAttempt = await f.store.get('customizations', 'bridge-import-attempt-' + secondBody.attemptId); assert.equal(secondAttempt.state, 'pending'); assert.equal(await f.store.get('customizations', secondAttempt.ownerId), null);
 const cleaned = await f.post({attemptId: secondAttempt.attemptId, payloadHash: secondAttempt.payloadHash, shopifyBinding: secondAttempt.shopifyBinding}, '/api/customize/admin/reconcile-import-attempt'); assert.equal(cleaned.status, 200, await cleaned.clone().text());
 assert.ok(await f.store.get('customizations', receipt.templateId)); for (const id of attempt.assetIds) assert.ok(await f.store.assetById(id));
});
async function indexFixture(t) {
 const f = await fixture(t), {startServer, completeProductSync} = await import('../server/index.mjs'), {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} = await import('../shared/catalog.mjs');
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'round52-index-')), app = await startServer({dataDir: dir});
 t.after(async () => {await app.close(); await fs.rm(dir, {recursive: true, force: true});});
 const asset = await app.store.saveAsset({name: 'local-original.png', dataUrl: 'data:image/png;base64,' + f.bytes.toString('base64')});
 const product = createCatalogProduct(createProductType('tshirt', 'index-type'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'index-product'});
 product.slots = structuredClone(f.product.slots); product.mockupIds = ['approved'];
 await app.store.upsert('products', product);
 await app.store.upsert('mockups', {id: 'approved', title: 'Proof', productId: product.id, status: 'approved', imageUrl: asset.url, createdAt: '2026-01-01T00:00:00Z',
  templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}});
 await app.store.upsert('stores', {id: 'shop', name: 'Shop', kind: 'shopify', domain: 'shop.myshopify.com'});
 await app.store.setSecret('store', 'shop', 'disposable-shopify-token');
 await app.store.upsert('remoteMaps', {id: 'shop:index-product', storeId: 'shop', productId: product.id, remoteId: 'gid://shopify/Product/52', status: 'synced',
  catalogVariantIds: Object.fromEntries(product.catalog.variants.map((variant, index) => [variant.id, 'gid://shopify/ProductVariant/' + (index + 100)]))});
 const synced = await completeProductSync(app.store, product, 'shop');
 await app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://round52.example', secret: f.remote.token}));
 const original = globalThis.fetch; let holdPath, held, release;
 globalThis.fetch = async (url, options) => {
  const parsed = new URL(String(url));
  if (parsed.hostname === 'round52.example') {
   if (parsed.pathname === holdPath) {held.resolve(); await release.promise;}
   return original(f.remote.origin + parsed.pathname, options);
  }
  if (parsed.hostname === 'shop.myshopify.com') {
   const body = JSON.parse(options.body);
   if (body.query.includes('PodStudioRemoteProduct')) return Response.json({data: {product: {id: 'gid://shopify/Product/52', options: [{name: 'Color'}, {name: synced.catalog.typeSnapshot.sizeLabel}], variants: {nodes: synced.catalog.variants.filter(variant => variant.enabled).map(variant => ({id: 'gid://shopify/ProductVariant/' + (100 + synced.catalog.variants.indexOf(variant)), selectedOptions: [{name: 'Color', value: variant.colorName}, {name: synced.catalog.typeSnapshot.sizeLabel, value: variant.sizeName}]})), pageInfo: {hasNextPage: false}}}}});
   return Response.json(body.query.includes('PodStudioStorefrontOrigins')
    ? {data: {shop: {myshopifyDomain: parsed.hostname, primaryDomain: {url: 'https://shop.example'}}}}
    : {data: {metafieldsSet: {metafields: [{id: 'gid://shopify/Metafield/1'}], userErrors: []}}});
  }
  return original(url, options);
 };
 t.after(() => {release?.resolve(); globalThis.fetch = original;});
 const post = (pathname, body) => fetch(`http://127.0.0.1:${app.port}${pathname}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
 return {...f, app, synced, postIndex: post, async hold(pathname){holdPath=pathname;held=gate();release=gate();return {entered:held.promise,release:()=>{holdPath=undefined;release.resolve();}};}};
}
test('actual index attachment succeeds with private intent writes and exposes no private receipt in state/export routes', async t => {
 const f = await indexFixture(t), version = f.app.store.mutationVersion();
 const response = await f.postIndex('/api/stores/shop/customize', {productId: f.synced.id}); assert.equal(response.status, 200, await response.clone().text());
 assert.equal(f.app.store.mutationVersion(), version, 'private attempt admission never changes approval epoch');
 const intent = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent'); assert.equal(intent.state, 'known');
 const state = await (await fetch(`http://127.0.0.1:${f.app.port}/api/state`)).json(); assert.equal(JSON.stringify(state).includes(intent.attemptId), false); assert.equal(JSON.stringify(state).includes(intent.receipt.token), false);
 assert.equal((await fetch(`http://127.0.0.1:${f.app.port}/api/records/customizations`)).status, 404);
 const remote = await f.store.get('customizations', intent.receipt.templateId); assert.equal(remote.publication.activationAttempted, true);
});
for (const changed of ['product', 'credential']) test(`actual held index recovery fences ${changed} changes before local clear`, async t => {
 const f = await indexFixture(t);
 // Fail the publisher transport only after the actual importer has committed.
 const original = globalThis.fetch; let lost = true;
 globalThis.fetch = async (url, options) => {const response = await original(url, options); if (lost && String(url).endsWith('/import-publish')) {lost=false;throw new Error('Injected lost committed ACK');} return response;};
 const failed = await f.postIndex('/api/stores/shop/customize', {productId: f.synced.id}); assert.equal(failed.status, 502, await failed.clone().text()); globalThis.fetch = original;
 const intent = (await f.app.store.list('customizations')).find(row => row.kind === 'bridge-import-intent'); assert.equal(intent.state, 'pending');
 const held = await f.hold('/api/customize/admin/reconcile-import-attempt'), pending = f.postIndex('/api/stores/shop/customize/reconcile', {productId: f.synced.id}); await Promise.race([held.entered, pending.then(async response => {throw new Error('Recovery never reached held transport: ' + response.status + ' ' + await response.clone().text());})]);
 try {
  if (changed === 'product') await f.app.store.upsert('products', {...f.synced, title: 'Concurrent edit'});
  else await assert.rejects(f.app.store.upsertCredential('stores', {id:'shop',name:'Shop',kind:'shopify',domain:'other.myshopify.com'}, {secret:'new-token',expectedRecord:await f.app.store.get('stores','shop')}), {status:409});
 } finally {held.release();}
 const response = await pending; assert.equal(response.status, changed === 'product' ? 409 : 200, await response.clone().text());
 assert.deepEqual(await f.app.store.get('customizations', intent.id), changed === 'product' ? intent : {...intent, state:'reconciled'});
});
async function independentServer(t, f) {
 const store = await f.factory(), handler = createStorefrontHandler({store, adminToken: f.remote.token});
 const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await store.close();});
 return {store, post: (body, pathname) => fetch(`http://127.0.0.1:${server.address().port}${pathname}`, {method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+f.remote.token},body:JSON.stringify(body)})};
}
test('independent D1 activation mark held before write cannot resurrect a fenced import owner', async t => {
 const f = await fixture(t, true); await publishRemoteTemplate(f.local, f.product, f.remote);
 const body = {...f.payloads[0], attemptId: '668541ec-9bb7-45b8-82bb-38c66567e919', shopifyBinding: {storeId:'shop',remoteProductId:'gid://shopify/Product/52'}};
 const imported = await f.post(body); assert.equal(imported.status,201); const receipt=await imported.json(), attempt=await f.store.get('customizations','bridge-import-attempt-'+body.attemptId), other=await independentServer(t,f);
 const entered=gate(),release=gate(),upsert=f.store.upsert;
 f.store.upsert=async(collection,record,...rest)=>{if(record.kind==='template'&&record.publication?.activationAttempted){entered.resolve();await release.promise;}return upsert(collection,record,...rest);};
 const activation=f.post({token:receipt.token,shopifyBinding:body.shopifyBinding},'/api/customize/admin/activate-publication');await entered.promise;
 let cleanup;try{cleanup=await other.post({attemptId:attempt.attemptId,payloadHash:attempt.payloadHash,shopifyBinding:attempt.shopifyBinding},'/api/customize/admin/reconcile-import-attempt');assert.equal(cleanup.status,200,await cleanup.clone().text());}finally{release.resolve();}
 assert.equal((await activation).status,409); assert.equal(await f.store.get('customizations',attempt.ownerId),null); assert.equal(await f.store.get('customizations',attempt.scopeKey),null);
 for(const id of attempt.assetIds)assert.equal(await f.store.assetById(id),null);
});
for (const bound of [false,true]) for (const journalFirst of [false,true]) test(`compiled D1 exact parent snapshot admission and reconcile are mutually exclusive, bound=${bound}, journalFirst=${journalFirst}`,async t=>{
 const f=await fixture(t,true);await publishRemoteTemplate(f.local,f.product,f.remote);
 const body={...f.payloads[0],attemptId:`668541ec-9bb7-45b8-82bb-38c66567e9${bound?'3':'2'}${journalFirst?'1':'0'}`,...(bound?{shopifyBinding:{storeId:'shop',remoteProductId:'gid://shopify/Product/52'}}:{})};
 const response=await f.post(body);assert.equal(response.status,201);const receipt=await response.json(),attempt=await f.store.get('customizations','bridge-import-attempt-'+body.attemptId),other=await f.factory();
 const snapshotId='fab0c2ab-6d2e-4387-8aab-2c351ba00af1',previewId='fab0c2ab-6d2e-4387-8aab-2c351ba00af2',journal={id:'snapshot-write-'+snapshotId,kind:'snapshot-write',state:'pending',scopeKey:bound?attempt.scopeKey:'snapshot-template-'+attempt.ownerId,snapshotId,templateId:attempt.ownerId,parentWriteId:attempt.ownerId,assets:[previewId],secrets:[],createdAt:'2026-01-01T00:00:00Z'};
 const writeOptions={writeId:snapshotId,parentWriteId:attempt.ownerId},reconcileBody={attemptId:attempt.attemptId,payloadHash:attempt.payloadHash,...(bound?{shopifyBinding:attempt.shopifyBinding}:{})};
 if(journalFirst){
  await other.upsert('customizations',journal,writeOptions);
  const rejected=await f.post(reconcileBody,'/api/customize/admin/reconcile-import-attempt');assert.equal(rejected.status,409);assert.equal((await f.store.get('customizations',attempt.id)).state,'committed');
  const source=await f.store.get('customizations',receipt.templateId);
  await other.upsert('customizations',{id:snapshotId,kind:'snapshot',productId:f.product.id,templateId:attempt.ownerId,parentWriteId:attempt.ownerId,template:source.template},writeOptions);
  await other.delete('customizations',journal.id);
  assert.equal((await f.post(reconcileBody,'/api/customize/admin/reconcile-import-attempt')).status,409,'committed snapshot history remains immutable');
  assert.deepEqual(await f.store.get('customizations',attempt.ownerId),source);for(const id of attempt.assetIds)assert.ok(await f.store.assetById(id));
 }else{
  assert.equal((await f.post(reconcileBody,'/api/customize/admin/reconcile-import-attempt')).status,200);
  let assets=0;const save=other.saveAsset;other.saveAsset=(...args)=>{assets++;return save(...args);};
  await assert.rejects(async()=>{await other.upsert('customizations',journal,writeOptions);await other.saveAsset({id:previewId,writeId:snapshotId,name:'late.png',dataUrl:'data:image/png;base64,'+f.bytes.toString('base64')});},{status:409});assert.equal(assets,0);
  await assert.rejects(other.upsert('customizations',{id:snapshotId,kind:'snapshot',templateId:attempt.ownerId,parentWriteId:attempt.ownerId},writeOptions),{status:409});
  assert.equal(await other.get('customizations',snapshotId),null);assert.equal(await other.assetById(previewId),null);
 }
});
test('actual recovery entry fence rejects identical product/mapping ABA before any remote cleanup request',async t=>{
 const f=await indexFixture(t),original=globalThis.fetch;let lost=true;
 globalThis.fetch=async(url,options)=>{const response=await original(url,options);if(lost&&String(url).endsWith('/import-publish')){lost=false;throw new Error('Injected committed ACK loss');}return response;};
 assert.equal((await f.postIndex('/api/stores/shop/customize',{productId:f.synced.id})).status,502);globalThis.fetch=original;
 const intent=(await f.app.store.list('customizations')).find(row=>row.kind==='bridge-import-intent'),mapping=await f.app.store.get('remoteMaps','shop:index-product'),beforeRequests=f.requests.length,get=f.app.store.get,entered=gate(),release=gate();let once=true;
 f.app.store.get=async(collection,id)=>{const result=await get(collection,id);if(once&&collection==='products'&&id===f.synced.id){once=false;entered.resolve();await release.promise;}return result;};
 const pending=f.postIndex('/api/stores/shop/customize/reconcile',{productId:f.synced.id});await entered.promise;
 try{await f.app.store.upsert('products',{...f.synced,title:'Transient ABA edit'});await f.app.store.upsert('products',f.synced);await f.app.store.upsert('remoteMaps',mapping);}finally{release.resolve();}
 const response=await pending;assert.equal(response.status,409,await response.clone().text());assert.equal(f.requests.length,beforeRequests);assert.deepEqual(await f.app.store.get('customizations',intent.id),intent);
});

for (const cloud of [false, true]) test(`cleanup outage keeps a durable abandoned fence and retry finishes only owned cleanup, cloud=${cloud}`, async t => {
 const f = await fixture(t, cloud), original = f.store.deleteAsset;
 const unrelated = await f.store.saveAsset({name: 'history.png', dataUrl: 'data:image/png;base64,' + f.bytes.toString('base64')});
 f.dropAck = true; await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 502}); f.dropAck = false;
 const attempt = (await f.store.list('customizations')).find(row => row.kind === 'bridge-import-attempt');
 f.store.deleteAsset = async id => {if (attempt.assetIds.includes(id)) throw new Error('Injected owned cleanup outage'); return original(id);};
 await assert.rejects(reconcileRemoteImportAttempt(f.local, f.product.id, f.remote), {status: 502});
 const terminal = await f.store.get('customizations', attempt.id); assert.equal(terminal.state, 'abandoned'); assert.equal(terminal.cleanupComplete, false);
 assert.equal((await f.post(f.payloads[0])).status, 409, 'canceled attempt cannot recreate assets during cleanup outage');
 assert.equal((await f.local.list('customizations')).find(row => row.kind === 'bridge-import-intent').state, 'pending');
 f.store.deleteAsset = original; await f.restart();
 await reconcileRemoteImportAttempt(f.local, f.product.id, f.remote);
 assert.equal((await f.store.get('customizations', attempt.id)).cleanupComplete, true);
 for (const id of attempt.assetIds) assert.equal(await f.store.assetById(id), null);
 assert.ok(await f.store.assetById(unrelated.id)); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});
