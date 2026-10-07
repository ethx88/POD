import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { publishProductTemplate } from '../scripts/product-templates/publish.mjs';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

test('publisher creates an immutable asset revision without replacing legacy files', async t => {
  const fixture = await createRepositoryFixture();
  t.after(() => fs.rm(fixture.repoRoot, {recursive:true, force:true}));
  const oldManifest = await fs.readFile(fixture.publicManifestPath);
  const oldSentinel = await fs.readFile(fixture.sentinelPath);
  const args = {manifestPath:fixture.productManifestRelative, reviewed:true, repoRoot:fixture.repoRoot, assetRevision:'fixture-r2'};
  const result = await publishProductTemplate(args);
  assert.equal(result.assetRevision, 'fixture-r2');
  assert.deepEqual(await fs.readFile(fixture.publicManifestPath), oldManifest);
  assert.deepEqual(await fs.readFile(fixture.sentinelPath), oldSentinel);
  const revisionRoot = path.join(fixture.publicRoot, 'revisions/fixture-r2');
  const manifest = await readJson(path.join(revisionRoot, 'manifest.json'));
  for (const file of Object.values(manifest.products['fixture-product'].files)) assert.equal(sha256(await fs.readFile(path.join(revisionRoot, file.file))), file.sha256);
  const before = await snapshotTree(revisionRoot);
  await assert.rejects(publishProductTemplate(args), /Immutable asset revision already exists/);
  assert.deepEqual(await snapshotTree(revisionRoot), before);
  await assert.rejects(publishProductTemplate({...args,assetRevision:'../escape'}), /Invalid immutable asset revision/);
});

test('publisher merges one reviewed kind and preserves existing products', async t => {
  const fixture = await createRepositoryFixture();
  t.after(() => fs.rm(fixture.repoRoot, { recursive: true, force: true }));
  const publicManifestBefore = await readJson(fixture.publicManifestPath);
  const sentinelBefore = await fs.readFile(fixture.sentinelPath);

  const result = await publishProductTemplate({
    manifestPath: fixture.productManifestRelative,
    reviewed: true,
    repoRoot: fixture.repoRoot,
  });
  assert.equal(result.kind, 'fixture-product');
  assert.equal(result.replaced, false);

  const published = await readJson(fixture.publicManifestPath);
  assert.deepEqual(published.products.existing, publicManifestBefore.products.existing);
  assert.deepEqual(await fs.readFile(fixture.sentinelPath), sentinelBefore);
  const entry = published.products['fixture-product'];
  assert.ok(entry);
  assert.equal(entry.template.manifestPath, fixture.productManifestRelative);
  assert.equal(entry.template.manifestSha256, sha256(await fs.readFile(fixture.productManifestPath)));

  for (const file of Object.values(entry.files)) {
    const bytes = await fs.readFile(path.join(fixture.publicRoot, file.file));
    assert.equal(sha256(bytes), file.sha256);
    const metadata = await sharp(bytes).metadata();
    assert.equal(metadata.width, 2048);
    assert.equal(metadata.height, 1024);
  }

  const manifestAfterFirstPublish = await fs.readFile(fixture.publicManifestPath);
  const photoAfterFirstPublish = await fs.readFile(path.join(fixture.publicRoot, 'fixture-product.png'));
  await assert.rejects(
    publishProductTemplate({
      manifestPath: fixture.productManifestRelative,
      reviewed: true,
      repoRoot: fixture.repoRoot,
    }),
    /already exists.*immutable template replacement/,
  );
  assert.deepEqual(await fs.readFile(fixture.publicManifestPath), manifestAfterFirstPublish);
  assert.deepEqual(await fs.readFile(path.join(fixture.publicRoot, 'fixture-product.png')), photoAfterFirstPublish);

  await replaceCompiledOptical(fixture, 'front', { r: 210, g: 210, b: 210, alpha: 0.62 });
  const beforeReplacement = await snapshotTree(fixture.publicRoot);
  await assert.rejects(publishProductTemplate({
    manifestPath: fixture.productManifestRelative,
    reviewed: true,
    replace: true,
    repoRoot: fixture.repoRoot,
  }), /immutable template replacement is not supported/);
  assert.deepEqual(await snapshotTree(fixture.publicRoot), beforeReplacement);

});

