import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';
import {testShopifyStore} from '../server/shopify.mjs';

async function fixture(t, persisted = false) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-credential-lifecycle-'));
  const key = crypto.randomBytes(32);
  const controls = {encryptError: false, beforeEncrypt: null, beforeDecrypt: null};
  const secure = {};
  if (persisted) {
    secure.encrypt = async value => {if (controls.encryptError) throw new Error('Fixture encryption rejected'); if (controls.beforeEncrypt) await controls.beforeEncrypt(); const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]);};
    secure.decrypt = async value => {if (controls.beforeDecrypt) await controls.beforeDecrypt(); const decipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); decipher.setAuthTag(value.subarray(12, 28)); return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');};
  }
  let app = await startServer({dataDir, ...secure});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  return {controls, get app() {return app;}, async restart() {await app.close(); app = await startServer({dataDir, ...secure});},
    async api(route, body, method = 'POST') {return fetch(`http://127.0.0.1:${app.port}${route}`, {method, ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})});},
  };
}
const record = {id: 'identity-store', name: 'Fixture shop', domain: 'old.myshopify.com', authMode: 'token'};

test('changed effective shop identity requires replacement before mutation', async t => {
  const f = await fixture(t, true);
  await f.api('/api/records/stores', {...record, secret: 'fixture-original'});
  const original = await f.app.store.get('stores', record.id);
  for (const update of [{domain: 'new.myshopify.com'}, {authMode: 'client_credentials', clientId: 'new-client'}]) {
    for (const secret of [undefined, '', '   ']) {
      const response = await f.api('/api/records/stores', {...record, ...update, ...(secret === undefined ? {} : {secret})});
      assert.equal(response.status, 400);
      assert.deepEqual(await f.app.store.get('stores', record.id), original);
      assert.ok(await f.app.store.getSecret('store', record.id) === 'fixture-original');
    }
  }
  await f.restart();
  assert.deepEqual(await f.app.store.get('stores', record.id), original);
  assert.ok(await f.app.store.getSecret('store', record.id) === 'fixture-original');
});

for (const persisted of [false, true]) test(`replacement binds routing and rejects stale captured stores (${persisted ? 'encrypted' : 'session'})`, async t => {
  const f = await fixture(t, persisted);
  await f.api('/api/records/stores', {...record, secret: 'fixture-old-token'});
  const captured = await f.app.store.get('stores', record.id);
  const nativeFetch = globalThis.fetch, requests = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, options);
    requests.push(String(url));
    if (String(url).includes('/admin/oauth/')) {
      assert.equal(new URL(url).host, 'new.myshopify.com');
      assert.ok(options.body.get('client_secret') === 'fixture-client-secret');
      assert.equal(options.body.get('client_id'), 'client-two');
      return Response.json({access_token: 'fixture-oauth-token', expires_in: 0});
    }
    const host = new URL(url).host;
    assert.ok(options.headers['x-shopify-access-token'] === (host === 'old.myshopify.com' ? 'fixture-old-token' : 'fixture-oauth-token'));
    return Response.json({data: {shop: {id: 'gid://shopify/Shop/1', name: 'Fixture', myshopifyDomain: host}}});
  };
  try {
    await testShopifyStore(captured, f.app.store);
    for (const update of [{domain: 'HTTPS://OLD.MYSHOPIFY.COM/'}, {name: 'Renamed', clientId: 'unused-in-token-mode'}]) {
      assert.equal((await f.api('/api/records/stores', {...record, ...update, secret: '  '})).status, 200);
      assert.ok(await f.app.store.getSecret('store', record.id) === 'fixture-old-token');
    }
    const client = {...record, domain: 'new.myshopify.com', authMode: 'client_credentials', clientId: ' client-two '};
    assert.equal((await f.api('/api/records/stores', {...client, secret: 'fixture-client-secret'})).status, 200);
    await assert.rejects(testShopifyStore(captured, f.app.store), /secret is missing/);
    assert.equal(requests.length, 1, 'stale identity does not dispatch a request');
    assert.equal((await f.api('/api/records/stores', {...client, clientId: 'different-client'})).status, 400);
    assert.equal((await f.api('/api/records/stores', {...client, secret: ''})).status, 200);
    if (persisted) await f.restart();
    await testShopifyStore(await f.app.store.get('stores', record.id), f.app.store);
    assert.equal(requests.length, 3, 'new identity uses only replacement client secret and derived OAuth token');
    assert.equal((await f.api('/api/records/stores', {...record})).status, 400, 'client secret cannot be reused as an Admin token');
  } finally {globalThis.fetch = nativeFetch;}
});

