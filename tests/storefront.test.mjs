import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import sharp from 'sharp';

import { createStorefrontHandler, renderPrintArtworkView } from '../server/storefront.mjs';
import { startServer } from '../server/index.mjs';
import { createStorage } from '../server/storage.mjs';
import { startStorefrontServer } from '../server/storefront-cli.mjs';

const pixel = `data:image/png;base64,${(await sharp({ create: { width: 2, height: 2, channels: 4, background: '#ef7c46' } }).png().toBuffer()).toString('base64')}`;
const cyanPixel = `data:image/png;base64,${(await sharp({ create: { width: 4, height: 4, channels: 4, background: '#00ffff' } }).png().toBuffer()).toString('base64')}`;
const wideCyan = `data:image/png;base64,${(await sharp({ create: { width: 20, height: 10, channels: 4, background: '#00ffff' } }).png().toBuffer()).toString('base64')}`;
const ADMIN_TOKEN = 'fixture-admin-token-for-tests-123456';

function clone(value) { return value == null ? value : structuredClone(value); }

function createMemoryStore(root) {
  const collections = new Map();
  const secrets = new Map();
  const assets = new Map();
  const canceledWrites = new Set();
  const canceledOwners = new Map();
  let recoveryOrder = 0;
  function assertWriteActive(writeId) {
    if (writeId && canceledWrites.has(writeId)) throw Object.assign(new Error('Snapshot write canceled'), {status: 409});
  }
  async function deleteAsset(id) {
    const asset = assets.get(id);
    await import('node:fs/promises').then(({rm}) => rm(asset?.path || path.join(root, `${id}.png`), {force: true}));
    return assets.delete(id);
  }
  return {
    async list(name) { return clone([...collections.get(name)?.values() || []]); },
    async listSnapshotWriteJournals(scopeKey) {
      return clone([...collections.get('customizations')?.values() || []].filter(record =>
        ['snapshot-write', 'template-import-write'].includes(record.kind) && record.scopeKey === scopeKey).slice(0, 17));
    },
    async hasSnapshotReferences({templateId, templateVersion, productId}) {
      return [...collections.get('customizations')?.values() || []].some(record => record.kind === 'snapshot' &&
        (record.templateId === templateId || (!record.templateId && record.template?.version === templateVersion && record.productId === productId)));
    },
    async get(name, id) { return clone(collections.get(name)?.get(id)); },
    async upsert(name, record, {writeId} = {}) {
      assertWriteActive(writeId);
      if (!collections.has(name)) collections.set(name, new Map());
      collections.get(name).set(record.id, clone(record));
      return clone(record);
    },
    async delete(name, id) { return Boolean(collections.get(name)?.delete(id)); },
    async saveAsset({ id = crypto.randomUUID(), name, dataUrl, writeId }) {
      assertWriteActive(writeId);
      const buffer = Buffer.from(dataUrl.split(',')[1], 'base64');
      const filePath = path.join(root, `${id}.png`);
      await import('node:fs/promises').then(({ writeFile }) => writeFile(filePath, buffer));
      if (writeId && canceledWrites.has(writeId)) {
        await import('node:fs/promises').then(({rm}) => rm(filePath, {force: true}));
        assertWriteActive(writeId);
      }
      const asset = { id, url: `/assets/${id}`, name, mimeType: 'image/png', path: filePath };
      assets.set(id, asset);
      return clone(asset);
    },
    async assetById(id) { return clone(assets.get(id)); },
    deleteAsset,
    assetCount() { return assets.size; },
    async getSecret(scope, id) { return secrets.get(`${scope}:${id}`); },
    async setSecret(scope, id, value, {writeId} = {}) { assertWriteActive(writeId); secrets.set(`${scope}:${id}`, value); },
    async clearSecret(scope, id) { return secrets.delete(`${scope}:${id}`); },
    async cancelWrite(writeId, {scopeKey = '', assetIds = []} = {}) {
      canceledWrites.add(writeId);
      if (!canceledOwners.has(writeId)) canceledOwners.set(writeId, {scopeKey, assetIds: [...assetIds], lastChecked: 0});
      return true;
    },
    async recoverCanceledAssets(scopeKey) {
      const owners = [...canceledOwners.values()].filter(owner => owner.scopeKey === scopeKey)
        .sort((a, b) => a.lastChecked - b.lastChecked).slice(0, 16);
      const failures = [];
      for (const owner of owners) {
        for (const id of owner.assetIds) {
          try { await deleteAsset(id); } catch (cause) { failures.push(cause); }
        }
        owner.lastChecked = ++recoveryOrder;
      }
      if (failures.length) throw new AggregateError(failures, 'Canceled asset recovery incomplete');
      return true;
    },
    async close() {},
  };
}

