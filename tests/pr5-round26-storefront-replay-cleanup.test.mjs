import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
import sharp from 'sharp';
import ts from 'typescript';
import {createStorage} from '../server/storage.mjs';
import {createCloudStorage} from '../server/cloud-storage.mjs';
import {createStorefrontHandler, discardRemoteStagedPublication} from '../server/storefront.mjs';
const require = createRequire(import.meta.url);
const SQL = await initSqlJs({locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm')});
const admin = 'round26-storefront-fixture-admin-token32';
const png = await sharp({create: {width: 12, height: 12, channels: 4, background: '#ff0000'}}).png().toBuffer();
const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
const tokenKey = token => crypto.createHash('sha256').update(token).digest('hex');
const source = await fs.readFile(new URL('../deploy/cloudflare/src/index.ts', import.meta.url), 'utf8');
const assetSource = await fs.readFile(new URL('../deploy/cloudflare/src/storage-assets.ts', import.meta.url), 'utf8');
const assetCode = ts.transpileModule(assetSource, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText;
const assetHandler = Function('exports', `${assetCode};return exports.handleAssetRequest;`)({});
const storageCode = ts.transpileModule(source.slice(source.indexOf('const COLLECTIONS'), source.indexOf('export class PodStorefrontContainer')), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const privateHandler = Function('env', 'handleAssetRequest', `${storageCode};return storageRequest;`)({}, assetHandler);
const binding = {storeId: 'shop', remoteProductId: 'gid://shopify/Product/1'};
function product() {return {id: 'product', title: 'Fixture', kind: 'tshirt', color: '#ffffff', price: 20, artworkUrl: '', placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, exportWidth: 320, exportHeight: 320, slots: [{id: 'name', label: 'Name', type: 'text', required: true, x: .1, y: .2, width: .5, height: .1, fontSize: 14, maxLength: 100}]};}
async function fixture(t, mode) {
  let db, store, env;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round26-storefront-'));
  const objects = new Map();
  const secure = {encrypt: async value => Buffer.from(value), decrypt: value => value.toString()};
  if (mode === 'cloud') {
    db = new SQL.Database();
    for (const file of ['0001_storefront.sql', '0002_asset_grant_expiry.sql', '0003_snapshot_write_cancellations.sql']) db.run(await fs.readFile(new URL(`../deploy/cloudflare/migrations/${file}`, import.meta.url), 'utf8'));
    env = {POD_STORAGE_ENCRYPTION_KEY: 'round26-storage-encryption-fixture32', DB: {
      prepare(sql) {return {sql, args: [], bind(...args) {this.args = args.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value); return this;}, async run() {db.run(this.sql, this.args); return {meta: {changes: db.getRowsModified()}};}, async first() {const s = db.prepare(this.sql); s.bind(this.args); try {return s.step() ? s.getAsObject() : null;} finally {s.free();}}, async all() {const result = db.exec(this.sql, this.args)[0]; return {results: (result?.values || []).map(row => Object.fromEntries(result.columns.map((key, i) => [key, row[i]])))};}};},
      async batch(entries) {db.run('BEGIN'); try {const result = []; for (const entry of entries) result.push(await entry.run()); db.run('COMMIT'); return result;} catch (error) {db.run('ROLLBACK'); throw error;}}
    }, ASSETS: {async put(key, value) {if (objects.has(key)) return null; objects.set(key, Buffer.from(value)); return {key};}, async get(key) {const bytes = objects.get(key); return bytes ? {body: bytes, size: bytes.length} : null;}, async delete(key) {objects.delete(key);}}};
    const fetchImpl = async (url, init) => {try {return await privateHandler(new Request(url, init), env);} catch {return Response.json({error: 'Injected storage error'}, {status: 500});}};
    store = createCloudStorage({fetchImpl});
  } else store = await createStorage({dataDir: root, ...secure});
  let clock = 10000;
  const createHandler = () => createStorefrontHandler({store, adminToken: admin, trustedClientIpHeader: 'x-test-client', snapshotLimits: {perClient: 2, perTemplate: 3, clientWindowMs: 1000, templateWindowMs: 1000}, now: () => clock});
  let handler = createHandler();
  const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {await new Promise(resolve => server.close(resolve)); if (mode === 'sqlite') await store.close(); db?.close(); await fs.rm(root, {recursive: true, force: true});});
  const post = (route, body, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${route}`, {method: 'POST', headers: {'content-type': 'application/json', ...(options.admin === false ? {} : {authorization: `Bearer ${admin}`}), 'x-test-client': options.client || '192.0.2.1'}, body: JSON.stringify(body)});
  const countGrants = async () => {
    const query = "SELECT COUNT(*) AS n FROM secrets WHERE scope = 'storefront-asset-access'";
    if (db) return db.exec(query)[0].values[0][0];
    const snapshot = new SQL.Database(await fs.readFile(path.join(root, 'pod-studio.sqlite')));
    try {return snapshot.exec(query)[0].values[0][0];} finally {snapshot.close();}
  };
  return {get store() {return store;}, remote: {origin: `http://127.0.0.1:${server.address().port}`, token: admin}, env, post, countGrants, advance() {clock += 1001;}, async restart() {if (mode === 'sqlite') {await store.close(); store = await createStorage({dataDir: root, ...secure});} handler = createHandler();}, async publish() {
    const response = await post('/api/customize/admin/import-publish', {product: product(), assets: {artwork: {name: 'artwork.png', dataUrl}}, shopifyBinding: binding, shopifyVariants: {'1': 'legacy-default'}});
    assert.equal(response.status, 201, await response.clone().text()); return response.json();
  }};
}
for (const mode of ['sqlite', 'cloud']) {
  test(`completed replay consumes client and template limits without mutating immutable snapshot (${mode})`, async t => {
    const f = await fixture(t, mode), published = await f.publish();
    assert.equal((await f.post('/api/customize/admin/activate-publication', {token: published.token, shopifyBinding: binding})).status, 200);
    const body = {token: published.token, variantId: '1', values: [{slotId: 'name', value: 'Saved text'}], attemptId: '11111111-1111-4111-8111-111111111111'};
    const create = await f.post('/api/customize/snapshots', body); assert.equal(create.status, 201, await create.clone().text()); const first = await create.json();
    const before = (await f.store.list('customizations')).filter(row => row.kind === 'snapshot');
    assert.equal(await f.countGrants(), 1);
    const replay = await f.post('/api/customize/snapshots', body); assert.equal(replay.status, 201); assert.equal((await replay.json()).customizationToken, first.customizationToken);
    const blocked = await f.post('/api/customize/snapshots', body); assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    assert.equal(await f.countGrants(), 2, 'blocked replay creates no persistent grant');
    const otherClient = await f.post('/api/customize/snapshots', body, {client: '192.0.2.2'}); assert.equal(otherClient.status, 201);
    assert.equal((await f.post('/api/customize/snapshots', body, {client: '192.0.2.3'})).status, 429, 'template limit also protects completed replay');
    assert.equal(await f.countGrants(), 3);
    assert.deepEqual((await f.store.list('customizations')).filter(row => row.kind === 'snapshot'), before);
    f.advance(); const afterWindow = await f.post('/api/customize/snapshots', body); assert.equal(afterWindow.status, 201); assert.equal((await afterWindow.json()).customizationToken, first.customizationToken);
    await f.restart(); const afterRestart = await f.post('/api/customize/snapshots', body); assert.equal(afterRestart.status, 201); assert.equal((await afterRestart.json()).customizationToken, first.customizationToken);
    assert.deepEqual((await f.store.list('customizations')).filter(row => row.kind === 'snapshot'), before);
  });

  test(`authenticated abandon removes only inactive owned import and fences late writes (${mode})`, async t => {
    const f = await fixture(t, mode), published = await f.publish();
    const template = (await f.store.list('customizations')).find(row => row.kind === 'template');
    const assetId = template.template.product.artworkUrl.slice('/assets/'.length);
    const unrelated = await f.store.saveAsset({name: 'unrelated.png', dataUrl});
    const request = {token: published.token, templateId: template.id, shopifyBinding: binding};
    assert.equal((await f.post('/api/customize/admin/abandon-publication', request, {admin: false})).status, 403);
    assert.equal((await f.post('/api/customize/admin/abandon-publication', {...request, templateId: crypto.randomUUID()})).status, 409);
    assert.equal((await f.post('/api/customize/admin/abandon-publication', {...request, shopifyBinding: {...binding, remoteProductId: 'gid://shopify/Product/999'}})).status, 409);
    assert.equal((await f.post('/api/customize/admin/abandon-publication', {...request, token: 'x'.repeat(40)})).status, 200);
    assert.deepEqual(await f.store.get('customizations', template.id), template, 'unknown token cannot mutate another template');
    assert.equal((await f.post('/api/customize/admin/abandon-publication', request)).status, 200);
    assert.equal(await f.store.get('customizations', template.id), null); assert.equal(await f.store.assetById(assetId), null);
    assert.equal(await f.store.getSecret('storefront-publish', tokenKey(published.token)), null);
    assert.ok(await f.store.assetById(unrelated.id));
    await assert.rejects(f.store.upsert('customizations', template, {writeId: template.id}), /cancel|storage/i);
    await f.restart(); assert.equal((await f.post('/api/customize/admin/abandon-publication', request)).status, 200);
    assert.equal(await f.store.get('customizations', template.id), null); assert.ok(await f.store.assetById(unrelated.id));
  });
}

for (const mode of ['sqlite', 'cloud']) {
  for (const fault of ['before-delete', 'lost-delete-ack']) test(`abandon cleanup ${fault} is durably recovered after restart without deleting another import (${mode})`, async t => {
    const f = await fixture(t, mode), keep = await f.publish(), target = await f.publish();
    const records = await f.store.list('customizations'), retained = records.find(row => row.id === keep.templateId), staged = records.find(row => row.id === target.templateId);
    const owned = staged.importOwnership.ownedAssetIds;
    const deleteAsset = f.store.deleteAsset, deleteObject = f.env?.ASSETS.delete;
    if (mode === 'cloud') f.env.ASSETS.delete = async key => {if (owned.some(id => key === `assets/${id}`)) {if (fault === 'lost-delete-ack') await deleteObject(key); throw new Error('Injected R2 cleanup outage');} return deleteObject(key);};
    else f.store.deleteAsset = async id => {if (owned.includes(id)) {if (fault === 'lost-delete-ack') await deleteAsset(id); throw new Error('Injected cleanup outage');} return deleteAsset(id);};
    const request = {token: target.token, templateId: target.templateId, shopifyBinding: binding};
    assert.equal((await f.post('/api/customize/admin/abandon-publication', request)).status, 503);
    assert.ok((await f.store.list('customizations')).some(row => row.kind === 'template-import-write' && row.snapshotId === target.templateId && row.state === 'pending'));
    await assert.rejects(f.store.saveAsset({id: crypto.randomUUID(), name: 'late.png', dataUrl, writeId: target.templateId}), /cancel|storage/i);
    f.store.deleteAsset = deleteAsset;
    if (mode === 'cloud') f.env.ASSETS.delete = deleteObject;
    await f.restart();
    assert.equal((await f.post('/api/customize/admin/abandon-publication', request)).status, 200);
    for (const id of owned) assert.equal(await f.store.assetById(id), null);
    assert.equal(await f.store.getSecret('storefront-publish', tokenKey(target.token)), null);
    assert.deepEqual(await f.store.get('customizations', keep.templateId), retained);
    for (const id of retained.importOwnership.ownedAssetIds) assert.ok(await f.store.assetById(id));
    assert.equal((await f.store.list('customizations')).some(row => row.kind === 'template-import-write'), false);
  });

  test(`active and formerly activated templates retain assets, tokens and immutable historical snapshots (${mode})`, async t => {
    const f = await fixture(t, mode), old = await f.publish();
    const activate = published => f.post('/api/customize/admin/activate-publication', {token: published.token, shopifyBinding: binding});
    assert.equal((await activate(old)).status, 200);
    const snapshotResponse = await f.post('/api/customize/snapshots', {token: old.token, variantId: '1', values: [{slotId: 'name', value: 'Historic text'}]});
    assert.equal(snapshotResponse.status, 201, await snapshotResponse.clone().text());
    const snapshot = await snapshotResponse.json();
    const historical = (await f.store.list('customizations')).find(row => row.kind === 'snapshot');
    assert.equal(JSON.stringify(historical).includes('importOwnership'), false);
    assert.equal(JSON.stringify(historical).includes('activationAttempted'), false);
    const next = await f.publish(); assert.equal((await activate(next)).status, 200);
    const records = await f.store.list('customizations');
    for (const published of [old, next]) {
      assert.equal((await f.post('/api/customize/admin/abandon-publication', {token: published.token, templateId: published.templateId, shopifyBinding: binding})).status, 409);
      const record = records.find(row => row.id === published.templateId);
      for (const id of record.importOwnership.ownedAssetIds) assert.ok(await f.store.assetById(id));
      assert.equal(await f.store.getSecret('storefront-publish', tokenKey(published.token)), record.id);
    }
    assert.deepEqual(await f.store.list('customizations'), records);
    assert.deepEqual((await f.store.list('customizations')).find(row => row.kind === 'snapshot'), historical);
    const response = await fetch(snapshot.previewUrl); assert.equal(response.status, 200);
    assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).format, 'png');
    const publicResponse = await fetch(new URL(`/api/customize/template/${next.token}`, snapshot.previewUrl));
    const publicValue = await publicResponse.json(); assert.equal(JSON.stringify(publicValue).includes('importOwnership'), false); assert.equal(JSON.stringify(publicValue).includes('activationAttempted'), false);
  });

  test(`snapshot references and unproven legacy ownership prevent abandonment (${mode})`, async t => {
    const f = await fixture(t, mode), published = await f.publish();
    // Model a historical local preview: local publication preserves designId, while imports strip it.
    const staged = await f.store.get('customizations', published.templateId);
    await f.store.upsert('customizations', {...staged, publication: {...staged.publication, standalonePreview: true}});
    const snapshot = await f.post('/api/customize/snapshots', {token: published.token, variantId: '1', values: [{slotId: 'name', value: 'Reference'}]}); assert.equal(snapshot.status, 201);
    const before = await f.store.list('customizations');
    const request = {token: published.token, templateId: published.templateId, shopifyBinding: binding};
    assert.equal((await f.post('/api/customize/admin/abandon-publication', request)).status, 409);
    assert.deepEqual(await f.store.list('customizations'), before);
    const other = await f.publish(), otherRecord = await f.store.get('customizations', other.templateId);
    const {importOwnership, ...legacyRecord} = otherRecord; await f.store.upsert('customizations', legacyRecord);
    assert.equal((await f.post('/api/customize/admin/abandon-publication', {token: other.token, templateId: other.templateId, shopifyBinding: binding})).status, 409);
    assert.deepEqual(await f.store.get('customizations', other.templateId), legacyRecord);
    for (const id of importOwnership.ownedAssetIds) assert.ok(await f.store.assetById(id));
  });

  for (const stage of ['marker', 'pointer']) test(`uncertain activation ${stage} acknowledgement prevents cleanup (${mode})`, async t => {
    const f = await fixture(t, mode), published = await f.publish();
    const upsert = f.store.upsert; let injected = false;
    f.store.upsert = async (...args) => {
      const result = await upsert(...args), record = args[1];
      if (!injected && (stage === 'marker' ? record.publication?.activationAttempted : record.kind === 'publication')) {injected = true; throw new Error('Injected activation acknowledgement failure');}
      return result;
    };
    assert.equal((await f.post('/api/customize/admin/activate-publication', {token: published.token, shopifyBinding: binding})).status, 500); assert.equal(injected, true);
    f.store.upsert = upsert;
    assert.equal((await f.post('/api/customize/admin/abandon-publication', {token: published.token, templateId: published.templateId, shopifyBinding: binding})).status, 409);
    await f.restart();
    assert.equal((await f.post('/api/customize/admin/abandon-publication', {token: published.token, templateId: published.templateId, shopifyBinding: binding})).status, 409);
  });

  test(`snapshot render resolved before listing replacement cannot commit afterward (${mode})`, async t => {
    const f = await fixture(t, mode), published = await f.publish(), record = await f.store.get('customizations', published.templateId);
    assert.equal((await f.post('/api/customize/admin/activate-publication', {token: published.token, shopifyBinding: binding})).status, 200);
    const next = await f.publish();
    const assetId = record.importOwnership.ownedAssetIds[0], assetById = f.store.assetById;
    let enter, release; const entered = new Promise(resolve => {enter = resolve;}), gate = new Promise(resolve => {release = resolve;});
    let paused = false;
    f.store.assetById = async id => {
      const asset = await assetById(id);
      if (id === assetId && !paused) {
        paused = true;
        const bytes = asset.data || (asset.dataUrl ? Buffer.from(asset.dataUrl.split(',')[1], 'base64') : await fs.readFile(asset.path));
        enter(); await gate; return {...asset, data: bytes};
      }
      return asset;
    };
    t.after(() => release());
    const pending = f.post('/api/customize/snapshots', {token: published.token, variantId: '1', values: [{slotId: 'name', value: 'Delayed render'}]});
    await entered;
    assert.equal((await f.post('/api/customize/admin/activate-publication', {token: next.token, shopifyBinding: binding})).status, 200);
    release(); const response = await pending; assert.equal(response.status, 409, await response.clone().text());
    assert.equal((await f.store.list('customizations')).some(row => row.kind === 'snapshot'), false);
    assert.equal(await f.countGrants(), 0);
    assert.ok(await assetById(assetId));
  });
}