test('encryption failure and delayed replacement preserve atomic identity and credential', async t => {
  const f = await fixture(t, true);
  await f.api('/api/records/stores', {...record, secret: 'fixture-original'});
  const original = await f.app.store.get('stores', record.id);
  f.controls.encryptError = true;
  assert.equal((await f.api('/api/records/stores', {...record, domain: 'failed.myshopify.com', secret: 'fixture-rejected'})).status, 500);
  assert.deepEqual(await f.app.store.get('stores', record.id), original);
  assert.ok(await f.app.store.getSecret('store', record.id) === 'fixture-original');
  f.controls.encryptError = false;
  let entered, release;
  const ready = new Promise(resolve => {entered = resolve;});
  const blocked = new Promise(resolve => {release = resolve;});
  f.controls.beforeEncrypt = () => {f.controls.beforeEncrypt = null; entered(); return blocked;};
  const stale = f.api('/api/records/stores', {...record, domain: 'stale.myshopify.com', secret: 'fixture-stale'});
  await ready;
  assert.deepEqual(await f.app.store.get('stores', record.id), original);
  assert.ok(await f.app.store.getSecret('store', record.id) === 'fixture-original');
  assert.equal((await f.api('/api/records/stores', {...record, domain: 'winner.myshopify.com', secret: 'fixture-winner'})).status, 200);
  release();
  assert.equal((await stale).status, 409);
  await f.restart();
  assert.equal((await f.app.store.get('stores', record.id)).domain, 'winner.myshopify.com');
  assert.ok(await f.app.store.getSecret('store', record.id) === 'fixture-winner');
});