async function startFixture(handlerOptions = {}, {actualStorage = false} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pod-storefront-'));
  const store = actualStorage ? await createStorage({dataDir: root, encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString()}) : createMemoryStore(root);
  await store.upsert('products', {
    id: 'product-1', title: 'Áo kỷ niệm', kind: 'tshirt', color: '#f4eee4',
    artworkUrl: '', placement: { x: .2, y: .2, width: .6, height: .6, rotation: 0 },
    exportWidth: 600, exportHeight: 600,
    slots: [
      { id: 'name', label: 'Tên của bạn', type: 'text', required: true, x: .25, y: .3, width: .5, height: .12, fontSize: 42, color: '#2a2521', maxLength: 12 },
      { id: 'photo', label: 'Ảnh', type: 'image', required: true, x: .3, y: .48, width: .4, height: .35, fit: 'cover' },
    ],
  });
  const handler = createStorefrontHandler({ store, publicBaseUrl: 'https://custom.example', adminToken: ADMIN_TOKEN, ...handlerOptions });
  const server = http.createServer(async (req, res) => {
    const handled = await handler(req, res, new URL(req.url, 'http://127.0.0.1'));
    if (!handled) { res.statusCode = 404; res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, store, close: async () => {await new Promise(resolve => server.close(resolve)); if (actualStorage) {await store.close(); await import('node:fs/promises').then(({rm}) => rm(root, {recursive: true, force: true}));}} };
}

async function publish(base) {
  const response = await fetch(`${base}/api/customize/publish`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` }, body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 201);
  return response.json();
}

function snapshotBody(token, overrides = {}) {
  return {
    token,
    values: [{ slotId: 'name', value: 'An' }, { slotId: 'photo', dataUrl: pixel }],
    ...overrides,
  };
}

test('published template is immutable and public URL uses a random token', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const published = await publish(fixture.base);
  assert.match(published.url, /^https:\/\/custom\.example\/customize\/[A-Za-z0-9_-]{32,}$/);
  assert.notEqual(published.token, 'product-1');

  const first = await fetch(`${fixture.base}/api/customize/template/${published.token}`).then(r => r.json());
  const changed = await fixture.store.get('products', 'product-1');
  changed.slots[0].x = .9;
  changed.slots[0].label = 'Changed';
  await fixture.store.upsert('products', changed);
  const second = await fetch(`${fixture.base}/api/customize/template/${published.token}`).then(r => r.json());
  assert.deepEqual(second, first);
  assert.equal(second.slots[0].x, .25);

  const page = await fetch(`${fixture.base}/customize/${published.token}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await page.text(), /Đây là bản xem trước, không tạo đơn Shopify/);
});

test('snapshot rejects slot geometry tampering and missing required values', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const { token } = await publish(fixture.base);
  const tampered = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'An', x: 0 }, { slotId: 'photo', dataUrl: pixel }] }),
  });
  assert.equal(tampered.status, 400);
  assert.match((await tampered.json()).error, /không hợp lệ/i);

  const missing = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'An' }] }),
  });
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /Ảnh/);
});

