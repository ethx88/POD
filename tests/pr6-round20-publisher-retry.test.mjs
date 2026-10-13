import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { publishProductTemplate } from '../scripts/product-templates/publish.mjs';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

test('failed immutable revision creation is removed and same revision can retry without touching legacy bytes', async t => {
 const fixture=await createRepositoryFixture();t.after(()=>fs.rm(fixture.repoRoot,{recursive:true,force:true}));
 const before=await snapshotTree(fixture.publicRoot);
 const args={manifestPath:fixture.productManifestRelative,reviewed:true,repoRoot:fixture.repoRoot,assetRevision:'retry-r2'};
 const revisionRoot=path.join(fixture.publicRoot,'revisions/retry-r2');
 for (const failAt of [3,7]) {
 let count=0;
 await assert.rejects(publishProductTemplate({...args,renameFile:async(from,to)=>{if(++count===failAt)throw new Error('injected revision manifest failure');await fs.rename(from,to);}}),/injected revision manifest failure/);
 await assert.rejects(fs.access(revisionRoot),{code:'ENOENT'});
 const after=await snapshotTree(fixture.publicRoot);assert.deepEqual(after,before);
 }
 const result=await publishProductTemplate(args);assert.equal(result.assetRevision,'retry-r2');
 const successful=await snapshotTree(revisionRoot);
 await assert.rejects(publishProductTemplate(args),/Immutable asset revision already exists/);
 assert.deepEqual(await snapshotTree(revisionRoot),successful);
 for(const [file,bytes] of Object.entries(before))assert.deepEqual((await fs.readFile(path.join(fixture.publicRoot,file))).toString('base64'),bytes);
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

function createPng({width=1024,height=1024,r,g,b,alpha}) {
 return sharp({create:{width,height,channels:4,background:{r,g,b,alpha}}}).png({compressionLevel:9}).toBuffer();
}
