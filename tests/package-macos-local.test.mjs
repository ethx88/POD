import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertStableSignature,
  buildUnsignedPackageArguments,
  buildUnsignedPackageEnvironment,
  isInstalledAppRunning,
  promoteVerifiedBundle,
  resolveSigningIdentity,
} from '../scripts/package-macos-local.mjs';
import { isAlreadySignedWithIdentity } from '../scripts/sign-macos.mjs';

test('local macOS packaging requires an explicit non-ad-hoc identity', () => {
  assert.equal(resolveSigningIdentity({ CSC_NAME: ' Apple Development: release@example.com (TEAMID) ' }, {}), 'Apple Development: release@example.com (TEAMID)');
  assert.equal(resolveSigningIdentity({}, { identity: 'Developer ID Application: Example (TEAMID)' }), 'Developer ID Application: Example (TEAMID)');
  assert.throws(() => resolveSigningIdentity({}, {}), /CSC_NAME.*\.pod-macos-signing\.json/);
  assert.throws(() => resolveSigningIdentity({ CSC_NAME: '-' }, {}), /ad hoc/);
});

test('staging package disables builder signing before the exact-identity signer runs', () => {
  assert.deepEqual(buildUnsignedPackageArguments('/tmp/pod-stage'), [
    '--mac',
    'dir',
    '--config.directories.output=/tmp/pod-stage',
    '--config.mac.identity=null',
  ]);
  assert.equal(buildUnsignedPackageEnvironment({ CSC_NAME: 'must-not-leak-to-builder' }).CSC_IDENTITY_AUTO_DISCOVERY, 'false');
  assert.equal('CSC_NAME' in buildUnsignedPackageEnvironment({ CSC_NAME: 'must-not-leak-to-builder' }), false);
});

test('signature verification rejects ad-hoc and mismatched identities', () => {
  const stableDetails = [
    'Identifier=studio.pod.desktop',
    'Authority=Apple Development: release@example.com (TEAMID)',
    'TeamIdentifier=TEAMID',
  ].join('\n');
  const stableRequirement = 'designated => identifier "studio.pod.desktop" and anchor apple generic and certificate leaf[subject.CN] = "Apple Development: release@example.com (TEAMID)"';
  assert.doesNotThrow(() => assertStableSignature(stableDetails, stableRequirement, 'Apple Development: release@example.com (TEAMID)'));
  assert.throws(() => assertStableSignature('Identifier=studio.pod.desktop\nSignature=adhoc\nTeamIdentifier=not set', 'designated => cdhash H"abc"', 'Apple Development: release@example.com (TEAMID)'), /ad hoc/);
  assert.throws(() => assertStableSignature(stableDetails, stableRequirement, 'Developer ID Application: Example (TEAMID)'), /expected signing identity/);
  assert.throws(() => assertStableSignature(stableDetails.replace('Identifier=studio.pod.desktop', 'Identifier=studio.pod.desktop.beta'), stableRequirement, 'Apple Development: release@example.com (TEAMID)'), /bundle identifier/);
  assert.throws(() => assertStableSignature(stableDetails.replace('(TEAMID)', '(TEAMID) suffix'), stableRequirement, 'Apple Development: release@example.com (TEAMID)'), /expected signing identity/);
});

test('signing skips only a valid stable signature with the exact requested identity', () => {
  const stableDetails = [
    'Identifier=studio.pod.desktop',
    'Authority=Apple Development: release@example.com (TEAMID)',
    'TeamIdentifier=TEAMID',
  ].join('\n');
  const stableRequirement = 'designated => identifier "studio.pod.desktop" and anchor apple generic and certificate leaf[subject.CN] = "Apple Development: release@example.com (TEAMID)"';
  assert.equal(isAlreadySignedWithIdentity(stableDetails, stableRequirement, 'Apple Development: release@example.com (TEAMID)'), true);
  assert.equal(isAlreadySignedWithIdentity(stableDetails, stableRequirement, 'Developer ID Application: Example (TEAMID)'), false);
  assert.equal(isAlreadySignedWithIdentity('Identifier=studio.pod.desktop\nSignature=adhoc\nTeamIdentifier=not set', 'designated => cdhash H"abc"', 'Apple Development: release@example.com (TEAMID)'), false);
});