test('snapshot enforces text overflow and owns uploaded image in immutable record', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const { token } = await publish(fixture.base);
  const overflow = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'Tên này dài quá giới hạn' }, { slotId: 'photo', dataUrl: pixel }] }),
  });
  assert.equal(overflow.status, 400);

  const saved = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'An' }, { slotId: 'photo', dataUrl: pixel }] }),
  });
  assert.equal(saved.status, 201);
  const result = await saved.json();
  assert.match(result.customizationToken, /^[A-Za-z0-9_-]{32,}$/);
  assert.match(result.previewUrl, /\/api\/customize\/assets\//);
  const records = await fixture.store.list('customizations');
  const snapshot = records.find(record => record.kind === 'snapshot');
  assert.equal(snapshot.template.product.id, 'product-1');
  assert.equal(snapshot.values.photo.type, 'image');
  assert.match(snapshot.values.photo.assetId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  const photoAsset = await fixture.store.assetById(snapshot.values.photo.assetId);
  assert.ok(photoAsset);
  assert.deepEqual(await readFile(photoAsset.path), Buffer.from(pixel.split(',')[1], 'base64'));
  assert.equal('dataUrl' in snapshot.values.photo, false);
  assert.deepEqual(snapshot.template.slots[0], (records.find(record => record.kind === 'template')).template.slots[0]);

  const preview = await fetch(`${fixture.base}${new URL(result.previewUrl, fixture.base).pathname}`);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.ok((await preview.arrayBuffer()).byteLength > 500);
});

test('snapshot attempt replay returns the completed result without adding records or assets', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const { token } = await publish(fixture.base);
  const attemptId = '11111111-1111-4111-8111-111111111111';
  const body = snapshotBody(token, { attemptId });

  const first = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(first.status, 201);
  const firstResult = await first.json();
  const oldPath = new URL(firstResult.previewUrl).pathname;
  const grantKey = crypto.createHash('sha256').update(oldPath.split('/').pop()).digest('hex');
  const oldGrant = JSON.parse(await fixture.store.getSecret('storefront-asset-access', grantKey));
  await fixture.store.setSecret('storefront-asset-access', grantKey, JSON.stringify({...oldGrant, expiresAt: Date.now() - 1}));
  assert.equal((await fetch(fixture.base + oldPath)).status, 410, 'old preview grant is expired');
  const recordCount = (await fixture.store.list('customizations')).length;
  const assetCount = fixture.store.assetCount();

  const replay = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(replay.status, 201);
  const replayResult = await replay.json();
  assert.equal(replayResult.customizationToken, firstResult.customizationToken);
  assert.notEqual(replayResult.previewUrl, firstResult.previewUrl);
  assert.ok(replayResult.expiresIn > 1790 && replayResult.expiresIn <= 1800);
  const newPath = new URL(replayResult.previewUrl).pathname;
  const newGrantKey = crypto.createHash('sha256').update(newPath.split('/').pop()).digest('hex');
  const newGrant = JSON.parse(await fixture.store.getSecret('storefront-asset-access', newGrantKey));
  assert.equal(newGrant.assetId, oldGrant.assetId);
  assert.ok(newGrant.expiresAt > Date.now() + 1790_000, 'reported TTL has a fresh persisted expiry');
  assert.equal((await fetch(fixture.base + newPath)).status, 200);
  assert.equal((await fixture.store.list('customizations')).length, recordCount);
  assert.equal(fixture.store.assetCount(), assetCount);

  const changed = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(snapshotBody(token, { attemptId, values: [{ slotId: 'name', value: 'Bình' }, { slotId: 'photo', dataUrl: pixel }] })),
  });
  assert.equal(changed.status, 409);
  assert.equal((await fixture.store.list('customizations')).length, recordCount);
  assert.equal(fixture.store.assetCount(), assetCount);
});

test('snapshot concurrency guard rejects before Sharp or asset storage starts', async t => {
  const fixture = await startFixture({ snapshotLimits: { concurrent: 1 } });
  t.after(fixture.close);
  const { token } = await publish(fixture.base);
  const originalSaveAsset = fixture.store.saveAsset;
  let release;
  let markEntered;
  let held = false;
  const entered = new Promise(resolve => { markEntered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  fixture.store.saveAsset = async input => {
    if (!held) {
      held = true;
      markEntered();
      await gate;
    }
    return originalSaveAsset(input);
  };

  const first = fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshotBody(token)),
  });
  await entered;
  const overloaded = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshotBody(token)),
  });
  assert.equal(overloaded.status, 429);
  assert.equal(overloaded.headers.get('retry-after'), '1');
  assert.equal(fixture.store.assetCount(), 0);
  release();
  assert.equal((await first).status, 201);
});

