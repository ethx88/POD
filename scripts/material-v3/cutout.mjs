import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { getMaterialProfile, validateShadowType } from './material-profiles.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const DEFAULT_COLORS = Object.freeze({
  red: '#AD3B35',
  black: '#16191C',
  white: '#FFFFFF',
  navy: '#24394A',
});

const clamp = (value, minimum = 0, maximum = 1) => Math.min(maximum, Math.max(minimum, value));
const byte = value => Math.round(clamp(value, 0, 255));
const luminance = (red, green, blue) => red * 0.2126 + green * 0.7152 + blue * 0.0722;

export function normalizeProvenancePath(sourcePath, repoRoot = REPO_ROOT) {
  const absolute = path.resolve(sourcePath);
  const relative = path.relative(path.resolve(repoRoot), absolute);
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Source path must be inside the repository: ${sourcePath}`);
  }
  return relative.split(path.sep).join('/');
}

/**
 * Compile an isolated native-alpha product into a fixed, color-independent
 * source-over material layer. The input alpha is resized and positioned only;
 * it is never thresholded, expanded, contracted, or redrawn.
 */
export async function compileCutout({
  sourcePath,
  outputDir,
  stageSize = 1024,
  occupancy = 0.82,
  whiteReferencePercentile = 0.75,
  materialType = 'cloth',
  shadowType,
  colors = DEFAULT_COLORS,
} = {}) {
  if (!sourcePath || !outputDir) throw new Error('sourcePath and outputDir are required');
  if (!Number.isInteger(stageSize) || stageSize < 320) throw new Error('stageSize must be an integer >= 320');
  if (!(occupancy > 0.5 && occupancy < 0.96)) throw new Error('occupancy must be between 0.5 and 0.96');
  const materialProfile = getMaterialProfile(materialType);
  const effectiveShadowType = shadowType === undefined
    ? materialProfile.shadowType
    : validateShadowType(shadowType);

  const provenanceSourcePath = normalizeProvenancePath(sourcePath);

  const sourceBytes = await fs.readFile(sourcePath);
  const metadata = await sharp(sourceBytes).metadata();
  if (!metadata.hasAlpha || metadata.channels !== 4 || !metadata.width || !metadata.height) {
    throw new Error('Source must be a true RGBA image');
  }

  const decoded = await sharp(sourceBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const sourceStats = inspectAlpha(decoded.data, decoded.info.width, decoded.info.height);
  if (sourceStats.transparentPixels === 0 || sourceStats.solidPixels === 0) {
    throw new Error('Source alpha must contain both transparent background and solid product pixels');
  }
  if (sourceStats.borderMaxAlpha > 1) {
    throw new Error(`Source touches the canvas border with alpha ${sourceStats.borderMaxAlpha}`);
  }

  const meaningfulBox = alphaBounds(decoded.data, decoded.info.width, decoded.info.height, 128);
  if (!meaningfulBox) throw new Error('Source has no product pixels with alpha >= 128');
  const scale = occupancy * stageSize / Math.max(meaningfulBox.width, meaningfulBox.height);
  let sourceCrop = { left: 0, top: 0, width: decoded.info.width, height: decoded.info.height, mode: 'full-source' };
  let resizedWidth = Math.max(1, Math.round(sourceCrop.width * scale));
  let resizedHeight = Math.max(1, Math.round(sourceCrop.height * scale));
  let meaningfulCenterX = (meaningfulBox.left + meaningfulBox.right + 1) * scale / 2;
  let meaningfulCenterY = (meaningfulBox.top + meaningfulBox.bottom + 1) * scale / 2;
  let left = Math.round(stageSize / 2 - meaningfulCenterX);
  let top = Math.round(stageSize / 2 - meaningfulCenterY);
  if (left < 0 || top < 0 || left + resizedWidth > stageSize || top + resizedHeight > stageSize) {
    // Some generated RGBA files contain detached alpha 1 dust at the canvas
    // border. Use alpha >= 2 only to choose a framing window; pixels within the
    // window retain their original RGBA values without thresholding or repair.
    const framingAlphaThreshold = 2;
    const framingBox = alphaBounds(decoded.data, decoded.info.width, decoded.info.height, framingAlphaThreshold);
    if (!framingBox) throw new Error(`Source has no framing pixels with alpha >= ${framingAlphaThreshold}`);
    const margin = Math.max(4, Math.ceil(Math.max(framingBox.width, framingBox.height) * 0.025));
    const cropLeft = Math.max(0, framingBox.left - margin);
    const cropTop = Math.max(0, framingBox.top - margin);
    const cropRight = Math.min(decoded.info.width - 1, framingBox.right + margin);
    const cropBottom = Math.min(decoded.info.height - 1, framingBox.bottom + margin);
    const discardedAlpha = inspectDiscardedAlpha(
      decoded.data,
      decoded.info.width,
      decoded.info.height,
      { left: cropLeft, top: cropTop, right: cropRight, bottom: cropBottom },
    );
    if (discardedAlpha.maxAlpha >= framingAlphaThreshold) {
      throw new Error(`Framing crop would discard alpha ${discardedAlpha.maxAlpha}`);
    }
    sourceCrop = {
      left: cropLeft,
      top: cropTop,
      width: cropRight - cropLeft + 1,
      height: cropBottom - cropTop + 1,
      mode: 'native-alpha-content-window',
      framingAlphaThreshold,
      margin,
      discardedAlpha,
    };
    resizedWidth = Math.max(1, Math.round(sourceCrop.width * scale));
    resizedHeight = Math.max(1, Math.round(sourceCrop.height * scale));
    meaningfulCenterX = ((meaningfulBox.left + meaningfulBox.right + 1) / 2 - sourceCrop.left) * scale;
    meaningfulCenterY = ((meaningfulBox.top + meaningfulBox.bottom + 1) / 2 - sourceCrop.top) * scale;
    left = Math.round(stageSize / 2 - meaningfulCenterX);
    top = Math.round(stageSize / 2 - meaningfulCenterY);
  }
  if (left < 0 || top < 0 || left + resizedWidth > stageSize || top + resizedHeight > stageSize) {
    throw new Error('Contained source does not fit the requested stage');
  }

  const resizePipeline = sharp(sourceBytes);
  if (sourceCrop.mode !== 'full-source') {
    resizePipeline.extract({ left: sourceCrop.left, top: sourceCrop.top, width: sourceCrop.width, height: sourceCrop.height });
  }
  const resized = await resizePipeline
    .resize(resizedWidth, resizedHeight, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();
  const placedBytes = await sharp({
    create: { width: stageSize, height: stageSize, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{ input: resized, left, top, blend: 'over' }]).png({ compressionLevel: 9 }).toBuffer();
  const placed = await sharp(placedBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const placedBox = alphaBounds(placed.data, stageSize, stageSize, 128);
  if (!placedBox) throw new Error('Placed product alpha is empty');

  const whiteReference = weightedPercentileLuminance(
    placed.data,
    whiteReferencePercentile,
    128,
  );
  const optical = await buildOpticalResponse(placed.data, stageSize, stageSize, whiteReference, materialProfile);
  const shadow = await buildShadow(placed.data, stageSize, stageSize, effectiveShadowType, placedBox);
  const background = buildDefaultBackground(stageSize, stageSize);
  const opticalLayer = buildOpticalLayer(placed.data, optical, stageSize, stageSize);
  const shadowBytes = await encodeRgba(shadow, stageSize, stageSize);
  const opticalBytes = await encodeRgba(opticalLayer, stageSize, stageSize);
  const backdrop = await compositeLayers(background, stageSize, [shadowBytes]);
  const material = buildMaterial(placed.data, backdrop, optical, stageSize, stageSize);

  const backdropBytes = await encodeRgba(backdrop, stageSize, stageSize);
  const materialBytes = await encodeRgba(material, stageSize, stageSize);
  const masterSourceBytes = await sharp(backdropBytes)
    .composite([{ input: placedBytes, blend: 'over' }])
    .png({ compressionLevel: 9 })
    .toBuffer();

  await fs.mkdir(path.join(outputDir, 'edges'), { recursive: true });
  const outputs = {
    source: placedBytes,
    backdrop: backdropBytes,
    shadow: shadowBytes,
    optical: opticalBytes,
    masterSource: masterSourceBytes,
    material: materialBytes,
  };
  const previews = {};
  const edgeContacts = {};
  for (const [name, color] of Object.entries(colors)) {
    const preview = await renderPreview({
      background,
      shadowBytes,
      sourceBytes: placedBytes,
      opticalBytes,
      size: stageSize,
      color,
    });
    previews[name] = preview;
    await fs.writeFile(path.join(outputDir, `preview-${name}.png`), preview);
    edgeContacts[name] = await writeEdgeContact(
      preview,
      placed.data,
      placedBox,
      stageSize,
      path.join(outputDir, 'edges', `${name}-edges-4x.png`),
    );
  }
  outputs.masterWhite = previews.white;

  for (const [name, bytes] of Object.entries(outputs)) {
    const filename = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`) + '.png';
    await fs.writeFile(path.join(outputDir, filename), bytes);
  }

  const outputFiles = {};
  const indexedArtifacts = [
    ...Object.entries(outputs),
    ...Object.entries(previews).map(([name, bytes]) => [`preview-${name}`, bytes]),
    ...Object.entries(edgeContacts).map(([name, bytes]) => [`edges-${name}-4x`, bytes]),
  ];
  for (const [name, bytes] of indexedArtifacts) {
    outputFiles[name] = {
      bytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    };
  }
  const manifest = {
    version: 3,
    compiler: 'native-alpha-cutout',
    sourcePath: provenanceSourcePath,
    sourceSha256: crypto.createHash('sha256').update(sourceBytes).digest('hex'),
    source: {
      width: decoded.info.width,
      height: decoded.info.height,
      ...sourceStats,
    },
    stage: {
      width: stageSize,
      height: stageSize,
      occupancy,
      scale,
      sourceCrop,
      placement: { left, top, width: resizedWidth, height: resizedHeight },
      productBounds: placedBox,
    },
    material: {
      blendMode: 'source-over',
      colorIndependent: true,
      nativeAlphaDirect: true,
      materialType,
      shadowType: effectiveShadowType,
      alphaWeightedBlurSigma: optical.blurSigma,
      whiteReference,
      whiteReferencePercentile,
      broadStructureStrength: optical.broadStructureStrength,
      detailStrength: optical.detailStrength,
      maximumHighlight: optical.maximumHighlight,
      layerContract: {
        coverage: 'source.png native alpha',
        optical: 'neutral source-over response, unclipped by coverage',
        shadow: 'black RGBA background shadow',
        compositeOrder: ['background', 'shadow', 'product-color-and-artwork', 'optical', 'destination-in-source-alpha'],
      },
    },
    colors,
    outputs: outputFiles,
  };
  await fs.writeFile(path.join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

function inspectAlpha(data, width, height) {
  let transparentPixels = 0;
  let solidPixels = 0;
  let partialPixels = 0;
  let borderNonZeroPixels = 0;
  let borderMaxAlpha = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha === 0) transparentPixels += 1;
      else if (alpha >= 240) solidPixels += 1;
      else partialPixels += 1;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        if (alpha > 0) borderNonZeroPixels += 1;
        borderMaxAlpha = Math.max(borderMaxAlpha, alpha);
      }
    }
  }
  return { transparentPixels, solidPixels, partialPixels, borderNonZeroPixels, borderMaxAlpha };
}

