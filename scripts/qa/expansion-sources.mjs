import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROVENANCE_PATH = path.join(REPO_ROOT, 'assets/product-sources/expansion-15/provenance.json');
const OUTPUT_DIR = path.join(REPO_ROOT, 'artifacts/expansion-15/source-qa');
const EXPECTED_SOURCE_COUNT = 30;
const COMPONENT_ALPHA = 8;
const CORE_ALPHA = 128;
const GREEN = { r: 17, g: 185, b: 129, alpha: 1 };
const GREEN_DARK = '#064e3b';
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

export async function inspectExpansionSources({
  provenancePath = PROVENANCE_PATH,
  outputDir = OUTPUT_DIR,
  expectedSourceCount = EXPECTED_SOURCE_COUNT,
} = {}) {
  outputDir = path.resolve(outputDir);
  const allowedOutputs = [OUTPUT_DIR, path.join(REPO_ROOT, 'artifacts/hard-products/source-qa')];
  if (!allowedOutputs.includes(outputDir)) {
    throw new Error('QA output must be a designated product-source review directory');
  }
  if (!Number.isInteger(expectedSourceCount) || expectedSourceCount < 1) throw new Error('Expected source count must be positive');
  const provenance = JSON.parse(await fs.readFile(provenancePath, 'utf8'));
  if (!Array.isArray(provenance.sources)) throw new Error('provenance.sources must be an array');
  await fs.rm(outputDir, { recursive: true, force: true });
  await fs.mkdir(path.join(outputDir, 'pairs'), { recursive: true });
  await fs.mkdir(path.join(outputDir, 'edges'), { recursive: true });
  await fs.mkdir(path.join(outputDir, 'flagged-components'), { recursive: true });

  const records = [];
  const duplicateNames = duplicates(provenance.sources.map(source => source.name));
  const duplicatePaths = duplicates(provenance.sources.map(source => source.path));
  for (const source of provenance.sources) {
    records.push(await inspectSource(source));
  }

  const flaggedComponentEvidence = [];
  for (const record of records) {
    const components = record.alpha?.components?.disconnected
      .filter(component => component.pixels >= 32 || component.maximumAlpha >= 128) ?? [];
    if (!components.length) continue;
    const evidencePath = path.join(outputDir, 'flagged-components', `${record.name}.png`);
    await writeFlaggedComponentSheet(record, components, evidencePath);
    flaggedComponentEvidence.push({
      source: record.name,
      sheet: relative(evidencePath),
      backgrounds: ['black', 'white'],
      scale: 4,
      components,
    });
  }

  const groups = groupPairs(records);
  const pairReports = [];
  for (const group of groups) {
    const contactSheet = path.join(outputDir, 'pairs', `${group.kind}-pair.png`);
    const edgeSheet = path.join(outputDir, 'edges', `${group.kind}-edges-3x.png`);
    await writePairSheet(group, contactSheet);
    await writeEdgeSheet(group, edgeSheet);
    pairReports.push({
      kind: group.kind,
      complete: Boolean(group.front && group.back),
      views: {
        front: group.front?.name ?? null,
        back: group.back?.name ?? null,
      },
      dimensionsMatch: Boolean(group.front && group.back
        && group.front.actual.width === group.back.actual.width
        && group.front.actual.height === group.back.actual.height),
      contactSheet: relative(contactSheet),
      edgeSheet: relative(edgeSheet),
    });
  }

  const errors = records.flatMap(record => record.findings
    .filter(finding => finding.severity === 'error')
    .map(finding => ({ source: record.name, ...finding })));
  const warnings = records.flatMap(record => record.findings
    .filter(finding => finding.severity === 'warning')
    .map(finding => ({ source: record.name, ...finding })));
  for (const name of duplicateNames) errors.push({ source: name, code: 'duplicate-name', severity: 'error' });
  for (const sourcePath of duplicatePaths) errors.push({ source: sourcePath, code: 'duplicate-path', severity: 'error' });
  for (const pair of pairReports) {
    if (!pair.complete) warnings.push({ source: pair.kind, code: 'incomplete-pair', severity: 'warning' });
    else if (!pair.dimensionsMatch) warnings.push({ source: pair.kind, code: 'paired-canvas-dimensions-differ', severity: 'warning' });
  }

  const completePairs = pairReports.filter(pair => pair.complete).length;
  const report = {
    version: 1,
    generatedAt: new Date().toISOString(),
    status: records.length === expectedSourceCount ? 'complete-inventory' : 'interim-inventory',
    contract: {
      provenance: relative(provenancePath),
      expectedSourceCount,
      componentAlphaThreshold: COMPONENT_ALPHA,
      solidAlphaThreshold: 240,
      sourceMutation: false,
      visualApprovalRequired: true,
      note: 'Numerical checks flag likely defects but do not approve source quality. Review every pair and 3x edge sheet.',
    },
    summary: {
      sourceCount: records.length,
      expectedSourceCount,
      productCount: pairReports.length,
      completePairs,
      incompletePairs: pairReports.length - completePairs,
      errorCount: errors.length,
      warningCount: warnings.length,
      numericalPass: errors.length === 0,
      visualApproval: 'pending',
    },
    errors,
    warnings,
    flaggedComponentEvidence,
    pairs: pairReports,
    sources: records.map(({ absolutePath, ...record }) => record),
  };
  await fs.writeFile(path.join(outputDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

async function inspectSource(source) {
  const findings = [];
  const absolutePath = resolveRepoPath(source.path);
  let bytes;
  try {
    bytes = await fs.readFile(absolutePath);
  } catch (error) {
    return {
      name: source.name,
      path: source.path,
      absolutePath,
      expected: pickExpected(source),
      actual: null,
      alpha: null,
      findings: [{ severity: 'error', code: 'source-unreadable', message: String(error) }],
    };
  }
  const digest = sha256(bytes);
  if (digest !== source.sha256) {
    findings.push({ severity: 'error', code: 'sha256-mismatch', expected: source.sha256, actual: digest });
  }

  const metadata = await sharp(bytes).metadata();
  const actual = {
    sha256: digest,
    format: metadata.format,
    width: metadata.width,
    height: metadata.height,
    channels: metadata.channels,
    hasAlpha: Boolean(metadata.hasAlpha),
    bytes: bytes.length,
  };
  if (metadata.format !== 'png') findings.push({ severity: 'error', code: 'not-png', actual: metadata.format });
  for (const key of ['width', 'height', 'channels']) {
    if (source[key] !== actual[key]) findings.push({ severity: 'error', code: `${key}-mismatch`, expected: source[key], actual: actual[key] });
  }
  if (!metadata.hasAlpha || metadata.channels !== 4) {
    findings.push({ severity: 'error', code: 'not-native-rgba', channels: metadata.channels, hasAlpha: Boolean(metadata.hasAlpha) });
    return { name: source.name, path: source.path, absolutePath, expected: pickExpected(source), actual, alpha: null, findings };
  }

  const decoded = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = analyzeAlpha(decoded.data, decoded.info.width, decoded.info.height);
  if (alpha.transparentPixels === 0 || alpha.solidPixels === 0) {
    findings.push({ severity: 'error', code: 'alpha-lacks-transparent-or-solid-pixels' });
  }
  if (alpha.border.pixelsAtOrAbove8 > 0) {
    findings.push({
      severity: 'error',
      code: 'visible-alpha-touches-canvas-border',
      pixels: alpha.border.pixelsAtOrAbove8,
      maximumAlpha: alpha.border.maximumAlpha,
    });
  } else if (alpha.border.nonZeroPixels > 0) {
    findings.push({
      severity: 'warning',
      code: 'sub-threshold-alpha-dust-on-border',
      pixels: alpha.border.nonZeroPixels,
      maximumAlpha: alpha.border.maximumAlpha,
    });
  }
  if (alpha.boundsAt8) {
    const minimumMargin = Math.min(...Object.values(alpha.boundsAt8.marginPixels));
    const minimumMarginRatio = Math.min(...Object.values(alpha.boundsAt8.marginRatios));
    if (minimumMarginRatio < 0.02) {
      findings.push({ severity: 'error', code: 'source-likely-cut-or-too-close-to-edge', minimumMargin, minimumMarginRatio });
    } else if (minimumMarginRatio < 0.08) {
      findings.push({ severity: 'warning', code: 'source-margin-below-review-target', minimumMargin, minimumMarginRatio });
    }
  }
  if (alpha.opaqueRatio > 0.9 || alpha.coverageAt8Ratio > 0.95) {
    findings.push({
      severity: 'error',
      code: 'likely-baked-opaque-background',
      opaqueRatio: alpha.opaqueRatio,
      coverageAt8Ratio: alpha.coverageAt8Ratio,
    });
  }
  if (alpha.fringe.maximumExpansionPixels > Math.max(8, Math.round(Math.max(actual.width, actual.height) * 0.01))) {
    findings.push({
      severity: 'warning',
      code: 'wide-semitransparent-fringe-or-baked-glow',
      ...alpha.fringe,
    });
  }
  if (alpha.components.disconnectedCount > 0) {
    const obvious = alpha.components.disconnected.filter(component => component.pixels >= 32 || component.maximumAlpha >= 128);
    findings.push({
      severity: obvious.length ? 'error' : 'warning',
      code: obvious.length ? 'obvious-disconnected-alpha-components' : 'small-disconnected-alpha-components',
      componentCount: alpha.components.disconnectedCount,
      disconnectedPixels: alpha.components.disconnectedPixels,
      obviousCount: obvious.length,
    });
  }
  return { name: source.name, path: source.path, absolutePath, expected: pickExpected(source), actual, alpha, findings };
}

function analyzeAlpha(data, width, height) {
  let transparentPixels = 0;
  let solidPixels = 0;
  let partialPixels = 0;
  let pixelsAtOrAbove8 = 0;
  let fringePixels = 0;
  let borderNonZero = 0;
  let borderAt8 = 0;
  let borderMaximum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha === 0) transparentPixels += 1;
      else if (alpha >= 240) solidPixels += 1;
      else partialPixels += 1;
      if (alpha >= COMPONENT_ALPHA) pixelsAtOrAbove8 += 1;
      if (alpha >= COMPONENT_ALPHA && alpha < CORE_ALPHA) fringePixels += 1;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        if (alpha > 0) borderNonZero += 1;
        if (alpha >= COMPONENT_ALPHA) borderAt8 += 1;
        borderMaximum = Math.max(borderMaximum, alpha);
      }
    }
  }
  const boundsAt8 = alphaBounds(data, width, height, COMPONENT_ALPHA);
  const coreBounds = alphaBounds(data, width, height, CORE_ALPHA);
  const components = connectedComponents(data, width, height, COMPONENT_ALPHA);
  const total = width * height;
  return {
    transparentPixels,
    solidPixels,
    partialPixels,
    pixelsAtOrAbove8,
    coverageAt8Ratio: pixelsAtOrAbove8 / total,
    opaqueRatio: solidPixels / total,
    fringePixels,
    fringeRatioOfVisible: fringePixels / Math.max(1, pixelsAtOrAbove8),
    border: {
      nonZeroPixels: borderNonZero,
      pixelsAtOrAbove8: borderAt8,
      maximumAlpha: borderMaximum,
    },
    boundsAt8: describeBounds(boundsAt8, width, height),
    coreBounds: describeBounds(coreBounds, width, height),
    fringe: describeFringe(boundsAt8, coreBounds),
    components,
  };
}