test('publisher requires reviewed confirmation before reading or writing artifacts', async t => {
  const fixture = await createRepositoryFixture();
  t.after(() => fs.rm(fixture.repoRoot, { recursive: true, force: true }));
  const before = await fs.readFile(fixture.publicManifestPath);
  await assert.rejects(
    publishProductTemplate({
      manifestPath: fixture.productManifestRelative,
      repoRoot: fixture.repoRoot,
    }),
    /explicit --reviewed confirmation/,
  );
  assert.deepEqual(await fs.readFile(fixture.publicManifestPath), before);
});

test('publisher rejects a hash mismatch without changing public files', async t => {
  const fixture = await createRepositoryFixture();
  t.after(() => fs.rm(fixture.repoRoot, { recursive: true, force: true }));
  const beforeManifest = await fs.readFile(fixture.publicManifestPath);
  const beforeFiles = await listFiles(fixture.publicRoot);
  await fs.writeFile(
    path.join(fixture.repoRoot, 'artifacts/product-templates/fixture-product/front/optical.png'),
    await createPng({ r: 199, g: 199, b: 199, alpha: 0.45 }),
  );

  await assert.rejects(
    publishProductTemplate({
      manifestPath: fixture.productManifestRelative,
      reviewed: true,
      repoRoot: fixture.repoRoot,
    }),
    /front optical\.png SHA-256 mismatch/,
  );
  assert.deepEqual(await fs.readFile(fixture.publicManifestPath), beforeManifest);
  assert.deepEqual(await listFiles(fixture.publicRoot), beforeFiles);
});

test('publisher rolls back promoted rasters when the final manifest rename fails', async t => {
  const fixture = await createRepositoryFixture();
  t.after(() => fs.rm(fixture.repoRoot, { recursive: true, force: true }));
  await replaceCompiledOptical(fixture, 'front', { r: 210, g: 210, b: 210, alpha: 0.62 });
  const before = await snapshotTree(fixture.publicRoot);
  let renameCount = 0;

  await assert.rejects(
    publishProductTemplate({
      manifestPath: fixture.productManifestRelative,
      reviewed: true,
      repoRoot: fixture.repoRoot,
      renameFile: async (from, to) => {
        renameCount += 1;
        if (renameCount === 7) throw new Error('injected manifest rename failure');
        await fs.rename(from, to);
      },
    }),
    /injected manifest rename failure/,
  );
  assert.equal(renameCount, 7);
  assert.deepEqual(await snapshotTree(fixture.publicRoot), before);
});