for (const mode of ['sqlite', 'cloud']) test(`remote abandon adapter uses authenticated exact ownership and validates receipt (${mode})`, async t => {
  const f = await fixture(t, mode), published = await f.publish();
  assert.ok(published.templateId);
  const {templateId, ...unproven} = published;
  await assert.rejects(discardRemoteStagedPublication(f.remote, unproven), error => error.status === 409);
  assert.ok(await f.store.get('customizations', templateId));
  const result = await discardRemoteStagedPublication(f.remote, published);
  assert.deepEqual(result, {ok: true, discarded: true, templateId});
  assert.equal(await f.store.get('customizations', templateId), null);
  assert.deepEqual(await discardRemoteStagedPublication(f.remote, published), {ok: true, discarded: false, templateId});
});

for (const mode of ['sqlite', 'cloud']) test(`markerless historical standalone preview remains public after reopen while staged import stays private (${mode})`, async t => {
  const f = await fixture(t, mode), asset = await f.store.saveAsset({name: 'local-artwork.png', dataUrl});
  await f.store.upsert('products', {...product(), designId: 'local-design', artworkUrl: asset.url});
  await f.store.upsert('remoteMaps', {id: 'shop:product', storeId: 'shop', productId: 'product', remoteId: binding.remoteProductId,
    legacyVariantIds: {'legacy-default': 'gid://shopify/ProductVariant/1'}});
  const local = await f.post('/api/customize/publish', {productId: 'product', storeId: 'shop'});
  assert.equal(local.status, 201, await local.clone().text());
  const old = await local.json(), staged = await f.publish();
  old.templateId = await f.store.getSecret('storefront-publish', tokenKey(old.token));
  const record = await f.store.get('customizations', old.templateId);
  assert.equal(record.template.product.designId, 'local-design');
  assert.equal(Object.hasOwn(record, 'importOwnership'), false);
  const historical = structuredClone(record);
  delete historical.publication.standalonePreview;
  historical.template.product.designId = 'historical-local-design';
  await f.store.upsert('customizations', historical);
  await f.restart();
  for (const route of ['/api/customize/template/', '/customize/']) {
    assert.equal((await fetch(f.remote.origin + route + old.token)).status, 200);
    assert.equal((await fetch(f.remote.origin + route + staged.token)).status, 409);
  }
  assert.equal((await f.post('/api/customize/snapshots', {token: old.token, variantId: '1', values: [{slotId: 'name', value: 'Historical preview'}]})).status, 201);
  assert.equal((await f.post('/api/customize/snapshots', {token: staged.token, variantId: '1', values: [{slotId: 'name', value: 'Staged import'}]})).status, 409);
  assert.deepEqual(await f.store.get('customizations', old.templateId), historical, 'read compatibility must preserve the stored template');
  assert.ok(await f.store.assetById(asset.id));
  assert.equal((await f.post('/api/customize/admin/activate-publication', {token: staged.token, shopifyBinding: binding})).status, 200);
  assert.equal((await fetch(f.remote.origin + '/api/customize/template/' + old.token)).status, 409, 'historical preview still retires after listing activation');
});

