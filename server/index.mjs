import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAIManager, testAIConnection } from './ai.mjs';
import { createStorage } from './storage.mjs';
import { normalizeShopDomain, readShopifyOrders, reconcileShopifyProduct, syncShopifyProduct, testShopifyStore } from './shopify.mjs';
import { createStorefrontHandler, normalizeRemote, remoteJson, publishRemoteTemplate } from './storefront.mjs';

const PUBLIC_COLLECTIONS = new Set(['designs', 'products', 'templates', 'stores', 'connections', 'orders', 'jobs', 'mockups']);
const STATE_COLLECTIONS = [...PUBLIC_COLLECTIONS];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function assertObject(value, message = 'JSON object is required') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, message);
}

function assertString(value, field, { optional = false, max = 10000 } = {}) {
  if (optional && value == null) return;
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, `Invalid ${field}`);
}

function assertId(value) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new HttpError(400, 'Invalid id');
}

function assertFinite(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new HttpError(400, `Invalid ${field}`);
}

function validatePlacement(value, field = 'placement', aspect = 1) {
  assertObject(value, `${field} is required`);
  for (const key of ['x', 'y', 'width', 'height', 'rotation']) assertFinite(value[key], `${field}.${key}`);
  if (value.width <= 0 || value.height <= 0 || value.width > 1 || value.height > 1) throw new HttpError(400, `${field} size must be normalized`);
  if (Math.abs(value.rotation) > 3600) throw new HttpError(400, `${field}.rotation is outside the supported range`);
  const radians = value.rotation * Math.PI / 180;
  const boundWidth = Math.abs(value.width * Math.cos(radians)) + Math.abs(value.height * Math.sin(radians)) / aspect;
  const boundHeight = Math.abs(value.width * Math.sin(radians)) * aspect + Math.abs(value.height * Math.cos(radians));
  const centerX = value.x + value.width / 2;
  const centerY = value.y + value.height / 2;
  if (centerX - boundWidth / 2 < -2e-6 || centerY - boundHeight / 2 < -2e-6 || centerX + boundWidth / 2 > 1 + 2e-6 || centerY + boundHeight / 2 > 1 + 2e-6) {
    throw new HttpError(400, `${field} must stay inside the design area`);
  }
}

function validateSlots(slots) {
  if (slots == null) return;
  if (!Array.isArray(slots) || slots.length > 100) throw new HttpError(400, 'Invalid slots');
  const ids = new Set();
  for (const slot of slots) {
    assertObject(slot, 'Invalid slot');
    assertId(slot.id);
    if (ids.has(slot.id)) throw new HttpError(400, 'Slot ids must be unique');
    ids.add(slot.id);
    assertString(slot.label, 'slot.label', { max: 120 });
    if (!['text', 'image'].includes(slot.type) || typeof slot.required !== 'boolean') throw new HttpError(400, 'Invalid slot type or required value');
    validatePlacement({ x: slot.x, y: slot.y, width: slot.width, height: slot.height, rotation: 0 }, `slot.${slot.id}`);
    if (slot.type === 'text') {
      if (slot.fontSize != null && (!Number.isFinite(slot.fontSize) || slot.fontSize <= 0 || slot.fontSize > 1000)) throw new HttpError(400, 'Invalid slot fontSize');
      if (slot.maxLength != null && (!Number.isInteger(slot.maxLength) || slot.maxLength < 1 || slot.maxLength > 10000)) throw new HttpError(400, 'Invalid slot maxLength');
    }
    if (slot.fit != null && !['contain', 'cover'].includes(slot.fit)) throw new HttpError(400, 'Invalid slot fit');
  }
}

function safeAssetUrl(value, field) {
  if (value == null || value === '') return;
  if (typeof value !== 'string' || (!/^\/assets\/[0-9a-f-]+$/i.test(value) && !/^\/samples\/[A-Za-z0-9._/-]+$/.test(value)) || value.includes('..')) {
    throw new HttpError(400, `Invalid ${field}`);
  }
}

