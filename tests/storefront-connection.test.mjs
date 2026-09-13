import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import { startServer } from '../server/index.mjs';
import { startStorefrontServer } from '../server/storefront-cli.mjs';

const secret = 'connection-test-secret-with-at-least-32-characters';

test('desktop storefront connection stays encrypted and works after restart', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pod-connection-'));
  const remote = await startStorefrontServer({ dataDir: path.join(dataDir, 'remote'), port: 0, publicBaseUrl: 'https://custom.example', adminToken: secret, encryptionKey: 'ab'.repeat(32) });
  t.after(remote.close);
  const key = crypto.randomBytes(32);
  const crypt = {
    encrypt(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const bytes = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
    },
    decrypt(value) {
      const bytes = Buffer.from(value);
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
    },
  };
  let app = await startServer({ dataDir: path.join(dataDir, 'desktop'), ...crypt });
  t.after(() => app.close());
  const endpoint = () => `http://127.0.0.1:${app.port}`;
  const post = (url, body) => fetch(endpoint() + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const url = `http://127.0.0.1:${remote.port}`;
  const saved = await post('/api/storefront/connection', { url, secret });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).persisted, true);
  const tested = await post('/api/storefront/connection/test', {});
  assert.equal(tested.status, 200);
  assert.equal((await tested.json()).ok, true);
  assert.equal((await readFile(path.join(dataDir, 'desktop', 'pod-studio.sqlite'))).includes(Buffer.from(secret)), false);
  await app.close();
  app = await startServer({ dataDir: path.join(dataDir, 'desktop'), ...crypt });
  const state = await (await fetch(endpoint() + '/api/storefront/connection')).json();
  assert.deepEqual(state, { url, hasSecret: true, source: 'saved' });
  assert.equal((await post('/api/storefront/connection/test', {})).status, 200);
  assert.equal((await post('/api/storefront/connection', { url })).status, 200);
  assert.equal((await post('/api/storefront/connection', { url: 'https://other.example' })).status, 400);
  assert.equal((await post('/api/storefront/connection', { url: 'invalid', secret })).status, 400);
  assert.equal((await post('/api/storefront/connection', { url: 'https://other.example/path', secret })).status, 400);
  const exposed = await (await fetch(endpoint() + '/api/state')).text();
  assert.equal(exposed.includes(secret), false);
  assert.equal((await fetch(url + '/api/customize/admin/status')).status, 403);
});