test('concurrent replay of one snapshot attempt shares the in-flight render', async t => {
  const fixture = await startFixture({ snapshotLimits: { concurrent: 1 } });
  t.after(fixture.close);
  const { token } = await publish(fixture.base);
  const originalSaveAsset = fixture.store.saveAsset;
  let release;
  let markEntered;
  let held = false;
  const entered = new Promise(resolve => { markEntered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  fixture.store.saveAsset = async input => {
    if (!held) {
      held = true;
      markEntered();
      await gate;
    }
    return originalSaveAsset(input);
  };
  const body = JSON.stringify(snapshotBody(token, { attemptId: '22222222-2222-4222-8222-222222222222' }));
  const send = () => fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  });

  const first = send();
  await entered;
  const replay = send();
  await new Promise(resolve => setTimeout(resolve, 10));
  release();
  const [firstResponse, replayResponse] = await Promise.all([first, replay]);
  assert.equal(firstResponse.status, 201);
  assert.equal(replayResponse.status, 201);
  assert.deepEqual(await replayResponse.json(), await firstResponse.json());
  assert.equal((await fixture.store.list('customizations')).filter(record => record.kind === 'snapshot').length, 1);
  assert.equal(fixture.store.assetCount(), 2);
});

test('snapshot rate limits per client and template before creating more assets', async t => {
  const clientFixture = await startFixture({ snapshotLimits: { perClient: 2, perTemplate: 10 } });
  t.after(clientFixture.close);
  const clientPublished = await publish(clientFixture.base);
  for (let index = 0; index < 2; index += 1) {
    const response = await fetch(`${clientFixture.base}/api/customize/snapshots`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshotBody(clientPublished.token)),
    });
    assert.equal(response.status, 201);
  }
  const clientAssets = clientFixture.store.assetCount();
  const clientLimited = await fetch(`${clientFixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshotBody(clientPublished.token)),
  });
  assert.equal(clientLimited.status, 429);
  assert.equal(clientFixture.store.assetCount(), clientAssets);

  const templateFixture = await startFixture({
    trustedClientIpHeader: 'x-test-client-ip',
    snapshotLimits: { perClient: 10, perTemplate: 2 },
  });
  t.after(templateFixture.close);
  const templatePublished = await publish(templateFixture.base);
  for (const address of ['192.0.2.1', '192.0.2.2']) {
    const response = await fetch(`${templateFixture.base}/api/customize/snapshots`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-client-ip': address },
      body: JSON.stringify(snapshotBody(templatePublished.token)),
    });
    assert.equal(response.status, 201);
  }
  const templateAssets = templateFixture.store.assetCount();
  const templateLimited = await fetch(`${templateFixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-test-client-ip': '192.0.2.3' },
    body: JSON.stringify(snapshotBody(templatePublished.token)),
  });
  assert.equal(templateLimited.status, 429);
  assert.equal(templateFixture.store.assetCount(), templateAssets);
});

