import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {testAIConnection} from '../server/ai.mjs';

async function fixture(t, persisted = false) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-credential-lifecycle-'));
  const key = crypto.randomBytes(32);
  const controls = {encryptError: false, beforeEncrypt: null};
  const secure = {};
  if (persisted) {
    secure.encrypt = async value => {if (controls.encryptError) throw new Error('Fixture encryption rejected'); if (controls.beforeEncrypt) await controls.beforeEncrypt(); const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]);};
    secure.decrypt = value => {const decipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); decipher.setAuthTag(value.subarray(12, 28)); return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');};
  }
  let app = await startServer({dataDir, ...secure});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {controls, get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir, ...secure});},
    async api(route, body, method = 'POST') {return fetch(`http://127.0.0.1:${app.port}${route}`, {method, ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})});},
  };
}
const connection = {id: 'credential-connection', name: 'Fixture connection', provider: 'openai', model: 'fixture-model'};
const storeRecord = {id: 'credential-store', name: 'Fixture store', domain: 'fixture.myshopify.com', authMode: 'token'};

test('API provider changes reject absent or blank replacement before any record or secret mutation', async t => {
  const f = await fixture(t);
  assert.equal((await f.api('/api/records/connections', {...connection, secret: 'fixture-old-key'})).status, 200);
  for (const secret of [undefined, '', '   ']) {
    const response = await f.api('/api/records/connections', {...connection, provider: 'anthropic', ...(secret === undefined ? {} : {secret})});
    assert.equal(response.status, 400);
    assert.equal((await f.app.store.get('connections', connection.id)).provider, 'openai');
    assert.ok((await f.app.store.getSecret('connection', connection.id)) === 'fixture-old-key');
  }
});

for (const persisted of [false, true]) test(`deleting records removes ${persisted ? 'encrypted' : 'session'} credentials and same-ID recreation has none`, async t => {
  const f = await fixture(t, persisted);
  for (const [collection, scope, record] of [['connections', 'connection', connection], ['stores', 'store', storeRecord]]) {
    assert.equal((await f.api(`/api/records/${collection}`, {...record, secret: 'fixture-delete-key'})).status, 200);
    assert.equal(await f.app.store.hasSecret(scope, record.id), true);
    assert.equal((await f.api(`/api/records/${collection}/${record.id}`, undefined, 'DELETE')).status, 200);
    assert.equal(await f.app.store.hasSecret(scope, record.id), false);
    assert.equal(await f.app.store.getSecret(scope, record.id), null);
    assert.equal((await f.api(`/api/records/${collection}`, record)).status, 200);
    const state = await f.api('/api/state', undefined, 'GET').then(response => response.json());
    assert.equal(state[collection].find(item => item.id === record.id).hasSecret, false);
  }
  await f.restart();
  assert.equal(await f.app.store.hasSecret('connection', connection.id), false);
  assert.equal(await f.app.store.hasSecret('store', storeRecord.id), false);
});

test('failed referenced-store deletion preserves its record and credential', async t => {
  const f = await fixture(t, true);
  await f.api('/api/records/stores', {...storeRecord, secret: 'fixture-store-key'});
  const product = createCatalogProduct(createProductType('tshirt', 'reference-type'), {id: 'reference-design', title: 'Design', imageUrl: ''}, {id: 'referencing-product'});
  product.status = 'draft';
  product.storeOverrides = {[storeRecord.id]: {currency: 'USD', prices: {}}};
  await f.app.store.upsert('products', product);
  assert.equal((await f.api(`/api/records/stores/${storeRecord.id}`, undefined, 'DELETE')).status, 409);
  assert.ok(await f.app.store.get('stores', storeRecord.id));
  assert.ok((await f.app.store.getSecret('store', storeRecord.id)) === 'fixture-store-key');
  await f.restart();
  assert.equal(await f.app.store.hasSecret('store', storeRecord.id), true);
});


