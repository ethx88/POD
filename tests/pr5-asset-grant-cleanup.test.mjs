import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
import {createStorage} from '../server/storage.mjs';
const require = createRequire(import.meta.url);
const SQL = await initSqlJs({locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm')});
async function fixture(t, encrypted = true) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pod-grant-cleanup-'));
  let decryptions = 0;
  const secure = encrypted ? {encrypt: value => Buffer.from(value), decrypt: value => {decryptions++; return Buffer.from(value).toString();}} : {};
  let store = await createStorage({dataDir, ...secure});
  t.after(async () => {await store.close(); await rm(dataDir, {recursive: true, force: true});});
  return {get store() {return store;}, dataDir, decryptions: () => decryptions, async reopen() {await store.close(); store = await createStorage({dataDir, ...secure});}, async rows() {const db = new SQL.Database(await readFile(path.join(dataDir, 'pod-studio.sqlite'))); try {return db.exec('SELECT scope,id FROM secrets')[0]?.values || [];} finally {db.close();}}};
}
for (const encrypted of [true, false]) test(`grant writes remove never-read expired grants in bounded batches (${encrypted ? 'encrypted SQLite' : 'session'})`, async t => {
  t.mock.timers.enable({apis: ['Date'], now: 1000});
  const f = await fixture(t, encrypted);
  for (let id = 0; id < 70; id++) await f.store.setSecret('storefront-asset-access', `expired-${id}`, 'fixture-grant', {expiresAt: 2000});
  await f.store.setSecret('connection', 'credential', 'fixture-credential');
  await f.store.setSecret('storefront-publish', 'publication', 'fixture-publication');
  await f.store.setSecret('storefront-asset-access', 'live', 'fixture-live', {expiresAt: 10000});
  t.mock.timers.setTime(3000);
  await f.store.setSecret('storefront-asset-access', 'new', 'fixture-new', {expiresAt: 10000});
  let remaining = 0;
  for (let id = 0; id < 70; id++) if (await f.store.hasSecret('storefront-asset-access', `expired-${id}`)) remaining++;
  assert.equal(remaining, 6, 'one write removes at most 64 expired grants');
  assert.equal(f.decryptions(), 0, 'cleanup never decrypts grants or credentials');
  await f.store.setSecret('storefront-asset-access', 'newer', 'fixture-newer', {expiresAt: 10000});
  for (let id = 0; id < 70; id++) assert.equal(await f.store.hasSecret('storefront-asset-access', `expired-${id}`), false);
  assert.equal(await f.store.hasSecret('connection', 'credential'), true);
  assert.equal(await f.store.hasSecret('storefront-publish', 'publication'), true);
  assert.equal(await f.store.hasSecret('storefront-asset-access', 'live'), true);
  if (encrypted) {
    await f.reopen();
    assert.equal(await f.store.hasSecret('storefront-asset-access', 'live'), true);
    assert.equal((await f.rows()).filter(row => row[0] === 'storefront-asset-access').length, 3);
  }
});

test('local migration gives legacy asset grants grace without touching credentials and cleanup uses its index', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pod-grant-migration-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const db = new SQL.Database();
  db.run('CREATE TABLE secrets(scope TEXT,id TEXT,encrypted TEXT,PRIMARY KEY(scope,id))');
  const packed = JSON.stringify({type: 'buffer', data: Buffer.from('fixture-legacy').toString('base64')});
  db.run('INSERT INTO secrets VALUES(?,?,?)', ['storefront-asset-access', 'legacy', packed]);
  db.run('INSERT INTO secrets VALUES(?,?,?)', ['connection', 'credential', packed]);
  const {writeFile} = await import('node:fs/promises');
  await writeFile(path.join(dir, 'pod-studio.sqlite'), Buffer.from(db.export())); db.close();
  t.mock.timers.enable({apis: ['Date'], now: 100000});
  const secure = {encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()};
  let store = await createStorage({dataDir: dir, ...secure});
  assert.equal(await store.hasSecret('storefront-asset-access', 'legacy'), true);
  await store.close();
  let migrated = new SQL.Database(await readFile(path.join(dir, 'pod-studio.sqlite')));
  assert.deepEqual(migrated.exec('SELECT scope,expires_at FROM secrets ORDER BY scope')[0].values, [['connection', null], ['storefront-asset-access', 1900000]]);
  assert.match(migrated.exec("EXPLAIN QUERY PLAN SELECT id FROM secrets WHERE scope='storefront-asset-access' AND expires_at<=2000000 ORDER BY expires_at,id LIMIT 64")[0].values.flat().join(' '), /secrets_scope_expiry/);
  migrated.close();
  t.mock.timers.setTime(1900001);
  store = await createStorage({dataDir: dir, ...secure});
  await store.setSecret('storefront-asset-access', 'new', 'fixture-new', {expiresAt: 3000000});
  assert.equal(await store.hasSecret('storefront-asset-access', 'legacy'), false);
  assert.equal(await store.hasSecret('connection', 'credential'), true);
  await store.close();
});

