import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProductTemplate } from './build.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outputDir = path.join(repoRoot, 'artifacts/product-templates/qa-tshirt');
await buildProductTemplate({
  specPath: 'scripts/product-templates/specs/tshirt.json',
  outputDir: 'artifacts/product-templates/qa-tshirt',
});

for (const view of ['front', 'back']) {
  for (const layer of ['source.png', 'shadow.png', 'optical.png']) {
    const actual = await fs.readFile(path.join(outputDir, view, layer));
    const expected = await fs.readFile(path.join(repoRoot, 'artifacts/material-v3/compiled/tshirt', view, layer));
    if (!actual.equals(expected)) throw new Error(`${view}/${layer} differs from current compiled T-shirt`);
  }
}

const temporaryRoot = await fs.mkdtemp(path.join(repoRoot, 'artifacts/product-templates/qa-collision-'));
const collisionDir = path.join(temporaryRoot, 'output');
const collisionSpec = path.join(temporaryRoot, 'spec.json');
const sentinelPath = path.join(collisionDir, 'front/source.png');
const sentinelBytes = await fs.readFile(path.join(repoRoot, 'artifacts/material-v3/source/tshirt-front.png'));
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
await fs.mkdir(path.dirname(sentinelPath), { recursive: true });
await fs.writeFile(sentinelPath, sentinelBytes);
await fs.writeFile(collisionSpec, JSON.stringify({
  version: 1,
  kind: 'qa-collision',
  materialType: 'cloth',
  views: {
    front: { source: path.relative(repoRoot, sentinelPath) },
    back: { source: 'artifacts/material-v3/source/tshirt-back.png' },
  },
}, null, 2) + '\n');
let rejected = false;
try {
  await buildProductTemplate({
    specPath: path.relative(repoRoot, collisionSpec),
    outputDir: path.relative(repoRoot, collisionDir),
  });
} catch (error) {
  rejected = /front source must be outside the output directory/.test(String(error));
}
const sentinelAfter = await fs.readFile(sentinelPath);
if (!rejected) throw new Error('Output/source collision was not rejected');
if (digest(sentinelAfter) !== digest(sentinelBytes)) throw new Error('Collision check changed the sentinel source');
await fs.rm(temporaryRoot, { recursive: true, force: true });

console.log(JSON.stringify({
  outputDir: 'artifacts/product-templates/qa-tshirt',
  matchedLayers: 6,
  collisionRejected: true,
  sentinelUnchanged: true,
}));
