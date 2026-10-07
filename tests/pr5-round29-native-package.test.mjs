import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPackageWithOptions } from '@electron/asar';
import { PHOTO_PRODUCT_KINDS } from '../shared/product-kinds.mjs';
import { verifyNativeSnapshotPackage } from '../scripts/qa/verify-native-snapshot-package.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { FileMatcher } = require('app-builder-lib/out/fileMatcher.js');
const config = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8'));
const accepts = new FileMatcher(repo, '/unused', value => value, config.build.files).createFilter();
const runtimeFiles = ['server/native-snapshot.mjs', 'src/lib/product-surfaces.mjs', 'shared/product-kinds.mjs', 'shared/product-print-calibration.mjs', 'shared/print-layout.mjs'];
const assetFiles = ['dist/mockup-templates/v4/manifest.json', ...PHOTO_PRODUCT_KINDS.flatMap(kind => [
  `dist/mockup-templates/v4/${kind}.png`, ...['source', 'shadow', 'optical'].map(layer => `dist/mockup-templates/v4/layers/${kind}-${layer}.png`),
])];

test('electron-builder actual file filter retains every native-v4 asset and rejects legacy templates', async () => {
  for (const file of [...runtimeFiles, ...assetFiles]) {
    const absolute = path.join(repo, file);
    assert.equal(accepts(absolute, await stat(absolute)), true, file);
  }
  for (const file of ['dist/mockup-templates/tshirt.png', 'dist/mockup-templates/tshirt-mask.svg', 'dist/mockup-templates/layers/tshirt-source.png', 'dist/mockup-templates/v3/tshirt.png', 'dist/models/tshirt.glb']) {
    assert.equal(accepts(path.join(repo, file), { isDirectory: () => false }), false, file);
  }
});

test('config-filtered ASAR renders native WebP with packaged Sharp and detects absent assets', async t => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'pod-round29-package-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, 'source'), archive = path.join(temporary, 'app.asar');
  for (const file of [...runtimeFiles, ...assetFiles]) {
    const original = path.join(repo, file);
    assert.ok(accepts(original, await stat(original)), `Packaging config rejected ${file}`);
    await mkdir(path.dirname(path.join(source, file)), { recursive: true });
    await cp(original, path.join(source, file));
  }
  await cp(path.join(repo, 'package.json'), path.join(source, 'package.json'));
  // This scoped archive contains Sharp's actual host dependency tree, not a host node_modules symlink.
  const sharpManifest = JSON.parse(await readFile(path.join(repo, 'node_modules/sharp/package.json'), 'utf8'));
  const names = ['sharp', ...Object.keys(sharpManifest.dependencies), ...Object.keys(sharpManifest.optionalDependencies).filter(name => name.endsWith(`-${process.platform}-${process.arch}`))];
  for (const name of names) {
    await mkdir(path.dirname(path.join(source, 'node_modules', name)), { recursive: true });
    await cp(path.join(repo, 'node_modules', name), path.join(source, 'node_modules', name), { recursive: true, dereference: true });
  }
  assert.ok(config.build.asarUnpack.includes('node_modules/**/*'));
  await createPackageWithOptions(source, archive, { unpack: '**/node_modules/**/*' });
  const evidence = await verifyNativeSnapshotPackage(archive);
  assert.equal(evidence.assets.length, assetFiles.length);
  assert.equal(evidence.renders.length, 10);
  assert.equal(evidence.missingAssetRejected, true);
});