async function createRepositoryFixture() {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-template-publish-'));
  const publicRoot = path.join(repoRoot, 'public/mockup-templates/v4');
  const sourceRoot = path.join(repoRoot, 'assets/product-sources/fixture-product');
  const productRoot = path.join(repoRoot, 'artifacts/product-templates/fixture-product');
  await Promise.all([
    fs.mkdir(path.join(publicRoot, 'layers'), { recursive: true }),
    fs.mkdir(sourceRoot, { recursive: true }),
    fs.mkdir(productRoot, { recursive: true }),
  ]);

  const sentinelPath = path.join(publicRoot, 'existing.png');
  await fs.writeFile(sentinelPath, Buffer.from('existing product bytes'));
  const publicManifestPath = path.join(publicRoot, 'manifest.json');
  await writeJson(publicManifestPath, {
    version: 4,
    revision: 'native-alpha-v4',
    colorIndependent: true,
    backgroundIndependent: true,
    base: 'separate-background-and-product-color',
    coverage: 'native-source-alpha',
    products: {
      existing: {
        files: { photo: { file: 'existing.png', sha256: sha256(await fs.readFile(sentinelPath)) } },
        views: { preserved: true },
      },
    },
  });

  const productViews = {};
  for (const [viewIndex, view] of ['front', 'back'].entries()) {
    const sourceBytes = await createPng({
      width: 64,
      height: 80,
      r: 80 + viewIndex * 20,
      g: 90,
      b: 100,
      alpha: 0.8,
    });
    const sourcePath = path.join(sourceRoot, `${view}.png`);
    await fs.writeFile(sourcePath, sourceBytes);
    const outputDir = path.join(productRoot, view);
    await fs.mkdir(outputDir, { recursive: true });

    const definitions = {
      source: ['source.png', { r: 90 + viewIndex * 10, g: 100, b: 110, alpha: 0.75 }],
      optical: ['optical.png', { r: 128, g: 128, b: 128, alpha: 0.28 + viewIndex * 0.04 }],
      shadow: ['shadow.png', { r: 0, g: 0, b: 0, alpha: 0.18 + viewIndex * 0.03 }],
      masterWhite: ['master-white.png', { r: 238, g: 238, b: 238, alpha: 1 }],
      material: ['material.png', { r: 150, g: 150, b: 150, alpha: 0.42 }],
      backdrop: ['backdrop.png', { r: 232, g: 230, b: 227, alpha: 1 }],
    };
    const outputs = {};
    for (const [key, [filename, color]] of Object.entries(definitions)) {
      const bytes = await createPng(color);
      await fs.writeFile(path.join(outputDir, filename), bytes);
      outputs[key] = { bytes: bytes.length, sha256: sha256(bytes) };
    }
    const sourceRelative = relative(repoRoot, sourcePath);
    const outputRelative = relative(repoRoot, outputDir);
    const compilerManifest = {
      version: 3,
      compiler: 'native-alpha-cutout',
      sourcePath: sourceRelative,
      sourceSha256: sha256(sourceBytes),
      source: { width: 64, height: 80 },
      stage: { width: 1024, height: 1024 },
      material: { materialType: 'cloth', shadowType: 'flat' },
      outputs,
    };
    await writeJson(path.join(outputDir, 'manifest.json'), compilerManifest);
    productViews[view] = {
      original: {
        path: sourceRelative,
        sha256: sha256(sourceBytes),
        width: 64,
        height: 80,
      },
      crop: null,
      compileSource: { path: sourceRelative, sha256: sha256(sourceBytes) },
      outputDir: outputRelative,
      stage: { width: 1024, height: 1024 },
      layers: {
        source: outputs.source,
        optical: outputs.optical,
        shadow: outputs.shadow,
      },
    };
  }

  const productManifestPath = path.join(productRoot, 'manifest.json');
  await writeJson(productManifestPath, {
    version: 1,
    kind: 'fixture-product',
    materialType: 'cloth',
    compiler: 'scripts/material-v3/cutout.mjs',
    publish: false,
    views: productViews,
  });
  return {
    repoRoot,
    publicRoot,
    publicManifestPath,
    sentinelPath,
    productManifestPath,
    productManifestRelative: relative(repoRoot, productManifestPath),
  };
}

async function replaceCompiledOptical(fixture, view, color) {
  const outputDir = path.join(fixture.repoRoot, `artifacts/product-templates/fixture-product/${view}`);
  const opticalPath = path.join(outputDir, 'optical.png');
  const bytes = await createPng(color);
  await fs.writeFile(opticalPath, bytes);
  const compilerManifestPath = path.join(outputDir, 'manifest.json');
  const compilerManifest = await readJson(compilerManifestPath);
  compilerManifest.outputs.optical = { bytes: bytes.length, sha256: sha256(bytes) };
  await writeJson(compilerManifestPath, compilerManifest);
  const productManifest = await readJson(fixture.productManifestPath);
  productManifest.views[view].layers.optical = { bytes: bytes.length, sha256: sha256(bytes) };
  await writeJson(fixture.productManifestPath, productManifest);
}

function createPng({ width = 1024, height = 1024, r, g, b, alpha }) {
  return sharp({ create: { width, height, channels: 4, background: { r, g, b, alpha } } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function listFiles(root) {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort();
}

async function snapshotTree(root) {
  const files = await listFiles(root);
  return Object.fromEntries(await Promise.all(files.map(async filename => [
    relative(root, filename),
    (await fs.readFile(filename)).toString('base64'),
  ])));
}

function relative(root, value) {
  return path.relative(root, value).split(path.sep).join('/');
}

async function writeJson(filename, value) {
  await fs.writeFile(filename, `${JSON.stringify(value, null, 2)}\n`);
}

async function readJson(filename) {
  return JSON.parse(await fs.readFile(filename, 'utf8'));
}