function validateRecord(collection, record) {
  assertObject(record);
  if (record.id != null) assertId(record.id);
  if (collection === 'products') {
    assertString(record.title, 'title', { max: 240 });
    if (!['tshirt', 'sweatshirt', 'hoodie', 'mug', 'tote', 'poster'].includes(record.kind)) throw new HttpError(400, 'Invalid product kind');
    assertFinite(record.price, 'price');
    if (record.price < 0) throw new HttpError(400, 'Invalid price');
    const exportWidth = record.exportWidth ?? 1800;
    const exportHeight = record.exportHeight ?? 2400;
    for (const [field, value] of [['exportWidth', exportWidth], ['exportHeight', exportHeight]]) {
      if (!Number.isInteger(value) || value < 1 || value > 16000) throw new HttpError(400, `Invalid ${field}`);
    }
    const aspect = exportWidth / exportHeight;
    validatePlacement(record.placement, 'placement', aspect);
    if (record.backPlacement) validatePlacement(record.backPlacement, 'backPlacement', aspect);
    validateSlots(record.slots);
    safeAssetUrl(record.artworkUrl, 'artworkUrl');
    safeAssetUrl(record.backArtworkUrl, 'backArtworkUrl');
    if (!['draft', 'ready', 'synced'].includes(record.status)) throw new HttpError(400, 'Invalid product status');
  } else if (collection === 'designs') {
    assertString(record.title, 'title', { max: 240 });
    safeAssetUrl(record.imageUrl, 'imageUrl');
  } else if (collection === 'templates') {
    assertString(record.title, 'title', { max: 240 });
    assertString(record.prompt, 'prompt', { max: 50000 });
  } else if (collection === 'stores') {
    assertString(record.name, 'name', { max: 240 });
    record.domain = normalizeShopDomain(record.domain);
    if (record.authMode != null && !['token', 'client_credentials'].includes(record.authMode)) throw new HttpError(400, 'Invalid store auth mode');
    if (record.authMode === 'client_credentials') assertString(record.clientId, 'clientId', { max: 240 });
  } else if (collection === 'connections') {
    assertString(record.name, 'name', { max: 240 });
    if (!['openai', 'anthropic', 'codex-acp', 'claude-acp'].includes(record.provider)) throw new HttpError(400, 'Invalid connection provider');
    if (record.command != null) assertString(record.command, 'command', { max: 1000 });
    if (record.args != null && (!Array.isArray(record.args) || record.args.length > 50 || record.args.some(value => typeof value !== 'string' || value.length > 2000))) throw new HttpError(400, 'Invalid connection args');
  } else if (collection === 'jobs') {
    throw new HttpError(403, 'Jobs can only be changed through the AI API');
  }
}

function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (typeof value === 'string') return value.replace(/\b(?:sk|shpat)-?[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  if (!value || typeof value !== 'object') return value;
  const clean = {};
  for (const [key, child] of Object.entries(value)) {
    if (/^(secret|token|accessToken|clientSecret|apiKey|authorization)$/i.test(key)) continue;
    clean[key] = sanitize(child);
  }
  return clean;
}

function sendJson(res, status, body, origin) {
  const data = Buffer.from(JSON.stringify(sanitize(body)));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'content-length': data.length,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {})
  });
  res.end(data);
}

async function readJson(req, maxBytes = 35 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'Request body is too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
}

function allowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return null;
  if (origin === 'null') throw new HttpError(403, 'Origin is not allowed');
  let parsed;
  try { parsed = new URL(origin); } catch { throw new HttpError(403, 'Origin is not allowed'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || !LOOPBACK_HOSTS.has(parsed.hostname)) throw new HttpError(403, 'Origin is not allowed');
  const requestOrigin = `http://${req.headers.host}`;
  const developmentOrigins = new Set(['http://127.0.0.1:5173', 'http://localhost:5173']);
  if (origin !== requestOrigin && !developmentOrigins.has(origin)) throw new HttpError(403, 'Origin is not allowed');
  return origin;
}

function assertHost(req) {
  const host = req.headers.host;
  if (!host) throw new HttpError(400, 'Host header is required');
  let hostname;
  try { hostname = new URL(`http://${host}`).hostname; } catch { throw new HttpError(400, 'Invalid Host header'); }
  if (!LOOPBACK_HOSTS.has(hostname)) throw new HttpError(403, 'Host is not allowed');
}

