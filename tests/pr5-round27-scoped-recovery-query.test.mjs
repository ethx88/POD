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
  const reads = [], broadReads = [];
  const prepare = SQL.Database.prototype.prepare;
  if (mode === 'sqlite') {
    SQL.Database.prototype.prepare = function(query, ...args) {
      const statement = prepare.call(this, query, ...args);
      if (query.startsWith('SELECT') && (query.includes('json_valid') || query.includes('FROM snapshot_write_cancellations WHERE scope_key'))) {
        const entry = {sql: query, args: [], count: 0}; reads.push(entry);
        const bind = statement.bind, step = statement.step, database = this;
        statement.bind = function(parameters) {entry.args = parameters; entry.plan = database.exec('EXPLAIN QUERY PLAN ' + query, parameters)[0]?.values; return bind.call(this, parameters);};
        statement.step = function() {const result = step.call(this); if (result) entry.count++; return result;};
      }
      return statement;
    };
    t.after(() => {SQL.Database.prototype.prepare = prepare;});
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round26-storefront-'));
  const objects = new Map();
  const secure = {encrypt: async value => Buffer.from(value), decrypt: value => value.toString()};
  if (mode === 'cloud') {
    db = new SQL.Database();
    for (const file of ['0001_storefront.sql', '0002_asset_grant_expiry.sql', '0003_snapshot_write_cancellations.sql', '0004_customization_recovery_indexes.sql']) db.run(await fs.readFile(new URL(`../deploy/cloudflare/migrations/${file}`, import.meta.url), 'utf8'));
    env = {POD_STORAGE_ENCRYPTION_KEY: 'round26-storage-encryption-fixture32', DB: {
      prepare(sql) {return {sql, args: [], bind(...args) {this.args = args.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value); return this;}, async run() {db.run(this.sql, this.args); return {meta: {changes: db.getRowsModified()}};}, async first() {reads.push({sql: this.sql, args: this.args, plan: db.exec('EXPLAIN QUERY PLAN ' + this.sql, this.args)[0]?.values}); const s = db.prepare(this.sql); s.bind(this.args); try {return s.step() ? s.getAsObject() : null;} finally {s.free();}}, async all() {const result = db.exec(this.sql, this.args)[0]; reads.push({sql: this.sql, args: this.args, count: result?.values.length || 0, plan: db.exec('EXPLAIN QUERY PLAN ' + this.sql, this.args)[0]?.values}); return {results: (result?.values || []).map(row => Object.fromEntries(result.columns.map((key, i) => [key, row[i]])))};}};},
      async batch(entries) {db.run('BEGIN'); try {const result = []; for (const entry of entries) result.push(await entry.run()); db.run('COMMIT'); return result;} catch (error) {db.run('ROLLBACK'); throw error;}}
    }, ASSETS: {async put(key, value) {if (objects.has(key)) return null; objects.set(key, Buffer.from(value)); return {key};}, async get(key) {const bytes = objects.get(key); return bytes ? {body: bytes, size: bytes.length} : null;}, async delete(key) {objects.delete(key);}}};
    const fetchImpl = async (url, init) => {try {return await privateHandler(new Request(url, init), env);} catch {return Response.json({error: 'Injected storage error'}, {status: 500});}};
    store = createCloudStorage({fetchImpl});
  } else store = await createStorage({dataDir: root, ...secure});
  function instrument() {const list = store.list; store.list = async collection => {if (collection === 'customizations') broadReads.push(collection); return list(collection);};}
  instrument();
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
  return {reads, broadReads, root, db, get store() {return store;}, remote: {origin: `http://127.0.0.1:${server.address().port}`, token: admin}, env, post, countGrants, advance() {clock += 1001;}, async restart() {if (mode === 'sqlite') {await store.close(); store = await createStorage({dataDir: root, ...secure});instrument();} handler = createHandler();}, async seedRaw(records, dropIndexes = false) {
    if (mode === 'sqlite') await store.close();
    const database = db || new SQL.Database(await fs.readFile(path.join(root, 'pod-studio.sqlite')));
    if (dropIndexes) for (const name of ['customization_journal_scope_order', 'customization_snapshot_template', 'customization_snapshot_legacy_reference']) database.run(`DROP INDEX IF EXISTS ${name}`);
    database.run('BEGIN');
    for (const [i, record] of records.entries()) database.run('INSERT OR REPLACE INTO records(collection,id,data,updated_at) VALUES(?,?,?,?)', ['customizations', typeof record === 'string' ? 'malformed-history' : record.id, typeof record === 'string' ? record : JSON.stringify(record), `2020-01-01T00:00:${String(i).padStart(6, '0')}Z`]);
    database.run('COMMIT');
    if (mode === 'sqlite') {await fs.writeFile(path.join(root, 'pod-studio.sqlite'), Buffer.from(database.export())); database.close(); store = await createStorage({dataDir: root, ...secure}); instrument();}
    else if (dropIndexes) db.run(await fs.readFile(new URL('../deploy/cloudflare/migrations/0004_customization_recovery_indexes.sql', import.meta.url), 'utf8'));
    handler = createHandler();
  }, async inspect(query, args = []) {
    const database = db || new SQL.Database(await fs.readFile(path.join(root, 'pod-studio.sqlite')));
    try {return database.exec(query, args)[0]?.values || [];} finally {if (!db) database.close();}
  }, async publish() {
    const response = await post('/api/customize/admin/import-publish', {product: product(), assets: {artwork: {name: 'artwork.png', dataUrl}}, shopifyBinding: binding, shopifyVariants: {'1': 'legacy-default'}});
    assert.equal(response.status, 201, await response.clone().text()); return response.json();
  }};
}

