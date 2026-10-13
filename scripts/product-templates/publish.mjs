import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VIEW_NAMES = Object.freeze(['front', 'back']);
const PUBLISHED_LAYERS = Object.freeze({
  photo: { input: 'master-white.png', output: kind => `${kind}.png`, compilerKey: 'masterWhite' },
  material: { input: 'material.png', output: kind => `layers/${kind}-material.png`, compilerKey: 'material' },
  optical: { input: 'optical.png', output: kind => `layers/${kind}-optical.png`, compilerKey: 'optical', productKey: 'optical' },
  shadow: { input: 'shadow.png', output: kind => `layers/${kind}-shadow.png`, compilerKey: 'shadow', productKey: 'shadow' },
  coverage: { input: 'source.png', output: kind => `layers/${kind}-source.png`, compilerKey: 'source', productKey: 'source' },
  backdrop: { input: 'backdrop.png', output: kind => `layers/${kind}-backdrop.png`, compilerKey: 'backdrop' },
});

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

export async function publishProductTemplate({
  manifestPath,
  reviewed = false,
  assetRevision,
  repoRoot = REPO_ROOT,
  renameFile = fs.rename,
} = {}) {
  if (!reviewed) throw new Error('Publishing requires explicit --reviewed confirmation');
  if (!manifestPath) throw new Error('--manifest is required');
  const absoluteRepoRoot = path.resolve(repoRoot);
  const absoluteManifestPath = resolveRepoRelative(absoluteRepoRoot, manifestPath, 'manifest');
  assertWithinProductArtifacts(absoluteRepoRoot, absoluteManifestPath, 'manifest');
  const productManifestBytes = await fs.readFile(absoluteManifestPath);
  const productManifest = parseJson(productManifestBytes, 'product manifest');
  validateProductManifest(productManifest);

  if (assetRevision !== undefined && (typeof assetRevision !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(assetRevision))) throw new Error('Invalid immutable asset revision');
  const destination = path.join(absoluteRepoRoot, 'public/mockup-templates/v4', ...(assetRevision ? ['revisions', assetRevision] : []));
  const publicManifestPath = path.join(destination, 'manifest.json');
  let publicManifestBytes;
  if (assetRevision) {
    try {await fs.access(destination); throw new Error('Immutable asset revision already exists');}
    catch (error) {if (error.code !== 'ENOENT') throw error;}
    publicManifestBytes = Buffer.from(JSON.stringify({version:4, assetRevision, products:{}}));
  } else publicManifestBytes = await fs.readFile(publicManifestPath);
  const publicManifest = parseJson(publicManifestBytes, 'public v4 manifest');
  validatePublicManifest(publicManifest);
  if (publicManifest.products[productManifest.kind]) {
    throw new Error(`Product kind already exists in public manifest: ${productManifest.kind}; immutable template replacement is not supported. Preserve existing assets and integrate a new template identity before publishing a replacement`);
  }

  const verifiedViews = {};
  for (const view of VIEW_NAMES) {
    verifiedViews[view] = await verifyView({
      repoRoot: absoluteRepoRoot,
      productView: productManifest.views[view],
      view,
    });
  }
  for (const view of VIEW_NAMES) {
    const { width, height } = verifiedViews[view].compilerManifest.stage ?? {};
    if (width !== 1024 || height !== 1024) {
      throw new Error(`${view} compiler stage must be 1024x1024 for v4 diptych publishing`);
    }
  }

  const files = {};
  const assembled = {};
  for (const [name, layer] of Object.entries(PUBLISHED_LAYERS)) {
    const data = await assembleDiptych(VIEW_NAMES.map(view => verifiedViews[view].files[name].bytes));
    const output = layer.output(productManifest.kind);
    assembled[output] = data;
    files[name] = { file: output, sha256: sha256(data) };
  }

  const productEntry = {
    files,
    views: Object.fromEntries(VIEW_NAMES.map(view => [view, verifiedViews[view].compilerManifest])),
    template: {
      manifestPath: relativePath(absoluteRepoRoot, absoluteManifestPath),
      manifestSha256: sha256(productManifestBytes),
      original: Object.fromEntries(VIEW_NAMES.map(view => [view, productManifest.views[view].original])),
    },
  };
  const nextManifest = {
    ...publicManifest,
    products: {
      ...publicManifest.products,
      [productManifest.kind]: productEntry,
    },
  };
  const nextManifestBytes = Buffer.from(`${JSON.stringify(nextManifest, null, 2)}\n`);

  let revisionCreated = false;
  let staging;
  try {
    if (assetRevision) {
      await fs.mkdir(path.dirname(destination), {recursive: true});
      await fs.mkdir(destination);
      revisionCreated = true;
    }
    await fs.mkdir(path.join(destination, 'layers'), { recursive: true });
    staging = await fs.mkdtemp(path.join(destination, '.publish-'));
    for (const [relativeOutput, bytes] of Object.entries(assembled)) {
      const stagedPath = path.join(staging, relativeOutput);
      await fs.mkdir(path.dirname(stagedPath), { recursive: true });
      await fs.writeFile(stagedPath, bytes);
    }
    const stagedManifestPath = path.join(staging, 'manifest.json');
    await fs.writeFile(stagedManifestPath, nextManifestBytes);
    const promotions = [
      ...Object.keys(assembled).map(relativeOutput => ({
        relativeOutput,
        stagedPath: path.join(staging, relativeOutput),
        targetPath: path.join(destination, relativeOutput),
      })),
      { relativeOutput: 'manifest.json', stagedPath: stagedManifestPath, targetPath: publicManifestPath },
    ];
    await promoteWithRollback({ promotions, staging, renameFile });
  } catch (error) {
    // Only this invocation's new immutable root can be removed after a failed publish.
    if (revisionCreated) await fs.rm(destination, {recursive: true, force: true});
    throw error;
  } finally {
    if (staging) await fs.rm(staging, { recursive: true, force: true });
  }

  return {
    kind: productManifest.kind,
    ...(assetRevision ? {assetRevision} : {}),
    replaced: Boolean(publicManifest.products[productManifest.kind]),
    manifestPath: relativePath(absoluteRepoRoot, publicManifestPath),
    files,
  };
}

