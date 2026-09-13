import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { compileCutout } from './cutout.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceDir = path.join(repoRoot, 'artifacts/material-v3/source');
const compiledDir = path.join(repoRoot, 'artifacts/material-v3/compiled/mug');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const relative = value => path.relative(repoRoot, value);
const views = {};

for (const view of ['front', 'back']) {
  const sourcePath = path.join(sourceDir, `mug-satin-${view}.png`);
  const sourceBytes = await fs.readFile(sourcePath);
  const metadata = await sharp(sourceBytes).metadata();
  if (metadata.width !== 1254 || metadata.height !== 1254 || metadata.channels !== 4 || !metadata.hasAlpha) {
    throw new Error(`Mug ${view} source must be a 1254x1254 RGBA image`);
  }
  const outputDir = path.join(compiledDir, view);
  const manifest = await compileCutout({
    sourcePath,
    outputDir,
    occupancy: 0.82,
    materialType: 'ceramic',
  });
  views[view] = {
    sourcePath: relative(sourcePath),
    sourceSha256: sha256(sourceBytes),
    rgbaSha256: sha256(await sharp(sourceBytes).ensureAlpha().raw().toBuffer()),
    compiledPath: relative(outputDir),
    stage: manifest.stage,
    whiteReference: manifest.material.whiteReference,
    materialSha256: manifest.outputs.material.sha256,
  };
}

const report = {
  version: 1,
  compiler: 'scripts/material-v3/cutout.mjs',
  materialType: 'ceramic',
  occupancy: 0.82,
  coordinateSpace: 'normalized-stage-1024',
  printGuidance: {
    front: { quad: { left: 0.18, top: 0.28, right: 0.58, bottom: 0.73 } },
    back: { quad: { left: 0.43, top: 0.28, right: 0.83, bottom: 0.73 } },
  },
  views,
};
await fs.mkdir(compiledDir, { recursive: true });
await fs.writeFile(path.join(compiledDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ reportPath: relative(path.join(compiledDir, 'report.json')), views: Object.keys(views) }));