const scopeKey = `publication-${tokenKey(JSON.stringify([binding.storeId, binding.remoteProductId]))}`;
const history = Array.from({length: 250}, (_, index) => ({id: `history-${index}`, kind: 'snapshot', templateId: `historic-${index}`, productId: 'other-product', template: {version: `old-${index}`}, privateValue: `private-customer-${index}`}));

for (const mode of ['sqlite', 'cloud']) {
  test(`large historical corpus and malformed JSON never enter recovery or abandon queries (${mode})`, async t => {
    const f = await fixture(t, mode);
    await f.seedRaw(history, true);
    const before = await f.inspect("SELECT id,data FROM records WHERE collection='customizations' ORDER BY id");
    f.broadReads.length = 0; f.reads.length = 0;
    const published = await f.publish();
    const abandoned = await f.post('/api/customize/admin/abandon-publication', {token: published.token, templateId: published.templateId, shopifyBinding: binding});
    assert.equal(abandoned.status, 200, await abandoned.clone().text());
    assert.equal(f.broadReads.length, 0, 'requests must never enumerate historical customizations');
    assert.deepEqual(await f.inspect("SELECT id,data FROM records WHERE collection='customizations' ORDER BY id"), before, 'all historical bytes remain unchanged');
    await f.seedRaw(['{malformed historical JSON'], true);
    const malformedBefore = await f.inspect("SELECT id,data FROM records WHERE collection='customizations' ORDER BY id");
    const again = await f.publish();
    assert.equal((await f.post('/api/customize/admin/abandon-publication', {token: again.token, templateId: again.templateId, shopifyBinding: binding})).status, 200);
    assert.deepEqual(await f.inspect("SELECT id,data FROM records WHERE collection='customizations' ORDER BY id"), malformedBefore, 'malformed historical JSON remains unchanged after additive migration and requests');
    const indexes = await f.inspect("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'customization_%' ORDER BY name");
    assert.equal(indexes.length, 3, 'additive migration indexes existing DB without rewriting history');
    {
      const reads = f.reads.filter(read => read.sql.includes('FROM records'));
      assert.ok(reads.length > 0);
      for (const read of reads.filter(read => read.sql.includes('json_valid'))) {
        assert.match(read.plan.map(row => row.at(-1)).join(' '), /USING INDEX customization_/);
        if (read.count !== undefined) assert.ok(read.count <= 17);
      }
      assert.equal(reads.some(read => /WHERE collection = \? ORDER BY/.test(read.sql)), false);
    }
  });

  test(`bounded scoped journal query drains sixteen then the sentinel batch, independently of sixteen fair canceled owners (${mode})`, async t => {
    const f = await fixture(t, mode);
    const journals = Array.from({length: 18}, (_, i) => ({id: `journal-${String(i).padStart(2, '0')}`, kind: i % 2 ? 'template-import-write' : 'snapshot-write', state: 'committed', scopeKey, snapshotId: crypto.randomUUID(), assets: [], secrets: []}));
    const other = {id: 'other-binding-journal', kind: 'snapshot-write', state: 'pending', scopeKey: 'publication-unrelated', snapshotId: crypto.randomUUID(), assets: [], secrets: []};
    await f.seedRaw([...history, ...journals, other]);
    for (let i = 0; i < 17; i++) await f.store.cancelWrite(crypto.randomUUID(), {scopeKey, assetIds: []});
    await f.store.cancelWrite(other.snapshotId, {scopeKey: other.scopeKey, assetIds: []});
    assert.equal(typeof f.store.listSnapshotWriteJournals, 'function', 'storage provides a bounded query contract');
    assert.deepEqual((await f.store.listSnapshotWriteJournals(scopeKey)).map(row => row.id), journals.slice(0, 17).map(row => row.id));
    f.broadReads.length = 0;
    const blocked = await f.post('/api/customize/admin/import-publish', {product: product(), assets: {artwork: {name: 'artwork.png', dataUrl}}, shopifyBinding: binding, shopifyVariants: {'1': 'legacy-default'}});
    assert.equal(blocked.status, 503, await blocked.clone().text());
    assert.deepEqual((await f.store.listSnapshotWriteJournals(scopeKey)).map(row => row.id), journals.slice(16).map(row => row.id), 'one request drains exactly sixteen journal owners');
    assert.equal((await f.inspect('SELECT COUNT(*) FROM snapshot_write_cancellations WHERE scope_key=? AND last_checked_at>0', [scopeKey]))[0][0], 16);
    await f.restart();
    await f.publish();
    assert.deepEqual(await f.store.listSnapshotWriteJournals(scopeKey), []);
    assert.equal((await f.inspect('SELECT COUNT(*) FROM snapshot_write_cancellations WHERE scope_key=? AND last_checked_at>0', [scopeKey]))[0][0], 17, 'fair cancellation rotation reaches the seventeenth owner after restart');
    assert.equal((await f.inspect('SELECT last_checked_at FROM snapshot_write_cancellations WHERE write_id=?', [other.snapshotId]))[0][0], 0);
    assert.deepEqual(await f.store.get('customizations', other.id), other);
    assert.equal(f.broadReads.length, 0);
    if (mode === 'cloud') for (const read of f.reads.filter(read => read.sql.includes('customizations') && read.sql.includes('IN ('))) assert.ok(read.count <= 17);
  });

  test(`snapshot-reference EXISTS preserves exact IDs and legacy version/product fallback without exposing historical payloads (${mode})`, async t => {
    const f = await fixture(t, mode), published = await f.publish();
    const template = await f.store.get('customizations', published.templateId);
    const reference = {templateId: template.id, templateVersion: template.template.version, productId: template.productId};
    assert.equal(typeof f.store.hasSnapshotReferences, 'function', 'storage provides an indexed existence contract');
    const abandon = () => f.post('/api/customize/admin/abandon-publication', {token: published.token, templateId: published.templateId, shopifyBinding: binding});
    for (const snapshot of [
      {id: 'direct-history', kind: 'snapshot', templateId: template.id, productId: 'other-product', template: {version: 'other-version'}},
      {id: 'legacy-history', kind: 'snapshot', productId: template.productId, template: {version: template.template.version}},
      {id: 'legacy-empty-history', kind: 'snapshot', templateId: '', productId: template.productId, template: {version: template.template.version}},
    ]) {
      await f.store.upsert('customizations', snapshot);
      assert.equal(await f.store.hasSnapshotReferences(reference), true);
      const denied = await abandon(); assert.equal(denied.status, 409, await denied.clone().text());
      assert.deepEqual(await f.store.get('customizations', snapshot.id), snapshot);
      assert.deepEqual(await f.store.get('customizations', template.id), template);
      await f.store.delete('customizations', snapshot.id);
    }
    for (const snapshot of [
      {id: 'wrong-product', kind: 'snapshot', productId: 'other-product', template: {version: template.template.version}},
      {id: 'wrong-version', kind: 'snapshot', productId: template.productId, template: {version: 'other-version'}},
      {id: 'explicit-other', kind: 'snapshot', templateId: 'other-template', productId: template.productId, template: {version: template.template.version}},
      {id: 'non-snapshot', kind: 'template', templateId: template.id},
    ]) {await f.store.upsert('customizations', snapshot); assert.equal(await f.store.hasSnapshotReferences(reference), false);}
    f.broadReads.length = 0;
    assert.equal((await abandon()).status, 200);
    assert.equal(f.broadReads.length, 0);
    {
      for (const read of f.reads.filter(read => read.sql.startsWith('SELECT 1 FROM records'))) {
        assert.match(read.plan.map(row => row.at(-1)).join(' '), /USING INDEX customization_snapshot_/);
      }
      if (mode === 'cloud') {const response = await privateHandler(new Request('http://pod.storage/snapshot-references', {method: 'POST', body: JSON.stringify(reference)}), f.env);
      assert.deepEqual(await response.json(), {referenced: false}, 'private query returns only existence, never customer history');}
    }
  });
}
