const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const HOME_HASH = '#/home';
const PAGE_ROUTES = new Set([
  '/home', '/product-types', '/designs', '/products', '/ai', '/mockups',
  '/templates', '/stores', '/orders', '/customize', '/settings',
]);
const ID = '[A-Za-z0-9][A-Za-z0-9._:-]{0,127}';
const VALID_ID = new RegExp(`^${ID}$`);

function canonicalPathname(pathname) {
  if (PAGE_ROUTES.has(pathname)) return pathname;
  const segments = pathname.split('/');
  const detail = segments.length === 3 && ['products', 'product-types'].includes(segments[1]);
  const apply = segments.length === 4 && segments[1] === 'designs' && segments[3] === 'apply';
  if (!detail && !apply) return null;
  let id;
  try { id = decodeURIComponent(segments[2]); } catch { return null; }
  if (!VALID_ID.test(id)) return null;
  return `/${segments[1]}/${encodeURIComponent(id)}${apply ? '/apply' : ''}`;
}

function sanitizeRouteHash(input, expectedOrigin) {
  if (typeof input !== 'string' || input.length > 2048 || /[\u0000-\u001f\\]/.test(input)) return HOME_HASH;
  let hash = input.trim();
  if (expectedOrigin) {
    try {
      const parsed = new URL(hash);
      if (parsed.origin !== expectedOrigin) return HOME_HASH;
      hash = parsed.hash;
    } catch {
      return HOME_HASH;
    }
  }
  if (!hash.startsWith('#/')) return HOME_HASH;
  const route = hash.slice(1);
  const question = route.indexOf('?');
  const pathname = canonicalPathname(question === -1 ? route : route.slice(0, question));
  const query = question === -1 ? '' : route.slice(question + 1);
  if (!pathname) return HOME_HASH;
  if (!query) return `#${pathname}`;
  const parameters = new URLSearchParams(query);
  const entries = [...parameters.entries()];
  const allowedKey = pathname.startsWith('/designs/') ? 'type' : ['/stores', '/mockups'].includes(pathname) ? 'product' : '';
  if (!allowedKey || entries.length !== 1 || entries[0][0] !== allowedKey || !VALID_ID.test(entries[0][1])) return HOME_HASH;
  return `#${pathname}?${allowedKey}=${encodeURIComponent(entries[0][1])}`;
}

async function readRouteState(filePath) {
  try {
    const stats = await fs.stat(filePath);
    if (!stats.isFile() || stats.size > 2048) return HOME_HASH;
    return sanitizeRouteHash(await fs.readFile(filePath, 'utf8'));
  } catch {
    return HOME_HASH;
  }
}

async function writeRouteState(filePath, routeHash) {
  const safeHash = sanitizeRouteHash(routeHash);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, safeHash, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, filePath);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return safeHash;
}

module.exports = { HOME_HASH, readRouteState, sanitizeRouteHash, writeRouteState };
