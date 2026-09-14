import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { HOME_HASH, readRouteState, sanitizeRouteHash, writeRouteState } = require('../electron/route-state.cjs');

test('desktop route state accepts only known internal hash routes', () => {
  for (const route of [
    '#/home', '#/products', '#/products/product-1', '#/product-types/type-1',
    '#/designs/design-1/apply', '#/designs/select/apply?type=type-1',
    '#/mockups?product=product-1', '#/stores?product=product-1', '#/settings',
  ]) assert.equal(sanitizeRouteHash(route), route);

  for (const hostile of [
    'https://attacker.example/#/products', '#//attacker.example', '#/products/../settings',
    '#/products/%2e%2e', '#/unknown', '#/products/product-1?redirect=https://attacker.example',
    'javascript:alert(1)', '#/products\\settings', '#/products\u0000',
  ]) assert.equal(sanitizeRouteHash(hostile), HOME_HASH);

  assert.equal(sanitizeRouteHash('http://127.0.0.1:4318/#/products/product-1', 'http://127.0.0.1:4318'), '#/products/product-1');
  assert.equal(sanitizeRouteHash('https://attacker.example/#/products/product-1', 'http://127.0.0.1:4318'), HOME_HASH);
});

test('desktop route state writes atomically and malformed state falls back home', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-route-state-'));
  const filePath = path.join(directory, 'route-state');
  t.after(async () => fs.rm(directory, { recursive: true, force: true }));

  assert.equal(await readRouteState(filePath), HOME_HASH);
  assert.equal(await writeRouteState(filePath, '#/product-types/type-1'), '#/product-types/type-1');
  assert.equal(await readRouteState(filePath), '#/product-types/type-1');
  assert.deepEqual((await fs.readdir(directory)).sort(), ['route-state']);

  await fs.writeFile(filePath, '{not valid route state');
  assert.equal(await readRouteState(filePath), HOME_HASH);
  await fs.writeFile(filePath, 'x'.repeat(2049));
  assert.equal(await readRouteState(filePath), HOME_HASH);
});