test('running-app check only matches the stable user installation', () => {
  const target = '/Users/example/Applications/POD Studio.app';
  const output = `/Applications/POD Studio.app/Contents/MacOS/POD Studio\n${target}/Contents/MacOS/POD Studio --flag\n`;
  assert.equal(isInstalledAppRunning(output, target), true);
  assert.equal(isInstalledAppRunning('/Applications/POD Studio.app/Contents/MacOS/POD Studio\n', target), false);
});

test('promotion verifies the copied bundle before preserving and replacing the old app', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-package-test-'));
  const stagedApp = path.join(temporary, 'staged', 'POD Studio.app');
  const targetApp = path.join(temporary, 'Applications', 'POD Studio.app');
  fs.mkdirSync(stagedApp, { recursive: true });
  fs.mkdirSync(targetApp, { recursive: true });
  fs.writeFileSync(path.join(stagedApp, 'version.txt'), 'new');
  fs.writeFileSync(path.join(targetApp, 'version.txt'), 'old');

  const result = promoteVerifiedBundle({
    stagedApp,
    targetApp,
    copyBundle: (source, destination) => fs.cpSync(source, destination, { recursive: true }),
    verifyBundle: app => assert.equal(fs.readFileSync(path.join(app, 'version.txt'), 'utf8'), 'new'),
    now: () => new Date('2026-09-13T01:02:03Z'),
  });

  assert.equal(fs.readFileSync(path.join(targetApp, 'version.txt'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(result.backupApp, 'version.txt'), 'utf8'), 'old');
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('failed verification leaves the existing app untouched', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-package-test-'));
  const stagedApp = path.join(temporary, 'staged', 'POD Studio.app');
  const targetApp = path.join(temporary, 'Applications', 'POD Studio.app');
  fs.mkdirSync(stagedApp, { recursive: true });
  fs.mkdirSync(targetApp, { recursive: true });
  fs.writeFileSync(path.join(stagedApp, 'version.txt'), 'bad');
  fs.writeFileSync(path.join(targetApp, 'version.txt'), 'old');

  assert.throws(() => promoteVerifiedBundle({
    stagedApp,
    targetApp,
    copyBundle: (source, destination) => fs.cpSync(source, destination, { recursive: true }),
    verifyBundle: () => { throw new Error('invalid signature'); },
  }), /invalid signature/);
  assert.equal(fs.readFileSync(path.join(targetApp, 'version.txt'), 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(path.dirname(targetApp)), ['POD Studio.app']);
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('failed final install restores the preserved app', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-package-test-'));
  const stagedApp = path.join(temporary, 'staged', 'POD Studio.app');
  const targetApp = path.join(temporary, 'Applications', 'POD Studio.app');
  fs.mkdirSync(stagedApp, { recursive: true });
  fs.mkdirSync(targetApp, { recursive: true });
  fs.writeFileSync(path.join(stagedApp, 'version.txt'), 'new');
  fs.writeFileSync(path.join(targetApp, 'version.txt'), 'old');
  let moves = 0;

  assert.throws(() => promoteVerifiedBundle({
    stagedApp,
    targetApp,
    copyBundle: (source, destination) => fs.cpSync(source, destination, { recursive: true }),
    verifyBundle: () => {},
    moveBundle: (source, destination) => {
      moves += 1;
      if (moves === 2) throw new Error('install rename failed');
      fs.renameSync(source, destination);
    },
  }), /install rename failed/);
  assert.equal(fs.readFileSync(path.join(targetApp, 'version.txt'), 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(path.dirname(targetApp)), ['POD Studio.app']);
  fs.rmSync(temporary, { recursive: true, force: true });
});