test('admin reads a sanitized snapshot by order customization token', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const { token } = await publish(fixture.base);
  const saved = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'An' }, { slotId: 'photo', dataUrl: pixel }] }),
  }).then(response => response.json());
  const denied = await fetch(`${fixture.base}/api/customize/snapshots/${saved.customizationToken}`);
  assert.equal(denied.status, 403);

  const response = await fetch(`${fixture.base}/api/customize/snapshots/${saved.customizationToken}`, {
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.equal(response.status, 200);
  const snapshot = await response.json();
  assert.equal(snapshot.productId, 'product-1');
  assert.deepEqual(snapshot.values.name, { type: 'text', value: 'An' });
  assert.deepEqual(Object.keys(snapshot.values.photo).sort(), ['mimeType', 'name', 'type', 'url']);
  assert.match(snapshot.values.photo.url, /\/api\/customize\/assets\//);
  assert.match(snapshot.previewUrl, /\/api\/customize\/assets\//);
  const serialized = JSON.stringify(snapshot);
  assert.doesNotMatch(serialized, /assetId|dataUrl|fixture-admin-token|\/tmp\//);

  const imagePath = new URL(snapshot.values.photo.url).pathname;
  const image = await fetch(`${fixture.base}${imagePath}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
});

test('snapshot refuses external URLs and asset IDs from the browser', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const { token } = await publish(fixture.base);
  for (const imageValue of [{ url: 'https://example.com/a.png' }, { assetId: 'asset-of-another-customer' }]) {
    const response = await fetch(`${fixture.base}/api/customize/snapshots`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'An' }, { slotId: 'photo', ...imageValue }] }),
    });
    assert.equal(response.status, 400);
  }
});

test('optional slots may be omitted from the rendered snapshot', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const product = await fixture.store.get('products', 'product-1');
  product.slots[1].required = false;
  await fixture.store.upsert('products', product);
  const { token } = await publish(fixture.base);
  const response = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'An' }] }),
  });
  assert.equal(response.status, 201);
});

test('CORS permits local admin UI and denies an unconfigured shop origin', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const local = await fetch(`${fixture.base}/api/customize/publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}`, origin: 'http://127.0.0.1:5173' }, body: JSON.stringify({ productId: 'product-1' }),
  });
  assert.equal(local.status, 201);
  assert.equal(local.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');

  const foreign = await fetch(`${fixture.base}/api/customize/template/not-a-valid-token`, { headers: { origin: 'https://shop.example' } });
  assert.equal(foreign.status, 403);

  const unsignedPublish = await fetch(`${fixture.base}/api/customize/publish`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId: 'product-1' }),
  });
  assert.equal(unsignedPublish.status, 403);
});

test('publish rejects null and cross-site origins, invalid hosts, and non-JSON writes', async t => {
  const fixture = await startFixture({ allowedOrigins: ['https://shop.example'] });
  t.after(fixture.close);
  const attempts = [
    { headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}`, origin: 'null' }, body: JSON.stringify({ productId: 'product-1' }) },
    { headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}`, origin: 'https://shop.example' }, body: JSON.stringify({ productId: 'product-1' }) },
    { headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Bearer ${ADMIN_TOKEN}` }, body: 'productId=product-1' },
  ];
  for (const attempt of attempts) {
    const response = await fetch(`${fixture.base}/api/customize/publish`, { method: 'POST', ...attempt });
    assert.ok([403, 415].includes(response.status));
  }
  const invalidHost = await new Promise((resolve, reject) => {
    const target = new URL(fixture.base);
    const request = http.request({ hostname: target.hostname, port: target.port, path: '/api/customize/template/not-valid', headers: { host: 'attacker.example' } }, resolve);
    request.once('error', reject);
    request.end();
  });
  assert.equal(invalidHost.statusCode, 403);
  invalidHost.resume();
});

test('Shopify app block stores the private snapshot token on the existing product form', async () => {
  const liquid = await readFile(new URL('../extensions/pod-customizer/blocks/pod-customizer.liquid', import.meta.url), 'utf8');
  const script = await readFile(new URL('../extensions/pod-customizer/assets/pod-customizer.js', import.meta.url), 'utf8');
  assert.match(liquid, /"target": "section"/);
  assert.match(liquid, /api_endpoint/);
  assert.match(liquid, /public_token/);
  assert.match(script, /form\[action\*="\/cart\/add"\]/);
  assert.match(script, /properties\[_pod_customization_token\]/);
  assert.match(script, /Vui lòng lưu tùy chỉnh trước khi thêm sản phẩm vào giỏ/);
  assert.doesNotMatch(script, /publish/i);
});