function alphaBounds(data, width, height, threshold) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] < threshold) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  return right < left ? null : { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 };
}

function inspectDiscardedAlpha(data, width, height, crop) {
  let nonZeroPixels = 0;
  let alphaSum = 0;
  let maxAlpha = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= crop.left && x <= crop.right && y >= crop.top && y <= crop.bottom) continue;
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha === 0) continue;
      nonZeroPixels += 1;
      alphaSum += alpha;
      maxAlpha = Math.max(maxAlpha, alpha);
    }
  }
  return { nonZeroPixels, alphaSum, maxAlpha };
}

function weightedPercentileLuminance(data, percentile, minimumAlpha) {
  const histogram = new Float64Array(256);
  let totalWeight = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3];
    if (alpha < minimumAlpha) continue;
    const value = byte(luminance(data[offset], data[offset + 1], data[offset + 2]));
    histogram[value] += alpha / 255;
    totalWeight += alpha / 255;
  }
  const target = totalWeight * clamp(percentile);
  let cumulative = 0;
  for (let value = 0; value < histogram.length; value += 1) {
    cumulative += histogram[value];
    if (cumulative >= target) return value;
  }
  return 255;
}

async function buildOpticalResponse(source, width, height, whiteReference, materialProfile) {
  const weightedLuminance = Buffer.alloc(width * height);
  const alpha = Buffer.alloc(width * height);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    const coverage = source[offset + 3] / 255;
    alpha[pixel] = source[offset + 3];
    weightedLuminance[pixel] = byte(luminance(source[offset], source[offset + 1], source[offset + 2]) * coverage);
  }
  const profile = materialProfile.optical;
  const blurSigma = Math.max(profile.minimumBlurSigma, width * profile.blurScale);
  const [blurredWeighted, blurredAlpha] = await Promise.all([
    sharp(weightedLuminance, { raw: { width, height, channels: 1 } }).blur(blurSigma).toColourspace('b-w').raw().toBuffer(),
    sharp(alpha, { raw: { width, height, channels: 1 } }).blur(blurSigma).toColourspace('b-w').raw().toBuffer(),
  ]);
  const normalized = new Float32Array(width * height);
  const highlights = new Float32Array(width * height);
  const { broadStructureStrength, detailStrength, maximumHighlight } = profile;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    if (source[offset + 3] === 0) continue;
    const raw = luminance(source[offset], source[offset + 1], source[offset + 2]);
    const low = blurredAlpha[pixel] > 0
      ? blurredWeighted[pixel] / blurredAlpha[pixel] * 255
      : whiteReference;
    const detail = (raw - low) / Math.max(1, whiteReference);
    const structure = (low - whiteReference) / Math.max(1, whiteReference);
    const response = clamp(profile.responseBase + detail * detailStrength + structure * broadStructureStrength);
    normalized[pixel] = response;
    highlights[pixel] = Math.min(
      maximumHighlight,
      Math.max(0, response - profile.highlightThreshold) * profile.responseHighlightStrength
        + Math.max(0, detail) * profile.detailHighlightStrength,
    );
  }
  return { normalized, highlights, blurSigma, broadStructureStrength, detailStrength, maximumHighlight };
}

