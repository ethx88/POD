import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {listPackage, extractFile} from '@electron/asar';
import {PHOTO_PRODUCT_KINDS} from '../../shared/product-kinds.mjs';

const hash = data => crypto.createHash('sha256').update(data).digest('hex');

export function getPackageFiles(root = process.cwd()) {
  const photoKinds = [...PHOTO_PRODUCT_KINDS];
  assert.equal(photoKinds.length, 50);
  assert.equal(new Set(photoKinds).size, photoKinds.length, 'Photo kinds must be unique');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'dist/mockup-templates/v4/manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.products).sort(), [...photoKinds].sort(), 'Packaged manifest product inventory drifted from the registry');
  const revisionRoot = 'dist/mockup-templates/v4/revisions/pet-bowl-r2';
  return [
    'server/shopify.mjs',
    ...fs.readdirSync(path.join(root, 'dist/assets')).filter(f => /\.(js|css)$/.test(f)).map(f => `dist/assets/${f}`),
    'dist/mockup-templates/v4/manifest.json',
    ...photoKinds.flatMap(kind => [`dist/mockup-templates/v4/${kind}.png`, ...['optical', 'source', 'shadow'].map(layer => `dist/mockup-templates/v4/layers/${kind}-${layer}.png`)]),
    `${revisionRoot}/manifest.json`,
    `${revisionRoot}/pet-bowl.png`,
    ...['material', 'optical', 'shadow', 'source', 'backdrop'].map(layer => `${revisionRoot}/layers/pet-bowl-${layer}.png`),
  ];
}

export function verifyArchiveFiles({root = process.cwd(), platform, archive, files = getPackageFiles(root)}) {
  const entries = listPackage(archive).map(entry => entry.split(path.sep).join('/'));
  assert.ok(!entries.some(name => /\.glb$/i.test(name)), `${platform}: GLB is still bundled`);
  assert.ok(!entries.some(name => /\/node_modules\/three\//.test(name)), `${platform}: Three is still bundled`);
  assert.ok(!entries.some(name => /dist\/mockup-templates\/(?:v3\/|layers\/|[^/]+\.(?:png|svg)$)/.test(name)), `${platform}: rejected template assets are still bundled`);
  const matched = [];
  for (const file of files) {
    assert.ok(entries.includes(`/${file}`), `${platform}: missing ${file}`);
    const actual = extractFile(archive, path.normalize(file));
    assert.equal(hash(actual), hash(fs.readFileSync(path.join(root, file))), `${platform}: stale ${file}`);
    matched.push({file, sha256: hash(actual)});
  }
  return {asarSha256: hash(fs.readFileSync(archive)), matched};
}
