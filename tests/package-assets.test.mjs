import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {finished} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {createPackage} from '@electron/asar';
import {PHOTO_PRODUCT_KINDS} from '../shared/product-kinds.mjs';
import {getPackageFiles, verifyArchiveFiles} from '../scripts/qa/package-assets.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const revisionRoot = 'dist/mockup-templates/v4/revisions/pet-bowl-r2';
const revisionFiles = [
  `${revisionRoot}/manifest.json`,
  `${revisionRoot}/pet-bowl.png`,
  ...['material', 'optical', 'shadow', 'source', 'backdrop'].map(layer => `${revisionRoot}/layers/pet-bowl-${layer}.png`),
];

function fixture(t) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-package-assets-'));
  t.after(() => fs.rmSync(temporary, {recursive: true, force: true}));
  const root = path.join(temporary, 'current');
  const staging = path.join(temporary, 'staging');
  const write = (file, bytes) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, bytes);
  };
  write('server/shopify.mjs', 'export const fixture = true;');
  write('dist/assets/current.js', 'export const current = true;');
  write('dist/assets/current.css', 'body {color: black}');
  write('dist/mockup-templates/v4/manifest.json', JSON.stringify({products: Object.fromEntries(PHOTO_PRODUCT_KINDS.map(kind => [kind, {}]))}));
  for (const kind of PHOTO_PRODUCT_KINDS) {
    for (const name of [`${kind}.png`, ...['optical', 'source', 'shadow'].map(layer => `layers/${kind}-${layer}.png`)]) {
      write(`dist/mockup-templates/v4/${name}`, Buffer.from(`legacy fixture ${name}`));
    }
  }
  fs.cpSync(path.join(repository, 'public/mockup-templates/v4/revisions/pet-bowl-r2'), path.join(root, revisionRoot), {recursive: true});
  const files = getPackageFiles(root);
  let sequence = 0;
  return {
    root,
    files,
    async archive(mutate = () => {}) {
      fs.rmSync(staging, {recursive: true, force: true});
      fs.cpSync(root, staging, {recursive: true});
      mutate(staging);
      const archive = path.join(temporary, `fixture-${sequence++}.asar`);
      const output = await createPackage(staging, archive);
      await finished(output);
      return archive;
    },
  };
}

test('package ASAR gate hashes the legacy inventory and all seven pet-bowl revision files', async t => {
  const current = fixture(t);
  assert.deepEqual(current.files.filter(file => file.startsWith(`${revisionRoot}/`)), revisionFiles);
  assert.equal(current.files.filter(file => /^dist\/mockup-templates\/v4\/(?:layers\/)?[^/]+\.png$/.test(file)).length, PHOTO_PRODUCT_KINDS.length * 4);
  const archive = await current.archive();
  for (const platform of ['mac', 'windows']) {
    const result = verifyArchiveFiles({...current, platform, archive});
    assert.equal(result.matched.length, current.files.length);
    assert.deepEqual(result.matched.filter(entry => entry.file.startsWith(`${revisionRoot}/`)).map(entry => entry.file), revisionFiles);
    assert.match(result.asarSha256, /^[a-f0-9]{64}$/);
  }
});

test('package ASAR gate rejects an omitted revision directory, manifest, and each of six rasters', async t => {
  const current = fixture(t);
  for (const missing of [revisionRoot, ...revisionFiles]) {
    await t.test(missing, async () => {
      const archive = await current.archive(staging => fs.rmSync(path.join(staging, missing), {recursive: true}));
      for (const platform of ['mac', 'windows']) {
        assert.throws(() => verifyArchiveFiles({...current, platform, archive}), error => error.message.includes(`${platform}: missing ${missing === revisionRoot ? revisionFiles[0] : missing}`));
      }
    });
  }
});

test('package ASAR gate rejects stale revision manifest and every raster', async t => {
  const current = fixture(t);
  for (const stale of revisionFiles) {
    await t.test(stale, async () => {
      const archive = await current.archive(staging => fs.appendFileSync(path.join(staging, stale), 'stale fixture bytes'));
      for (const platform of ['mac', 'windows']) {
        assert.throws(() => verifyArchiveFiles({...current, platform, archive}), error => error.message.includes(`${platform}: stale ${stale}`));
      }
    });
  }
});

test('package ASAR gate retains stale legacy and rejected asset checks', async t => {
  const current = fixture(t);
  const legacy = 'dist/mockup-templates/v4/pet-bowl.png';
  const stale = await current.archive(staging => fs.appendFileSync(path.join(staging, legacy), 'stale'));
  assert.throws(() => verifyArchiveFiles({...current, platform: 'mac', archive: stale}), /stale dist\/mockup-templates\/v4\/pet-bowl\.png/);
  for (const [file, message] of [
    ['dist/models/fixture.glb', /GLB is still bundled/],
    ['node_modules/three/fixture.js', /Three is still bundled/],
    ['dist/mockup-templates/v3/fixture.png', /rejected template assets are still bundled/],
  ]) {
    const archive = await current.archive(staging => {
      fs.mkdirSync(path.dirname(path.join(staging, file)), {recursive: true});
      fs.writeFileSync(path.join(staging, file), 'rejected fixture');
    });
    assert.throws(() => verifyArchiveFiles({...current, platform: 'mac', archive}), message);
  }
});