async function buildShadow(source, width, height, shadowType, productBox) {
  if (shadowType === 'none') return Buffer.alloc(width * height * 4);
  const alpha = Buffer.alloc(width * height);
  for (let pixel = 0; pixel < width * height; pixel += 1) alpha[pixel] = source[pixel * 4 + 3];
  if (shadowType === 'foot') {
    return buildFootShadow(alpha, width, height, productBox);
  }
  const [wide, tight] = await Promise.all([
    sharp(alpha, { raw: { width, height, channels: 1 } }).blur(Math.max(4, width * 0.012)).toColourspace('b-w').raw().toBuffer(),
    sharp(alpha, { raw: { width, height, channels: 1 } }).blur(Math.max(2, width * 0.004)).toColourspace('b-w').raw().toBuffer(),
  ]);
  const output = Buffer.alloc(width * height * 4);
  const wideOffset = Math.round(height * 0.008);
  const tightOffset = Math.round(height * 0.003);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const offset = pixel * 4;
      const wideY = y - wideOffset;
      const tightY = y - tightOffset;
      const wideAlpha = wideY >= 0 ? wide[wideY * width + x] / 255 * 0.14 : 0;
      const tightAlpha = tightY >= 0 ? tight[tightY * width + x] / 255 * 0.14 : 0;
      const shadow = 1 - (1 - wideAlpha) * (1 - tightAlpha);
      output[offset] = 0;
      output[offset + 1] = 0;
      output[offset + 2] = 0;
      output[offset + 3] = byte(shadow * 255);
    }
  }
  return output;
}

