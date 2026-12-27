import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertAcceptedSubmission, buildCredentialArguments, resolveNotaryCredentials } from '../scripts/notarize-macos.mjs';
import { assertRendererState, waitForRuntime } from '../scripts/qa/windows-packaged-smoke.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('notarization credentials support a keychain profile without Apple ID arguments', () => {
  const credentials = resolveNotaryCredentials({ NOTARYTOOL_PROFILE: 'pod-release' });
  assert.deepEqual(credentials, { mode: 'keychain-profile', profile: 'pod-release' });
  assert.deepEqual(buildCredentialArguments(credentials), ['--keychain-profile', 'pod-release']);
});

test('notarization reports every missing credential by name', () => {
  assert.throws(
    () => resolveNotaryCredentials({ APPLE_ID: 'release@example.com' }),
    error => error.message.includes('APPLE_APP_SPECIFIC_PASSWORD') && error.message.includes('APPLE_TEAM_ID') && !error.message.includes('release@example.com'),
  );
});

test('notarization rejects non-accepted and malformed submissions', () => {
  assert.throws(() => assertAcceptedSubmission({ id: 'submission-1', status: 'Invalid' }), /status: Invalid/);
  assert.throws(() => assertAcceptedSubmission({ status: 'Accepted' }), /id: unknown/);
  assert.doesNotThrow(() => assertAcceptedSubmission({ id: 'submission-2', status: 'Accepted' }));
});

test('Windows runtime wait fails immediately when packaged process exits', async () => {
  await assert.rejects(
    waitForRuntime({ debugPort: 12345, child: { exitCode: 7 }, timeoutMs: 100, fetchImpl: async () => { throw new Error('must not fetch'); } }),
    /exited before startup \(code 7\)/,
  );
});

test('Windows runtime wait requires a loopback POD Studio page', async () => {
  const expected = { type: 'page', title: 'POD Studio', url: 'http://127.0.0.1:4318/#/home' };
  const runtime = await waitForRuntime({
    debugPort: 12345,
    child: { exitCode: null },
    timeoutMs: 100,
    fetchImpl: async () => ({ ok: true, json: async () => [{ type: 'page', url: 'devtools://devtools' }, expected] }),
  });
  assert.equal(runtime.origin, 'http://127.0.0.1:4318');
  assert.deepEqual(runtime.page, expected);
});

test('Windows renderer evidence requires the loaded home UI and desktop viewport', () => {
  assert.doesNotThrow(() => assertRendererState({ readyState: 'complete', heading: 'Tổng quan', bodyText: 'Tạo sản phẩm mới', width: 1440, height: 960 }));
  assert.doesNotThrow(() => assertRendererState({ readyState: 'complete', heading: 'Tổng quan', bodyText: 'Tạo sản phẩm mới', width: 1034, height: 655 }));
  assert.throws(() => assertRendererState({ readyState: 'complete', heading: 'Tổng quan', bodyText: '', width: 1440, height: 960 }), /home page content/);
  assert.throws(() => assertRendererState({ readyState: 'loading', heading: 'Tổng quan', bodyText: 'Tạo sản phẩm mới', width: 1440, height: 960 }), /finish loading/);
  assert.throws(() => assertRendererState({ readyState: 'complete', heading: 'Tổng quan', bodyText: 'Tạo sản phẩm mới', width: 800, height: 600 }), /Unexpected renderer viewport/);
});

test('desktop workflows run real package verification without ignored failures', () => {
  const ci = fs.readFileSync(path.join(root, '.github/workflows/desktop-ci.yml'), 'utf8');
  const release = fs.readFileSync(path.join(root, '.github/workflows/release-desktop.yml'), 'utf8');
  for (const workflow of [ci, release]) {
    assert.match(workflow, /npm run package:win/);
    assert.match(workflow, /node scripts\/qa-native\.mjs/);
    assert.match(workflow, /POD-Studio-NSH-Windows-x64\.zip/);
    assert.doesNotMatch(workflow, /electron-builder --win/);
    assert.match(workflow, /nsh-packaged-smoke\.mjs/);
    assert.match(workflow, /windows-runtime\.png/);
    assert.doesNotMatch(workflow, /continue-on-error/);
  }
  assert.match(release, /scripts\/sign-macos\.mjs/);
  assert.match(release, /scripts\/notarize-macos\.mjs/);
  assert.match(release, /MACOS_CERTIFICATE_BASE64/);
  assert.match(release, /APPLE_APP_SPECIFIC_PASSWORD/);
  assert.match(ci, /ditto -c -k --keepParent/);
  assert.doesNotMatch(ci, /path: release\/\*\*\/POD Studio\.app/);
});
