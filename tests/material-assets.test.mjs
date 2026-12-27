import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { getSurfaceConfig, mapArtworkPoint } from '../src/lib/product-surfaces.mjs';
import { NEW_PRODUCT_PROFILES, PHOTO_PRODUCT_KINDS } from '../shared/product-kinds.mjs';

const kinds = [...PHOTO_PRODUCT_KINDS];
const views = ['front', 'back'];
const root = fileURLToPath(new URL('../public/mockup-templates/v4/', import.meta.url));
const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const manifestPath = path.join(root, 'manifest.json');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function expectedMaterial(kind, view) {
  if (view === 'back' && (kind === 'mousepad' || ['doormat','pet-food-mat','bath-mat','garden-kneeling-pad','yoga-mat'].includes(kind))) return 'rubber';
  return NEW_PRODUCT_PROFILES[kind]?.profile ?? (kind === 'mug' ? 'ceramic' : 'cloth');
}

async function readManifest() {
  return JSON.parse(await fs.readFile(manifestPath, 'utf8'));
}

async function readPublished(entry, name) {
  const descriptor = entry.files?.[name];
  assert.ok(descriptor?.file, `${entry.kind ?? 'product'}: missing ${name} file`);
  assert.match(descriptor.file, /\.png$/i, `${entry.kind ?? 'product'}: ${name} must be PNG`);
  assert.doesNotMatch(descriptor.file, /\.svg(?:$|[?#])/i, `${entry.kind ?? 'product'}: ${name} must not use SVG`);
  const filename = path.resolve(root, descriptor.file);
  const relative = path.relative(root, filename);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), `${entry.kind ?? 'product'}: ${name} escapes the v4 root`);
  const bytes = await fs.readFile(filename);
  assert.equal(sha256(bytes), descriptor.sha256, `${entry.kind ?? 'product'}: ${name} hash drifted`);
  const decoded = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(decoded.info.width, 2048, `${entry.kind ?? 'product'}: ${name} width`);
  assert.equal(decoded.info.height, 1024, `${entry.kind ?? 'product'}: ${name} height`);
  assert.equal(decoded.info.channels, 4, `${entry.kind ?? 'product'}: ${name} must decode as RGBA`);
  return decoded.data;
}

function sourcePath(value) {
  assert.equal(typeof value, 'string');
  const resolved = path.isAbsolute(value) ? value : path.resolve(repoRoot, value);
  const relative = path.relative(repoRoot, resolved);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), `source path is outside the repository: ${value}`);
  return resolved;
}

function sourceCrop(provenance, metadata) {
  return provenance.stage.sourceCrop ?? { left: 0, top: 0, width: metadata.width, height: metadata.height, mode: 'full-source' };
}

function compositeChannel(foreground, alpha, background) {
  return Math.round((foreground * alpha + background * (255 - alpha)) / 255);
}