async function buildFootShadow(alpha, width, height, productBox) {
  const contact = Buffer.alloc(width * height);
  const contactDepth = Math.max(3, Math.round(productBox.height * 0.018));
  const contactTop = Math.max(productBox.top, productBox.bottom - contactDepth + 1);
  for (let y = contactTop; y <= productBox.bottom; y += 1) {
    for (let x = productBox.left; x <= productBox.right; x += 1) {
      contact[y * width + x] = alpha[y * width + x];
    }
  }
  const [tight, wide] = await Promise.all([
    sharp(contact, { raw: { width, height, channels: 1 } })
      .blur(Math.max(1, width * 0.0022))
      .toColourspace('b-w')
      .raw()
      .toBuffer(),
    sharp(contact, { raw: { width, height, channels: 1 } })
      .blur(Math.max(4, width * 0.014))
      .toColourspace('b-w')
      .raw()
      .toBuffer(),
  ]);
  const output = Buffer.alloc(width * height * 4);
  const tightOffset = Math.max(1, Math.round(height * 0.001));
  const wideOffset = Math.max(3, Math.round(height * 0.005));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const offset = pixel * 4;
      const tightY = y - tightOffset;
      const wideY = y - wideOffset;
      const tightShadow = tightY >= 0 ? tight[tightY * width + x] / 255 * 0.36 : 0;
      const wideShadow = wideY >= 0 ? wide[wideY * width + x] / 255 * 0.15 : 0;
      const shadow = 1 - (1 - tightShadow) * (1 - wideShadow);
      output[offset] = 0;
      output[offset + 1] = 0;
      output[offset + 2] = 0;
      output[offset + 3] = byte(shadow * 255);
    }
  }
  return output;
}

