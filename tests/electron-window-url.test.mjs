import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { childWindowUrl, shellWindowUrl } = require('../electron/window-url.cjs');

test('only the window that hides its title bar tells the renderer so', () => {
  const origin = 'http://127.0.0.1:51228';
  assert.equal(shellWindowUrl(origin, '#/products', 'darwin'), 'http://127.0.0.1:51228/?titlebar=hidden#/products');
  // Every other platform keeps the native frame, so the renderer reserves no room for traffic lights.
  assert.equal(shellWindowUrl(origin, '#/products', 'win32'), 'http://127.0.0.1:51228/#/products');
  assert.equal(shellWindowUrl(origin, '', 'darwin'), 'http://127.0.0.1:51228/?titlebar=hidden');

  // A child window opens with the native title bar, and it resolves its URL against the one the shell loaded, so
  // the mode of the main window has to be dropped on the way in.
  assert.equal(childWindowUrl('http://127.0.0.1:51228/?titlebar=hidden#/mockups'), 'http://127.0.0.1:51228/#/mockups');
  assert.equal(childWindowUrl('http://127.0.0.1:51228/?product=product-1&titlebar=hidden'), 'http://127.0.0.1:51228/?product=product-1');
  assert.equal(childWindowUrl('http://127.0.0.1:51228/#/settings'), 'http://127.0.0.1:51228/#/settings');
});
