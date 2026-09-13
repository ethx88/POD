import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { compileCutout } from './cutout.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceDir = path.join(repoRoot, 'artifacts/material-v3/source');
const compiledDir = path.join(repoRoot, 'artifacts/material-v3/compiled');
const reportPath = path.join(compiledDir, 'report.json');
const defaultTshirtSource = path.join(sourceDir, 'tshirt-front.png');
const option = name => process.argv.find(argument => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const tshirtSource = option('tshirt-front') ?? defaultTshirtSource;
const selected = option('only')?.split(',').filter(Boolean);
const shouldCompile = id => !selected || selected.includes(id);

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const relative = value => path.relative(repoRoot, value);
const previousReport = JSON.parse(await fs.readFile(reportPath, 'utf8').catch(() => '{}'));
const report = {
  version: 1,
  compiler: 'scripts/material-v3/cutout.mjs',
  occupancy: 0.82,
  coordinateSpace: 'normalized-stage-1024',
  printGuidance: {
    tshirt: {
      front: { quad: { left: 0.32, top: 0.29, right: 0.68, bottom: 0.72 } },
      back: { quad: { left: 0.32, top: 0.27, right: 0.68, bottom: 0.72 } },
    },
    sweatshirt: {
      front: { quad: { left: 0.32, top: 0.26, right: 0.68, bottom: 0.72 } },
      back: { quad: { left: 0.32, top: 0.24, right: 0.68, bottom: 0.72 } },
    },
    hoodie: {
      front: {
        quad: { left: 0.31, top: 0.35, right: 0.69, bottom: 0.60 },
        note: 'Cordless source; the centered chest area is unobstructed above the pocket.',
        obstructions: [
          { name: 'pocket', left: 0.308, top: 0.608, right: 0.696, bottom: 0.835 },
        ],
      },
      back: { quad: { left: 0.31, top: 0.36, right: 0.69, bottom: 0.77 } },
    },
    tote: {
      front: { quad: { left: 0.30, top: 0.43, right: 0.70, bottom: 0.79 } },
      back: { quad: { left: 0.30, top: 0.43, right: 0.70, bottom: 0.79 } },
    },
  },
  sources: previousReport.sources ?? {},
};

await fs.mkdir(sourceDir, { recursive: true });
await fs.mkdir(compiledDir, { recursive: true });

const diptychs = [
  { kind: 'sweatshirt', sourceName: 'sweatshirt', cropName: 'sweatshirt' },
  { kind: 'tote', sourceName: 'tote', cropName: 'tote' },
];
for (const { kind, sourceName, cropName } of diptychs) {
  if (!shouldCompile(`${kind}-front`) && !shouldCompile(`${kind}-back`)) continue;
  const originalPath = path.join(sourceDir, `${sourceName}.png`);
  const originalBytes = await fs.readFile(originalPath);
  const metadata = await sharp(originalBytes).metadata();
  if (metadata.width !== 1774 || metadata.height !== 887 || metadata.channels !== 4 || !metadata.hasAlpha) {
    throw new Error(`${kind}.png must be a 1774x887 RGBA diptych`);
  }
  const entry = {
    original: {
      path: relative(originalPath),
      sha256: sha256(originalBytes),
      width: metadata.width,
      height: metadata.height,
    },
    views: report.sources[kind]?.views ?? {},
  };
  for (const [view, left] of [['front', 0], ['back', 887]]) {
    if (!shouldCompile(`${kind}-${view}`)) continue;
    const crop = { left, top: 0, width: 887, height: 887 };
    const originalRgba = await sharp(originalBytes).extract(crop).ensureAlpha().raw().toBuffer();
    const croppedBytes = await sharp(originalBytes)
      .extract(crop)
      .png({ compressionLevel: 9 })
      .toBuffer();
    const croppedPath = path.join(sourceDir, `${cropName}-${view}.png`);
    await fs.writeFile(croppedPath, croppedBytes);
    const writtenRgba = await sharp(croppedBytes).ensureAlpha().raw().toBuffer();
    if (!originalRgba.equals(writtenRgba)) throw new Error(`${kind} ${view} crop changed RGBA pixels`);
    const outputDir = path.join(compiledDir, kind, view);
    const manifest = await compileCutout({ sourcePath: croppedPath, outputDir, occupancy: 0.82 });
    entry.views[view] = {
      crop,
      sourcePath: relative(croppedPath),
      sourceSha256: sha256(croppedBytes),
      rgbaSha256: sha256(writtenRgba),
      compiledPath: relative(outputDir),
      stage: manifest.stage,
      whiteReference: manifest.material.whiteReference,
      materialSha256: manifest.outputs.material.sha256,
    };
  }
  report.sources[kind] = entry;
}

for (const view of ['front', 'back']) {
  if (!shouldCompile(`hoodie-${view}`)) continue;
  const sourcePath = path.join(sourceDir, `hoodie-cordless-v2-${view}.png`);
  const sourceBytes = await fs.readFile(sourcePath);
  const metadata = await sharp(sourceBytes).metadata();
  if (metadata.width !== 1254 || metadata.height !== 1254 || metadata.channels !== 4 || !metadata.hasAlpha) {
    throw new Error(`Hoodie ${view} source must be a 1254x1254 RGBA image`);
  }
  const outputDir = path.join(compiledDir, 'hoodie', view);
  const manifest = await compileCutout({ sourcePath, outputDir, occupancy: 0.82 });
  report.sources.hoodie = report.sources.hoodie ?? { views: {} };
  report.sources.hoodie.original = undefined;
  report.sources.hoodie.views[view] = {
    crop: { left: 0, top: 0, width: metadata.width, height: metadata.height },
    originalPath: relative(sourcePath),
    originalSha256: sha256(sourceBytes),
    sourcePath: relative(sourcePath),
    sourceSha256: sha256(sourceBytes),
    rgbaSha256: sha256(await sharp(sourceBytes).ensureAlpha().raw().toBuffer()),
    compiledPath: relative(outputDir),
    stage: manifest.stage,
    whiteReference: manifest.material.whiteReference,
    materialSha256: manifest.outputs.material.sha256,
  };
}

if (shouldCompile('tshirt-front')) {
  const tshirtBytes = await fs.readFile(tshirtSource);
  const tshirtMetadata = await sharp(tshirtBytes).metadata();
  if (!tshirtMetadata.hasAlpha || tshirtMetadata.channels !== 4 || !tshirtMetadata.width || !tshirtMetadata.height) {
    throw new Error('T-shirt front source must be RGBA');
  }
  const tshirtCroppedPath = path.join(sourceDir, 'tshirt-front.png');
  if (path.resolve(tshirtSource) !== path.resolve(tshirtCroppedPath)) {
    await fs.writeFile(tshirtCroppedPath, tshirtBytes);
  }
  const tshirtOutputDir = path.join(compiledDir, 'tshirt', 'front');
  const tshirtManifest = await compileCutout({ sourcePath: tshirtCroppedPath, outputDir: tshirtOutputDir, occupancy: 0.82 });
  report.sources.tshirt = report.sources.tshirt ?? { views: {} };
  report.sources.tshirt.original = {
    path: path.resolve(tshirtSource),
    sha256: sha256(tshirtBytes),
    width: tshirtMetadata.width,
    height: tshirtMetadata.height,
  };
  report.sources.tshirt.views.front = {
    crop: { left: 0, top: 0, width: tshirtMetadata.width, height: tshirtMetadata.height },
    originalPath: path.resolve(tshirtSource),
    originalSha256: sha256(tshirtBytes),
    sourcePath: relative(tshirtCroppedPath),
    sourceSha256: sha256(tshirtBytes),
    rgbaSha256: sha256(await sharp(tshirtBytes).ensureAlpha().raw().toBuffer()),
    compiledPath: relative(tshirtOutputDir),
    stage: tshirtManifest.stage,
    whiteReference: tshirtManifest.material.whiteReference,
    materialSha256: tshirtManifest.outputs.material.sha256,
  };
}

if (shouldCompile('tshirt-back')) {
  const backPath = path.join(sourceDir, 'tshirt-back.png');
  const backBytes = await fs.readFile(backPath);
  const backMetadata = await sharp(backBytes).metadata();
  if (!backMetadata.hasAlpha || backMetadata.channels !== 4 || !backMetadata.width || !backMetadata.height) {
    throw new Error('T-shirt back source must be RGBA');
  }
  const outputDir = path.join(compiledDir, 'tshirt', 'back');
  const manifest = await compileCutout({ sourcePath: backPath, outputDir, occupancy: 0.82 });
  report.sources.tshirt = report.sources.tshirt ?? { views: {} };
  report.sources.tshirt.views.back = {
    crop: { left: 0, top: 0, width: backMetadata.width, height: backMetadata.height },
    originalPath: relative(backPath),
    originalSha256: sha256(backBytes),
    sourcePath: relative(backPath),
    sourceSha256: sha256(backBytes),
    rgbaSha256: sha256(await sharp(backBytes).ensureAlpha().raw().toBuffer()),
    compiledPath: relative(outputDir),
    stage: manifest.stage,
    whiteReference: manifest.material.whiteReference,
    materialSha256: manifest.outputs.material.sha256,
  };
}

await fs.writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ reportPath: relative(reportPath), products: Object.keys(report.sources) }));
