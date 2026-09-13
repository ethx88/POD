import assert from 'node:assert/strict';
import test from 'node:test';

import sharp from 'sharp';

import { createCloudStorage } from '../server/cloud-storage.mjs';

function createPrivateStorageMock() {
  const records = new Map();
  const assets = new Map();
  const secrets = new Map();
  const requests = [];

  async function fetchImpl(input, init = {}) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    requests.push({ method: request.method, url: url.href });
    assert.equal(url.origin, 'http://pod.storage');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

    if (parts[0] === 'records') {
      const key = `${parts[1]}:${parts[2]}`;
      if (request.method === 'PUT') {
        const record = await request.json();
        records.set(key, structuredClone(record));
        return Response.json({ record });
      }
      if (request.method === 'DELETE') {
        records.delete(key);
        return Response.json({ deleted: true });
      }
      if (parts[2]) return records.has(key) ? Response.json({ record: records.get(key) }) : Response.json({ error: 'Record not found' }, { status: 404 });
      return Response.json({ records: [...records.entries()].filter(([entry]) => entry.startsWith(`${parts[1]}:`)).map(([, value]) => value) });
    }

    if (parts[0] === 'assets') {
      if (request.method === 'PUT') {
        assets.set(parts[1], {
          data: new Uint8Array(await request.arrayBuffer()),
          mimeType: request.headers.get('content-type'),
          name: request.headers.get('x-asset-name'),
        });
        return Response.json({ stored: true }, { status: 201 });
      }
      const asset = assets.get(parts[1]);
      if (!asset) return Response.json({ error: 'Asset not found' }, { status: 404 });
      return new Response(asset.data, { headers: {
        'content-type': asset.mimeType,
        'x-asset-name': asset.name,
        'x-asset-created-at': '2026-09-13T00:00:00.000Z',
      } });
    }

    if (parts[0] === 'secrets') {
      const key = `${parts[1]}:${parts[2]}`;
      if (request.method === 'PUT') {
        secrets.set(key, await request.text());
        return Response.json({ stored: true });
      }
      if (request.method === 'HEAD') return new Response(null, { status: secrets.has(key) ? 204 : 404 });
      return secrets.has(key) ? new Response(secrets.get(key)) : Response.json({ error: 'Secret not found' }, { status: 404 });
    }

    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  return { fetchImpl, requests };
}

test('cloud storage preserves the record CRUD contract over the private hostname', async () => {
  const mock = createPrivateStorageMock();
  const store = createCloudStorage({ fetchImpl: mock.fetchImpl });
  const order = { id: 'order-1', status: 'draft', nested: { count: 1 } };

  assert.deepEqual(await store.upsert('orders', order), order);
  order.nested.count = 9;
  assert.equal((await store.get('orders', 'order-1')).nested.count, 1);
  assert.deepEqual(await store.list('orders'), [{ id: 'order-1', status: 'draft', nested: { count: 1 } }]);
  assert.equal(await store.delete('orders', 'order-1'), true);
  assert.equal(await store.get('orders', 'order-1'), null);
  await assert.rejects(store.list('outside-contract'), /Unknown collection/);
  assert.ok(mock.requests.every(request => request.url.startsWith('http://pod.storage/')));
});

test('cloud storage validates an image then returns its bytes from private storage', async () => {
  const mock = createPrivateStorageMock();
  const store = createCloudStorage({ fetchImpl: mock.fetchImpl });
  const png = await sharp({ create: { width: 3, height: 2, channels: 4, background: '#ef4444' } }).png().toBuffer();
  const saved = await store.saveAsset({ name: '../Ảnh mẫu.png', dataUrl: `data:image/png;base64,${png.toString('base64')}` });
  const loaded = await store.assetById(saved.id);

  assert.equal(saved.name, 'Ảnh mẫu.png');
  assert.equal(loaded.name, 'Ảnh mẫu.png');
  assert.equal(loaded.mimeType, 'image/png');
  assert.deepEqual(loaded.data, png);
  await assert.rejects(
    store.saveAsset({ name: 'wrong.jpg', dataUrl: `data:image/jpeg;base64,${png.toString('base64')}` }),
    /media type does not match/,
  );
});

test('cloud storage persists and probes secrets without exposing them in URLs', async () => {
  const mock = createPrivateStorageMock();
  const store = createCloudStorage({ fetchImpl: mock.fetchImpl });
  const value = 'sensitive-value-that-must-stay-in-the-request-body';

  assert.deepEqual(await store.setSecret('storefront-snapshot', 'token-hash', value), { persisted: true });
  assert.equal(await store.hasSecret('storefront-snapshot', 'token-hash'), true);
  assert.equal(await store.getSecret('storefront-snapshot', 'token-hash'), value);
  assert.equal(await store.hasSecret('storefront-snapshot', 'missing'), false);
  assert.equal(await store.getSecret('storefront-snapshot', 'missing'), null);
  assert.ok(mock.requests.every(request => !request.url.includes(value)));
});

test('cloud storage aborts a stalled private request at the configured deadline', async () => {
  const fetchImpl = (_input, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });
  const store = createCloudStorage({ fetchImpl, timeoutMs: 5 });
  await assert.rejects(store.get('orders', 'order-1'), error => error?.name === 'TimeoutError');
});