for (const mode of ['sqlite', 'cloud']) test(`markerless legacy imports remain staged even without import ownership (${mode})`, async t => {
  const f = await fixture(t, mode);
  const response = await f.post('/api/customize/admin/import-publish', {product: {...product(), designId: 'cannot-forge-local-provenance'}, assets: {artwork: {name: 'artwork.png', dataUrl}}, shopifyBinding: binding, shopifyVariants: {'1': 'legacy-default'}});
  assert.equal(response.status, 201);
  const published = await response.json(), record = await f.store.get('customizations', published.templateId);
  assert.equal(Object.hasOwn(record.template.product, 'designId'), false);
  const {importOwnership, ...legacy} = record;
  delete legacy.publication.standalonePreview;
  await f.store.upsert('customizations', legacy);
  await f.restart();
  const rows = await f.store.list('customizations');
  for (const route of ['/api/customize/template/', '/customize/']) assert.equal((await fetch(f.remote.origin + route + published.token)).status, 409);
  assert.equal((await f.post('/api/customize/snapshots', {token: published.token, variantId: '1', values: [{slotId: 'name', value: 'Blocked staged import'}]})).status, 409);
  assert.deepEqual(await f.store.list('customizations'), rows);
  assert.equal(await f.countGrants(), 0);
  for (const id of importOwnership.ownedAssetIds) assert.ok(await f.store.assetById(id));
});
