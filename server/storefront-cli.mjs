import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStorage } from './storage.mjs';
import { createStorefrontHandler } from './storefront.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function encryptionFromKey(value) {
  if (!value) return {};
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('POD_STOREFRONT_ENCRYPTION_KEY must be 32 bytes encoded as hex or base64');
  return {
    encrypt(secret) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
      return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]);
    },
    decrypt(payload) {
      const data = Buffer.from(payload);
      if (data[0] !== 1 || data.length < 30) throw new Error('Invalid encrypted storefront secret');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(1, 13));
      decipher.setAuthTag(data.subarray(13, 29));
      return Buffer.concat([decipher.update(data.subarray(29)), decipher.final()]).toString('utf8');
    },
  };
}

export async function startStorefrontServer({
  host = '127.0.0.1',
  port = 4320,
  dataDir = path.resolve('.pod-studio-data'),
  publicBaseUrl = '',
  allowedOrigins = [],
  adminToken = '',
  encryptionKey = '',
} = {}) {
  const publicBinding = !LOOPBACK_HOSTS.has(host);
  if (publicBinding && !publicBaseUrl) throw new Error('POD_STOREFRONT_PUBLIC_URL is required for a public bind');
  if (publicBaseUrl && (!adminToken || adminToken.length < 32)) throw new Error('POD_STOREFRONT_ADMIN_TOKEN must contain at least 32 characters');
  if (publicBaseUrl && !encryptionKey) throw new Error('POD_STOREFRONT_ENCRYPTION_KEY is required for a public storefront');
  const crypt = encryptionFromKey(encryptionKey);
  const store = await createStorage({ dataDir, ...crypt });
  let handler;
  try { handler = createStorefrontHandler({ store, publicBaseUrl, allowedOrigins, adminToken, remoteUrl: '', remoteToken: '' }); }
  catch (error) { await store.close(); throw error; }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await handler(req, res, url)) return;
    res.writeHead(404, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    server,
    store,
    host,
    port: typeof address === 'object' ? address.port : port,
    persistentSecrets: Boolean(encryptionKey),
    close: async () => {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await store.close();
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const instance = await startStorefrontServer({
    host: process.env.POD_STOREFRONT_HOST || '127.0.0.1',
    port: Number(process.env.PORT || 4320),
    dataDir: process.env.POD_STUDIO_DATA_DIR || path.resolve('.pod-studio-data'),
    publicBaseUrl: process.env.POD_STOREFRONT_PUBLIC_URL || '',
    allowedOrigins: (process.env.POD_STOREFRONT_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean),
    adminToken: process.env.POD_STOREFRONT_ADMIN_TOKEN || '',
    encryptionKey: process.env.POD_STOREFRONT_ENCRYPTION_KEY || '',
  });
  const address = `http://${instance.host.includes(':') ? `[${instance.host}]` : instance.host}:${instance.port}`;
  console.log(`POD Studio storefront listening on ${address}`);
  if (!instance.persistentSecrets) console.warn('Storefront tokens are session-only until POD_STOREFRONT_ENCRYPTION_KEY is configured.');
  const close = async () => { await instance.close(); process.exit(0); };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}