test('Shopify widget blocks cart submit while template initialization is pending', async () => {
  const script = await readFile(new URL('../extensions/pod-customizer/assets/pod-customizer.js', import.meta.url), 'utf8');
  let domReady;
  let submit;
  let appended;
  const save = { disabled: false, textContent: '' };
  const message = { hidden: true, dataset: {}, textContent: '' };
  const preview = { hidden: true };
  const productForm = {
    querySelector() { return null; },
    append(element) { appended = element; },
    addEventListener(name, listener) { if (name === 'submit') submit = listener; },
  };
  const root = {
    dataset: { apiEndpoint: 'https://custom.example', publicToken: 'pending-token' },
    querySelector(selector) {
      return { '[data-pod-save]': save, '[data-pod-message]': message, '[data-pod-preview]': preview }[selector] || null;
    },
    closest() { return { querySelector: () => productForm }; },
    addEventListener() {},
    scrollIntoView() {},
  };
  const document = {
    addEventListener(name, listener) { if (name === 'DOMContentLoaded') domReady = listener; },
    querySelectorAll() { return [root]; },
    querySelector() { return productForm; },
    createElement() { return {}; },
  };
  vm.runInNewContext(script, { document, fetch: () => new Promise(() => {}), FileReader: class {} });
  domReady();
  assert.equal(appended.name, 'properties[_pod_customization_token]');
  assert.equal(save.disabled, true);
  let prevented = false;
  let stopped = false;
  submit({ preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.match(message.textContent, /lưu tùy chỉnh trước khi thêm sản phẩm vào giỏ/i);
});

test('renderer keeps text glyphs and cover image pixels inside fixed slot bounds', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const product = await fixture.store.get('products', 'product-1');
  product.color = '#ffffff';
  product.slots[0].color = '#ff00ff';
  await fixture.store.upsert('products', product);
  const { token } = await publish(fixture.base);
  const response = await fetch(`${fixture.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, values: [{ slotId: 'name', value: 'An' }, { slotId: 'photo', dataUrl: cyanPixel }] }),
  });
  assert.equal(response.status, 201);
  const records = await fixture.store.list('customizations');
  const snapshot = records.find(record => record.kind === 'snapshot');
  const { data, info } = await sharp(await renderPrintArtworkView(fixture.store, snapshot.template, snapshot.values)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const boundsFor = predicate => {
    let minX = info.width, minY = info.height, maxX = -1, maxY = -1;
    for (let y = 0; y < info.height; y += 1) for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * info.channels;
      if (predicate(data[offset], data[offset + 1], data[offset + 2])) {
        minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
    }
    return { minX, minY, maxX, maxY };
  };
  const text = boundsFor((r, g, b) => r > 180 && g < 80 && b > 180);
  assert.ok(text.maxX >= text.minX && text.maxY >= text.minY);
  assert.ok(text.minX >= 150 && text.maxX < 450 && text.minY >= 180 && text.maxY < 252);
  const image = boundsFor((r, g, b) => r < 20 && g > 235 && b > 235);
  assert.deepEqual(image, { minX: 180, minY: 288, maxX: 419, maxY: 497 });
});

test('renderer keeps artwork contain padding transparent and rotated content centered', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const artwork = await fixture.store.saveAsset({ name: 'wide-artwork.png', dataUrl: wideCyan });
  const product = await fixture.store.get('products', 'product-1');
  product.artworkUrl = artwork.url;
  product.exportWidth = 600;
  product.exportHeight = 800;
  product.placement = { x: .4, y: .2, width: .6, height: .6, rotation: 0 };
  product.slots = product.slots.map(slot => ({ ...slot, required: false }));
  await fixture.store.upsert('products', product);

  async function render(token) {
    const response = await fetch(`${fixture.base}/api/customize/snapshots`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, values: [] }),
    });
    assert.equal(response.status, 201);
    const saved = await response.json();
    const snapshot = (await fixture.store.list('customizations')).filter(record => record.kind === 'snapshot').at(-1);
    const flat = await renderPrintArtworkView(fixture.store, snapshot.template, snapshot.values);
    return sharp(flat).flatten({background: '#f4eee4'}).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  }

  const first = await render((await publish(fixture.base)).token);
  const pixelAt = (image, x, y) => {
    const offset = (y * image.info.width + x) * image.info.channels;
    return [...image.data.subarray(offset, offset + 3)];
  };
  assert.deepEqual(pixelAt(first, 300, 250), [244, 238, 228]);
  assert.deepEqual(pixelAt(first, 300, 580), [244, 238, 228]);

  product.exportHeight = 600;
  product.placement = { x: .25, y: .25, width: .5, height: .5, rotation: 30 };
  await fixture.store.upsert('products', product);
  const rotated = await render((await publish(fixture.base)).token);
  let blackPixels = 0;
  let minX = rotated.info.width;
  let minY = rotated.info.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < rotated.info.height; y += 1) for (let x = 0; x < rotated.info.width; x += 1) {
    const [r, g, b] = pixelAt(rotated, x, y);
    if (r < 5 && g < 5 && b < 5) blackPixels += 1;
    if (r < 20 && g > 235 && b > 235) {
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
  }
  assert.equal(blackPixels, 0);
  assert.ok(Math.abs((minX + maxX) / 2 - 300) <= 1);
  assert.ok(Math.abs((minY + maxY) / 2 - 300) <= 1);
  assert.ok(minX >= 131 && maxX <= 468 && minY >= 159 && maxY <= 440);
});

test('main loopback server exposes the standalone customize page', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pod-storefront-integration-'));
  const instance = await startServer({ dataDir, encrypt: value => value, decrypt: value => value });
  t.after(() => instance.close());
  await instance.store.upsert('products', {
    id: 'integration-product', title: 'Poster gia đình', kind: 'poster', color: '#f5eee4', price: 10,
    artworkUrl: '', placement: { x: .2, y: .2, width: .6, height: .6, rotation: 0 },
    status: 'ready', exportWidth: 600, exportHeight: 600,
    slots: [{ id: 'family', label: 'Tên gia đình', type: 'text', required: true, x: .2, y: .4, width: .6, height: .15, fontSize: 36, color: '#27231f', maxLength: 20 }],
  });
  const base = `http://127.0.0.1:${instance.port}`;
  const published = await fetch(`${base}/api/customize/publish`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId: 'integration-product' }),
  });
  assert.equal(published.status, 201);
  const result = await published.json();
  assert.equal(result.mode, 'local-preview');
  const page = await fetch(result.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data-public-token=/);

  const saved = await fetch(`${base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: result.token, values: [{ slotId: 'family', value: 'Nhà An' }] }),
  }).then(response => response.json());
  const snapshot = await fetch(`${base}/api/customize/snapshots/${saved.customizationToken}`, {
    headers: { origin: 'http://127.0.0.1:5173' },
  });
  assert.equal(snapshot.status, 200);
  assert.equal((await snapshot.json()).values.family.value, 'Nhà An');
});

test('standalone storefront persists encrypted publish tokens and exposes no admin state', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pod-storefront-cli-'));
  const options = {
    dataDir, port: 0, publicBaseUrl: 'https://custom.example', adminToken: 'a'.repeat(32), encryptionKey: 'b'.repeat(64),
  };
  const first = await startStorefrontServer(options);
  await first.store.upsert('products', {
    id: 'cli-product', title: 'CLI product', kind: 'poster', color: '#ffffff', price: 1, artworkUrl: '', status: 'ready',
    placement: { x: .2, y: .2, width: .6, height: .6, rotation: 0 }, exportWidth: 400, exportHeight: 400,
    slots: [{ id: 'text', label: 'Text', type: 'text', required: true, x: .2, y: .3, width: .6, height: .2, fontSize: 30, maxLength: 12 }],
  });
  const local = `http://127.0.0.1:${first.port}`;
  const publishedResponse = await fetch(`${local}/api/customize/publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${'a'.repeat(32)}` }, body: JSON.stringify({ productId: 'cli-product' }),
  });
  assert.equal(publishedResponse.status, 201);
  const published = await publishedResponse.json();
  assert.equal((await fetch(`${local}/api/state`)).status, 404);
  await first.close();

  const second = await startStorefrontServer(options);
  t.after(() => second.close());
  const reopened = await fetch(`http://127.0.0.1:${second.port}/api/customize/template/${published.token}`);
  assert.equal(reopened.status, 200);
  assert.equal((await reopened.json()).product.title, 'CLI product');
});

