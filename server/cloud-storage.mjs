import crypto from 'node:crypto';
import path from 'node:path';

import sharp from 'sharp';

const INTERNAL_COLLECTIONS = new Set([
  'designs', 'products', 'templates', 'stores', 'connections', 'orders',
  'jobs', 'mockups', 'remoteMaps', 'customizations', 'webhookEvents', 'storefrontOrigins'
]);
const IMAGE_TYPES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpeg'],
  ['image/webp', 'webp'],
]);
const ASSET_LIMIT = 25 * 1024 * 1024;
const STORAGE_TIMEOUT_MS = 20_000;

function assertCollection(collection) {
  if (!INTERNAL_COLLECTIONS.has(collection)) throw new Error('Unknown collection');
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

async function responseJson(response) {
  if (!response.ok) {
    let message = 'Cloud storage request failed';
    try { message = (await response.json()).error || message; } catch {}
    throw new Error(message);
  }
  return response.json();
}

export function createCloudStorage({
  endpoint = 'http://pod.storage',
  fetchImpl = globalThis.fetch,
  timeoutMs = STORAGE_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl is required');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new TypeError('timeoutMs must be positive');
  const baseUrl = new URL(endpoint);
  if (baseUrl.protocol !== 'http:' || baseUrl.hostname !== 'pod.storage' || baseUrl.pathname !== '/') {
    throw new TypeError('endpoint must be http://pod.storage');
  }

  function url(pathname) {
    return new URL(pathname, baseUrl);
  }

  async function storageFetch(input, init = {}) {
    if (init.signal) return fetchImpl(input, init);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('Cloud storage request timed out', 'TimeoutError')), timeoutMs);
    try {
      return await fetchImpl(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function writeHeaders(writeId) {
    if (writeId === undefined) return {};
    if (typeof writeId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(writeId)) throw new Error('Invalid snapshot write id');
    return {'x-pod-write-id': writeId};
  }

  async function cancelWrite(writeId, {scopeKey = '', assetIds = []} = {}) {
    writeHeaders(writeId);
    const response = await storageFetch(url(`/snapshot-write-cancellations/${encodeURIComponent(writeId)}`), {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({scopeKey, assetIds})});
    await responseJson(response);
    return true;
  }

  async function recoverCanceledAssets(scopeKey) {
    const response = await storageFetch(url(`/snapshot-write-cancellations?scopeKey=${encodeURIComponent(scopeKey)}`), {method: 'POST'});
    await responseJson(response);
    return true;
  }

  async function list(collection) {
    assertCollection(collection);
    const response = await storageFetch(url(`/records/${encodeURIComponent(collection)}`));
    return clone((await responseJson(response)).records);
  }

  async function listSnapshotWriteJournals(scopeKey) {
    if (typeof scopeKey !== 'string') throw new TypeError('Invalid recovery scope');
    const response = await storageFetch(url(`/snapshot-write-journals?scopeKey=${encodeURIComponent(scopeKey)}`));
    return clone((await responseJson(response)).records);
  }

  async function hasSnapshotReferences(reference) {
    if (![reference?.templateId, reference?.templateVersion, reference?.productId].every(value => typeof value === 'string')) throw new TypeError('Invalid snapshot reference');
    const response = await storageFetch(url('/snapshot-references'), {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(reference)});
    return (await responseJson(response)).referenced;
  }

  async function get(collection, id) {
    assertCollection(collection);
    const response = await storageFetch(url(`/records/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`));
    if (response.status === 404) return null;
    return clone((await responseJson(response)).record);
  }

  async function upsert(collection, record, {writeId, parentWriteId} = {}) {
    assertCollection(collection);
    if (!record || typeof record !== 'object' || Array.isArray(record) || !record.id) throw new Error('Record id is required');
    const response = await storageFetch(url(`/records/${encodeURIComponent(collection)}/${encodeURIComponent(record.id)}`), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...writeHeaders(writeId), ...(parentWriteId ? {'x-pod-parent-write-id': parentWriteId} : {}) },
      body: JSON.stringify(record),
    });
    if (response.status === 409) throw Object.assign(new Error('Snapshot write was canceled'), {status: 409, code: 'REVISION_CONFLICT'});
    return clone((await responseJson(response)).record);
  }

  async function fenceImportAttempt(record, expectedRecord) {
    const response = await storageFetch(url('/import-attempt-fences'), {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({record, expectedRecord})});
    if (response.status === 409) throw Object.assign(new Error('Import has activation, snapshot history, or changed ownership.'), {code: 'REVISION_CONFLICT', status: 409});
    return clone((await responseJson(response)).record);
  }

  async function compareImportAttempt(record, expectedRecord = null) {
    const response = await storageFetch(url('/import-attempts'), {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({record, expectedRecord})});
    if (response.status === 409) throw Object.assign(new Error('Import attempt changed. Reconcile before retrying.'), {code: 'REVISION_CONFLICT', status: 409});
    return clone((await responseJson(response)).record);
  }

  async function remove(collection, id) {
    assertCollection(collection);
    const response = await storageFetch(url(`/records/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`), { method: 'DELETE' });
    await responseJson(response);
    return true;
  }

  async function saveAsset({ name, dataUrl, id = crypto.randomUUID(), writeId }) {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid asset id');
    if (typeof name !== 'string' || !name.trim() || name.length > 240) throw new Error('Invalid asset name');
    if (typeof dataUrl !== 'string') throw new Error('dataUrl is required');
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!match) throw new Error('Only PNG, JPEG, and WebP data URLs are accepted');
    const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (!bytes.length || bytes.length > ASSET_LIMIT) throw new Error('Asset must be between 1 byte and 25 MB');
    let metadata;
    try { metadata = await sharp(bytes).metadata(); } catch { throw new Error('Asset image data is invalid'); }
    if (metadata.format !== IMAGE_TYPES.get(match[1])) throw new Error('Asset media type does not match its image data');

    const safeName = path.basename(name);
    const response = await storageFetch(url(`/assets/${id}`), {
      method: 'PUT',
      headers: {
        'content-type': match[1],
        ...writeHeaders(writeId),
        'content-length': String(bytes.length),
        'x-asset-name': Buffer.from(safeName).toString('base64url'),
      },
      body: bytes,
    });
    await responseJson(response);
    return { id, url: `/assets/${id}`, name: safeName, mimeType: match[1] };
  }

  async function deleteAsset(id) {
    const response = await storageFetch(url(`/assets/${encodeURIComponent(id)}`), { method: 'DELETE' });
    await responseJson(response);
    return true;
  }

  async function clearSecret(scope, id) {
    const response = await storageFetch(url(`/secrets/${encodeURIComponent(scope)}/${encodeURIComponent(id)}`), { method: 'DELETE' });
    await responseJson(response);
    return true;
  }

  async function assetById(id) {
    const response = await storageFetch(url(`/assets/${encodeURIComponent(id)}`));
    if (response.status === 404) return null;
    if (!response.ok) await responseJson(response);
    const data = Buffer.from(await response.arrayBuffer());
    return {
      id,
      name: Buffer.from(response.headers.get('x-asset-name') || '', 'base64url').toString('utf8'),
      mimeType: response.headers.get('content-type') || 'application/octet-stream',
      data,
      url: `/assets/${id}`,
      createdAt: response.headers.get('x-asset-created-at') || undefined,
    };
  }

  async function setSecret(scope, id, secret, {expiresAt, writeId} = {}) {
    if (expiresAt !== undefined && (scope !== 'storefront-asset-access' || !Number.isSafeInteger(expiresAt) || expiresAt < 1)) throw new Error('Invalid secret expiration');
    if (!secret || typeof secret !== 'string') throw new Error('Secret is required');
    const response = await storageFetch(url(`/secrets/${encodeURIComponent(scope)}/${encodeURIComponent(id)}`), {
      method: 'PUT',
      headers: { 'content-type': 'text/plain; charset=utf-8', ...writeHeaders(writeId), ...(expiresAt === undefined ? {} : {'x-pod-expires-at': String(expiresAt)}) },
      body: secret,
    });
    await responseJson(response);
    return { persisted: true };
  }

  async function getSecret(scope, id) {
    const response = await storageFetch(url(`/secrets/${encodeURIComponent(scope)}/${encodeURIComponent(id)}`));
    if (response.status === 404) return null;
    if (!response.ok) await responseJson(response);
    return response.text();
  }

  async function hasSecret(scope, id) {
    const response = await storageFetch(url(`/secrets/${encodeURIComponent(scope)}/${encodeURIComponent(id)}`), { method: 'HEAD' });
    if (response.status === 404) return false;
    if (!response.ok) await responseJson(response);
    return true;
  }

  async function close() {}

  return { list, listSnapshotWriteJournals, hasSnapshotReferences, get, upsert, compareImportAttempt, fenceImportAttempt, delete: remove, saveAsset, assetById, deleteAsset, clearSecret, cancelWrite, recoverCanceledAssets, setSecret, getSecret, hasSecret, close };
}