for (const persisted of [false, true]) test(`provider replacement routes keys correctly and stale connections cannot cross providers (${persisted ? 'encrypted' : 'session'})`, async t => {
  const f = await fixture(t, persisted);
  await f.api('/api/records/connections', {...connection, secret: 'fixture-openai-key'});
  const oldConnection = await f.app.store.get('connections', connection.id);
  const nativeFetch = globalThis.fetch, requests = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://api.openai.com/')) {
      assert.ok(options.headers.authorization === 'Bearer fixture-openai-key');
      requests.push('openai');
      return new Response(JSON.stringify({data: []}), {headers: {'content-type': 'application/json'}});
    }
    if (String(url).startsWith('https://api.anthropic.com/')) {
      assert.ok(options.headers['x-api-key'] === 'fixture-anthropic-key');
      assert.equal(Object.hasOwn(options.headers, 'authorization'), false);
      requests.push('anthropic');
      return new Response(JSON.stringify({data: []}), {headers: {'content-type': 'application/json'}});
    }
    return nativeFetch(url, options);
  };
  try {
    assert.equal((await f.api(`/api/connections/test/${connection.id}`, {})).status, 200);
    const update = await f.api('/api/records/connections', {...connection, provider: 'anthropic', secret: 'fixture-anthropic-key'});
    assert.equal(update.status, 200);
    assert.equal((await update.json()).credentialStorage.persisted, persisted);
    assert.equal(await f.app.store.getSecret('connection', connection.id, 'openai'), null);
    await assert.rejects(testAIConnection(oldConnection, f.app.store), /secret is missing/);
    assert.deepEqual(requests, ['openai'], 'stale provider makes no downstream request');
    for (const secret of ['', '   ']) {
      assert.equal((await f.api('/api/records/connections', {...connection, provider: 'anthropic', secret})).status, 200);
      assert.ok((await f.app.store.getSecret('connection', connection.id, 'anthropic')) === 'fixture-anthropic-key');
    }
    if (persisted) {
      await f.restart();
      assert.ok((await f.app.store.getSecret('connection', connection.id, 'anthropic')) === 'fixture-anthropic-key');
    }
    assert.equal((await f.api(`/api/connections/test/${connection.id}`, {})).status, 200);
    assert.deepEqual(requests, ['openai', 'anthropic']);
    assert.equal((await f.api('/api/records/connections', {...connection, provider: 'claude-acp'})).status, 200);
    assert.equal(await f.app.store.hasSecret('connection', connection.id), false);
    assert.equal(await f.app.store.getSecret('connection', connection.id), null);
    await f.restart();
    assert.equal(await f.app.store.hasSecret('connection', connection.id), false);
  } finally {globalThis.fetch = nativeFetch;}
});

test('failed encryption leaves the saved provider and credential intact', async t => {
  const f = await fixture(t, true);
  await f.api('/api/records/connections', {...connection, secret: 'fixture-unchanged-key'});
  const original = await f.app.store.get('connections', connection.id);
  f.controls.encryptError = true;
  const rejected = await f.api('/api/records/connections', {...connection, provider: 'anthropic', secret: 'fixture-rejected-key'});
  assert.equal(rejected.status, 500);
  assert.deepEqual(await f.app.store.get('connections', connection.id), original);
  assert.ok((await f.app.store.getSecret('connection', connection.id)) === 'fixture-unchanged-key');
  await f.restart();
  assert.deepEqual(await f.app.store.get('connections', connection.id), original);
  assert.ok((await f.app.store.getSecret('connection', connection.id)) === 'fixture-unchanged-key');
});

test('delayed encryption cannot overwrite a concurrent provider change or restore its credential', async t => {
  const f = await fixture(t, true);
  await f.api('/api/records/connections', {...connection, secret: 'fixture-initial-key'});
  let entered, release;
  const ready = new Promise(resolve => {entered = resolve;});
  const blocked = new Promise(resolve => {release = resolve;});
  f.controls.beforeEncrypt = () => {f.controls.beforeEncrypt = null; entered(); return blocked;};
  const staleWrite = f.api('/api/records/connections', {...connection, provider: 'anthropic', secret: 'fixture-stale-key'});
  await ready;
  assert.equal((await f.app.store.get('connections', connection.id)).provider, 'openai', 'encryption wait has not changed the provider');
  assert.ok((await f.app.store.getSecret('connection', connection.id, 'openai')) === 'fixture-initial-key');
  const winner = await f.api('/api/records/connections', {...connection, provider: 'codex-acp'});
  assert.equal(winner.status, 200);
  release();
  assert.equal((await staleWrite).status, 409);
  assert.equal((await f.app.store.get('connections', connection.id)).provider, 'codex-acp');
  assert.equal(await f.app.store.hasSecret('connection', connection.id), false);
  await f.restart();
  assert.equal((await f.app.store.get('connections', connection.id)).provider, 'codex-acp');
  assert.equal(await f.app.store.hasSecret('connection', connection.id), false);
});

test('actual UI provider preset clears credential hints and typed key only when provider changes', async () => {
  const source = ts.createSourceFile('Connections.tsx', await fs.readFile(new URL('../src/pages/Connections.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let preset;
  function visit(node) {if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'preset') preset = node.initializer.getText(source); ts.forEachChild(node, visit);}
  visit(source);
  assert.ok(preset);
  const compiled = ts.transpileModule(`const preset = ${preset};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  let edit, clears = 0;
  const execute = Function('setEdit', 'setSecret', 'PROVIDER_LABEL', `${compiled}; return preset;`)(value => {edit = value;}, value => {assert.equal(value, ''); clears++;}, {openai: 'OpenAI · API', anthropic: 'Claude · API', 'codex-acp': 'Codex · ACP'});
  const original = {...connection, hasSecret: true};
  execute(original, 'anthropic');
  assert.equal(edit.hasSecret, false);
  assert.equal(clears, 1);
  execute(original, 'openai');
  assert.equal(edit.hasSecret, true);
  assert.equal(clears, 1);
  execute(original, 'codex-acp');
  assert.equal(edit.hasSecret, false);
  assert.equal(clears, 2);
});
