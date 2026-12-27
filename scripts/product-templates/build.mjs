import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { compileCutout } from '../material-v3/cutout.mjs';
import { getMaterialProfile, validateShadowType } from '../material-v3/material-profiles.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../..');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const relative = value => path.relative(repoRoot, value).split(path.sep).join('/');

export async function buildProductTemplate({ specPath, outputDir } = {}) {
  if (!specPath) throw new Error('--spec is required');
  const absoluteSpecPath = resolveRepoPath(specPath, 'spec');
  const spec = validateSpec(JSON.parse(await fs.readFile(absoluteSpecPath, 'utf8')));
  const absoluteOutputDir = outputDir
    ? resolveOutputPath(outputDir)
    : path.join(repoRoot, 'artifacts/product-templates', spec.kind);
  const originalPaths = Object.fromEntries(
    ['front', 'back'].map(view => [view, resolveRepoPath(spec.views[view].source, `${view} source`)]),
  );
  for (const [label, inputPath] of [
    ['spec', absoluteSpecPath],
    ['front source', originalPaths.front],
    ['back source', originalPaths.back],
  ]) {
    if (isWithin(absoluteOutputDir, inputPath)) {
      throw new Error(`${label} must be outside the output directory`);
    }
  }
  await fs.mkdir(absoluteOutputDir, { recursive: true });

  const manifest = {
    version: 1,
    kind: spec.kind,
    materialType: spec.materialType,
    compiler: 'scripts/material-v3/cutout.mjs',
    spec: { path: relative(absoluteSpecPath), sha256: sha256(await fs.readFile(absoluteSpecPath)) },
    stage: spec.stage,
    publish: false,
    views: {},
  };

  for (const view of ['front', 'back']) {
    const viewSpec = spec.views[view];
    const materialType = viewSpec.materialType ?? spec.materialType;
    const shadowType = viewSpec.shadowType ?? spec.stage.shadowType;
    const originalPath = originalPaths[view];
    const originalBytes = await fs.readFile(originalPath);
    const metadata = await sharp(originalBytes).metadata();
    if (metadata.format !== 'png' || !metadata.hasAlpha || metadata.channels !== 4 || !metadata.width || !metadata.height) {
      throw new Error(`${view} source must be a native RGBA PNG`);
    }

    let compileSourcePath = originalPath;
    let compileSourceBytes = originalBytes;
    if (viewSpec.crop) {
      validateCrop(viewSpec.crop, metadata.width, metadata.height, view);
      const sourceDir = path.join(absoluteOutputDir, 'sources');
      await fs.mkdir(sourceDir, { recursive: true });
      compileSourceBytes = await sharp(originalBytes)
        .extract(viewSpec.crop)
        .png({ compressionLevel: 9 })
        .toBuffer();
      compileSourcePath = path.join(sourceDir, `${view}.png`);
      await fs.writeFile(compileSourcePath, compileSourceBytes);
      const expectedRaw = await sharp(originalBytes).extract(viewSpec.crop).ensureAlpha().raw().toBuffer();
      const writtenRaw = await sharp(compileSourceBytes).ensureAlpha().raw().toBuffer();
      if (!expectedRaw.equals(writtenRaw)) throw new Error(`${view} mechanical crop changed RGBA pixels`);
    }

    const viewOutputDir = path.join(absoluteOutputDir, view);
    const compiled = await compileCutout({
      sourcePath: compileSourcePath,
      outputDir: viewOutputDir,
      stageSize: spec.stage.stageSize,
      occupancy: spec.stage.occupancy,
      materialType,
      shadowType,
    });
    manifest.views[view] = {
      materialType,
      shadowType: compiled.material.shadowType,
      original: {
        path: relative(originalPath),
        sha256: sha256(originalBytes),
        width: metadata.width,
        height: metadata.height,
      },
      crop: viewSpec.crop ?? null,
      compileSource: {
        path: relative(compileSourcePath),
        sha256: sha256(compileSourceBytes),
      },
      outputDir: relative(viewOutputDir),
      printQuad: viewSpec.printQuad ?? null,
      stage: compiled.stage,
      layers: {
        source: compiled.outputs.source,
        shadow: compiled.outputs.shadow,
        optical: compiled.outputs.optical,
      },
    };
  }

  const manifestPath = path.join(absoluteOutputDir, 'manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return { manifestPath, manifest };
}

export function validateSpec(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Spec must be a JSON object');
  if (value.version !== 1) throw new Error('spec.version must be 1');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.kind ?? '')) {
    throw new Error('spec.kind must be a lowercase slug');
  }
  try {
    getMaterialProfile(value.materialType);
  } catch (error) {
    throw new Error(`spec.${error instanceof Error ? error.message : String(error)}`);
  }
  if (!value.views?.front?.source || !value.views?.back?.source) {
    throw new Error('spec.views.front.source and spec.views.back.source are required');
  }
  const stageSize = value.stage?.stageSize ?? 1024;
  const occupancy = value.stage?.occupancy ?? 0.82;
  if (!Number.isInteger(stageSize) || stageSize < 320) throw new Error('spec.stage.stageSize must be an integer >= 320');
  if (!(occupancy > 0.5 && occupancy < 0.96)) throw new Error('spec.stage.occupancy must be between 0.5 and 0.96');
  if (value.stage?.shadowType !== undefined) {
    validateSpecShadowType(value.stage.shadowType, 'spec.stage.shadowType');
  }
  for (const view of ['front', 'back']) {
    const item = value.views[view];
    if (typeof item.source !== 'string' || path.isAbsolute(item.source)) {
      throw new Error(`spec.views.${view}.source must be repo-relative`);
    }
    if (item.crop !== undefined && (!item.crop || typeof item.crop !== 'object' || Array.isArray(item.crop))) {
      throw new Error(`spec.views.${view}.crop must be an object`);
    }
    if (item.materialType !== undefined) {
      try {
        getMaterialProfile(item.materialType);
      } catch (error) {
        throw new Error(`spec.views.${view}.${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (item.shadowType !== undefined) {
      validateSpecShadowType(item.shadowType, `spec.views.${view}.shadowType`);
    }
    if (item.printQuad !== undefined) validateQuad(item.printQuad, view);
  }
  const stage = { stageSize, occupancy };
  if (value.stage?.shadowType !== undefined) stage.shadowType = value.stage.shadowType;
  return { ...value, stage };
}

function validateSpecShadowType(value, label) {
  try {
    validateShadowType(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${label}${message.slice('shadowType'.length)}`);
  }
}

function validateCrop(crop, width, height, view) {
  for (const key of ['left', 'top', 'width', 'height']) {
    if (!Number.isInteger(crop[key])) throw new Error(`${view} crop.${key} must be an integer`);
  }
  if (crop.left < 0 || crop.top < 0 || crop.width <= 0 || crop.height <= 0
    || crop.left + crop.width > width || crop.top + crop.height > height) {
    throw new Error(`${view} crop is outside the source image`);
  }
}

function validateQuad(quad, view) {
  if (!quad || typeof quad !== 'object' || Array.isArray(quad)) {
    throw new Error(`spec.views.${view}.printQuad must be an object when provided`);
  }
  for (const key of ['left', 'top', 'right', 'bottom']) {
    if (typeof quad[key] !== 'number' || quad[key] < 0 || quad[key] > 1) {
      throw new Error(`spec.views.${view}.printQuad.${key} must be between 0 and 1`);
    }
  }
  if (!(quad.left < quad.right && quad.top < quad.bottom)) {
    throw new Error(`spec.views.${view}.printQuad must have positive width and height`);
  }
}

function resolveRepoPath(value, label) {
  const absolute = path.resolve(repoRoot, value);
  if (absolute !== repoRoot && !absolute.startsWith(`${repoRoot}${path.sep}`)) {
    throw new Error(`${label} path must stay inside the repository`);
  }
  return absolute;
}

function resolveOutputPath(value) {
  const artifactRoot = path.join(repoRoot, 'artifacts/product-templates');
  const absolute = resolveRepoPath(value, 'output');
  if (absolute !== artifactRoot && !absolute.startsWith(`${artifactRoot}${path.sep}`)) {
    throw new Error('output path must stay inside artifacts/product-templates');
  }
  return absolute;
}

function isWithin(directory, candidate) {
  return candidate === directory || candidate.startsWith(`${directory}${path.sep}`);
}

function option(name) {
  const prefix = `--${name}=`;
  const inline = process.argv.find(argument => argument.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  buildProductTemplate({ specPath: option('spec'), outputDir: option('output') })
    .then(({ manifestPath, manifest }) => {
      console.log(JSON.stringify({ kind: manifest.kind, manifestPath: relative(manifestPath), publish: false }));
    })
    .catch(error => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