test('actual store UI identity callback clears typed credentials only for effective changes', async () => {
  const source = ts.createSourceFile('Connections.tsx', await fs.readFile(new URL('../src/pages/Connections.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const expressions = {};
  function visit(node) {if (ts.isVariableDeclaration(node) && ['storeIdentity', 'editIdentity'].includes(node.name.getText(source))) expressions[node.name.getText(source)] = node.initializer.getText(source); ts.forEachChild(node, visit);}
  visit(source);
  const compiled = ts.transpileModule(`const storeIdentity = ${expressions.storeIdentity}; const editIdentity = ${expressions.editIdentity};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  let saved, clears = 0;
  const execute = Function('setEdit', 'setSecret', `${compiled}; return editIdentity;`)(value => {saved = value;}, value => {assert.equal(value, ''); clears++;});
  const current = {...record, hasSecret: true};
  execute(current, {domain: 'HTTPS://OLD.MYSHOPIFY.COM/'});
  assert.equal(saved.hasSecret, true); assert.equal(clears, 0);
  execute(current, {domain: 'new.myshopify.com'});
  assert.equal(saved.hasSecret, false); assert.equal(clears, 1);
  execute(current, {authMode: 'client_credentials', clientId: 'one'});
  assert.equal(saved.hasSecret, false); assert.equal(clears, 2);
  execute({...current, authMode: 'client_credentials', clientId: 'one'}, {clientId: 'two'});
  assert.equal(saved.hasSecret, false); assert.equal(clears, 3);
  execute(current, {clientId: 'unused'});
  assert.equal(saved.hasSecret, true); assert.equal(clears, 3);
  const handlers = [];
  function callbacks(node) {if (ts.isJsxAttribute(node) && node.name.getText(source) === 'onChange' && node.initializer?.getText(source).includes('editIdentity(edit,')) handlers.push(node.initializer.getText(source)); ts.forEachChild(node, callbacks);}
  callbacks(source);
  assert.equal(handlers.length, 3, 'domain, authMode and clientId controls all invoke the tested callback');
});


test('in-flight encrypted reads keep the captured shop and captured credential together', async t => {
  const f = await fixture(t, true);
  await f.api('/api/records/stores', {...record, secret: 'fixture-captured-token'});
  const captured = await f.app.store.get('stores', record.id);
  let entered, release;
  const ready = new Promise(resolve => {entered = resolve;});
  const blocked = new Promise(resolve => {release = resolve;});
  f.controls.beforeDecrypt = () => {f.controls.beforeDecrypt = null; entered(); return blocked;};
  const nativeFetch = globalThis.fetch, destinations = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, options);
    assert.equal(new URL(url).host, 'old.myshopify.com');
    assert.ok(options.headers['x-shopify-access-token'] === 'fixture-captured-token');
    destinations.push(new URL(url).host);
    return Response.json({data: {shop: {id: 'gid://shopify/Shop/1', name: 'Captured', myshopifyDomain: 'old.myshopify.com'}}});
  };
  try {
    const pending = testShopifyStore(captured, f.app.store);
    await ready;
    assert.equal((await f.api('/api/records/stores', {...record, domain: 'replacement.myshopify.com', secret: 'fixture-replacement-token'})).status, 200);
    release();
    await pending;
    assert.deepEqual(destinations, ['old.myshopify.com']);
    await assert.rejects(testShopifyStore(captured, f.app.store), /secret is missing/);
    assert.equal(destinations.length, 1);
  } finally {release(); globalThis.fetch = nativeFetch;}
});

for (const fail of [false, true]) test(`pending store-test ${fail ? 'failure' : 'success'} cannot restore an obsolete identity`, async t => {
  const f = await fixture(t, true);
  await f.api('/api/records/stores', {...record, secret: 'fixture-old-token'});
  let entered, release;
  const ready = new Promise(resolve => {entered = resolve;});
  const blocked = new Promise(resolve => {release = resolve;});
  const nativeFetch = globalThis.fetch, hosts = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, options);
    const host = new URL(url).host;
    hosts.push(host);
    assert.ok(options.headers['x-shopify-access-token'] === (host === 'old.myshopify.com' ? 'fixture-old-token' : 'fixture-new-token'));
    if (host === 'old.myshopify.com') {
      entered(); await blocked;
      if (fail) throw new Error('Fixture old-shop request failed');
    }
    return Response.json({data: {shop: {id: 'gid://shopify/Shop/1', name: 'Fixture', myshopifyDomain: host}}});
  };
  try {
    const pending = f.api(`/api/stores/test/${record.id}`, {});
    await ready;
    assert.equal((await f.api('/api/records/stores', {...record, domain: 'new.myshopify.com', secret: 'fixture-new-token'})).status, 200);
    release();
    assert.equal((await pending).status, 409);
    const current = await f.app.store.get('stores', record.id);
    assert.equal(current.domain, 'new.myshopify.com');
    assert.equal(current.connected, undefined);
    assert.equal(current.error, undefined);
    assert.equal((await f.api(`/api/stores/test/${record.id}`, {})).status, 200);
    assert.deepEqual(hosts, ['old.myshopify.com', 'new.myshopify.com']);
    await f.restart();
    assert.equal((await f.app.store.get('stores', record.id)).domain, 'new.myshopify.com');
  } finally {release(); globalThis.fetch = nativeFetch;}
});

for (const fail of [false, true]) test(`pending provider-test ${fail ? 'failure' : 'success'} cannot restore an obsolete provider`, async t => {
  const f = await fixture(t, true);
  const connection = {id: 'identity-connection', name: 'Fixture', provider: 'openai', model: 'fixture'};
  await f.api('/api/records/connections', {...connection, secret: 'fixture-openai-key'});
  let entered, release;
  const ready = new Promise(resolve => {entered = resolve;});
  const blocked = new Promise(resolve => {release = resolve;});
  const nativeFetch = globalThis.fetch, providers = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, options);
    if (String(url).startsWith('https://api.openai.com/')) {
      assert.ok(options.headers.authorization === 'Bearer fixture-openai-key');
      providers.push('openai'); entered(); await blocked;
      if (fail) throw new Error('Fixture old-provider request failed');
    } else {
      assert.ok(String(url).startsWith('https://api.anthropic.com/'));
      assert.ok(options.headers['x-api-key'] === 'fixture-anthropic-key');
      providers.push('anthropic');
    }
    return Response.json({data: []});
  };
  try {
    const pending = f.api(`/api/connections/test/${connection.id}`, {});
    await ready;
    assert.equal((await f.api('/api/records/connections', {...connection, provider: 'anthropic', secret: 'fixture-anthropic-key'})).status, 200);
    release();
    assert.equal((await pending).status, 409);
    const current = await f.app.store.get('connections', connection.id);
    assert.equal(current.provider, 'anthropic');
    assert.equal(current.connected, undefined);
    assert.equal(current.error, undefined);
    assert.equal((await f.api(`/api/connections/test/${connection.id}`, {})).status, 200);
    assert.deepEqual(providers, ['openai', 'anthropic']);
  } finally {release(); globalThis.fetch = nativeFetch;}
});

test('atomic sync-status patch rejects changed identity and preserves current non-status fields', async t => {
  const f = await fixture(t);
  await f.api('/api/records/stores', {...record, secret: 'fixture-old'});
  const captured = await f.app.store.get('stores', record.id);
  const {storeCredentialIdentity} = await import('../server/shopify.mjs');
  await f.api('/api/records/stores', {...record, domain: 'new.myshopify.com', secret: 'fixture-new'});
  assert.equal(await f.app.store.updateCredentialStatus('stores', record.id, storeCredentialIdentity(captured), {connected: true, lastSync: 'obsolete'}), null);
  let current = await f.app.store.get('stores', record.id);
  assert.equal(current.connected, undefined); assert.equal(current.lastSync, undefined);
  await f.api('/api/records/stores', {...current, name: 'Current name'});
  await f.app.store.updateCredentialStatus('stores', record.id, storeCredentialIdentity(current), {connected: true, lastSync: 'current'});
  current = await f.app.store.get('stores', record.id);
  assert.equal(current.name, 'Current name'); assert.equal(current.lastSync, 'current');
  assert.equal(current.domain, 'new.myshopify.com');
  await assert.rejects(async () => f.app.store.updateCredentialStatus('stores', record.id, storeCredentialIdentity(current), {domain: 'old.myshopify.com'}), /Invalid credential status field/);
});