async function promoteWithRollback({ promotions, staging, renameFile }) {
  const backupRoot = path.join(staging, '.backup');
  const backups = new Map();
  for (const promotion of promotions) {
    try {
      await fs.access(promotion.targetPath);
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
    const backupPath = path.join(backupRoot, promotion.relativeOutput);
    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    await fs.copyFile(promotion.targetPath, backupPath);
    backups.set(promotion.targetPath, backupPath);
  }

  const promoted = [];
  try {
    for (const promotion of promotions) {
      await fs.mkdir(path.dirname(promotion.targetPath), { recursive: true });
      await renameFile(promotion.stagedPath, promotion.targetPath);
      promoted.push(promotion);
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const promotion of promoted.reverse()) {
      try {
        const backupPath = backups.get(promotion.targetPath);
        if (!backupPath) {
          await fs.rm(promotion.targetPath, { force: true });
          continue;
        }
        const restorePath = path.join(staging, '.restore', promotion.relativeOutput);
        await fs.mkdir(path.dirname(restorePath), { recursive: true });
        await fs.copyFile(backupPath, restorePath);
        await fs.rename(restorePath, promotion.targetPath);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError([error, ...rollbackErrors], 'Publish failed and rollback was incomplete');
    }
    throw error;
  }
}

async function verifyView({ repoRoot, productView, view }) {
  const originalPath = resolveRepoRelative(repoRoot, productView.original.path, `${view} original source`);
  const originalBytes = await fs.readFile(originalPath);
  assertHash(originalBytes, productView.original.sha256, `${view} original source`);
  const originalMetadata = await sharp(originalBytes).metadata();
  if (originalMetadata.width !== productView.original.width || originalMetadata.height !== productView.original.height) {
    throw new Error(`${view} original source dimensions do not match product manifest`);
  }

  const compileSourcePath = resolveRepoRelative(repoRoot, productView.compileSource.path, `${view} compile source`);
  const compileSourceBytes = await fs.readFile(compileSourcePath);
  assertHash(compileSourceBytes, productView.compileSource.sha256, `${view} compile source`);

  const outputDir = resolveRepoRelative(repoRoot, productView.outputDir, `${view} outputDir`);
  assertWithinProductArtifacts(repoRoot, outputDir, `${view} outputDir`);
  const compilerManifest = parseJson(
    await fs.readFile(path.join(outputDir, 'manifest.json')),
    `${view} compiler manifest`,
  );
  if (compilerManifest.compiler !== 'native-alpha-cutout') {
    throw new Error(`${view} compiler manifest is not native-alpha-cutout`);
  }
  if (compilerManifest.sourceSha256 !== productView.compileSource.sha256) {
    throw new Error(`${view} compiler source hash does not match product manifest`);
  }
  const compilerSourcePath = resolveRepoRelative(repoRoot, compilerManifest.sourcePath, `${view} compiler source`);
  if (compilerSourcePath !== compileSourcePath) {
    throw new Error(`${view} compiler source path does not match product manifest`);
  }
  const compileSourceMetadata = await sharp(compileSourceBytes).metadata();
  if (compileSourceMetadata.width !== compilerManifest.source?.width
    || compileSourceMetadata.height !== compilerManifest.source?.height) {
    throw new Error(`${view} compiler source dimensions do not match compiler manifest`);
  }
  if (compilerManifest.stage?.width !== productView.stage?.width
    || compilerManifest.stage?.height !== productView.stage?.height) {
    throw new Error(`${view} stage dimensions differ between product and compiler manifests`);
  }

  const files = {};
  for (const [name, layer] of Object.entries(PUBLISHED_LAYERS)) {
    const filename = path.join(outputDir, layer.input);
    const bytes = await fs.readFile(filename);
    const compilerOutput = compilerManifest.outputs?.[layer.compilerKey];
    if (!compilerOutput) throw new Error(`${view} compiler manifest is missing outputs.${layer.compilerKey}`);
    assertHash(bytes, compilerOutput.sha256, `${view} ${layer.input}`);
    if (compilerOutput.bytes !== bytes.length) {
      throw new Error(`${view} ${layer.input} byte length does not match compiler manifest`);
    }
    if (layer.productKey) {
      const productOutput = productView.layers?.[layer.productKey];
      if (!productOutput) throw new Error(`${view} product manifest is missing layers.${layer.productKey}`);
      assertHash(bytes, productOutput.sha256, `${view} ${layer.input} product layer`);
      if (productOutput.bytes !== bytes.length) {
        throw new Error(`${view} ${layer.input} byte length does not match product manifest`);
      }
    }
    const metadata = await sharp(bytes).metadata();
    if (metadata.width !== compilerManifest.stage.width || metadata.height !== compilerManifest.stage.height) {
      throw new Error(`${view} ${layer.input} dimensions do not match compiler stage`);
    }
    files[name] = { bytes };
  }
  return { compilerManifest, files };
}

async function assembleDiptych(inputs) {
  return sharp({
    create: { width: 2048, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite(inputs.map((input, index) => ({ input, left: index * 1024, top: 0 })))
    .png({ compressionLevel: 9 })
    .toBuffer();
}

function validateProductManifest(value) {
  if (!value || typeof value !== 'object' || value.version !== 1) throw new Error('Product manifest version must be 1');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.kind ?? '')) throw new Error('Product manifest kind must be a lowercase slug');
  for (const view of VIEW_NAMES) {
    const item = value.views?.[view];
    if (!item?.original?.path || !item?.original?.sha256 || !item?.compileSource?.path
      || !item?.compileSource?.sha256 || !item?.outputDir) {
      throw new Error(`Product manifest view is incomplete: ${view}`);
    }
  }
}

function validatePublicManifest(value) {
  if (!value || typeof value !== 'object' || value.version !== 4 || !value.products
    || typeof value.products !== 'object' || Array.isArray(value.products)) {
    throw new Error('Public manifest must be a v4 manifest with products');
  }
}

function resolveRepoRelative(repoRoot, value, label) {
  if (typeof value !== 'string' || !value || path.isAbsolute(value)) {
    throw new Error(`${label} path must be repo-relative`);
  }
  const absolute = path.resolve(repoRoot, value);
  if (absolute !== repoRoot && !absolute.startsWith(`${repoRoot}${path.sep}`)) {
    throw new Error(`${label} path must stay inside the repository`);
  }
  return absolute;
}

function assertWithinProductArtifacts(repoRoot, value, label) {
  const artifactRoot = path.join(repoRoot, 'artifacts/product-templates');
  if (value !== artifactRoot && !value.startsWith(`${artifactRoot}${path.sep}`)) {
    throw new Error(`${label} must stay inside artifacts/product-templates`);
  }
}

function assertHash(bytes, expected, label) {
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${label} SHA-256 mismatch: expected ${expected}, received ${actual}`);
}

function relativePath(repoRoot, value) {
  return path.relative(repoRoot, value).split(path.sep).join('/');
}

function parseJson(bytes, label) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`${label} must contain valid JSON`);
  }
}

function option(name) {
  const prefix = `--${name}=`;
  const inline = process.argv.find(argument => argument.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  publishProductTemplate({
    manifestPath: option('manifest'),
    reviewed: process.argv.includes('--reviewed'),
    assetRevision: option('asset-revision'),
  }).then(result => console.log(JSON.stringify(result)))
    .catch(error => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
