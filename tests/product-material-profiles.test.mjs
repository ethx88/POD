import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { compileCutout } from '../scripts/material-v3/cutout.mjs';
import {
  MATERIAL_PROFILE_NAMES,
  MATERIAL_PROFILES,
} from '../scripts/material-v3/material-profiles.mjs';
import { buildProductTemplate, validateSpec } from '../scripts/product-templates/build.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

const LEGACY_PROFILE_OUTPUTS = Object.freeze({
  cloth: {
    source: '1f2035c0c7f173916a153b85ec774ecd398471552aa21b901cfef3aaabf647dc',
    optical: '6d50591ce8d5d793baefe2359d13283ece244591200bf618bd42ca776169fbcb',
    shadow: 'bd9dcc36e514fdd9be9ceb2c2709d6d6cd8ec0b4e76a32937018897b32a8d80c',
  },
  ceramic: {
    source: '1f2035c0c7f173916a153b85ec774ecd398471552aa21b901cfef3aaabf647dc',
    optical: '7d992f4583ddbd4a336dbcc55ba228fd2294fa867e2cc6ba42165a87989c661d',
    shadow: '69ce1170442b97b6d3e729aefadfd24d6041b0dd63950cfdfa4daf93c24cffdd',
  },
});

test('material registry preserves legacy coefficients and exposes distinct supported profiles', () => {
  assert.deepEqual(MATERIAL_PROFILE_NAMES, [
    'cloth',
    'ceramic',
    'coated-metal',
    'polymer',
    'polymer-dial',
    'paper',
    'canvas',
    'rubber',
  ]);
  assert.deepEqual(MATERIAL_PROFILES.cloth.optical, {
    blurScale: 0.009,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.32,
    detailStrength: 0.7,
    maximumHighlight: 0.09,
    responseBase: 0.95,
    highlightThreshold: 0.91,
    responseHighlightStrength: 0.32,
    detailHighlightStrength: 0.22,
  });
  assert.deepEqual(MATERIAL_PROFILES.ceramic.optical, {
    blurScale: 0.022,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.72,
    detailStrength: 0.28,
    maximumHighlight: 0.075,
    responseBase: 0.92,
    highlightThreshold: 0.94,
    responseHighlightStrength: 0.22,
    detailHighlightStrength: 0.08,
  });

  const opticalFingerprints = new Set(
    MATERIAL_PROFILE_NAMES.map(name => JSON.stringify(MATERIAL_PROFILES[name].optical)),
  );
  assert.equal(opticalFingerprints.size, MATERIAL_PROFILE_NAMES.length);
  assert.equal(MATERIAL_PROFILES.ceramic.shadowType, 'foot');
  assert.equal(MATERIAL_PROFILES['coated-metal'].shadowType, 'foot');
  for (const name of ['cloth', 'polymer', 'paper', 'canvas', 'rubber']) {
    assert.equal(MATERIAL_PROFILES[name].shadowType, 'flat');
  }
});

test('product template spec validation accepts every registered material profile', () => {
  for (const materialType of MATERIAL_PROFILE_NAMES) {
    const spec = validateSpec({
      version: 1,
      kind: `fixture-${materialType}`,
      materialType,
      views: {
        front: { source: 'fixture-front.png' },
        back: { source: 'fixture-back.png' },
      },
    });
    assert.equal(spec.materialType, materialType);
  }
  assert.throws(
    () => validateSpec({
      version: 1,
      kind: 'fixture-unknown',
      materialType: 'unknown',
      views: {
        front: { source: 'fixture-front.png' },
        back: { source: 'fixture-back.png' },
      },
    }),
    /spec\.materialType must be one of:/,
  );

  const overridden = validateSpec({
    version: 1,
    kind: 'fixture-overrides',
    materialType: 'ceramic',
    stage: { shadowType: 'flat' },
    views: {
      front: { source: 'fixture-front.png', shadowType: 'none' },
      back: { source: 'fixture-back.png', materialType: 'rubber' },
    },
  });
  assert.equal(overridden.stage.shadowType, 'flat');
  assert.equal(overridden.views.front.shadowType, 'none');
  assert.equal(overridden.views.back.materialType, 'rubber');
  assert.throws(
    () => validateSpec({
      version: 1,
      kind: 'fixture-invalid-shadow',
      materialType: 'ceramic',
      stage: { shadowType: 'floating' },
      views: {
        front: { source: 'fixture-front.png' },
        back: { source: 'fixture-back.png' },
      },
    }),
    /spec\.stage\.shadowType must be one of:/,
  );
  assert.throws(
    () => validateSpec({
      version: 1,
      kind: 'fixture-invalid-view-material',
      materialType: 'ceramic',
      views: {
        front: { source: 'fixture-front.png', materialType: 'glass' },
        back: { source: 'fixture-back.png' },
      },
    }),
    /spec\.views\.front\.materialType must be one of:/,
  );
});

