import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

// Bake reusable optical layers. Product color is deliberately not an input.
const root = path.resolve('public/mockup-templates');
const output = path.join(root, 'layers');
await fs.mkdir(output, { recursive: true });
const allowedKinds = ['tshirt', 'sweatshirt', 'hoodie', 'mug', 'tote'];
const kinds = process.argv.length > 2 ? process.argv.slice(2) : allowedKinds;
if (kinds.some(kind => !allowedKinds.includes(kind))) throw new Error('Unknown material kind');
const previous = JSON.parse(await fs.readFile(path.join(output, 'manifest.json'), 'utf8').catch(() => '{}'));
const manifest = { version: 2, blendMode: 'source-over', colorIndependent: true, background: 'opaque-photo', base: 'full-canvas-solid-color', products: { ...previous.products } };
const clamp = value => Math.max(0, Math.min(1, value));
const smoothstep = (a, b, value) => { const t = clamp((value - a) / (b - a)); return t * t * (3 - 2 * t); };

function edgeBackground(source, mask, width, height, x, y) {
  let inwardX = 0, inwardY = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    if (!dx && !dy) continue;
    const xx = Math.max(0, Math.min(width - 1, x + dx));
    const yy = Math.max(0, Math.min(height - 1, y + dy));
    const amount = mask[(yy * width + xx) * 4 + 3] / 255;
    inwardX += dx * amount;
    inwardY += dy * amount;
  }
  const length = Math.hypot(inwardX, inwardY) || 1;
  const outwardX = -inwardX / length, outwardY = -inwardY / length;
  const samples = [];
  for (const distance of [2, 3, 4]) {
    const xx = Math.max(0, Math.min(width - 1, Math.round(x + outwardX * distance)));
    const yy = Math.max(0, Math.min(height - 1, Math.round(y + outwardY * distance)));
    const i = (yy * width + xx) * 4;
    if (mask[i + 3] === 0) samples.push([source[i], source[i + 1], source[i + 2]]);
  }
  if (!samples.length) return [source[(y * width + x) * 4], source[(y * width + x) * 4 + 1], source[(y * width + x) * 4 + 2]];
  return [0, 1, 2].map(c => samples.reduce((sum, pixel) => sum + pixel[c], 0) / samples.length);
}

for (const kind of kinds) {
  const sourcePath = path.join(root, `${kind}.png`);
  const { data: source, info } = await sharp(sourcePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const mask = await sharp(path.join(root, `${kind}-mask.svg`)).resize(width, height).ensureAlpha().raw().toBuffer();
  const softened = await sharp(sourcePath).blur(2.5).ensureAlpha().raw().toBuffer();
  const layers = Object.fromEntries(['material', 'shadow', 'highlight'].map(name => [name, Buffer.alloc(width * height * 4)]));
  let active = 0, translucent = 0;
  for (let i = 0; i < source.length; i += 4) {
    const coverage = mask[i + 3] / 255;
    if (!coverage) {
      layers.material[i] = source[i];
      layers.material[i + 1] = source[i + 1];
      layers.material[i + 2] = source[i + 2];
      layers.material[i + 3] = 255;
      continue;
    }
    const background = coverage < 1
      ? edgeBackground(source, mask, width, height, (i / 4) % width, Math.floor(i / 4 / width))
      : [source[i], source[i + 1], source[i + 2]];
    // Camera edge pixels already mix white fabric with its background. Unmix
    // that contamination before authoring the colored alpha boundary.
    const foreground = [0, 1, 2].map(c => clamp((source[i + c] - (1 - coverage) * background[c]) / (coverage * 255)));
    const luminance = foreground[0] * .2126 + foreground[1] * .7152 + foreground[2] * .0722;
    const low = (softened[i] * .2126 + softened[i + 1] * .7152 + softened[i + 2] * .0722) / 255;
    const grain = luminance - low;
    // Dielectric reflections remain neutral when the diffuse base changes color.
    // Cloth has broad low-amplitude fiber reflections; glazed ceramic has a
    // stronger softbox reflection. Both maps are baked once from the photo.
    const highlight = kind === 'mug'
      ? Math.min(luminance * .8, smoothstep(.865, .99, low) * .48 + Math.max(0, grain) * .8)
      : Math.min(luminance * .5, smoothstep(.76, .985, low) * .115 + Math.max(0, grain) * 1.1);
    // On a white diffuse base this reconstructs the photo luminance exactly:
    // L = (1 - shadow) * (1 - highlight) + highlight.
    const shadow = clamp((1 - luminance) / Math.max(.001, 1 - highlight));
    const alpha = highlight + shadow * (1 - highlight);
    const neutral = alpha ? Math.round(255 * highlight / alpha) : 0;
    // The outer studio background is baked opaque into the same top layer.
    // A full-canvas color underneath can only show through the product area.
    const combinedAlpha = 1 - coverage + alpha * coverage;
    for (let channel = 0; channel < 3; channel++) {
      layers.material[i + channel] = combinedAlpha
        ? Math.round((background[channel] * (1 - coverage) + neutral * alpha * coverage) / combinedAlpha)
        : 0;
    }
    layers.material[i + 3] = Math.round(combinedAlpha * 255);
    layers.shadow[i + 3] = Math.round(shadow * coverage * 255);
    layers.highlight[i] = layers.highlight[i + 1] = layers.highlight[i + 2] = 255;
    layers.highlight[i + 3] = Math.round(highlight * coverage * 255);
    active++;
    if (layers.material[i + 3] > 0 && layers.material[i + 3] < 255) translucent++;
  }
  const files = {};
  for (const [name, data] of Object.entries(layers)) {
    const filename = `${kind}-${name}.png`;
    const bytes = await sharp(data, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
    await fs.writeFile(path.join(output, filename), bytes);
    files[name] = { file: filename, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  }
  manifest.products[kind] = { width, height, activePixels: active, translucentPixels: translucent, files };
}
await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Built fixed RGBA material layers for ${kinds.length} products.`);
