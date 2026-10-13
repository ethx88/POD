import http from 'node:http';

import { createCloudStorage } from './cloud-storage.mjs';
import { createStorefrontHandler } from './storefront.mjs';

const port = Number.parseInt(process.env.PORT || '8080', 10);
const publicBaseUrl = process.env.POD_STOREFRONT_PUBLIC_URL || '';
const adminToken = process.env.POD_STOREFRONT_ADMIN_TOKEN || '';

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port');
if (!publicBaseUrl) throw new Error('POD_STOREFRONT_PUBLIC_URL is required');
if (adminToken.length < 32) throw new Error('POD_STOREFRONT_ADMIN_TOKEN must contain at least 32 characters');

const store = createCloudStorage();
const handler = createStorefrontHandler({
  store,
  publicBaseUrl,
  allowedOrigins: (process.env.POD_STOREFRONT_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean),
  adminToken,
  remoteUrl: '',
  remoteToken: '',
  trustedClientIpHeader: 'x-pod-client-ip',
});

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end('{"ok":true}');
      return;
    }
    if (await handler(req, res, url)) return;
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end('{"error":"Không tìm thấy endpoint."}');
  } catch {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end('{"error":"Không thể xử lý yêu cầu."}');
  }
});

server.listen(port, '0.0.0.0', () => console.log(`Storefront container listening on port ${port}`));

async function shutdown() {
  server.close(async () => {
    await store.close();
    process.exit(0);
  });
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