async function serveFile(res, filePath, contentType, origin) {
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, { 'content-type': contentType, 'content-length': data.length, 'x-content-type-options': 'nosniff', ...(origin ? { 'access-control-allow-origin': origin } : {}) });
    res.end(data);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function startServer({ port = 0, host = '127.0.0.1', dataDir = path.resolve('.pod-studio-data'), staticDir, encrypt, decrypt } = {}) {
  if (!LOOPBACK_HOSTS.has(host)) throw new Error('Admin server must bind to a loopback host');
  const store = await createStorage({ dataDir, encrypt, decrypt });
  const ai = createAIManager(store);
  await ai.interruptStale();
  async function storefrontConnection() {
    const saved = await store.getSecret('settings', 'storefront');
    if (saved) {
      const value = JSON.parse(saved);
      return { remote: normalizeRemote(value.url, value.secret), source: 'saved' };
    }
    const remote = normalizeRemote(process.env.POD_CUSTOMIZE_REMOTE_URL || '', process.env.POD_CUSTOMIZE_REMOTE_TOKEN || '');
    return { remote, source: remote ? 'environment' : 'none' };
  }
  const storefrontHandler = createStorefrontHandler({
    store,
    publicBaseUrl: process.env.POD_STOREFRONT_PUBLIC_URL || '',
    allowedOrigins: (process.env.POD_STOREFRONT_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean),
    adminToken: process.env.POD_STOREFRONT_ADMIN_TOKEN || '',
    resolveRemote: async () => (await storefrontConnection()).remote,
  });

  const server = http.createServer(async (req, res) => {
    let origin;
    try {
      const url = new URL(req.url, 'http://localhost');
      if (await storefrontHandler(req, res, url)) return;
      assertHost(req);
      origin = allowedOrigin(req);
      if (req.method === 'POST' && !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        throw new HttpError(415, 'Content-Type must be application/json');
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...(origin ? { 'access-control-allow-origin': origin } : {}),
          'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
          'access-control-allow-headers': 'content-type', 'access-control-max-age': '600'
        });
        return res.end();
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const state = {};
        for (const collection of STATE_COLLECTIONS) {
          const records = await store.list(collection);
          state[collection] = await Promise.all(records.map(async record => {
            if (collection === 'connections') return { ...record, hasSecret: await store.hasSecret('connection', record.id) };
            if (collection === 'stores') return { ...record, hasSecret: await store.hasSecret('store', record.id) };
            return record;
          }));
        }
        return sendJson(res, 200, state, origin);
      }

      if (url.pathname === '/api/storefront/connection' && req.method === 'GET') {
        const { remote, source } = await storefrontConnection();
        return sendJson(res, 200, { url: remote?.origin || '', hasSecret: Boolean(remote), source }, origin);
      }
      if (url.pathname === '/api/storefront/connection' && req.method === 'POST') {
        const body = await readJson(req);
        assertObject(body);
        assertString(body.url, 'url', { max: 2048 });
        assertString(body.secret, 'secret', { optional: true, max: 4096 });
        const current = (await storefrontConnection()).remote;
        let requested;
        try { requested = new URL(body.url).origin; } catch { throw new HttpError(400, 'Invalid storefront URL'); }
        const secret = body.secret || (requested === current?.origin ? current.token : '');
        let remote;
        try { remote = normalizeRemote(body.url, secret); } catch (error) { throw new HttpError(400, error.message); }
        if (!remote) throw new HttpError(400, 'HTTPS endpoint and admin token are required');
        const persistence = await store.setSecret('settings', 'storefront', JSON.stringify({ url: remote.origin, secret: remote.token }));
        return sendJson(res, 200, { url: remote.origin, hasSecret: true, source: 'saved', ...persistence }, origin);
      }
      if (url.pathname === '/api/storefront/connection/test' && req.method === 'POST') {
        const { remote } = await storefrontConnection();
        if (!remote) throw new HttpError(400, 'Chưa cấu hình dịch vụ cá nhân hóa HTTPS.');
        const result = await remoteJson(remote, '/api/customize/admin/status');
        if (result.service !== 'pod-studio-storefront' || result.ok !== true) throw new HttpError(502, 'Endpoint không phải dịch vụ POD Studio hợp lệ.');
        return sendJson(res, 200, { ok: true, message: 'Đã kết nối dịch vụ cá nhân hóa HTTPS.' }, origin);
      }

      let match = /^\/api\/records\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const collection = decodeURIComponent(match[1]);
        if (!PUBLIC_COLLECTIONS.has(collection)) throw new HttpError(404, 'Unknown collection');
        const body = await readJson(req);
        assertObject(body);
        const id = body.id || crypto.randomUUID();
        assertId(id);
        const existing = await store.get(collection, id);
        const record = { ...existing, ...body, id };
        const secret = record.secret;
        delete record.secret;
        for (const field of ['connected', 'error', 'hasSecret', 'lastSync']) {
          if (Object.hasOwn(body, field)) delete record[field];
        }
        validateRecord(collection, record);
        if (secret != null && !['stores', 'connections'].includes(collection)) throw new HttpError(400, 'Secrets are not accepted for this collection');
        let secretResult;
        if (secret != null) secretResult = await store.setSecret(collection === 'stores' ? 'store' : 'connection', id, secret);
        const saved = await store.upsert(collection, record);
        return sendJson(res, 200, { ...saved, ...(secretResult ? { hasSecret: true, credentialStorage: secretResult } : {}) }, origin);
      }

      match = /^\/api\/records\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && match) {
        const collection = decodeURIComponent(match[1]);
        const id = decodeURIComponent(match[2]);
        if (!PUBLIC_COLLECTIONS.has(collection)) throw new HttpError(404, 'Unknown collection');
        assertId(id);
        await store.delete(collection, id);
        return sendJson(res, 200, { ok: true }, origin);
      }

      if (req.method === 'POST' && url.pathname === '/api/assets') {
        const body = await readJson(req);
        const { path: localPath, ...asset } = await store.saveAsset(body);
        return sendJson(res, 201, asset, origin);
      }

      match = /^\/assets\/([0-9a-f-]+)$/.exec(url.pathname);
      if (req.method === 'GET' && match) {
        const asset = await store.assetById(match[1]);
        if (!asset || !(await serveFile(res, asset.path, asset.mimeType, origin))) throw new HttpError(404, 'Asset not found');
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/ai/run') {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.connectionId);
        assertString(body.prompt, 'prompt', { max: 100000 });
        if (!['chat', 'image', 'mockup'].includes(body.kind)) throw new HttpError(400, 'Invalid AI job kind');
        if (body.referenceAssetIds != null && (!Array.isArray(body.referenceAssetIds) || body.referenceAssetIds.length > 20 || body.referenceAssetIds.some(id => !ID_PATTERN.test(id)))) throw new HttpError(400, 'Invalid reference assets');
        const connection = await store.get('connections', body.connectionId);
        if (!connection) throw new HttpError(404, 'Connection not found');
        const job = {
          id: crypto.randomUUID(), kind: body.kind, status: 'queued', prompt: body.prompt,
          createdAt: new Date().toISOString(), connectionId: body.connectionId,
          referenceAssetIds: body.referenceAssetIds || []
        };
        await ai.run(job, connection);
        return sendJson(res, 202, job, origin);
      }

      match = /^\/api\/ai\/cancel\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const job = await ai.cancel(decodeURIComponent(match[1]));
        if (!job) throw new HttpError(404, 'Job not found');
        return sendJson(res, 200, job, origin);
      }

      match = /^\/api\/connections\/test\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const id = decodeURIComponent(match[1]);
        const connection = await store.get('connections', id);
        if (!connection) throw new HttpError(404, 'Connection not found');
        try {
          const result = await testAIConnection(connection, store);
          await store.upsert('connections', { ...connection, connected: true, capabilities: result.capabilities, error: undefined });
          return sendJson(res, 200, { ok: true, ...result }, origin);
        } catch (error) {
          await store.upsert('connections', { ...connection, connected: false, error: error.message.slice(0, 1000) });
          throw new HttpError(502, error.message);
        }
      }

      match = /^\/api\/stores\/test\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const id = decodeURIComponent(match[1]);
        const storeRecord = await store.get('stores', id);
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        try {
          const result = await testShopifyStore(storeRecord, store);
          await store.upsert('stores', { ...storeRecord, connected: true, error: undefined });
          return sendJson(res, 200, { ok: true, shop: result }, origin);
        } catch (error) {
          await store.upsert('stores', { ...storeRecord, connected: false, error: error.message.slice(0, 1000) });
          throw new HttpError(502, error.message);
        }
      }

      match = /^\/api\/stores\/([^/]+)\/sync$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.productId);
        if (body.publish != null && typeof body.publish !== 'boolean') throw new HttpError(400, 'publish must be boolean');
        const storeRecord = await store.get('stores', decodeURIComponent(match[1]));
        const product = await store.get('products', body.productId);
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        if (!product) throw new HttpError(404, 'Product not found');
        const result = await syncShopifyProduct(storeRecord, product, store, { publish: body.publish === true });
        const now = new Date().toISOString();
        await store.upsert('stores', { ...storeRecord, connected: true, error: undefined, lastSync: now });
        await store.upsert('products', { ...product, status: 'synced' });
        return sendJson(res, 200, { ok: true, publish: body.publish === true, product: result }, origin);
      }

      match = /^\/api\/stores\/([^/]+)\/customize$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.productId);
        const storeRecord = await store.get('stores', decodeURIComponent(match[1]));
        const product = await store.get('products', body.productId);
        if (!storeRecord || !product) throw new HttpError(404, 'Không tìm thấy cửa hàng hoặc sản phẩm.');
        const { remote } = await storefrontConnection();
        if (!remote || !remote.origin.startsWith('https://')) throw new HttpError(400, 'Cần cấu hình dịch vụ cá nhân hóa HTTPS trước khi gắn lên Shopify.');
        const mapping = await store.get('remoteMaps', `${storeRecord.id}:${product.id}`);
        if (!/^gid:\/\/shopify\/Product\/\d+$/.test(mapping?.remoteId || '')) throw new HttpError(409, 'Cần đồng bộ sản phẩm tới cửa hàng này trước khi gắn cá nhân hóa.');
        const published = await publishRemoteTemplate(store, product, remote);
        const { attachShopifyCustomizer } = await import('./shopify.mjs');
        const attached = await attachShopifyCustomizer(storeRecord, product, store, { endpoint: remote.origin, token: published.token });
        return sendJson(res, 200, { ok: true, ...published, attached }, origin);
      }

      match = /^\/api\/stores\/([^/]+)\/reconcile$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.productId);
        assertString(body.expectedRemoteUpdatedAt, 'expectedRemoteUpdatedAt', { optional: true, max: 100 });
        const storeRecord = await store.get('stores', decodeURIComponent(match[1]));
        const product = await store.get('products', body.productId);
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        if (!product) throw new HttpError(404, 'Product not found');
        const result = await reconcileShopifyProduct(storeRecord, product, store, { expectedRemoteUpdatedAt: body.expectedRemoteUpdatedAt });
        return sendJson(res, 200, result, origin);
      }

      match = /^\/api\/stores\/([^/]+)\/orders$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const storeRecord = await store.get('stores', decodeURIComponent(match[1]));
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        const orders = await readShopifyOrders(storeRecord, store);
        return sendJson(res, 200, { orders }, origin);
      }

      if (staticDir && req.method === 'GET') {
        const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
        const root = path.resolve(staticDir);
        const filePath = path.resolve(root, requested);
        if (!filePath.startsWith(`${root}${path.sep}`) && filePath !== path.join(root, 'index.html')) throw new HttpError(403, 'Invalid path');
        const extensions = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
        if (await serveFile(res, filePath, extensions[path.extname(filePath)] || 'application/octet-stream', origin)) return;
        if (await serveFile(res, path.join(root, 'index.html'), 'text/html; charset=utf-8', origin)) return;
      }
      throw new HttpError(404, 'Not found');
    } catch (error) {
      if (!res.headersSent) sendJson(res, error.status || 500, { error: error.status ? error.message : 'Internal server error' }, origin);
      else res.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    server,
    port: typeof address === 'object' ? address.port : port,
    store,
    close: async () => {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await ai.close();
      await store.close();
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const instance = await startServer({ port: Number(process.env.PORT || 4318) });
  console.log(`POD Studio server listening on http://127.0.0.1:${instance.port}`);
}