function connectedComponents(data, width, height, threshold) {
  const pixelCount = width * height;
  const visited = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  const components = [];
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    if (visited[pixel] || data[pixel * 4 + 3] < threshold) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = pixel;
    visited[pixel] = 1;
    let pixels = 0;
    let alphaSum = 0;
    let maximumAlpha = 0;
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      const alpha = data[current * 4 + 3];
      pixels += 1;
      alphaSum += alpha;
      maximumAlpha = Math.max(maximumAlpha, alpha);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) continue;
          const next = nextY * width + nextX;
          if (visited[next] || data[next * 4 + 3] < threshold) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    components.push({ pixels, alphaSum, maximumAlpha, bounds: { left, top, right, bottom } });
  }
  components.sort((a, b) => b.pixels - a.pixels);
  const disconnected = components.slice(1);
  return {
    count: components.length,
    main: components[0] ?? null,
    disconnectedCount: disconnected.length,
    disconnectedPixels: disconnected.reduce((sum, component) => sum + component.pixels, 0),
    disconnected: disconnected.slice(0, 50),
    omittedDisconnectedComponents: Math.max(0, disconnected.length - 50),
  };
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

function describeBounds(bounds, width, height) {
  if (!bounds) return null;
  const marginPixels = {
    left: bounds.left,
    top: bounds.top,
    right: width - 1 - bounds.right,
    bottom: height - 1 - bounds.bottom,
  };
  return {
    ...bounds,
    marginPixels,
    marginRatios: {
      left: marginPixels.left / width,
      top: marginPixels.top / height,
      right: marginPixels.right / width,
      bottom: marginPixels.bottom / height,
    },
  };
}

