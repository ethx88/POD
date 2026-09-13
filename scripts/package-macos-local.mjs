import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const productName = 'POD Studio.app';
const appIdentifier = 'studio.pod.desktop';

export function resolveSigningIdentity(env, config) {
  const identity = String(env.CSC_NAME || config.identity || '').trim();
  if (!identity) {
    throw new Error('macOS signing identity unavailable. Set CSC_NAME or identity in .pod-macos-signing.json.');
  }
  if (identity === '-') throw new Error('Local macOS packaging does not allow an ad hoc signing identity.');
  return identity;
}

export function isInstalledAppRunning(processOutput, targetApp) {
  const executablePrefix = `${targetApp}/Contents/MacOS/`;
  return processOutput.split('\n').some(command => command.trim().startsWith(executablePrefix));
}

export function assertStableSignature(details, requirement, identity) {
  if (/^Signature=adhoc$/m.test(details) || /^TeamIdentifier=not set$/m.test(details) || /\bcdhash\b/i.test(requirement)) {
    throw new Error('Packaged app has an ad hoc or build-specific code signature.');
  }
  const detailLines = details.split(/\r?\n/);
  if (!detailLines.includes(`Identifier=${appIdentifier}`)) {
    throw new Error(`Packaged app does not use bundle identifier ${appIdentifier}.`);
  }
  if (!detailLines.includes(`Authority=${identity}`)) {
    throw new Error(`Packaged app does not use the expected signing identity: ${identity}`);
  }
  const team = details.match(/^TeamIdentifier=(.+)$/m)?.[1]?.trim();
  if (!team || team === 'not set') throw new Error('Packaged app does not have a signing team identifier.');
}

export function buildUnsignedPackageArguments(outputDirectory) {
  return [
    '--mac', 'dir',
    `--config.directories.output=${outputDirectory}`,
    '--config.mac.identity=null',
  ];
}

export function buildUnsignedPackageEnvironment(env) {
  const { CSC_NAME: _signingIdentity, ...builderEnvironment } = env;
  return { ...builderEnvironment, CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
}

function uniqueBackupPath(targetApp, now) {
  const timestamp = now().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
  const base = path.join(path.dirname(targetApp), `.POD Studio.app.backup-${timestamp}`);
  let candidate = base;
  let suffix = 1;
  while (fs.existsSync(candidate)) candidate = `${base}-${suffix++}`;
  return candidate;
}

export function promoteVerifiedBundle({ stagedApp, targetApp, copyBundle, verifyBundle, moveBundle = fs.renameSync, now = () => new Date() }) {
  const targetDirectory = path.dirname(targetApp);
  fs.mkdirSync(targetDirectory, { recursive: true });
  const installDirectory = fs.mkdtempSync(path.join(targetDirectory, '.pod-studio-install-'));
  const copiedApp = path.join(installDirectory, productName);
  let backupApp;
  let oldAppMoved = false;
  try {
    copyBundle(stagedApp, copiedApp);
    verifyBundle(copiedApp);
    if (fs.existsSync(targetApp)) {
      const stat = fs.lstatSync(targetApp);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Refusing to replace a non-directory or symlink at ${targetApp}`);
      }
      backupApp = uniqueBackupPath(targetApp, now);
      moveBundle(targetApp, backupApp);
      oldAppMoved = true;
    }
    try {
      moveBundle(copiedApp, targetApp);
    } catch (error) {
      if (oldAppMoved && !fs.existsSync(targetApp)) moveBundle(backupApp, targetApp);
      throw error;
    }
    return { targetApp, backupApp: backupApp || null };
  } finally {
    fs.rmSync(installDirectory, { recursive: true, force: true });
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    const message = String(result.stderr || result.stdout || `${command} failed`).trim();
    throw new Error(message);
  }
  return String(result.stderr || '') + String(result.stdout || '');
}

function loadLocalConfig() {
  const configPath = path.join(root, '.pod-macos-signing.json');
  if (!fs.existsSync(configPath)) return {};
  try {
    const value = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('expected a JSON object');
    return value;
  } catch (error) {
    throw new Error(`Cannot read ${configPath}: ${error.message}`);
  }
}

function verifyIdentityAvailable(identity) {
  const identities = run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']);
  if (!identities.split('\n').some(line => line.includes(`"${identity}"`))) {
    throw new Error(`Signing identity is not available in the login keychain: ${identity}`);
  }
}

function verifyBundle(app) {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  const details = run('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
  const requirement = run('/usr/bin/codesign', ['-dr', '-', app]);
  return { details, requirement };
}

function findPackagedApp(directory) {
  const found = [];
  function visit(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const item = path.join(current, entry.name);
      if (entry.isDirectory() && entry.name === productName) found.push(item);
      else if (entry.isDirectory()) visit(item);
    }
  }
  visit(directory);
  if (found.length !== 1) throw new Error(`Expected one packaged ${productName}, found ${found.length}.`);
  return found[0];
}

export function packageMacLocally() {
  if (process.platform !== 'darwin') throw new Error('Local macOS packaging must run on macOS.');
  const identity = resolveSigningIdentity(process.env, loadLocalConfig());
  const targetApp = path.join(os.homedir(), 'Applications', productName);

  const processes = run('/bin/ps', ['-axo', 'command=']);
  if (isInstalledAppRunning(processes, targetApp)) {
    throw new Error(`Quit ${targetApp} before packaging. The script will not stop it automatically.`);
  }
  verifyIdentityAvailable(identity);

  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-studio-package-'));
  const outputDirectory = path.join(stagingRoot, 'release');
  try {
    run('/usr/bin/env', ['npm', 'run', 'build'], { cwd: root, stdio: 'inherit' });
    const builder = path.join(root, 'node_modules', '.bin', 'electron-builder');
    if (!fs.existsSync(builder)) throw new Error('electron-builder is unavailable. Run npm ci first.');
    run(builder, buildUnsignedPackageArguments(outputDirectory), {
      cwd: root,
      env: buildUnsignedPackageEnvironment(process.env),
      stdio: 'inherit',
    });

    const stagedApp = findPackagedApp(outputDirectory);
    run(process.execPath, [path.join(root, 'scripts', 'sign-macos.mjs'), stagedApp, identity], {
      cwd: root,
      env: process.env,
      stdio: 'inherit',
    });
    const stagedSignature = verifyBundle(stagedApp);
    assertStableSignature(stagedSignature.details, stagedSignature.requirement, identity);

    const result = promoteVerifiedBundle({
      stagedApp,
      targetApp,
      copyBundle: (source, destination) => run('/usr/bin/ditto', [source, destination]),
      verifyBundle: app => {
        const signature = verifyBundle(app);
        assertStableSignature(signature.details, signature.requirement, identity);
      },
    });
    console.log(`Signed, verified and installed ${result.targetApp}`);
    if (result.backupApp) console.log(`Previous verified installation preserved at ${result.backupApp}`);
    return result;
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    packageMacLocally();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
