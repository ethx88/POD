import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {listPackage, extractFile} from '@electron/asar';
import {PHOTO_PRODUCT_KINDS} from '../../shared/product-kinds.mjs';

const root = process.cwd();
const release = path.join(root, 'release-2d');
const app = path.join(release, 'mac-arm64/POD Studio.app');
const macAsar = path.join(app, 'Contents/Resources/app.asar');
const winAsar = path.join(release, 'win-unpacked/resources/app.asar');
const zip = path.join(release, 'POD Studio-0.1.0-win.zip');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const photoKinds = [...PHOTO_PRODUCT_KINDS];
assert.equal(photoKinds.length, 20, 'Package inventory must cover exactly 20 photo product kinds');
const manifest = JSON.parse(fs.readFileSync('dist/mockup-templates/v4/manifest.json', 'utf8'));
assert.deepEqual(Object.keys(manifest.products).sort(), [...photoKinds].sort(), 'Packaged manifest product inventory drifted from the registry');
const files = [
  'server/shopify.mjs',
  ...fs.readdirSync('dist/assets').filter(f => /\.(js|css)$/.test(f)).map(f => `dist/assets/${f}`),
  'dist/mockup-templates/v4/manifest.json',
  ...photoKinds.flatMap(kind => [`dist/mockup-templates/v4/${kind}.png`, ...['optical', 'source', 'shadow'].map(layer => `dist/mockup-templates/v4/layers/${kind}-${layer}.png`)]),
];
const archives = {};
for (const [platform, archive] of [['mac', macAsar], ['windows', winAsar]]) {
  const entries = listPackage(archive);
  assert.ok(!entries.some(name => /\.glb$/i.test(name)), `${platform}: GLB is still bundled`);
  assert.ok(!entries.some(name => /\/node_modules\/three\//.test(name)), `${platform}: Three is still bundled`);
  assert.ok(!entries.some(name => /dist\/mockup-templates\/(?:v3\/|layers\/|[^/]+\.(?:png|svg)$)/.test(name)), `${platform}: rejected template assets are still bundled`);
  const matched = [];
  for (const file of files) {
    const actual = extractFile(archive, file);
    assert.equal(hash(actual), hash(fs.readFileSync(file)), `${platform}: stale ${file}`);
    matched.push({file, sha256: hash(actual)});
  }
  archives[platform] = {asarSha256: hash(fs.readFileSync(archive)), matched};
}
const names = execFileSync('unzip', ['-Z1', zip], {encoding: 'utf8', maxBuffer: 16e6}).split('\n');
for (const component of ['@img/sharp-win32-x64/', '@openai/codex-win32-x64/', '@anthropic-ai/claude-agent-sdk-win32-x64/']) {
  assert.ok(names.some(name => name.includes(component)), `Missing Windows native component: ${component}`);
}
assert.ok(!names.some(name => /node_modules\/(?:@img|@openai|@anthropic-ai)\/[^/]+-(?:darwin|linux)-/.test(name)), 'Foreign native platform in Windows ZIP');
const zipAsarHash = await new Promise((resolve, reject) => {
  const child = spawn('unzip', ['-p', zip, 'resources/app.asar']);
  const digest = crypto.createHash('sha256');
  child.stdout.on('data', data => digest.update(data));
  child.on('error', reject);
  child.on('close', code => code === 0 ? resolve(digest.digest('hex')) : reject(new Error('Cannot verify zipped app.asar')));
});
assert.equal(zipAsarHash, archives.windows.asarSha256, 'Windows ZIP contains a stale app.asar');
execFileSync('codesign', ['--verify', '--deep', '--strict', app], {stdio: 'pipe'});
const evidence = {date: new Date().toISOString(), archives, macSignatureVerified: true, windows: {path: zip, bytes: fs.statSync(zip).size, asarMatchesZip: true, nativeComponentsVerified: true, runtimeTested: false}};
fs.writeFileSync('artifacts/material-v3/package-evidence.json', JSON.stringify(evidence, null, 2));
console.log(`Verified ${files.length} current files in both packages, Windows native components, ZIP contents and macOS signature.`);