function describeFringe(bounds, coreBounds) {
  if (!bounds || !coreBounds) return { maximumExpansionPixels: 0, expansionPixels: null };
  const expansionPixels = {
    left: coreBounds.left - bounds.left,
    top: coreBounds.top - bounds.top,
    right: bounds.right - coreBounds.right,
    bottom: bounds.bottom - coreBounds.bottom,
  };
  return { maximumExpansionPixels: Math.max(...Object.values(expansionPixels)), expansionPixels };
}

function groupPairs(records) {
  const byKind = new Map();
  for (const record of records) {
    const match = /^(.*)-(front|back)$/.exec(record.name);
    const kind = match?.[1] ?? record.name;
    const view = match?.[2] ?? 'front';
    if (!byKind.has(kind)) byKind.set(kind, { kind, front: null, back: null });
    byKind.get(kind)[view] = record;
  }
  return [...byKind.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}

async function writePairSheet(group, outputPath) {
  const panels = await Promise.all([
    renderSourcePanel(group.front, 'FRONT'),
    renderSourcePanel(group.back, 'BACK'),
  ]);
  await sharp({ create: { width: 1320, height: 700, channels: 4, background: GREEN_DARK } })
    .composite(panels.map((input, index) => ({ input, left: 10 + index * 655, top: 10 })))
    .png({ compressionLevel: 9 })
    .toFile(outputPath);
}

async function renderSourcePanel(record, viewLabel) {
  const width = 645;
  const height = 680;
  const label = record ? `${record.name} | ${record.actual.width}x${record.actual.height}` : `${viewLabel} | MISSING`;
  const composites = [{ input: labelSvg(width, 48, label), left: 0, top: 0 }];
  if (record?.actual) {
    const image = await sharp(record.absolutePath)
      .resize({ width: 605, height: 605, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    composites.push({ input: image, left: 20, top: 58 });
  }
  return sharp({ create: { width, height, channels: 4, background: record ? GREEN : { r: 70, g: 78, b: 88, alpha: 1 } } })
    .composite(composites)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function writeEdgeSheet(group, outputPath) {
  const rows = await Promise.all([
    renderEdgeRow(group.front, 'FRONT'),
    renderEdgeRow(group.back, 'BACK'),
  ]);
  await sharp({ create: { width: 1220, height: 680, channels: 4, background: GREEN_DARK } })
    .composite(rows.map((input, index) => ({ input, left: 10, top: 10 + index * 335 })))
    .png({ compressionLevel: 9 })
    .toFile(outputPath);
}

async function renderEdgeRow(record, viewLabel) {
  const row = sharp({ create: { width: 1200, height: 325, channels: 4, background: '#0f766e' } });
  if (!record?.alpha?.components?.main) {
    return row.composite([{ input: labelSvg(1200, 325, `${viewLabel} | MISSING`), left: 0, top: 0 }]).png().toBuffer();
  }
  const bytes = await fs.readFile(record.absolutePath);
  const decoded = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const bounds = record.alpha.components.main.bounds;
  const points = edgePoints(decoded.data, decoded.info.width, decoded.info.height, bounds);
  const labels = ['TOP', 'RIGHT', 'BOTTOM', 'LEFT'];
  const tiles = await Promise.all(points.map((point, index) => renderEdgeTile(bytes, decoded.info, point, labels[index])));
  return row.composite(tiles.map((input, index) => ({ input, left: index * 300, top: 0 }))).png({ compressionLevel: 9 }).toBuffer();
}

function edgePoints(data, width, height, bounds) {
  const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const topXs = [];
  const bottomXs = [];
  const leftYs = [];
  const rightYs = [];
  for (let x = bounds.left; x <= bounds.right; x += 1) {
    if (data[(bounds.top * width + x) * 4 + 3] >= COMPONENT_ALPHA) topXs.push(x);
    if (data[(bounds.bottom * width + x) * 4 + 3] >= COMPONENT_ALPHA) bottomXs.push(x);
  }
  for (let y = bounds.top; y <= bounds.bottom; y += 1) {
    if (data[(y * width + bounds.left) * 4 + 3] >= COMPONENT_ALPHA) leftYs.push(y);
    if (data[(y * width + bounds.right) * 4 + 3] >= COMPONENT_ALPHA) rightYs.push(y);
  }
  return [
    { x: average(topXs), y: bounds.top },
    { x: bounds.right, y: average(rightYs) },
    { x: average(bottomXs), y: bounds.bottom },
    { x: bounds.left, y: average(leftYs) },
  ];
}

async function renderEdgeTile(sourceBytes, info, point, label) {
  const cropSize = Math.min(96, info.width, info.height);
  const left = Math.round(clamp(point.x - cropSize / 2, 0, info.width - cropSize));
  const top = Math.round(clamp(point.y - cropSize / 2, 0, info.height - cropSize));
  const crop = await sharp(sourceBytes).extract({ left, top, width: cropSize, height: cropSize }).png().toBuffer();
  const flattened = await sharp({ create: { width: cropSize, height: cropSize, channels: 4, background: GREEN } })
    .composite([{ input: crop }])
    .png()
    .toBuffer();
  const onGreen = await sharp(flattened)
    .resize(cropSize * 3, cropSize * 3, { kernel: sharp.kernel.nearest })
    .png()
    .toBuffer();
  return sharp({ create: { width: 300, height: 325, channels: 4, background: GREEN_DARK } })
    .composite([
      { input: labelSvg(300, 32, `${label} | 3x`), left: 0, top: 0 },
      { input: onGreen, left: 6, top: 34 },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function writeFlaggedComponentSheet(record, components, outputPath) {
  const rows = await Promise.all(components.map((component, index) => renderFlaggedComponentRow(
    record.absolutePath,
    record.actual,
    component,
    index + 1,
  )));
  const headerHeight = 52;
  const rowHeight = 438;
  await sharp({
    create: {
      width: 800,
      height: headerHeight + rows.length * rowHeight,
      channels: 4,
      background: GREEN_DARK,
    },
  }).composite([
    { input: labelSvg(800, headerHeight, `${record.name} | flagged alpha components`), left: 0, top: 0 },
    ...rows.map((input, index) => ({ input, left: 0, top: headerHeight + index * rowHeight })),
  ]).png({ compressionLevel: 9 }).toFile(outputPath);
}

async function renderFlaggedComponentRow(sourcePath, info, component, number) {
  const padding = 20;
  const minimumCrop = 96;
  const componentWidth = component.bounds.right - component.bounds.left + 1;
  const componentHeight = component.bounds.bottom - component.bounds.top + 1;
  const cropWidth = Math.min(info.width, Math.max(minimumCrop, componentWidth + padding * 2));
  const cropHeight = Math.min(info.height, Math.max(minimumCrop, componentHeight + padding * 2));
  const centerX = (component.bounds.left + component.bounds.right) / 2;
  const centerY = (component.bounds.top + component.bounds.bottom) / 2;
  const left = Math.round(clamp(centerX - cropWidth / 2, 0, info.width - cropWidth));
  const top = Math.round(clamp(centerY - cropHeight / 2, 0, info.height - cropHeight));
  const crop = await sharp(sourcePath).extract({ left, top, width: cropWidth, height: cropHeight }).png().toBuffer();
  const targetWidth = 384;
  const targetHeight = 384;
  const panels = await Promise.all([
    flattenAndScale(crop, cropWidth, cropHeight, '#000000', targetWidth, targetHeight),
    flattenAndScale(crop, cropWidth, cropHeight, '#ffffff', targetWidth, targetHeight),
  ]);
  const label = `#${number} pixels=${component.pixels} maxA=${component.maximumAlpha} bbox=${component.bounds.left},${component.bounds.top}-${component.bounds.right},${component.bounds.bottom}`;
  return sharp({ create: { width: 800, height: 438, channels: 4, background: '#111827' } })
    .composite([
      { input: labelSvg(800, 44, label), left: 0, top: 0 },
      { input: panels[0], left: 8, top: 48 },
      { input: panels[1], left: 408, top: 48 },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function flattenAndScale(crop, cropWidth, cropHeight, background, targetWidth, targetHeight) {
  const flattened = await sharp({
    create: { width: cropWidth, height: cropHeight, channels: 4, background },
  }).composite([{ input: crop }]).png().toBuffer();
  return sharp(flattened)
    .resize(targetWidth, targetHeight, { fit: 'fill', kernel: sharp.kernel.nearest })
    .png()
    .toBuffer();
}

function labelSvg(width, height, label) {
  const escaped = String(label).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character]);
  return Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#052e2b"/><text x="14" y="${Math.round(height / 2 + 7)}" fill="#ffffff" font-family="Arial,sans-serif" font-size="20" font-weight="700">${escaped}</text></svg>`);
}

function resolveRepoPath(value) {
  if (typeof value !== 'string' || !value || path.isAbsolute(value)) throw new Error(`Source path must be repo-relative: ${value}`);
  const absolute = path.resolve(REPO_ROOT, value);
  if (!absolute.startsWith(`${REPO_ROOT}${path.sep}`)) throw new Error(`Source path escapes repository: ${value}`);
  return absolute;
}

function pickExpected(source) {
  return Object.fromEntries(['sha256', 'width', 'height', 'channels', 'hasAlpha', 'status']
    .filter(key => source[key] !== undefined)
    .map(key => [key, source[key]]));
}

function duplicates(values) {
  const seen = new Set();
  const repeated = new Set();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return [...repeated];
}

function relative(value) {
  return path.relative(REPO_ROOT, value).split(path.sep).join('/');
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  inspectExpansionSources()
    .then(report => console.log(JSON.stringify({ status: report.status, ...report.summary, report: relative(path.join(OUTPUT_DIR, 'report.json')) })))
    .catch(error => {
      console.error(error instanceof Error ? error.stack : error);
      process.exitCode = 1;
    });
}