function buildDefaultBackground(width, height) {
  const output = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const dx = (x - width / 2) / (width / 2);
      const dy = (y - height / 2) / (height / 2);
      const vignette = clamp((dx * dx + dy * dy) * 0.04, 0, 0.08);
      const base = 239 - y / Math.max(1, height - 1) * 11 - vignette * 255;
      output[offset] = byte(base);
      output[offset + 1] = byte(base - 2);
      output[offset + 2] = byte(base - 5);
      output[offset + 3] = 255;
    }
  }
  return output;
}

function buildOpticalLayer(source, optical, width, height) {
  const output = Buffer.alloc(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    if (source[offset + 3] === 0) continue;
    const response = optical.normalized[pixel];
    const highlight = optical.highlights[pixel];
    const shadow = clamp((1 - response) / Math.max(0.001, 1 - highlight));
    const materialAlpha = highlight + shadow * (1 - highlight);
    const neutral = materialAlpha > 0 ? 255 * highlight / materialAlpha : 0;
    output[offset] = byte(neutral);
    output[offset + 1] = byte(neutral);
    output[offset + 2] = byte(neutral);
    output[offset + 3] = byte(materialAlpha * 255);
  }
  return output;
}

function buildMaterial(source, backdrop, optical, width, height) {
  const output = Buffer.alloc(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    const coverage = source[offset + 3] / 255;
    if (coverage === 0) {
      output[offset] = backdrop[offset];
      output[offset + 1] = backdrop[offset + 1];
      output[offset + 2] = backdrop[offset + 2];
      output[offset + 3] = 255;
      continue;
    }
    const response = optical.normalized[pixel];
    const highlight = optical.highlights[pixel];
    const shadow = clamp((1 - response) / Math.max(0.001, 1 - highlight));
    const materialAlpha = highlight + shadow * (1 - highlight);
    const neutral = materialAlpha > 0 ? 255 * highlight / materialAlpha : 0;
    const combinedAlpha = 1 - coverage + materialAlpha * coverage;
    for (let channel = 0; channel < 3; channel += 1) {
      output[offset + channel] = combinedAlpha > 0
        ? byte((backdrop[offset + channel] * (1 - coverage) + neutral * materialAlpha * coverage) / combinedAlpha)
        : 0;
    }
    output[offset + 3] = byte(combinedAlpha * 255);
  }
  return output;
}

