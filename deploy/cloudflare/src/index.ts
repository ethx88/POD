import { Container } from '@cloudflare/containers';
import { env } from 'cloudflare:workers';
import { forwardedContainerRequest } from './request-forwarding';
import { handleAssetRequest } from './storage-assets';

export { ContainerProxy } from '@cloudflare/containers';

const COLLECTIONS = new Set([
  'designs', 'products', 'templates', 'stores', 'connections', 'orders',
  'jobs', 'mockups', 'remoteMaps', 'customizations', 'webhookEvents', 'storefrontOrigins'
]);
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
      const bytes = await limitedBytes(request, JSON_LIMIT);
      let record: Record<string, unknown>;
      try { record = JSON.parse(new TextDecoder().decode(bytes)); } catch { return error(400, 'Invalid JSON'); }
      if (!record || Array.isArray(record) || record.id !== id) return error(400, 'Record id does not match path');
      const data = JSON.stringify(record);
      const now = new Date().toISOString();
      await bindings.DB.prepare(`INSERT INTO records(collection,id,data,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`).bind(collection, id, data, now).run();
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
      const expiryHeader = request.headers.get('x-pod-expires-at');
      const isGrant = scope === 'storefront-asset-access';
      const expiresAt = expiryHeader === null ? (isGrant ? Date.now() + 30 * 60 * 1000 : null) : Number(expiryHeader);
      if (expiryHeader !== null && (!isGrant || !/^\d+$/.test(expiryHeader) || !Number.isSafeInteger(expiresAt) || expiresAt === null || expiresAt < 1)) return error(400, 'Invalid secret expiration');
      const bytes = await limitedBytes(request, SECRET_LIMIT);
      const secret = new TextDecoder().decode(bytes);
      if (!secret) return error(400, 'Secret is required');
      const encrypted = await encryptSecret(secret, scope, id, bindings.POD_STORAGE_ENCRYPTION_KEY);
      const insert = bindings.DB.prepare(`INSERT INTO secrets(scope,id,encrypted,expires_at) VALUES(?,?,?,?)
        ON CONFLICT(scope,id) DO UPDATE SET encrypted=excluded.encrypted,expires_at=excluded.expires_at`).bind(scope, id, encrypted.buffer, expiresAt);
      if (isGrant) await bindings.DB.batch([insert, bindings.DB.prepare(`DELETE FROM secrets WHERE scope = 'storefront-asset-access' AND id IN (
        SELECT id FROM secrets WHERE scope = 'storefront-asset-access' AND expires_at <= ? ORDER BY expires_at,id LIMIT 64
      )`).bind(Date.now())]);
      else await insert.run();
      return json({ stored: true });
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
