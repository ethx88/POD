import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { getSurfaceConfig, inverseBilinear, inverseSurfaceProjection, fitArtworkWindow, samplePremultipliedBilinear, edgeOpacity } from '../src/lib/product-surfaces.mjs';
import { resolvePrintSurface, normalizeZone, zoneToQuad } from '../shared/print-layout.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const colorOr = (color, fallback) => /^#[0-9a-f]{6}$/i.test(color || '') ? color : fallback;
const rgba = async buffer => {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
async function asset(url) {
  // Desktop packages carry Vite assets in dist; the standalone container carries public.
  for (const directory of ['public', 'dist']) {
    const file = path.join(root, directory, url);
    try { return await readFile(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  throw new Error(`Missing native snapshot asset: ${url}`);
}
const luminance = (image, x, y) => {
  const offset = (Math.min(image.height - 1, Math.max(0, y)) * image.width + Math.min(image.width - 1, Math.max(0, x))) * 4;
  return image.data[offset] * .2126 + image.data[offset + 1] * .7152 + image.data[offset + 2] * .0722;
};
function contains(polygon, x, y) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export async function renderNativeSnapshotView(product, view, flatArtwork) {
  const catalog = product.catalog;
  const panels = Array.isArray(flatArtwork) ? flatArtwork : [{surface: resolvePrintSurface(catalog, view), artwork: flatArtwork}];
  const color = colorOr(catalog?.variants.find(v => v.colorId === catalog.selectedColorId && v.sizeId === catalog.selectedSizeId)?.colorHex || product.color, '#e8e4db');
  const background = colorOr(product.mockupBackgroundColor, '#e8e6e2');
  let size = Math.max(320, Math.min(1200, Math.max(Number(product.exportWidth) || 1200, Number(product.exportHeight) || 1200)));
  const kind = catalog?.typeSnapshot.templateKind || product.kind;
  if (kind === 'poster') {
    flatArtwork = panels[0].artwork;
    const paper = await sharp(flatArtwork).metadata();
    const scale = Math.min(size * .62 / paper.width, size * .76 / paper.height);
    const width = Math.round(paper.width * scale), height = Math.round(paper.height * scale);
    const frame = Math.max(9, Math.round(size * .018));
    const artwork = await sharp({ create: { width, height, channels: 4, background: color } }).composite([{ input: await sharp(flatArtwork).resize(width, height).png().toBuffer() }]).png().toBuffer();
    const border = await sharp(artwork).extend({ top: frame, bottom: frame, left: frame, right: frame, background: '#493e31' }).png().toBuffer();
    return sharp({ create: { width: size, height: size, channels: 4, background } }).composite([{ input: border, left: Math.floor((size - width) / 2) - frame, top: Math.floor((size - height) / 2) - frame }]).png().toBuffer();
  }
  const base = getSurfaceConfig(kind, view, catalog ? catalog.typeSnapshot.templateAssetRevision : product.templateAssetRevision);
  if (base.kind !== kind) throw new Error(`Unsupported native snapshot template: ${kind}`);
  const nativeMetadata = await sharp(await asset(base.templateUrl)).metadata();
  size = Math.min(size, Math.round(nativeMetadata.width * base.templateView.width), Math.round(nativeMetadata.height * base.templateView.height));
  const urls = [base.templateUrl, base.materialLayerUrl, base.coverageLayerUrl, base.shadowLayerUrl];
  const layers = await Promise.all(urls.map(async url => {
    const file = await asset(url), metadata = await sharp(file).metadata(), crop = base.templateView;
    return sharp(file).extract({ left: Math.round(metadata.width * crop.x), top: Math.round(metadata.height * crop.y), width: Math.round(metadata.width * crop.width), height: Math.round(metadata.height * crop.height) }).resize(size, size).png().toBuffer();
  }));
  const [photo, optical, coverage, shadow] = layers;
  let productLayer;
  if (base.preserveSourceColor) productLayer = coverage;
  else {
    const source = await rgba(photo);
    const inkLayers = [];
    for (const {surface: print, artwork: flat} of panels) {
      const quad = print?.quad?.length === 4 ? print.quad : print?.zone ? zoneToQuad(normalizeZone(print.zone, kind, view)) : base.quad;
      const artwork = await rgba(flat);
      const viewport = print?.kind === 'wrap' ? view === 'front' ? [0, .5] : [.5, 1] : null;
      const window = fitArtworkWindow(quad, size, size, artwork.width * (viewport ? .5 : 1) / artwork.height);
      const ink = Buffer.alloc(size * size * 4), radius = Math.max(2, Math.round(size * .004));
      const minX = Math.max(0, Math.floor(Math.min(...quad.map(p => p.x)) * size)), maxX = Math.min(size - 1, Math.ceil(Math.max(...quad.map(p => p.x)) * size));
      const minY = Math.max(0, Math.floor(Math.min(...quad.map(p => p.y)) * size)), maxY = Math.min(size - 1, Math.ceil(Math.max(...quad.map(p => p.y)) * size));
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        if (base.occlusions.some(polygon => contains(polygon, (x + .5) / size, (y + .5) / size))) continue;
        const projected = inverseBilinear(quad, (x + .5) / size, (y + .5) / size);
        if (!projected) continue;
        const uv = inverseSurfaceProjection(projected.u, projected.v, base.cylindricalArc, base.cylindricalSag, base.verticalArc);
        if (uv.u < window.uMin || uv.u > window.uMax || uv.v < window.vMin || uv.v > window.vMax) continue;
        const u = (uv.u - window.uMin) / (window.uMax - window.uMin) - (luminance(source, x + radius, y) - luminance(source, x - radius, y)) / 255 * .02 * base.displacement;
        const v = (uv.v - window.vMin) / (window.vMax - window.vMin) - (luminance(source, x, y + radius) - luminance(source, x, y - radius)) / 255 * .014 * base.displacement;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        const pixel = samplePremultipliedBilinear(artwork, viewport ? viewport[0] + u * .5 : u, v), offset = (y * size + x) * 4;
        ink[offset] = pixel.r; ink[offset + 1] = pixel.g; ink[offset + 2] = pixel.b; ink[offset + 3] = Math.round(pixel.a * edgeOpacity(u, v));
      }
      inkLayers.push({ input: ink, raw: { width: size, height: size, channels: 4 } });
    }
    productLayer = await sharp({ create: { width: size, height: size, channels: 4, background: color } }).composite([...inkLayers, { input: optical }, { input: coverage, blend: 'dest-in' }]).png().toBuffer();
  }
  return sharp({ create: { width: size, height: size, channels: 4, background } }).composite([{ input: shadow }, { input: productLayer }]).png().toBuffer();
}