test('actual Cloudflare storage handler and cloud transport persist TTL and bound D1 cleanup using indexed SQL', async t => {
  const ts = (await import('typescript')).default;
  const source = await readFile(new URL('../deploy/cloudflare/src/index.ts', import.meta.url), 'utf8');
  const code = ts.transpileModule(source.slice(source.indexOf('const COLLECTIONS'), source.indexOf('export class PodStorefrontContainer')), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  const handler = Function('env', 'handleAssetRequest', `${code}; return storageRequest;`)({}, () => {throw new Error('Unused asset route');});
  const db = new SQL.Database();
  db.run(await readFile(new URL('../deploy/cloudflare/migrations/0001_storefront.sql', import.meta.url), 'utf8'));
  db.run("INSERT INTO secrets(scope,id,encrypted) VALUES('storefront-asset-access','legacy',X'00'),('connection','credential',X'00')");
  const beforeMigration = Date.now();
  db.run(await readFile(new URL('../deploy/cloudflare/migrations/0002_asset_grant_expiry.sql', import.meta.url), 'utf8'));
  const afterMigration = Date.now();
  const grace = db.exec("SELECT expires_at FROM secrets WHERE id='legacy'")[0].values[0][0];
  assert.ok(grace >= beforeMigration + 1800000 && grace <= afterMigration + 1801000);
  assert.equal(db.exec("SELECT expires_at FROM secrets WHERE id='credential'")[0].values[0][0], null);
  const requests = [];
  const bindings = {POD_STORAGE_ENCRYPTION_KEY: 'fixture-cloud-storage-encryption-at-least32', DB: {
    prepare(sql) {
      const entry = {sql, args: [], bind(...args) {this.args = args.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value); return this;}, async run() {requests.push(this.sql); db.run(this.sql, this.args); return {};}, async first() {const statement = db.prepare(this.sql); statement.bind(this.args); try {return statement.step() ? statement.getAsObject() : null;} finally {statement.free();}}};
      return entry;
    },
    async batch(entries) {db.run('BEGIN'); try {for (const entry of entries) await entry.run(); db.run('COMMIT');} catch (error) {db.run('ROLLBACK'); throw error;} return [];},
  }};
  const {createCloudStorage} = await import('../server/cloud-storage.mjs');
  const cloud = createCloudStorage({fetchImpl: (url, init) => handler(new Request(url, init), bindings)});
  t.mock.timers.enable({apis: ['Date'], now: 1000});
  for (let id = 0; id < 70; id++) await cloud.setSecret('storefront-asset-access', `expired-${id}`, 'fixture-grant', {expiresAt: 2000});
  await cloud.setSecret('storefront-asset-access', 'active', 'fixture-active', {expiresAt: 5000});
  t.mock.timers.setTime(3000);
  await cloud.setSecret('storefront-asset-access', 'new', 'fixture-new', {expiresAt: 5000});
  assert.equal(db.exec("SELECT count(*) FROM secrets WHERE id LIKE 'expired-%'")[0].values[0][0], 6);
  await cloud.setSecret('storefront-asset-access', 'newer', 'fixture-newer', {expiresAt: 5000});
  assert.equal(db.exec("SELECT count(*) FROM secrets WHERE id LIKE 'expired-%'")[0].values[0][0], 0);
  assert.equal(await cloud.getSecret('storefront-asset-access', 'active'), 'fixture-active');
  assert.equal(await cloud.hasSecret('connection', 'credential'), true);
  assert.ok(requests.filter(sql => sql.startsWith('DELETE')).every(sql => sql.includes("scope = 'storefront-asset-access'") && sql.includes('LIMIT 64')));
  assert.match(db.exec("EXPLAIN QUERY PLAN SELECT id FROM secrets WHERE scope='storefront-asset-access' AND expires_at<=3000 ORDER BY expires_at,id LIMIT 64")[0].values.flat().join(' '), /secrets_scope_expiry/);
  await assert.rejects(cloud.setSecret('connection', 'credential', 'bad', {expiresAt: 5000}), /expiration/);
  const rejected = await handler(new Request('http://pod.storage/secrets/storefront-asset-access/bad', {method: 'PUT', headers: {'x-pod-expires-at': 'NaN'}, body: 'fixture'}), bindings);
  assert.equal(rejected.status, 400);
  db.close();
});