test('compiler keeps legacy bytes and gives coated metal neutral optics without changing coverage', async t => {
  const root = await fs.mkdtemp(path.join(repoRoot, 'artifacts/product-material-profiles-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'fixture.png');
  await fs.writeFile(sourcePath, await createFixture());

  const results = {};
  for (const materialType of ['cloth', 'ceramic', 'coated-metal']) {
    const outputDir = path.join(root, materialType);
    results[materialType] = await compileCutout({
      sourcePath,
      outputDir,
      stageSize: 320,
      occupancy: 0.82,
      materialType,
      colors: { white: '#FFFFFF' },
    });
  }
  results['ceramic-none'] = await compileCutout({
    sourcePath,
    outputDir: path.join(root, 'ceramic-none'),
    stageSize: 320,
    occupancy: 0.82,
    materialType: 'ceramic',
    shadowType: 'none',
    colors: { white: '#FFFFFF' },
  });

  for (const materialType of ['cloth', 'ceramic']) {
    for (const layer of ['source', 'optical', 'shadow']) {
      assert.equal(
        results[materialType].outputs[layer].sha256,
        LEGACY_PROFILE_OUTPUTS[materialType][layer],
        `${materialType} ${layer} bytes changed`,
      );
    }
  }

  assert.equal(results.cloth.outputs.source.sha256, results['coated-metal'].outputs.source.sha256);
  assert.notEqual(results.cloth.outputs.optical.sha256, results['coated-metal'].outputs.optical.sha256);
  assert.notEqual(results.ceramic.outputs.optical.sha256, results['coated-metal'].outputs.optical.sha256);
  assert.equal(results.ceramic.outputs.shadow.sha256, results['coated-metal'].outputs.shadow.sha256);
  assert.equal(results.cloth.material.shadowType, 'flat');
  assert.equal(results.ceramic.material.shadowType, 'foot');
  assert.equal(results['ceramic-none'].material.shadowType, 'none');

  const noShadow = await readRaw(path.join(root, 'ceramic-none/shadow.png'));
  assert.ok(noShadow.every(channel => channel === 0));

  const [coverage, optical] = await Promise.all([
    readRaw(path.join(root, 'coated-metal/source.png')),
    readRaw(path.join(root, 'coated-metal/optical.png')),
  ]);
  let coveredPixels = 0;
  let varyingOpticalPixels = 0;
  const opticalValues = new Set();
  for (let offset = 0; offset < coverage.length; offset += 4) {
    assert.equal(optical[offset], optical[offset + 1]);
    assert.equal(optical[offset], optical[offset + 2]);
    if (coverage[offset + 3] === 0) {
      assert.deepEqual([...optical.subarray(offset, offset + 4)], [0, 0, 0, 0]);
      continue;
    }
    coveredPixels += 1;
    if (optical[offset + 3] > 0) {
      varyingOpticalPixels += 1;
      opticalValues.add(`${optical[offset]}:${optical[offset + 3]}`);
    }
  }
  assert.ok(coveredPixels > 10_000);
  assert.ok(varyingOpticalPixels > 5_000);
  assert.ok(opticalValues.size > 20);
});

test('product template build records effective per-view material and shadow overrides', async t => {
  const fixtureRoot = await fs.mkdtemp(path.join(repoRoot, 'artifacts/product-profile-spec-'));
  const outputRoot = await fs.mkdtemp(path.join(repoRoot, 'artifacts/product-templates/profile-overrides-'));
  t.after(() => Promise.all([
    fs.rm(fixtureRoot, { recursive: true, force: true }),
    fs.rm(outputRoot, { recursive: true, force: true }),
  ]));

  const sourcePath = path.join(fixtureRoot, 'fixture.png');
  const specPath = path.join(fixtureRoot, 'spec.json');
  await fs.writeFile(sourcePath, await createFixture());
  await fs.writeFile(specPath, JSON.stringify({
    version: 1,
    kind: 'profile-overrides',
    materialType: 'ceramic',
    stage: { stageSize: 320, occupancy: 0.82, shadowType: 'flat' },
    views: {
      front: {
        source: path.relative(repoRoot, sourcePath),
        shadowType: 'none',
      },
      back: {
        source: path.relative(repoRoot, sourcePath),
        materialType: 'rubber',
      },
    },
  }, null, 2));

  const { manifest } = await buildProductTemplate({
    specPath: path.relative(repoRoot, specPath),
    outputDir: path.relative(repoRoot, outputRoot),
  });
  assert.equal(manifest.views.front.materialType, 'ceramic');
  assert.equal(manifest.views.front.shadowType, 'none');
  assert.equal(manifest.views.back.materialType, 'rubber');
  assert.equal(manifest.views.back.shadowType, 'flat');

  const [frontCompilerManifest, backCompilerManifest] = await Promise.all([
    readJson(path.join(outputRoot, 'front/manifest.json')),
    readJson(path.join(outputRoot, 'back/manifest.json')),
  ]);
  assert.equal(frontCompilerManifest.material.materialType, 'ceramic');
  assert.equal(frontCompilerManifest.material.shadowType, 'none');
  assert.equal(backCompilerManifest.material.materialType, 'rubber');
  assert.equal(backCompilerManifest.material.shadowType, 'flat');
});

async function createFixture() {
  const width = 400;
  const height = 400;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 55; y <= 344; y += 1) {
    for (let x = 65; x <= 334; x += 1) {
      const dx = (x - 199.5) / 135;
      const dy = (y - 199.5) / 145;
      const distance = dx * dx + dy * dy;
      if (distance > 1) continue;
      const offset = (y * width + x) * 4;
      const texture = Math.round(104 + 38 * (1 - distance) + 12 * Math.sin(x / 9) * Math.cos(y / 13));
      data[offset] = texture;
      data[offset + 1] = texture + 3;
      data[offset + 2] = texture - 2;
      data[offset + 3] = distance > 0.985 ? 96 : distance > 0.96 ? 192 : 255;
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function readRaw(filename) {
  return sharp(await fs.readFile(filename)).ensureAlpha().raw().toBuffer();
}

async function readJson(filename) {
  return JSON.parse(await fs.readFile(filename, 'utf8'));
}