async function compositeLayers(background, size, layers) {
  const backgroundBytes = await encodeRgba(background, size, size);
  return sharp(backgroundBytes)
    .composite(layers.map(input => ({ input, blend: 'over' })))
    .ensureAlpha()
    .raw()
    .toBuffer();
}

async function renderPreview({ background, shadowBytes, sourceBytes, opticalBytes, size, color }) {
  const product = await sharp({ create: { width: size, height: size, channels: 4, background: color } })
    .composite([
      { input: opticalBytes, blend: 'over' },
      { input: sourceBytes, blend: 'dest-in' },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
  const backgroundBytes = await encodeRgba(background, size, size);
  return sharp(backgroundBytes)
    .composite([
      { input: shadowBytes, blend: 'over' },
      { input: product, blend: 'over' },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function writeEdgeContact(preview, alphaSource, box, size, outputPath) {
  const cropSize = Math.min(128, size);
  const half = cropSize / 2;
  const averageCoordinate = (axis, fixed) => {
    let sum = 0;
    let count = 0;
    if (axis === 'x') {
      for (let y = box.top; y <= box.bottom; y += 1) {
        if (alphaSource[(y * size + fixed) * 4 + 3] < 128) continue;
        sum += y;
        count += 1;
      }
    } else {
      for (let x = box.left; x <= box.right; x += 1) {
        if (alphaSource[(fixed * size + x) * 4 + 3] < 128) continue;
        sum += x;
        count += 1;
      }
    }
    return count ? sum / count : size / 2;
  };
  const centers = [
    [averageCoordinate('y', box.top), box.top],
    [box.left, averageCoordinate('x', box.left)],
    [box.right, averageCoordinate('x', box.right)],
    [averageCoordinate('y', box.bottom), box.bottom],
  ];
  const tiles = [];
  for (const [centerX, centerY] of centers) {
    const left = Math.round(clamp(centerX - half, 0, size - cropSize));
    const top = Math.round(clamp(centerY - half, 0, size - cropSize));
    tiles.push(await sharp(preview)
      .extract({ left, top, width: cropSize, height: cropSize })
      .resize(cropSize * 4, cropSize * 4, { kernel: sharp.kernel.nearest })
      .png()
      .toBuffer());
  }
  const tileSize = cropSize * 4;
  const contact = await sharp({
    create: { width: tileSize * 2, height: tileSize * 2, channels: 4, background: '#ffffff' },
  }).composite([
    { input: tiles[0], left: 0, top: 0 },
    { input: tiles[1], left: tileSize, top: 0 },
    { input: tiles[2], left: 0, top: tileSize },
    { input: tiles[3], left: tileSize, top: tileSize },
  ]).png({ compressionLevel: 9 }).toBuffer();
  await fs.writeFile(outputPath, contact);
  return contact;
}

function encodeRgba(data, width, height) {
  return sharp(data, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [sourcePath, outputDir] = process.argv.slice(2);
  compileCutout({ sourcePath, outputDir })
    .then(manifest => console.log(JSON.stringify({ outputDir: path.resolve(outputDir), whiteReference: manifest.material.whiteReference })))
    .catch(error => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
