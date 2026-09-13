import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';

const clamp = value => Math.max(0, Math.min(1, value));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const gray = (data, i) => (data[i] + data[i + 1] + data[i + 2]) / (3 * 255);

/** Bake a fixed optical layer from registered render passes, without segmentation. */
export async function compilePaired({sourceDir, outputDir, view = 'front'}) {
  if (!['front', 'back'].includes(view)) throw new Error('Invalid view');
  const inputs = {};
  for (const name of ['white', 'black', 'background']) {
    const filename = path.join(sourceDir, `${name}-${view}.png`);
    const bytes = await fs.readFile(filename);
    const decoded = await sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject: true});
    inputs[name] = {...decoded, bytes, filename};
  }
  const {width, height} = inputs.white.info;
  if (width !== height) throw new Error('Render passes must use a square stage');
  for (const input of Object.values(inputs)) {
    if (input.info.width !== width || input.info.height !== height) throw new Error('Unregistered render dimensions');
  }
  const white = inputs.white.data, black = inputs.black.data, background = inputs.background.data;
  const material = Buffer.alloc(white.length);
  let emptyPixels = 0, solidPixels = 0, alphaMismatches = 0, clippedResponsePixels = 0;
  let reconstructionMaxError = 0;
  for (let i = 0; i < white.length; i += 4) {
    if (background[i + 3] !== 255) throw new Error('The clean background plate must be opaque');
    if (white[i + 3] !== black[i + 3]) alphaMismatches++;
    const coverage = white[i + 3] / 255;
    if (coverage === 0) {
      background.copy(material, i, i, i + 4);
      emptyPixels++;
      continue;
    }
    if (coverage === 1) solidPixels++;
    const w = gray(white, i), b = gray(black, i);
    if (w < b - 1 / 255) clippedResponsePixels++;
    const transmission = clamp(w - b);
    const opticalAlpha = 1 - transmission;
    // The clean plate has no camera-visible product. It can therefore be
    // composited at fractional coverage without reintroducing a white matte.
    const combinedAlpha = 1 - coverage + coverage * opticalAlpha;
    for (let channel = 0; channel < 3; channel++) {
      const premultiplied = (1 - coverage) * background[i + channel] / 255 + coverage * b;
      material[i + channel] = Math.round(255 * clamp(premultiplied / Math.max(1e-8, combinedAlpha)));
    }
    material[i + 3] = Math.round(combinedAlpha * 255);
    const quantizedAlpha = material[i + 3] / 255;
    for (const base of [0, 1]) for (let channel = 0; channel < 3; channel++) {
      const actual = (1 - quantizedAlpha) * base * 255 + material[i + channel] * quantizedAlpha;
      const expected = (1 - coverage) * background[i + channel] + coverage * (base ? w : b) * 255;
      reconstructionMaxError = Math.max(reconstructionMaxError, Math.abs(actual - expected));
    }
  }
  if (!emptyPixels || !solidPixels) throw new Error('Source lacks native transparent background or opaque product');
  if (alphaMismatches) throw new Error(`Render coverage differs between optical passes at ${alphaMismatches} pixels`);
  if (reconstructionMaxError > 2) throw new Error(`Optical response does not fit the alpha contract: error ${reconstructionMaxError}`);
  await fs.mkdir(outputDir, {recursive: true});
  const layerBytes = await sharp(material, {raw: {width, height, channels: 4}}).png({compressionLevel: 9}).toBuffer();
  const outputs = {material: layerBytes, source: inputs.white.bytes, backdrop: inputs.background.bytes};
  for (const [name, color] of Object.entries({white: '#ffffff', black: '#16191c', red: '#ad3b35', navy: '#24394a'})) {
    outputs[`preview-${name}`] = await sharp({create: {width, height, channels: 4, background: color}})
      .composite([{input: layerBytes}]).png({compressionLevel: 9}).toBuffer();
  }
  outputs['master-white'] = outputs['preview-white'];
  const files = {};
  for (const [name, bytes] of Object.entries(outputs)) {
    const file = `${name}.png`;
    await fs.writeFile(path.join(outputDir, file), bytes);
    files[name] = {file, sha256: sha(bytes), bytes: bytes.length};
  }
  const manifest = {
    version: 3, compiler: 'registered-optical-passes', view,
    stage: {width, height}, colorIndependent: true, nativeAlphaDirect: true,
    inputs: Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, {file: path.resolve(input.filename), sha256: sha(input.bytes)}])),
    verification: {emptyPixels, solidPixels, alphaMismatches, clippedResponsePixels, reconstructionMaxError},
    outputs: files,
  };
  await fs.writeFile(path.join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [sourceDir, outputDir, view = 'front'] = process.argv.slice(2);
  if (!sourceDir || !outputDir) throw new Error('Usage: node paired.mjs SOURCE_DIR OUTPUT_DIR [front|back]');
  const result = await compilePaired({sourceDir, outputDir, view});
  console.log(`Baked ${view} material from native render alpha; endpoint error ${result.verification.reconstructionMaxError.toFixed(3)}/255.`);
}