test('desktop bridge imports internal artwork and proxies remote order snapshots', async t => {
  const remote = await startFixture({}, {actualStorage: true});
  const local = await startFixture({
    publicBaseUrl: '', adminToken: '', remoteUrl: remote.base, remoteToken: ADMIN_TOKEN,
  }, {actualStorage: true});
  t.after(local.close);
  t.after(remote.close);
  const localArtwork = await local.store.saveAsset({ name: 'local-artwork.png', dataUrl: cyanPixel });
  const product = await local.store.get('products', 'product-1');
  product.artworkUrl = localArtwork.url;
  await local.store.upsert('products', product);

  const publishedResponse = await fetch(`${local.base}/api/customize/publish`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId: 'product-1' }),
  });
  assert.equal(publishedResponse.status, 201);
  const published = await publishedResponse.json();
  assert.equal(published.mode, 'remote');
  assert.match(published.url, /^https:\/\/custom\.example\/customize\//);
  assert.doesNotMatch(JSON.stringify(published), /fixture-admin-token/);
  const localPrivate = await local.store.list('customizations');
  assert.equal(localPrivate.length, 1);
  assert.equal(localPrivate[0].kind, 'bridge-import-intent');
  assert.equal(localPrivate[0].state, 'known');
  assert.equal(localPrivate[0].receipt.token, published.token);
  assert.equal(localPrivate.filter(record => ['template', 'snapshot'].includes(record.kind)).length, 0);

  const templates = await remote.store.list('customizations');
  const imported = templates.find(record => record.kind === 'template');
  assert.equal(imported.template.product.id, 'product-1');
  assert.match(imported.template.product.artworkUrl, /^\/assets\//);
  const remoteAsset = await remote.store.assetById(imported.template.product.artworkUrl.split('/').pop());
  assert.ok(remoteAsset);
  assert.notEqual(remoteAsset.path, localArtwork.path);

  product.slots[0].label = 'Changed after publish';
  await local.store.upsert('products', product);
  const publicTemplate = await fetch(`${remote.base}/api/customize/template/${published.token}`).then(response => response.json());
  assert.equal(publicTemplate.slots[0].label, 'Tên của bạn');

  const saved = await fetch(`${remote.base}/api/customize/snapshots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: published.token, values: [{ slotId: 'name', value: 'An' }, { slotId: 'photo', dataUrl: pixel }] }),
  }).then(response => response.json());
  const proxied = await fetch(`${local.base}/api/customize/snapshots/${saved.customizationToken}`);
  assert.equal(proxied.status, 200);
  const snapshot = await proxied.json();
  assert.equal(snapshot.values.name.value, 'An');
  assert.match(snapshot.previewUrl, /^https:\/\/custom\.example\/api\/customize\/assets\//);
  assert.doesNotMatch(JSON.stringify(snapshot), /assetId|fixture-admin-token|\/tmp\//);
});

test('remote import requires bearer, rejects URLs, and applies the bridge payload limit', async t => {
  const remote = await startFixture();
  t.after(remote.close);
  const denied = await fetch(`${remote.base}/api/customize/admin/import-publish`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product: {}, assets: {} }),
  });
  assert.equal(denied.status, 403);
  const product = await remote.store.get('products', 'product-1');
  const injected = await fetch(`${remote.base}/api/customize/admin/import-publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({ product: { ...product, artworkUrl: 'https://attacker.example/art.png' }, assets: {} }),
  });
  assert.equal(injected.status, 400);
  assert.match((await injected.json()).error, /không chấp nhận artwork URL/i);

  const missingSlots = await fetch(`${remote.base}/api/customize/admin/import-publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({ product: { id: 'invalid', title: 'Invalid', kind: 'poster' }, assets: {} }),
  });
  assert.equal(missingSlots.status, 400);

  const oversizedName = await fetch(`${remote.base}/api/customize/admin/import-publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({ product: { ...product, artworkUrl: '' }, assets: { artwork: { name: 'x'.repeat(241), dataUrl: cyanPixel } } }),
  });
  assert.equal(oversizedName.status, 400);

  const oversized = await fetch(`${remote.base}/api/customize/admin/import-publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({ payload: 'x'.repeat(18 * 1024 * 1024) }),
  });
  assert.equal(oversized.status, 413);
});

test('standalone public bind requires deployment secrets', async () => {
  await assert.rejects(() => startStorefrontServer({ host: '0.0.0.0', port: 0 }), /PUBLIC_URL/);
  await assert.rejects(() => startStorefrontServer({ host: '0.0.0.0', port: 0, publicBaseUrl: 'https://custom.example', adminToken: 'short' }), /ADMIN_TOKEN/);
  await assert.rejects(() => startStorefrontServer({ port: 0, publicBaseUrl: 'https://custom.example', adminToken: 'a'.repeat(32) }), /ENCRYPTION_KEY/);
  const store = createMemoryStore('/tmp');
  assert.throws(() => createStorefrontHandler({ store, remoteUrl: 'http://remote.example', remoteToken: 'a'.repeat(32) }), /HTTPS/);
  assert.throws(() => createStorefrontHandler({ store, remoteUrl: 'https://remote.example', remoteToken: 'short' }), /32 characters/);
});
