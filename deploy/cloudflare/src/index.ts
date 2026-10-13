import { Container } from '@cloudflare/containers';
import { env } from 'cloudflare:workers';
import { forwardedContainerRequest } from './request-forwarding';
import { handleAssetRequest } from './storage-assets';

export { ContainerProxy } from '@cloudflare/containers';

const COLLECTIONS = new Set([
  'designs', 'products', 'templates', 'stores', 'connections', 'orders',
  'jobs', 'mockups', 'remoteMaps', 'customizations', 'webhookEvents', 'storefrontOrigins'
]);
const SNAPSHOT_WRITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const JSON_LIMIT = 20 * 1024 * 1024;
const SECRET_LIMIT = 64 * 1024;

type Bindings = {
  DB: D1Database;
  ASSETS: R2Bucket;
  STOREFRONT: DurableObjectNamespace<PodStorefrontContainer>;
  POD_STORAGE_ENCRYPTION_KEY: string;
  POD_STOREFRONT_PUBLIC_URL: string;
  POD_STOREFRONT_ADMIN_TOKEN: string;
  POD_STOREFRONT_ORIGINS?: string;
};

const workerEnv = env as unknown as Bindings;

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

function error(status: number, message: string) {
  return json({ error: message }, status);
}

function validPart(value: string | undefined) {
  return Boolean(value && ID_PATTERN.test(value));
}

async function limitedBytes(request: Request, limit: number) {
  const declared = Number(request.headers.get('content-length') || '0');
  if (declared > limit) throw new RangeError('Request body is too large');
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new RangeError('Request body is too large');
    }
    chunks.push(value);
  }
  return concat(...chunks);
}

async function aesKey(secret: string) {
  if (!secret || secret.length < 32) throw new Error('Storage encryption key is not configured');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function concat(...parts: Uint8Array[]) {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
  return output;
}

async function encryptSecret(secret: string, scope: string, id: string, passphrase: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`${scope}:${id}`);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    await aesKey(passphrase),
    new TextEncoder().encode(secret),
  ));
  return concat(new Uint8Array([1]), iv, ciphertext);
}

async function decryptSecret(value: ArrayBuffer, scope: string, id: string, passphrase: string) {
  const packed = new Uint8Array(value);
  if (packed.byteLength < 30 || packed[0] !== 1) throw new Error('Encrypted secret format is invalid');
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: packed.slice(1, 13), additionalData: new TextEncoder().encode(`${scope}:${id}`) },
    await aesKey(passphrase),
    packed.slice(13),
  );
  return new TextDecoder().decode(clear);
}