function luminance(red, green, blue) {
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

test('published v4 assets are hash-addressed native-alpha diptychs', async () => {
  const manifest = await readManifest();
  assert.equal(manifest.version, 4);
  assert.equal(manifest.revision, 'native-alpha-v4');
  assert.equal(manifest.colorIndependent, true);
  assert.equal(manifest.backgroundIndependent, true);
  assert.equal(manifest.base, 'separate-background-and-product-color');
  assert.equal(manifest.coverage, 'native-source-alpha');
  assert.deepEqual(Object.keys(manifest.products).sort(), [...kinds].sort());

  for (const kind of kinds) {
    const entry = { ...manifest.products[kind], kind };
    await Promise.all(['photo', 'material', 'optical', 'shadow', 'coverage', 'backdrop'].map(name => readPublished(entry, name)));
    for (const view of views) {
      const provenance = entry.views?.[view];
      assert.equal(provenance?.stage?.width, 1024, `${kind} ${view}: stage width`);
      assert.equal(provenance?.stage?.height, 1024, `${kind} ${view}: stage height`);
      assert.equal(provenance?.material?.blendMode, 'source-over', `${kind} ${view}: blend mode`);
      assert.equal(provenance?.material?.colorIndependent, true, `${kind} ${view}: material depends on a baked color`);
      assert.equal(provenance?.material?.nativeAlphaDirect, true, `${kind} ${view}: native alpha contract missing`);
      assert.equal(provenance?.material?.materialType ?? 'cloth', expectedMaterial(kind, view), `${kind} ${view}: material type`);

      assert.match(provenance.sourcePath, /\.png$/i, `${kind} ${view}: compiler source must be raster PNG`);
      assert.doesNotMatch(provenance.sourcePath, /\.svg(?:$|[?#])/i, `${kind} ${view}: compiler still consumes SVG`);
      const bytes = await fs.readFile(sourcePath(provenance.sourcePath));
      assert.equal(sha256(bytes), provenance.sourceSha256, `${kind} ${view}: source provenance hash drifted`);
      const metadata = await sharp(bytes).metadata();
      assert.equal(metadata.hasAlpha, true, `${kind} ${view}: source lost native alpha`);
      assert.equal(metadata.channels, 4, `${kind} ${view}: source must be native RGBA`);
      const crop = sourceCrop(provenance, metadata);
      assert.ok(['full-source', 'native-alpha-content-window'].includes(crop.mode), `${kind} ${view}: invalid source crop mode`);
      if (crop.mode === 'native-alpha-content-window') {
        assert.ok(crop.discardedAlpha?.maxAlpha <= 1, `${kind} ${view}: framing crop discarded visible alpha`);
      }
    }
  }
});

test('published coverage is the staged native source alpha without thresholding', async () => {
  const manifest = await readManifest();
  for (const kind of kinds) {
    const entry = { ...manifest.products[kind], kind };
    const coverage = await readPublished(entry, 'coverage');
    for (const [viewIndex, view] of views.entries()) {
      const provenance = entry.views[view];
      const placement = provenance.stage.placement;
      const filename = sourcePath(provenance.sourcePath);
      const metadata = await sharp(filename).metadata();
      const crop = sourceCrop(provenance, metadata);
      const pipeline = sharp(filename);
      if (crop.mode !== 'full-source') pipeline.extract({ left: crop.left, top: crop.top, width: crop.width, height: crop.height });
      const source = await pipeline
        .resize(placement.width, placement.height, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      let transparent = 0;
      let solid = 0;
      let partial = 0;
      for (let y = 0; y < 1024; y += 1) {
        for (let x = 0; x < 1024; x += 1) {
          const publishedOffset = (y * 2048 + viewIndex * 1024 + x) * 4;
          let expectedAlpha = 0;
          const sourceX = x - placement.left;
          const sourceY = y - placement.top;
          if (sourceX >= 0 && sourceY >= 0 && sourceX < source.info.width && sourceY < source.info.height) {
            expectedAlpha = source.data[(sourceY * source.info.width + sourceX) * 4 + 3];
          }
          const actualAlpha = coverage[publishedOffset + 3];
          if (actualAlpha !== expectedAlpha) assert.fail(`${kind} ${view}: staged alpha changed at ${x},${y}`);
          if (actualAlpha === 0) transparent += 1;
          else if (actualAlpha >= 240) solid += 1;
          else partial += 1;
        }
      }
      assert.ok(transparent > 1000, `${kind} ${view}: transparent background is missing`);
      assert.ok(solid > 1000, `${kind} ${view}: solid product coverage is missing`);
      assert.ok(partial > 100, `${kind} ${view}: partial silhouette alpha was thresholded away`);
    }
  }
});

test('optical and shadow layers contain no baked background color', async () => {
  const manifest = await readManifest();
  for (const kind of kinds) {
    const entry = { ...manifest.products[kind], kind };
    const [optical, shadow, coverage] = await Promise.all(['optical', 'shadow', 'coverage'].map(name => readPublished(entry, name)));
    let opticalPixels = 0;
    const shadowPixels = [0, 0];
    let opticalAlphaMinimum = 255;
    let opticalAlphaMaximum = 0;
    for (let offset = 0; offset < optical.length; offset += 4) {
      const sourceAlpha = coverage[offset + 3];
      if (sourceAlpha === 0) {
        if (optical[offset + 3] !== 0) assert.fail(`${kind}: optical layer contains background at pixel ${offset / 4}`);
      }
      if (optical[offset + 3] > 0) {
        opticalPixels += 1;
        opticalAlphaMinimum = Math.min(opticalAlphaMinimum, optical[offset + 3]);
        opticalAlphaMaximum = Math.max(opticalAlphaMaximum, optical[offset + 3]);
        if (optical[offset] !== optical[offset + 1] || optical[offset] !== optical[offset + 2]) {
          assert.fail(`${kind}: optical response contains a color cast at pixel ${offset / 4}`);
        }
      }
      if (shadow[offset] !== 0 || shadow[offset + 1] !== 0 || shadow[offset + 2] !== 0) {
        assert.fail(`${kind}: shadow layer contains non-black RGB at pixel ${offset / 4}`);
      }
      if (shadow[offset + 3] > 0) {
        const pixel = offset / 4;
        shadowPixels[(pixel % 2048) < 1024 ? 0 : 1] += 1;
      }
    }
    assert.ok(opticalPixels > 10000, `${kind}: optical response is empty`);
    assert.ok(opticalAlphaMaximum - opticalAlphaMinimum > 10, `${kind}: optical response is flat`);
    for (const [viewIndex, view] of views.entries()) {
      const shadowType = entry.views[view].material.shadowType;
      if (shadowType === 'none') assert.equal(shadowPixels[viewIndex], 0, `${kind} ${view}: shadowType none must keep the shadow layer empty`);
      else assert.ok(shadowPixels[viewIndex] > 1000, `${kind} ${view}: ${shadowType} background shadow is empty`);
    }
  }
});

test('v4 layers reconstruct the default photo with native coverage applied once', async () => {
  const manifest = await readManifest();
  for (const kind of kinds) {
    const entry = { ...manifest.products[kind], kind };
    const [photo, optical, coverage, backdrop] = await Promise.all(
      ['photo', 'optical', 'coverage', 'backdrop'].map(name => readPublished(entry, name)),
    );
    let partialPixels = 0;
    for (let offset = 0; offset < optical.length; offset += 4) {
      const coverageAlpha = coverage[offset + 3];
      if (photo[offset + 3] !== 255) assert.fail(`${kind}: published photo is transparent at pixel ${offset / 4}`);
      for (let channel = 0; channel < 3; channel += 1) {
        const whiteProduct = compositeChannel(optical[offset + channel], optical[offset + 3], 255);
        const reconstructed = compositeChannel(whiteProduct, coverageAlpha, backdrop[offset + channel]);
        if (Math.abs(reconstructed - photo[offset + channel]) > 2.1) assert.fail(`${kind}: layered reconstruction drifted at pixel ${offset / 4}`);
      }
      if (coverageAlpha > 0 && coverageAlpha < 240) partialPixels += 1;
    }
    assert.ok(partialPixels > 200, `${kind}: partial native alpha is missing`);
  }
});

test('product interior is background-invariant and preserves red and black shading', async () => {
  const manifest = await readManifest();
  const redBase = [173, 59, 53];
  const blackBase = [22, 25, 28];
  for (const kind of kinds) {
    const entry = { ...manifest.products[kind], kind };
    const [optical, shadow, coverage] = await Promise.all(['optical', 'shadow', 'coverage'].map(name => readPublished(entry, name)));
    let solidPixels = 0;
    let opaquePixels = 0;
    let redHuePixels = 0;
    let redMinimum = 255;
    let redMaximum = 0;
    let blackMinimum = 255;
    let blackMaximum = 0;
    for (let offset = 0; offset < optical.length; offset += 4) {
      const coverageAlpha = coverage[offset + 3];
      if (coverageAlpha < 240) continue;
      solidPixels += 1;
      const alpha = optical[offset + 3];
      const red = redBase.map((base, channel) => compositeChannel(optical[offset + channel], alpha, base));
      const black = blackBase.map((base, channel) => compositeChannel(optical[offset + channel], alpha, base));
      if (coverageAlpha === 255) {
        opaquePixels += 1;
        const paleBackground = [240, 230, 220].map((base, channel) => compositeChannel(shadow[offset + channel], shadow[offset + 3], base));
        const darkBackground = [35, 45, 55].map((base, channel) => compositeChannel(shadow[offset + channel], shadow[offset + 3], base));
        for (let channel = 0; channel < 3; channel += 1) {
          assert.equal(compositeChannel(red[channel], coverageAlpha, paleBackground[channel]), compositeChannel(red[channel], coverageAlpha, darkBackground[channel]), `${kind}: opaque product interior depends on background`);
        }
      }
      if (red[0] > red[1] + 12 && red[0] > red[2] + 12) redHuePixels += 1;
      const redLight = luminance(...red);
      const blackLight = luminance(...black);
      redMinimum = Math.min(redMinimum, redLight);
      redMaximum = Math.max(redMaximum, redLight);
      blackMinimum = Math.min(blackMinimum, blackLight);
      blackMaximum = Math.max(blackMaximum, blackLight);
    }
    assert.ok(solidPixels > 10000, `${kind}: solid product region is missing`);
    assert.ok(opaquePixels > 1000, `${kind}: opaque product interior is missing`);
    assert.ok(redHuePixels / solidPixels > 0.98, `${kind}: red base loses its hue inside the product`);
    assert.ok(redMaximum - redMinimum > 15, `${kind}: red material response is flat`);
    assert.ok(blackMaximum - blackMinimum > 10, `${kind}: black material response is flat`);
  }
});

test('every calibrated print quad stays on solid native product coverage', async () => {
  const manifest = await readManifest();
  for (const kind of kinds) {
    const entry = { ...manifest.products[kind], kind };
    const coverage = await readPublished(entry, 'coverage');
    for (const [viewIndex, view] of views.entries()) {
      const surface = getSurfaceConfig(kind, view);
      for (let row = 0; row <= 20; row += 1) {
        for (let column = 0; column <= 20; column += 1) {
          const point = mapArtworkPoint(surface.quad, column / 20, row / 20);
          const x = viewIndex * 1024 + Math.min(1023, Math.floor(point.x * 1024));
          const y = Math.min(1023, Math.floor(point.y * 1024));
          const alpha = coverage[(y * 2048 + x) * 4 + 3];
          assert.ok(alpha >= 240, `${kind} ${view}: print quad leaves solid product coverage at grid ${column},${row}`);
        }
      }
    }
  }
});

test('native coverage preserves handle openings without old source-coordinate probes', async () => {
  const manifest = await readManifest();
  for (const kind of ['tote', 'wine-tote']) {
    const tote = { ...manifest.products[kind], kind };
    const [toteOptical, toteCoverage, toteShadow] = await Promise.all(
      ['optical', 'coverage', 'shadow'].map(name => readPublished(tote, name)),
    );
    for (const viewIndex of [0, 1]) {
      const x = viewIndex * 1024 + 512;
      const y = Math.floor(1024 * 0.2);
      const offset = (y * 2048 + x) * 4;
      assert.equal(toteCoverage[offset + 3], 0, `${kind} ${views[viewIndex]}: handle opening is not transparent`);
      assert.equal(toteOptical[offset + 3], 0, `${kind} ${views[viewIndex]}: handle opening contains optical product data`);
      const pale = compositeChannel(0, toteShadow[offset + 3], 240);
      const dark = compositeChannel(0, toteShadow[offset + 3], 35);
      assert.notEqual(pale, dark, `${kind} ${views[viewIndex]}: handle opening does not reveal the selected background and shadow`);
    }
  }

  const pad = manifest.products['garden-kneeling-pad'];
  const padCoverage = await readPublished(pad, 'coverage');
  for (const [index, view] of views.entries()) {
    const openings = transparentComponents(padCoverage, 2048, 1024, index * 1024, 1024);
    assert.equal(openings.filter(area => area > 5000).length, 1, `garden pad ${view}: expected one open hand grip`);
  }

  const mug = { ...manifest.products.mug, kind: 'mug' };
  const mugCoverage = await readPublished(mug, 'coverage');
  for (const [viewIndex, view] of views.entries()) {
    const enclosed = transparentComponents(mugCoverage, 2048, 1024, viewIndex * 1024, 1024);
    assert.ok(enclosed.some(area => area > 100), `mug ${view}: no enclosed transparent handle opening`);
  }
});

test('active v4 runtime references only separate raster layers', () => {
  assert.equal(kinds.length, 50);
  for (const kind of kinds) {
    for (const view of views) {
      const surface = getSurfaceConfig(kind, view);
      assert.equal(surface.kind, kind, `${kind} ${view}: runtime fell back to another product kind`);
      assert.equal(surface.material, expectedMaterial(kind, view), `${kind} ${view}: runtime material`);
      assert.match(surface.templateUrl, /^\/mockup-templates\/v4\/.+\.png$/i);
      assert.match(surface.materialLayerUrl, /^\/mockup-templates\/v4\/.+-optical\.png$/i);
      assert.match(surface.coverageLayerUrl, /^\/mockup-templates\/v4\/.+-source\.png$/i);
      assert.match(surface.shadowLayerUrl, /^\/mockup-templates\/v4\/.+-shadow\.png$/i);
      assert.doesNotMatch(JSON.stringify(surface), /\.svg(?:$|[?"#])/i, `${kind} ${view}: active surface still consumes SVG`);
    }
  }
});

test('published template provenance is committed and hash-verified', async () => {
  const manifest = await readManifest();
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot }).toString().split('\0'));
  const verify = async (label, file, expected) => {
    assert.ok(tracked.has(file), `${label}: ${file} is not committed`);
    assert.equal(sha256(await fs.readFile(path.join(repoRoot, file))), expected, `${label}: ${file} hash drifted`);
  };
  for (const [kind, entry] of Object.entries(manifest.products)) {
    const template = entry.template;
    if (!template?.manifestPath) continue;
    await verify(kind, template.manifestPath, template.manifestSha256);
    const build = JSON.parse(await fs.readFile(path.join(repoRoot, template.manifestPath), 'utf8'));
    await verify(kind, build.spec.path, build.spec.sha256);
    for (const [view, original] of Object.entries(template.original ?? {})) {
      await verify(`${kind} ${view}`, original.path, original.sha256);
    }
  }
});

function transparentComponents(data, width, height, left, viewWidth) {
  const visited = new Uint8Array(viewWidth * height);
  const enclosed = [];
  const indexInView = (x, y) => y * viewWidth + x;
  for (let startY = 0; startY < height; startY += 1) {
    for (let startX = 0; startX < viewWidth; startX += 1) {
      const start = indexInView(startX, startY);
      if (visited[start] || data[(startY * width + left + startX) * 4 + 3] > 1) continue;
      visited[start] = 1;
      const queue = [start];
      let touchesBorder = false;
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const current = queue[cursor];
        const x = current % viewWidth;
        const y = Math.floor(current / viewWidth);
        if (x === 0 || y === 0 || x === viewWidth - 1 || y === height - 1) touchesBorder = true;
        for (const [nextX, nextY] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (nextX < 0 || nextY < 0 || nextX >= viewWidth || nextY >= height) continue;
          const next = indexInView(nextX, nextY);
          if (visited[next] || data[(nextY * width + left + nextX) * 4 + 3] > 1) continue;
          visited[next] = 1;
          queue.push(next);
        }
      }
      if (!touchesBorder) enclosed.push(queue.length);
    }
  }
  return enclosed;
}

test('guitar strap retains both buttonholes on each side', async () => {
  const manifest = await readManifest();
  const coverage = await readPublished(manifest.products['guitar-strap'], 'coverage');
  for (const [index, centers] of [[366, 644], [378, 653]].entries()) {
    for (const x of centers) {
      const alpha = (dx, dy) => coverage[((887 + dy) * 2048 + index * 1024 + x + dx) * 4 + 3];
      for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) {
        assert.ok(alpha(dx, dy) < 8, `${views[index]} buttonhole at ${x} is filled`);
      }
      assert.ok(alpha(-18, 0) >= 240 && alpha(18, 0) >= 240, 'buttonhole must sit inside its tab');
    }
  }
});

test('picnic blanket retains four open stake loops on each side', async () => {
  const entry = (await readManifest()).products['picnic-blanket'];
  const coverage = await readPublished(entry, 'coverage');
  for (const [index, view] of views.entries()) {
    for (const top of [0, 512]) {
      const rows = coverage.subarray(top * 2048 * 4);
      for (const left of [0, 512]) {
        const holes = transparentComponents(rows, 2048, 512, index * 1024 + left, 512);
        assert.ok(holes.some(area => area > 40), `${view} loop at ${left},${top}`);
      }
    }
  }
});

test('camera neck strap retains both open attachment rings in each view', async () => {
  const entry = (await readManifest()).products['camera-neck-strap'];
  const coverage = await readPublished(entry, 'coverage');
  for (const [index, view] of views.entries()) {
    const holes = transparentComponents(coverage, 2048, 1024, index * 1024, 1024);
    assert.equal(holes.filter(area => area > 500).length, 2, view);
  }
});

test('golf towel keeps both bag loops open and the front print inside the fabric', async () => {
  const entry = (await readManifest()).products['golf-towel'];
  const coverage = await readPublished(entry, 'coverage');
  for (const [side, x] of [298, 725].entries()) {
    assert.ok(transparentComponents(coverage, 2048, 1024, side * 1024, 1024).some(area => area > 350));
    assert.ok(coverage[(126 * 2048 + side * 1024 + x) * 4 + 3] <= 1);
  }
  const {quad} = getSurfaceConfig('golf-towel', 'front');
  for (let y = Math.floor(quad[0].y * 1024); y <= quad[2].y * 1024; y++) {
    for (let x = Math.floor(quad[0].x * 1024); x <= quad[2].x * 1024; x++) {
      assert.ok(coverage[(y * 2048 + x) * 4 + 3] >= 240);
    }
  }
});

test('key rack keeps both mounting bores and all five hook openings clear', async () => {
  const pixels = await readPublished((await readManifest()).products['key-rack'], 'coverage');
  for (const view of views) {
    const alpha = (x, y) => {
      const column = Math.round(512 + x * 2.8);
      const row = Math.round(512 + y * 2.8);
      return pixels[(row * 2048 + (view === 'front' ? column : 2047 - column)) * 4 + 3];
    };
    for (const x of [-137, 137]) {
      assert.equal(alpha(x, -45), 0);
      assert.equal(alpha(x, -39), 255);
    }
    for (const x of [-112, -56, 0, 56, 112]) {
      assert.equal(alpha(x - 10, 50), 255);
      assert.equal(alpha(x, 50), 0);
      assert.equal(alpha(x + 10, 50), 255);
      assert.equal(alpha(x, 71), 255);
    }
  }
});

test('scrunchie keeps the central opening clear and both print surfaces on the stitched cuff', async () => {
  const {data, info} = await sharp(path.join(root, 'layers/scrunchie-source.png')).raw().toBuffer({resolveWithObject:true});
  const side = info.height;
  for (const [index, view] of views.entries()) {
    const alpha = (x, y) => data[(y * info.width + index * side + x) * 4 + 3];
    assert.equal(alpha(side / 2, side / 2), 0, view);
    const {quad} = getSurfaceConfig('scrunchie', view);
    for (const {x, y} of quad) {
      assert.ok(x >= .38 && x <= .60 && y >= .73 && y <= .87, view);
    }
    for (let y = Math.floor(quad[0].y * side); y <= quad[2].y * side; y++) {
      for (let x = Math.floor(quad[0].x * side); x <= quad[2].x * side; x++) {
        assert.ok(alpha(x, y) >= 250, view);
      }
    }
  }
});

test('both laundry hamper views preserve two handle openings and a solid print panel', async () => {
  const entry = (await readManifest()).products['laundry-hamper'];
  const coverage = await readPublished(entry, 'coverage');
  for (const [index, view] of views.entries()) {
    const left = index * 1024;
    const alpha = (x, y) => coverage[(y * 2048 + left + x) * 4 + 3];
    // Native fabric and handle gaps have small variations in coverage.
    for (const x of [207, 817]) {
      for (const y of [345, 355, 365]) assert.ok(alpha(x, y) < 10, view);
    }
    const [start, , end] = getSurfaceConfig('laundry-hamper', view).quad;
    for (let y = Math.floor(start.y * 1024); y <= end.y * 1024; y++) {
      for (let x = Math.floor(start.x * 1024); x <= end.x * 1024; x++) {
        assert.ok(alpha(x, y) >= 250, view);
      }
    }
  }
});