test('new HTTP grant tokens stay 410 at expiry boundary after cleanup while legacy grants retain their grace contract', async t => {
  const {startStorefrontServer} = await import('../server/storefront-cli.mjs');
  const crypto = await import('node:crypto');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pod-grant-http-'));
  t.mock.timers.enable({apis: ['Date'], now: 1000});
  const adminToken = 'fixture-grant-http-admin-token-with-at-least32';
  const app = await startStorefrontServer({dataDir: dir, port: 0, adminToken, encryptionKey: 'ab'.repeat(32)});
  t.after(async () => {await app.close(); await rm(dir, {recursive: true, force: true});});
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route, body) => fetch(base + route, {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${adminToken}`}, body: JSON.stringify(body)});
  await app.store.upsert('products', {id: 'fixture', title: 'Fixture', kind: 'tshirt', color: '#ffffff', artworkUrl: '', exportWidth: 320, exportHeight: 320, slots: [{id: 'name', label: 'Name', type: 'text', required: false, x: .1, y: .1, width: .4, height: .2, fontSize: 24, maxLength: 20}]});
  const publish = await post('/api/customize/publish', {productId: 'fixture'}).then(response => response.json());
  const firstResponse = await post('/api/customize/snapshots', {token: publish.token, values: []});
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json();
  const firstToken = new URL(first.previewUrl).pathname.split('/').pop();
  assert.match(firstToken, /^g1_1801000_[A-Za-z0-9_-]{32,}$/);
  assert.equal((await fetch(first.previewUrl)).status, 200);
  const key = crypto.createHash('sha256').update(firstToken).digest('hex');
  const snapshot = (await app.store.list('customizations')).find(record => record.kind === 'snapshot');
  const legacyToken = 'l'.repeat(40), legacyKey = crypto.createHash('sha256').update(legacyToken).digest('hex');
  await app.store.setSecret('storefront-asset-access', legacyKey, JSON.stringify({assetId: snapshot.previewAssetId, expiresAt: 2000}));
  assert.equal((await fetch(`${base}/api/customize/assets/${legacyToken}`)).status, 200);
  t.mock.timers.setTime(2000);
  assert.equal((await fetch(`${base}/api/customize/assets/${legacyToken}`)).status, 410, 'legacy encrypted expiry remains authoritative');
  t.mock.timers.setTime(1801000);
  assert.equal((await fetch(first.previewUrl)).status, 410, 'expiry boundary is inclusive');
  const next = await post('/api/customize/snapshots', {token: publish.token, values: []}).then(response => response.json());
  assert.equal(await app.store.hasSecret('storefront-asset-access', key), false, 'a new grant cleans never-read expired SQL rows');
  assert.equal((await fetch(first.previewUrl)).status, 410, 'dated token retains 410 after row removal');
  assert.equal((await fetch(next.previewUrl)).status, 200);
  assert.equal(await app.store.hasSecret('storefront-asset-access', legacyKey), false);
  assert.equal((await fetch(`${base}/api/customize/assets/${legacyToken}`)).status, 404, 'opaque legacy token is unknown after grace cleanup');
  assert.equal((await fetch(`${base}/api/customize/assets/g1_9999999_${'z'.repeat(40)}`)).status, 404, 'future timestamp grants no asset authority');
  const read = await fetch(`${base}/api/customize/snapshots/${next.customizationToken}`, {headers: {authorization: `Bearer ${adminToken}`}});
  assert.equal(read.status, 200);
  const adminRead = await read.json();
  assert.match(new URL(adminRead.previewUrl).pathname.split('/').pop(), /^g1_3601000_/);
});