async function storageRequest(request: Request, bindings: Bindings) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

  if (parts[0] === 'import-attempt-fences' && parts.length === 1) {
    if (request.method !== 'POST') return error(405, 'Method not allowed');
    let body: {record: Record<string, unknown>; expectedRecord: Record<string, unknown>};
    try {body = JSON.parse(new TextDecoder().decode(await limitedBytes(request, 100000)));}
    catch {return error(400, 'Invalid import fence');}
    const record = body?.record, expected = body?.expectedRecord;
    if (!expected || !record || record.id !== expected.id || record.kind !== 'bridge-import-attempt' || expected.kind !== record.kind || record.state !== 'abandoned' ||
      record.ownerId !== expected.ownerId || typeof record.ownerId !== 'string' || !SNAPSHOT_WRITE_ID.test(record.ownerId) ||
      JSON.stringify(record.assetIds) !== JSON.stringify(expected.assetIds) || !Array.isArray(record.assetIds) || record.assetIds.some(id => typeof id !== 'string' || !SNAPSHOT_WRITE_ID.test(id)) ||
      typeof record.scopeKey !== 'string' || !validPart(record.scopeKey) || JSON.stringify(record).length > 50000) return error(400, 'Invalid import fence');
    const snapshotScope = expected.shopifyBinding ? expected.scopeKey : `snapshot-template-${expected.ownerId}`;
    const data = JSON.stringify(record), now = new Date().toISOString();
    // Receipt admission facts and owner cancellation share one D1 transaction. R2 cleanup follows acknowledgement.
    const guard = `NOT EXISTS (SELECT 1 FROM records WHERE collection='customizations' AND id=? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.publication.activationAttempted') END=1)
      AND NOT EXISTS (SELECT 1 FROM records WHERE collection='customizations' AND id=? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END='publication' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END=?)
      AND NOT EXISTS (SELECT 1 FROM records WHERE collection='customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END='snapshot' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END=?)
      AND NOT EXISTS (SELECT 1 FROM records AS snapshot WHERE collection='customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END='snapshot' AND CASE WHEN json_valid(data) THEN COALESCE(json_extract(data,'$.templateId'),'') END IN ('',0) AND CASE WHEN json_valid(data) THEN json_extract(data,'$.productId') END=? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.template.version') END=(SELECT CASE WHEN json_valid(data) THEN json_extract(data,'$.template.version') END FROM records WHERE collection='customizations' AND id=?))
      AND NOT EXISTS (SELECT 1 FROM records WHERE collection='customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END IN ('snapshot-write','template-import-write') AND CASE WHEN json_valid(data) THEN json_extract(data,'$.scopeKey') END=? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END='snapshot-write' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.state') END='pending' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END=? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.parentWriteId') END=?)`;
    const admitted = await bindings.DB.batch([
      bindings.DB.prepare(`UPDATE records SET data=?,updated_at=? WHERE collection='customizations' AND id=? AND data=? AND ${guard}`)
        .bind(data, now, record.id, JSON.stringify(expected), expected.ownerId, expected.scopeKey, expected.ownerId, expected.ownerId, expected.productId || '', expected.ownerId, snapshotScope, expected.ownerId, expected.ownerId),
      bindings.DB.prepare("INSERT OR IGNORE INTO snapshot_write_cancellations(write_id,canceled_at,scope_key,asset_ids) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE collection='customizations' AND id=? AND data=?)")
        .bind(record.ownerId, now, record.scopeKey, JSON.stringify(record.assetIds), record.id, data),
    ]);
    if (admitted[0].meta.changes !== 1) return error(409, 'Import has activation, snapshot history, or changed ownership');
    return json({record});
  }

  if (parts[0] === 'import-attempts' && parts.length === 1) {
    if (request.method !== 'POST') return error(405, 'Method not allowed');
    let body: {record: Record<string, unknown>; expectedRecord: Record<string, unknown> | null};
    try {body = JSON.parse(new TextDecoder().decode(await limitedBytes(request, 100000)));}
    catch {return error(400, 'Invalid private import attempt');}
    const record = body?.record, expected = body?.expectedRecord;
    if (!record || !/^bridge-import-(?:intent|attempt)-[a-z0-9-]+$/i.test(String(record.id || '')) ||
      !['bridge-import-intent', 'bridge-import-attempt'].includes(String(record.kind)) || JSON.stringify(record).length > 50000 ||
      expected !== null && (!expected || expected.id !== record.id || expected.kind !== record.kind)) return error(400, 'Invalid private import attempt');
    const data = JSON.stringify(record), now = new Date().toISOString();
    const stored = expected === null
      ? await bindings.DB.prepare("INSERT OR IGNORE INTO records(collection,id,data,updated_at) VALUES('customizations',?,?,?)").bind(record.id, data, now).run()
      : await bindings.DB.prepare("UPDATE records SET data=?,updated_at=? WHERE collection='customizations' AND id=? AND data=?").bind(data, now, record.id, JSON.stringify(expected)).run();
    if (stored.meta.changes !== 1) return error(409, 'Import attempt changed. Reconcile before retrying.');
    return json({record});
  }

  if (parts[0] === 'snapshot-write-cancellations') {
    if (parts.length === 2) {
      if (!SNAPSHOT_WRITE_ID.test(parts[1])) return error(400, 'Invalid snapshot write id');
      if (request.method !== 'PUT') return error(405, 'Method not allowed');
      let metadata: {scopeKey?: string; assetIds?: string[]};
      try { metadata = JSON.parse(new TextDecoder().decode(await limitedBytes(request, JSON_LIMIT))); }
      catch { return error(400, 'Invalid snapshot cancellation metadata'); }
      if (!metadata || typeof metadata.scopeKey !== 'string' || (metadata.scopeKey !== '' && !validPart(metadata.scopeKey))
        || !Array.isArray(metadata.assetIds) || metadata.assetIds.some(id => typeof id !== 'string' || !SNAPSHOT_WRITE_ID.test(id))) return error(400, 'Invalid snapshot cancellation metadata');
      await bindings.DB.prepare('INSERT OR IGNORE INTO snapshot_write_cancellations(write_id,canceled_at,scope_key,asset_ids) VALUES(?,?,?,?)')
        .bind(parts[1], new Date().toISOString(), metadata.scopeKey, JSON.stringify(metadata.assetIds)).run();
      return json({ canceled: true });
    }
    if (parts.length !== 1 || request.method !== 'POST') return error(405, 'Method not allowed');
    const scopeKey = url.searchParams.get('scopeKey');
    if (!validPart(scopeKey || undefined)) return error(400, 'Invalid cancellation scope');
    const rows = await bindings.DB.prepare('SELECT write_id,asset_ids FROM snapshot_write_cancellations WHERE scope_key = ? ORDER BY last_checked_at,write_id LIMIT 16')
      .bind(scopeKey).all<{write_id: string; asset_ids: string}>();
    let failed = false;
    for (const row of rows.results) {
      try {
        for (const id of JSON.parse(row.asset_ids) as string[]) {
          try {
            const deleted = await handleAssetRequest(new Request(`http://pod.storage/assets/${id}`, {method: 'DELETE'}), bindings, id);
            if (!deleted.ok) failed = true;
          } catch { failed = true; }
        }
      } catch { failed = true; }
      // Retain owned IDs permanently. Rotate checked rows fairly, including failed cleanup probes.
      await bindings.DB.prepare('UPDATE snapshot_write_cancellations SET last_checked_at = (SELECT COALESCE(MAX(last_checked_at),0)+1 FROM snapshot_write_cancellations WHERE scope_key = ?) WHERE write_id = ?').bind(scopeKey, row.write_id).run();
    }
    return failed ? error(503, 'Canceled asset recovery incomplete') : json({ recovered: rows.results.length });
  }

  if (parts[0] === 'snapshot-write-journals') {
    if (parts.length !== 1 || request.method !== 'GET') return error(405, 'Method not allowed');
    const scopeKey = url.searchParams.get('scopeKey');
    if (!validPart(scopeKey || undefined)) return error(400, 'Invalid recovery scope');
    const rows = await bindings.DB.prepare("SELECT data FROM records WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END IN ('snapshot-write','template-import-write') AND CASE WHEN json_valid(data) THEN json_extract(data,'$.scopeKey') END = ? ORDER BY updated_at,id LIMIT 17").bind(scopeKey).all<{data: string}>();
    return json({records: rows.results.map(row => JSON.parse(row.data))});
  }

  if (parts[0] === 'snapshot-references') {
    if (parts.length !== 1 || request.method !== 'POST') return error(405, 'Method not allowed');
    let reference: {templateId: string; templateVersion: string; productId: string};
    try {reference = JSON.parse(new TextDecoder().decode(await limitedBytes(request, JSON_LIMIT)));}
    catch {return error(400, 'Invalid snapshot reference');}
    if (![reference?.templateId, reference?.templateVersion, reference?.productId].every(value => typeof value === 'string')) return error(400, 'Invalid snapshot reference');
    const direct = await bindings.DB.prepare("SELECT 1 FROM records WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END = ? LIMIT 1").bind(reference.templateId).first();
    const legacy = direct || await bindings.DB.prepare("SELECT 1 FROM records WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot' AND CASE WHEN json_valid(data) THEN COALESCE(json_extract(data,'$.templateId'),'') END IN ('',0) AND CASE WHEN json_valid(data) THEN json_extract(data,'$.productId') END = ? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.template.version') END = ? LIMIT 1").bind(reference.productId, reference.templateVersion).first();
    return json({referenced: Boolean(legacy)});
  }

  if (parts[0] === 'records') {
    const [, collection, id] = parts;
    if (!COLLECTIONS.has(collection) || (id !== undefined && !validPart(id))) return error(400, 'Invalid record path');
    if (request.method === 'GET' && id === undefined) {
      const result = await bindings.DB.prepare('SELECT data FROM records WHERE collection = ? ORDER BY updated_at DESC').bind(collection).all<{ data: string }>();
      return json({ records: result.results.map(row => JSON.parse(row.data)) });
    }
    if (request.method === 'GET' && id !== undefined) {
      const row = await bindings.DB.prepare('SELECT data FROM records WHERE collection = ? AND id = ?').bind(collection, id).first<{ data: string }>();
      return row ? json({ record: JSON.parse(row.data) }) : error(404, 'Record not found');
    }
    if (request.method === 'PUT' && id !== undefined) {
      const writeId = request.headers.get('x-pod-write-id');
      if (writeId !== null && !SNAPSHOT_WRITE_ID.test(writeId)) return error(400, 'Invalid snapshot write id');
      const bytes = await limitedBytes(request, JSON_LIMIT);
      let record: Record<string, unknown>;
      try { record = JSON.parse(new TextDecoder().decode(bytes)); } catch { return error(400, 'Invalid JSON'); }
      if (!record || Array.isArray(record) || record.id !== id) return error(400, 'Record id does not match path');
      const parentWriteId = request.headers.get('x-pod-parent-write-id');
      if (parentWriteId !== null && (!SNAPSHOT_WRITE_ID.test(parentWriteId) || collection !== 'customizations' || !['snapshot-write','snapshot'].includes(String(record.kind)) || record.templateId !== parentWriteId || record.parentWriteId !== parentWriteId)) return error(400, 'Invalid parent import fence');
      const data = JSON.stringify(record);
      const now = new Date().toISOString();
      // This condition and the write execute atomically after all body-reading awaits.
      const fences = [writeId, parentWriteId].filter((value): value is string => value !== null);
      const values = fences.length ? 'SELECT ?,?,?,? WHERE ' + fences.map(() => 'NOT EXISTS (SELECT 1 FROM snapshot_write_cancellations WHERE write_id = ?)').join(' AND ') : 'VALUES(?,?,?,?)';
      const args = [collection, id, data, now, ...fences];
      const stored = await bindings.DB.prepare(`INSERT INTO records(collection,id,data,updated_at) ${values}
        ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`).bind(...args).run();
      if (fences.length && stored.meta.changes !== 1) return error(409, 'Snapshot write was canceled');
      return json({ record });
    }
    if (request.method === 'DELETE' && id !== undefined) {
      await bindings.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?').bind(collection, id).run();
      return json({ deleted: true });
    }
    return error(405, 'Method not allowed');
  }

  if (parts[0] === 'assets' && parts.length === 2) {
    return handleAssetRequest(request, bindings, parts[1]);
  }

  if (parts[0] === 'secrets' && parts.length === 3) {
    const [, scope, id] = parts;
    if (!validPart(scope) || !validPart(id)) return error(400, 'Invalid secret path');
    if (request.method === 'PUT') {
      const writeId = request.headers.get('x-pod-write-id');
      if (writeId !== null && !SNAPSHOT_WRITE_ID.test(writeId)) return error(400, 'Invalid snapshot write id');
      const expiryHeader = request.headers.get('x-pod-expires-at');
      const isGrant = scope === 'storefront-asset-access';
      const expiresAt = expiryHeader === null ? (isGrant ? Date.now() + 30 * 60 * 1000 : null) : Number(expiryHeader);
      if (expiryHeader !== null && (!isGrant || !/^\d+$/.test(expiryHeader) || !Number.isSafeInteger(expiresAt) || expiresAt === null || expiresAt < 1)) return error(400, 'Invalid secret expiration');
      const bytes = await limitedBytes(request, SECRET_LIMIT);
      const secret = new TextDecoder().decode(bytes);
      if (!secret) return error(400, 'Secret is required');
      const encrypted = await encryptSecret(secret, scope, id, bindings.POD_STORAGE_ENCRYPTION_KEY);
      // Encryption can finish after cancellation; the final SQL mutation owns the fence check.
      const values = writeId === null ? 'VALUES(?,?,?,?)' : 'SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM snapshot_write_cancellations WHERE write_id = ?)';
      const args = writeId === null ? [scope, id, encrypted.buffer, expiresAt] : [scope, id, encrypted.buffer, expiresAt, writeId];
      const insert = bindings.DB.prepare(`INSERT INTO secrets(scope,id,encrypted,expires_at) ${values}
        ON CONFLICT(scope,id) DO UPDATE SET encrypted=excluded.encrypted,expires_at=excluded.expires_at`).bind(...args);
      const stored = isGrant ? (await bindings.DB.batch([insert, bindings.DB.prepare(`DELETE FROM secrets WHERE scope = 'storefront-asset-access' AND id IN (
        SELECT id FROM secrets WHERE scope = 'storefront-asset-access' AND expires_at <= ? ORDER BY expires_at,id LIMIT 64
      )`).bind(Date.now())]))[0] : await insert.run();
      if (writeId !== null && stored.meta.changes !== 1) return error(409, 'Snapshot write was canceled');
      return json({ stored: true });
    }
    if (request.method === 'DELETE') {
      await bindings.DB.prepare('DELETE FROM secrets WHERE scope = ? AND id = ?').bind(scope, id).run();
      return json({ deleted: true });
    }
    const row = await bindings.DB.prepare('SELECT encrypted FROM secrets WHERE scope = ? AND id = ?').bind(scope, id).first<{ encrypted: ArrayBuffer }>();
    if (request.method === 'HEAD') return row ? new Response(null, { status: 204 }) : new Response(null, { status: 404 });
    if (request.method === 'GET') {
      if (!row) return error(404, 'Secret not found');
      const secret = await decryptSecret(row.encrypted, scope, id, bindings.POD_STORAGE_ENCRYPTION_KEY);
      return new Response(secret, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    return error(405, 'Method not allowed');
  }

  return error(404, 'Storage route not found');
}

export class PodStorefrontContainer extends Container<Bindings> {
  defaultPort = 8080;
  requiredPorts = [8080];
  sleepAfter = '10m';
  enableInternet = false;
  pingEndpoint = '/health';
  envVars = {
    NODE_ENV: 'production',
    PORT: '8080',
    POD_STOREFRONT_PUBLIC_URL: workerEnv.POD_STOREFRONT_PUBLIC_URL || '',
    POD_STOREFRONT_ADMIN_TOKEN: workerEnv.POD_STOREFRONT_ADMIN_TOKEN || '',
    POD_STOREFRONT_ORIGINS: workerEnv.POD_STOREFRONT_ORIGINS || '',
  };
}

PodStorefrontContainer.outboundByHost = {
  'pod.storage': async (request: Request, bindings: Bindings) => {
    try { return await storageRequest(request, bindings); }
    catch (cause) {
      console.error('Private storage operation failed', cause instanceof Error ? cause.name : 'UnknownError');
      return error(cause instanceof RangeError ? 413 : 500, 'Storage operation failed');
    }
  },
};

export default {
  async fetch(request: Request, bindings: Bindings): Promise<Response> {
    try {
      const response = await bindings.STOREFRONT.getByName('storefront').fetch(forwardedContainerRequest(request));
      if (response.status >= 500) return error(503, 'Storefront is temporarily unavailable');
      return response;
    } catch {
      return error(503, 'Storefront is temporarily unavailable');
    }
  },
};
