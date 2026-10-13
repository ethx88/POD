import crypto from 'node:crypto';
import {assertLegacyVariantMapping, resolveListingVariant, validListingVariantMap} from './legacy-variants.mjs';
import { constants as fsConstants } from 'node:fs';
import { readFile, realpath, open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import path from 'node:path';

import sharp from 'sharp';
import { readShopifyMapping } from './shopify-mapping.mjs';
import { renderNativeSnapshotView } from './native-snapshot.mjs';
import { PRODUCT_KINDS } from '../shared/product-kinds.mjs';
import { TEXT_RASTER_LIMITS, planTextRaster, assertTextRasterTotal, assertRenderedTextRaster, assertCatalogTextRasterBudget } from '../shared/text-raster-budget.mjs';
import { validateCatalogProduct, assertPrintPanelBudget } from '../shared/catalog.mjs';
import { constrainSurfacePlacement, getPrintableRect, layerDrawsInk, layersForColor, layoutDrawsInk, resolveLayoutArtwork, resolvePrintSurface, resolvePrintSurfaces } from '../shared/print-layout.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../public/storefront/', import.meta.url));
const PUBLIC_ROOT = path.dirname(PUBLIC_DIR);
const JSON_LIMIT = 18 * 1024 * 1024;
const IMAGE_LIMIT = 12 * 1024 * 1024;
const ACCESS_TTL_MS = 30 * 60 * 1000;
const REMOTE_RESPONSE_LIMIT = 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const PRODUCT_KIND_SET = new Set(PRODUCT_KINDS);
const ATTEMPT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_SNAPSHOT_LIMITS = Object.freeze({
  concurrent: 2,
  perClient: 20,
  clientWindowMs: 10 * 60 * 1000,
  perTemplate: 120,
  templateWindowMs: 60 * 60 * 1000,
  maxClientKeys: 10_000,
  maxTemplateKeys: 2_000,
});

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function tokenKey(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function isLoopback(req) {
  const address = req.socket?.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function isLoopbackHostname(hostname) {
  return ['127.0.0.1', 'localhost', '::1'].includes(hostname);
}

function secretMatches(actual, expected) {
  if (!actual || !expected) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function parseOrigin(value) {
  if (!value || value === 'null') return null;
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function assertJsonRequest(req) {
  const contentType = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw Object.assign(new Error('Yêu cầu ghi phải dùng Content-Type application/json.'), { status: 415 });
}

function setSecurityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
}

function registeredOrigins(value = []) {
  if (!Array.isArray(value) || value.length > 10 || value.some(origin => typeof origin !== 'string' || !origin.startsWith('https://') || !parseOrigin(origin))) {
    throw Object.assign(new Error('Storefront origins phải là HTTPS origin chính xác, không có path hoặc credential.'), {status: 400});
  }
  return [...new Set(value.map(parseOrigin))].sort();
}

function sendJson(res, status, body) {
  setSecurityHeaders(res);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > JSON_LIMIT) throw Object.assign(new Error('Dữ liệu gửi lên quá lớn.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('JSON không hợp lệ.'), { status: 400 });
  }
}

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') throw Object.assign(new Error('Ảnh tải lên không hợp lệ.'), { status: 400 });
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match || !ALLOWED_IMAGE_TYPES.has(match[1])) {
    throw Object.assign(new Error('Ảnh phải là PNG, JPEG hoặc WebP tải trực tiếp từ thiết bị.'), { status: 400 });
  }
  const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
  if (!buffer.length || buffer.length > IMAGE_LIMIT) {
    throw Object.assign(new Error('Ảnh phải nhỏ hơn 12 MB.'), { status: 400 });
  }
  return { mimeType: match[1], buffer };
}

function isNormalizedSlot(slot) {
  if (!(slot && typeof slot.id === 'string' && slot.id.length > 0 && typeof slot.label === 'string' &&
    (slot.type === 'text' || slot.type === 'image') &&
    ['x', 'y', 'width', 'height'].every(key => Number.isFinite(slot[key]) && slot[key] >= 0 && slot[key] <= 1) &&
    slot.width > 0 && slot.height > 0 && slot.x + slot.width <= 1 && slot.y + slot.height <= 1)) return false;
  const rotation = slot.rotation ?? 0;
  return Number.isFinite(rotation) && Math.abs(rotation) <= 3600;
}

function assertSlotPrintable(slot, surface) {
  const rect = getPrintableRect(surface);
  const radians = (slot.rotation || 0) * Math.PI / 180;
  const aspect = surface.widthMm / surface.heightMm;
  const boundWidth = Math.abs(slot.width * Math.cos(radians)) + Math.abs(slot.height * Math.sin(radians)) / aspect;
  const boundHeight = Math.abs(slot.width * Math.sin(radians)) * aspect + Math.abs(slot.height * Math.cos(radians));
  const centerX = slot.x + slot.width / 2, centerY = slot.y + slot.height / 2;
  if (centerX - boundWidth / 2 < rect.x - 2e-6 || centerY - boundHeight / 2 < rect.y - 2e-6
    || centerX + boundWidth / 2 > rect.x + rect.width + 2e-6 || centerY + boundHeight / 2 > rect.y + rect.height + 2e-6) {
    throw Object.assign(new Error(`Slot ${slot.label} phải nằm trong vùng in an toàn của mọi kích cỡ đang bật.`), {status: 400});
  }
}

function validateTemplateProduct(product) {
  if (product?.templateAssetRevision !== undefined && !(product.kind === 'pet-bowl' && product.templateAssetRevision === 'pet-bowl-r2')) {
    throw Object.assign(new Error('Unsupported template asset revision'), {status: 400});
  }
  const background = product?.mockupBackgroundColor;
  if (background !== undefined && (typeof background !== 'string' || !/^#[0-9a-f]{6}$/i.test(background))) {
    throw Object.assign(new Error('Mockup background phải là màu hex 6 ký tự.'), {status: 400});
  }
  if (!product || typeof product.id !== 'string' || !Array.isArray(product.slots) || product.slots.length === 0) {
    throw Object.assign(new Error('Sản phẩm chưa có slot tùy chỉnh.'), { status: 400 });
  }
  if (product.catalog) {
    try { validateCatalogProduct(product); }
    catch (error) { throw Object.assign(new Error(error.message), { status: 400 }); }
  }
  assertCatalogTextRasterBudget(product);
  const catalog = product.catalog;
  const slotTarget = customizationSlotTarget(catalog);
  const slotView = slotTarget.view;
  const enabledSizeIds = catalog ? [...new Set(catalog.variants.filter(variant => variant.enabled).map(variant => variant.sizeId))] : [];
  const legacyDimensions = catalog ? null : printArtworkDimensions(product, slotView);
  const slotSurfaces = catalog ? (enabledSizeIds.length ? enabledSizeIds : [catalog.selectedSizeId])
    .map(sizeId => resolvePrintSurface({...catalog, selectedSizeId: sizeId}, slotView, slotTarget.surface?.id))
    : [{kind: 'flat', widthMm: legacyDimensions.width, heightMm: legacyDimensions.height, safeInsetMm: 0}];
  if (slotSurfaces.some(surface => !surface)) throw Object.assign(new Error('Slot chưa có vùng in hợp lệ.'), {status: 400});
  const ids = new Set();
  for (const slot of product.slots) {
    if (!isNormalizedSlot(slot) || ids.has(slot.id)) {
      throw Object.assign(new Error(`Slot ${slot?.label || slot?.id || ''} không hợp lệ.`), { status: 400 });
    }
    ids.add(slot.id);
    for (const surface of slotSurfaces) assertSlotPrintable(slot, surface);
    if (slot.type === 'text') {
      if (slot.color !== undefined && (typeof slot.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(slot.color))) {
        throw Object.assign(new Error('Invalid slot color'), { status: 400 });
      }
      if (!Number.isInteger(slot.maxLength) || slot.maxLength < 1 || slot.maxLength > 500 ||
        !Number.isFinite(slot.fontSize) || slot.fontSize < 6 || slot.fontSize > 240) {
        throw Object.assign(new Error(`Quy tắc chữ của slot ${slot.label} không hợp lệ.`), { status: 400 });
      }
    }
    if (slot.type === 'image' && !['contain', 'cover'].includes(slot.fit || 'contain')) {
      throw Object.assign(new Error(`Quy tắc ảnh của slot ${slot.label} không hợp lệ.`), { status: 400 });
    }
  }
}

function publicTemplate(record) {
  const { product, slots, version, shopifyVariants } = record.template;
  const variants = shopifyVariants ? Object.entries(shopifyVariants).flatMap(([id, localId]) => {
    const variant = resolveListingVariant(product, localId);
    return variant && normalizeVariantId(id) === id ? [{id, colorName: variant.colorName, sizeName: variant.sizeName}] : [];
  }) : undefined;
  const selectedVariantId = variants?.find(item => {
    const variant = resolveListingVariant(product, shopifyVariants[item.id]);
    return product.catalog ? variant.colorId === product.catalog.selectedColorId && variant.sizeId === product.catalog.selectedSizeId : true;
  })?.id;
  return {
    title: product.title,
    product: { title: product.title, kind: product.kind, color: product.color },
    slots: clone(slots),
    version,
    ...(variants ? {variants, ...(selectedVariantId ? {selectedVariantId} : {})} : {}),
  };
}

function exactKeys(value, allowed) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function snapshotPayloadHash(values, variantId) {
  const normalized = Array.isArray(values)
    ? [...values].sort((left, right) => String(left?.slotId || '').localeCompare(String(right?.slotId || '')))
    : values;
  return tokenKey(canonicalJson(variantId === undefined ? normalized : { values: normalized, variantId }));
}

function clientAddress(req, trustedHeader) {
  if (trustedHeader) {
    const trusted = String(req.headers[trustedHeader] || '').trim();
    if (isIP(trusted)) return trusted;
  }
  return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function trimRateMap(map, cutoff, maxKeys) {
  for (const [key, entry] of map) {
    entry.timestamps = entry.timestamps.filter(timestamp => timestamp > cutoff);
    if (!entry.timestamps.length) map.delete(key);
  }
  while (map.size >= maxKeys) map.delete(map.keys().next().value);
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]);
}

function wrapText(text, slot, canvasWidth, canvasHeight) {
  const fontSize = Number(slot.fontSize) || 36;
  const pixelWidth = slot.width * canvasWidth;
  const pixelHeight = slot.height * canvasHeight;
  const maxLines = Math.max(1, Math.floor(pixelHeight / (fontSize * 1.25)));
  const maxChars = Math.max(1, Math.floor(pixelWidth / (fontSize * .58)));
  const words = text.trim().split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (word.length > maxChars) throw Object.assign(new Error(`Nội dung “${slot.label}” không vừa khung.`), { status: 400 });
    const next = line ? `${line} ${word}` : word;
    if (next.length <= maxChars) line = next;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) throw Object.assign(new Error(`Nội dung “${slot.label}” không vừa khung.`), { status: 400 });
  return { lines, fontSize };
}

async function loadAssetBuffer(store, assetId) {
  const asset = await store.assetById(assetId);
  if (!asset) throw Object.assign(new Error('Không tìm thấy ảnh thuộc bản tùy chỉnh này.'), { status: 404 });
  if (Buffer.isBuffer(asset.data)) return asset.data;
  if (typeof asset.dataUrl === 'string') return parseDataUrl(asset.dataUrl).buffer;
  if (typeof asset.path === 'string') return readFile(asset.path);
  throw Object.assign(new Error('Không đọc được ảnh đã lưu.'), { status: 500 });
}

async function boundedArtworkRaster(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > IMAGE_LIMIT) {
    throw Object.assign(new Error('Artwork phải nhỏ hơn 12 MB.'), {status: 400});
  }
  try {
    const metadata = await sharp(buffer, {limitInputPixels: 40_000_000}).metadata();
    if (!['png', 'jpeg', 'webp'].includes(metadata.format) || !metadata.width || !metadata.height
      || metadata.width * metadata.height > 40_000_000) throw new Error('Invalid raster dimensions');
  } catch {
    throw Object.assign(new Error('Artwork phải là PNG, JPEG hoặc WebP hợp lệ, tối đa 40 triệu pixel.'), {status: 400});
  }
  return buffer;
}

// Static artwork is read only from packaged public files, never fetched from a URL.
export async function loadStaticArtwork(source, publicRoot = PUBLIC_ROOT) {
  if (typeof source !== 'string' || !source || source.trim() !== source || /[\\\x00-\x1f\x7f]/.test(source)
    || /^[a-z][a-z0-9+.-]*:/i.test(source) || source.startsWith('//')) return null;
  try {
    const rawPath = source.split(/[?#]/, 1)[0];
    const decodedPath = decodeURIComponent(rawPath);
    if (/[\\\x00-\x1f\x7f]/.test(decodedPath) || decodedPath.startsWith('//')
      || /%[0-9a-f]{2}/i.test(decodedPath) || decodedPath.split('/').includes('..')) return null;
    const base = new URL('http://pod-static.invalid/');
    const parsed = new URL(source, base);
    if (parsed.origin !== base.origin || parsed.username || parsed.password) return null;
    const pathname = decodeURIComponent(parsed.pathname);
    if (/^\/(?:api|assets)(?:\/|$)/.test(pathname)) return null;
    const root = await realpath(publicRoot);
    const candidate = await realpath(path.resolve(root, `.${pathname}`));
    const relative = path.relative(root, candidate);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    const file = await open(candidate, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile() || !info.size || info.size > IMAGE_LIMIT) return null;
      const buffer = await file.readFile();
      if (!buffer.length || buffer.length > IMAGE_LIMIT) return null;
      return await boundedArtworkRaster(buffer);
    } finally { await file.close(); }
  } catch { return null; }
}

async function loadProductArtwork(store, url) {
  if (typeof url === 'string' && url.startsWith('data:')) return boundedArtworkRaster(parseDataUrl(url).buffer);
  const assetId = internalAssetId(url);
  if (assetId) return boundedArtworkRaster(await loadAssetBuffer(store, assetId));
  return loadStaticArtwork(url);
}

async function bridgeArtwork(store, url, name) {
  if (!url) return null;
  const buffer = await loadProductArtwork(store, url);
  if (!buffer) throw Object.assign(new Error(`Artwork ${name} phải là asset nội bộ còn tồn tại.`), { status: 400 });
  let png;
  try { png = await sharp(buffer).png().toBuffer(); }
  catch { throw Object.assign(new Error(`Không đọc được artwork ${name}.`), { status: 400 }); }
  if (png.length > IMAGE_LIMIT) throw Object.assign(new Error(`Artwork ${name} vượt giới hạn 12 MB sau khi chuẩn hóa.`), { status: 413 });
  return { name: `${name}.png`, dataUrl: `data:image/png;base64,${png.toString('base64')}` };
}

async function centeredComposite(layer, rotation, centerX, centerY) {
  let output = layer;
  if (rotation) output = await sharp(output).rotate(rotation, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const metadata = await sharp(output).metadata();
  return {
    input: output,
    left: Math.round(centerX - (metadata.width || 1) / 2),
    top: Math.round(centerY - (metadata.height || 1) / 2),
    blend: 'over',
  };
}

function internalAssetId(url) {
  if (typeof url !== 'string') return null;
  const match = /^\/assets\/([A-Za-z0-9._-]+)$/.exec(url);
  return match?.[1] || null;
}

async function clippedComposite(layer, rotation, centerX, centerY, width, height) {
  const composite = await centeredComposite(layer, rotation, centerX, centerY);
  const metadata = await sharp(composite.input).metadata();
  const left = Math.max(0, composite.left), top = Math.max(0, composite.top);
  const right = Math.min(width, composite.left + metadata.width), bottom = Math.min(height, composite.top + metadata.height);
  if (right <= left || bottom <= top) return null;
  return { input: await sharp(composite.input).extract({ left: left - composite.left, top: top - composite.top, width: right - left, height: bottom - top }).png().toBuffer(), left, top };
}

async function catalogTextLayer(layer, width, height, surface, budget = {actualPixels: 0}) {
  const plan = planTextRaster(layer, width, height, surface);
  const {boxWidth, boxHeight, size} = plan;
  const spacing = Math.round(size * (layer.tracking || 0) / 100 * 1024);
  const lines = [];
  let layerPixels = boxWidth * boxHeight;
  assertTextRasterTotal(budget.actualPixels + layerPixels);
  budget.actualPixels += layerPixels;
  // Sequential allocations keep only one pending Pango raster. No text is truncated.
  for (const line of plan.lines) {
    if (!line.trim()) { lines.push(null); continue; }
    const markup = `<span font_family="${escapeXml(layer.font)}" weight="${layer.weight}" size="${Math.round(size * 1024)}" foreground="${escapeXml(layer.color)}" letter_spacing="${spacing}">${escapeXml(line)}</span>`;
    const rendered = await sharp({ text: { text: markup, rgba: true, dpi: 72 }, limitInputPixels: TEXT_RASTER_LIMITS.linePixels }).png().toBuffer({ resolveWithObject: true });
    layerPixels += assertRenderedTextRaster(rendered.info, layerPixels, budget);
    lines.push(rendered);
  }
  const blockWidth = Math.max(...lines.map(line => line?.info.width || 0), 1);
  const scale = Math.min(1, boxWidth / blockWidth);
  const lineHeight = size * 1.18 * scale;
  const composites = [];
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    const lineWidth = Math.max(1, Math.round(line.info.width * scale));
    const linePixels = await sharp(line.data).resize({ width: lineWidth }).png().toBuffer();
    const blockLeft = (boxWidth - blockWidth * scale) / 2;
    const offset = layer.align === 'left' ? 0 : layer.align === 'right' ? blockWidth * scale - lineWidth : (blockWidth * scale - lineWidth) / 2;
    const composite = await clippedComposite(linePixels, 0, blockLeft + offset + lineWidth / 2,
      boxHeight / 2 + (index - (lines.length - 1) / 2) * lineHeight, boxWidth, boxHeight);
    if (composite) composites.push(composite);
  }
  return sharp({ create: { width: boxWidth, height: boxHeight, channels: 4, background: '#00000000' } }).composite(composites).png().toBuffer();
}

function printArtworkDimensions(product, view = 'front', surfaceId) {
  const surface = resolvePrintSurface(product.catalog, view, surfaceId);
  let width = Math.max(320, Math.min(2400, Number(product.exportWidth) || 1200));
  let height = Math.max(320, Math.min(2400, Number(product.exportHeight) || 1200));
  if (surface) {
    // Keep one proportional pixel scale so physical geometry survives every catalog surface.
    const physicalWidth = surface.widthMm * surface.dpi / 25.4;
    const physicalHeight = surface.heightMm * surface.dpi / 25.4;
    const scale = Math.min(1, Math.max(width, height) / Math.max(physicalWidth, physicalHeight));
    width = Math.max(1, Math.round(physicalWidth * scale));
    height = Math.max(1, Math.round(physicalHeight * scale));
  }
  return {surface, width, height};
}

export async function renderPrintArtworkView(store, template, values, view = 'front', surfaceId, textBudget = {actualPixels: 0}) {
  const product = template.product;
  const catalog = product.catalog;
  if (!['front', 'back'].includes(view)) throw Object.assign(new Error('Print panel budget: unsupported view'), {status: 400});
  if (catalog) assertPrintPanelBudget(catalog.typeSnapshot, [view]);
  const {surface, width, height} = printArtworkDimensions(product, view, surfaceId);
  const layout = catalog?.layouts.find(item => item.surfaceId === surface?.id);
  const selectedColor = catalog?.variants.find(item => item.colorId === catalog.selectedColorId && item.sizeId === catalog.selectedSizeId)?.colorHex || product.color;
  const color = /^#[0-9a-f]{6}$/i.test(selectedColor || '') ? selectedColor : '#e8e4db';
  const composites = [];
  const stack = layout?.layers?.length ? layersForColor(layout, catalog.selectedColorId, color) : null;
  let estimatedTextPixels = 0;
  for (const layer of stack || []) if (layer.type === 'text' && layerDrawsInk(layer)) {
    estimatedTextPixels += planTextRaster(layer, width, height, surface).estimatedPixels;
    assertTextRasterTotal(estimatedTextPixels);
  }
  for (const layer of stack || []) {
    if (!layerDrawsInk(layer)) continue;
    let pixels;
    if (layer.type === 'image') {
      const input = await loadProductArtwork(store, layer.src);
      if (!input) throw Object.assign(new Error('Không đọc được ảnh của lớp thiết kế.'), { status: 400 });
      pixels = await sharp(input).resize(Math.max(1, Math.round(layer.width * width)), Math.max(1, Math.round(layer.height * height)), { fit: 'fill' }).png().toBuffer();
    } else pixels = await catalogTextLayer(layer, width, height, surface, textBudget);
    const composite = await clippedComposite(pixels, layer.rotation || 0, (layer.x + layer.width / 2) * width, (layer.y + layer.height / 2) * height, width, height);
    if (composite) composites.push(composite);
  }
  const artworkUrl = layout ? (stack ? '' : resolveLayoutArtwork(layout, catalog.selectedColorId)) : view === 'back' ? product.backArtworkUrl : product.artworkUrl;
  const artwork = await loadProductArtwork(store, artworkUrl);
  if (artworkUrl && !artwork) throw Object.assign(new Error('Không đọc được ảnh của vùng in.'), {status: 400});
  if (artwork) {
    const placement = layout?.placement || (view === 'back' ? product.backPlacement : product.placement) || { x: .2, y: .2, width: .6, height: .6, rotation: 0 };
    const layer = await sharp(artwork)
      .ensureAlpha()
      .resize(Math.round(placement.width * width), Math.round(placement.height * height), {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();
    const composite = await clippedComposite(layer, placement.rotation || 0, (placement.x + placement.width / 2) * width, (placement.y + placement.height / 2) * height, width, height);
    if (composite) composites.push(composite);
  }
  if (surface?.kind === 'wrap' && layout?.mode === 'opposed') {
    if (!layout.secondaryArtworkUrl && stack) {
      const primary = await sharp({ create: { width, height, channels: 4, background: '#00000000' } }).composite(composites).png().toBuffer();
      for (const shift of [Math.round(width / 2), Math.round(width / 2) - width]) {
        const repeated = await clippedComposite(primary, 0, width / 2 + shift, height / 2, width, height);
        if (repeated) composites.push(repeated);
      }
    } else {
      const input = await loadProductArtwork(store, layout.secondaryArtworkUrl || artworkUrl);
      if (input) {
        const placement = constrainSurfacePlacement(layout.secondaryPlacement || { ...layout.placement, x: layout.placement.x + .5 }, surface);
        const pixels = await sharp(input).resize(Math.max(1, Math.round(placement.width * width)), Math.max(1, Math.round(placement.height * height)), { fit: 'contain' }).png().toBuffer();
        const composite = await clippedComposite(pixels, placement.rotation || 0, (placement.x + placement.width / 2) * width, (placement.y + placement.height / 2) * height, width, height);
        if (composite) composites.push(composite);
      } else if (layout.secondaryArtworkUrl) throw Object.assign(new Error('Không đọc được ảnh thứ hai của wrap.'), { status: 400 });
    }
  }
  const slotTarget = customizationSlotTarget(catalog);
  // A selected wrap is one physical print canvas shared by both native projections.
  const carriesSlots = (!catalog || surface?.id === slotTarget.surface?.id)
    && (surface?.kind === 'wrap' || view === slotTarget.view);
  for (const slot of carriesSlots ? template.slots : []) {
    const current = values[slot.id];
    if (!current) continue;
    const left = Math.round(slot.x * width);
    const top = Math.round(slot.y * height);
    const slotWidth = Math.max(1, Math.round(slot.width * width));
    const slotHeight = Math.max(1, Math.round(slot.height * height));
    let layer;
    if (slot.type === 'image') {
      const input = current.type === 'pending-image' ? parseDataUrl(current.dataUrl).buffer : await loadAssetBuffer(store, current.assetId);
      layer = await sharp(input).resize(slotWidth, slotHeight, { fit: slot.fit || 'contain', position: 'centre', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    } else {
      const wrapped = wrapText(current.value, slot, width, height);
      const lineHeight = wrapped.fontSize * 1.25;
      const content = wrapped.lines.map((line, index) => `<text x="50%" y="${wrapped.fontSize + index * lineHeight}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${wrapped.fontSize}" font-weight="700" fill="${escapeXml(slot.color || '#222222')}">${escapeXml(line)}</text>`).join('');
      layer = Buffer.from(`<svg width="${slotWidth}" height="${slotHeight}" xmlns="http://www.w3.org/2000/svg">${content}</svg>`);
    }
    composites.push(await centeredComposite(layer, slot.rotation || 0, left + slotWidth / 2, top + slotHeight / 2));
  }
  return sharp({ create: { width, height, channels: 4, background: '#00000000' } }).composite(composites).png().toBuffer();
}

function customizationSlotTarget(catalog) {
  const front = resolvePrintSurfaces(catalog, 'front');
  const view = catalog && !front.length ? 'back' : 'front';
  const surfaces = view === 'front' ? front : resolvePrintSurfaces(catalog, 'back');
  return { view, surface: surfaces.find(surface => surface.id === catalog?.selectedSurfaceId) || surfaces[0] };
}

export async function renderArtwork(store, template, values) {
  const product = template.product;
  if (product.catalog) assertPrintPanelBudget(product.catalog.typeSnapshot);
  assertCatalogTextRasterBudget(product);
  const textBudget = {actualPixels: 0};
  const catalog = product.catalog;
  if (!catalog) {
    const front = await renderNativeSnapshotView(product, 'front', await renderPrintArtworkView(store, template, values, 'front', undefined, textBudget));
    if (!product.backArtworkUrl) return front;
    const back = await renderNativeSnapshotView(product, 'back', await renderPrintArtworkView(store, template, {}, 'back', undefined, textBudget));
    return concatenateNativeViews([front, back]);
  }
  const target = customizationSlotTarget(catalog);
  const calendar = catalog.typeSnapshot.kind === 'calendar' || catalog.typeSnapshot.templateKind === 'calendar';
  const rendered = [];
  const flatBySurface = new Map();
  for (const view of [target.view, ...(target.view === 'front' ? ['back'] : [])]) {
    const visible = calendar ? (target.surface && view === target.view ? [target.surface] : []) : resolvePrintSurfaces(catalog, view);
    const panels = [];
    const fallbackSurface = view === target.view ? target.surface : resolvePrintSurface(catalog, view);
    for (const surface of visible) {
      const layout = catalog.layouts.find(item => item.surfaceId === surface.id);
      const selected = surface.id === target.surface?.id;
      if (!selected && !(layout ? layoutDrawsInk(layout, surface, catalog.selectedColorId)
        : surface.id === fallbackSurface?.id && !!(view === 'back' ? product.backArtworkUrl : product.artworkUrl))) continue;
      // Only authored wraps share one print canvas; flat surfaces and layoutless fallbacks remain view-specific.
      const cacheKey = JSON.stringify([surface.id, layout && surface.kind === 'wrap' ? null : view]);
      if (!flatBySurface.has(cacheKey)) flatBySurface.set(cacheKey, await renderPrintArtworkView(store, template, selected ? values : {}, view, surface.id, textBudget));
      panels.push({surface, artwork: flatBySurface.get(cacheKey)});
    }
    if (!panels.length && view !== target.view) continue;
    rendered.push(await renderNativeSnapshotView(product, view, panels));
  }
  return concatenateNativeViews(rendered);
}

async function concatenateNativeViews(views) {
  if (views.length === 1) return views[0];
  const sizes = await Promise.all(views.map(input => sharp(input).metadata()));
  let width = 0;
  const composites = views.map((input, index) => {
    const left = width;
    width += sizes[index].width;
    return {input, left, top: 0};
  });
  return sharp({ create: { width, height: Math.max(...sizes.map(size => size.height)), channels: 4, background: '#e8e6e2' } }).composite(composites).png().toBuffer();

}

// Activation and snapshot commits share a binding lock in the single storefront process.
const publicationLocks = new WeakMap();
function bindingKey(binding) {
  return binding ? `publication-${tokenKey(JSON.stringify([binding.storeId, binding.remoteProductId]))}` : '';
}
function sameBinding(left, right) {
  return left?.storeId === right?.storeId && left?.remoteProductId === right?.remoteProductId;
}
async function withPublicationLock(store, key, operation) {
  if (!key) return operation();
  let locks = publicationLocks.get(store);
  if (!locks) publicationLocks.set(store, locks = new Map());
  const previous = locks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const tail = previous.then(() => gate);
  locks.set(key, tail);
  await previous;
  try { return await operation(); }
  finally { release(); if (locks.get(key) === tail) locks.delete(key); }
}
async function activePublication(store, binding) {
  return binding ? await store.get('customizations', bindingKey(binding)) : null;
}
async function assertPublishedExists(store, published) {
  const current = await store.get('customizations', published.id);
  if (current?.kind !== 'template' || JSON.stringify(current.template) !== JSON.stringify(published.template)) {
    throw Object.assign(new Error('Template đã thay đổi hoặc được thu hồi. Hãy tải lại trang sản phẩm.'), {status: 409});
  }
}
async function assertActivePublication(store, published) {
  await assertPublishedExists(store, published);
  const binding = published.template.shopifyBinding;
  if (!binding) return;
  const active = await activePublication(store, binding);
  if (active?.templateId === published.id) return;
  // Local publish retained top-level designId; the import bridge has always stripped it.
  // Missing ownership alone cannot distinguish historical staged imports from previews.
  const legacyLocalPreview = published.publication && !Object.hasOwn(published.publication, 'standalonePreview') &&
    !Object.hasOwn(published, 'importOwnership') && typeof published.template.product?.designId === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(published.template.product.designId);
  const standalone = published.publication?.standalonePreview === true ||
    legacyLocalPreview;
  if (!active && standalone) return;
  throw Object.assign(new Error('Template chưa được kích hoạt hoặc đã được thay thế. Hãy tải lại trang sản phẩm.'), {status: 409});
}

async function resolvePublished(store, token) {
  if (!/^[A-Za-z0-9_-]{32,}$/.test(token || '')) return null;
  const id = await store.getSecret('storefront-publish', tokenKey(token));
  if (!id) return null;
  const record = await store.get('customizations', id);
  return record?.kind === 'template' ? record : null;
}

async function resolveSnapshot(store, token) {
  if (!/^[A-Za-z0-9_-]{32,}$/.test(token || '')) return null;
  const id = await store.getSecret('storefront-snapshot', tokenKey(token));
  if (!id) return null;
  const record = await store.get('customizations', id);
  return record?.kind === 'snapshot' ? record : null;
}

async function grantAssetAccess(store, { assetId, snapshotId, mimeType = 'image/png', origin, writeId, expiresAt = Date.now() + ACCESS_TTL_MS, accessToken = `g1_${expiresAt}_${randomToken()}` }) {
  await store.setSecret('storefront-asset-access', tokenKey(accessToken), JSON.stringify({ assetId, snapshotId, mimeType, expiresAt }), {expiresAt, writeId});
  return { url: `${origin}/api/customize/assets/${accessToken}`, expiresAt };
}

function sanitizedSlots(slots) {
  const keys = ['id', 'label', 'type', 'required', 'x', 'y', 'width', 'height', 'fontSize', 'color', 'maxLength', 'fit', 'rotation'];
  return slots.map(slot => Object.fromEntries(keys.filter(key => slot[key] !== undefined).map(key => [key, clone(slot[key])])));
}

function assertProductContent(product) {
  for (const field of ['description', 'descriptionHtml']) {
    if (product[field] != null && (typeof product[field] !== 'string' || product[field].length > 50000)) throw Object.assign(new Error(`Invalid product ${field}`), {status: 400});
  }
}

function resolveStoreTemplateProduct(product, storeId) {
  const override = storeId === undefined ? undefined : product.storeOverrides?.[storeId];
  // Match Shopify's selected-store source precedence, including explicit empty descriptions.
  const descriptionSource = override && (override.descriptionHtml != null || override.description != null) ? override : product;
  const selectedProduct = {...product, title: override?.title ?? product.title};
  delete selectedProduct.description; delete selectedProduct.descriptionHtml;
  for (const field of ['description', 'descriptionHtml']) if (descriptionSource[field] !== undefined) selectedProduct[field] = descriptionSource[field];
  assertProductContent(selectedProduct);
  return selectedProduct;
}

function bridgeProduct(product) {
  assertProductContent(product);
  const keys = ['id', 'title', 'kind', 'templateAssetRevision', 'color', 'mockupBackgroundColor', 'price', 'placement', 'createdAt', 'status', 'description', 'descriptionHtml', 'tags', 'sizes', 'slots', 'exportWidth', 'exportHeight', 'backPlacement', 'revision', 'catalog'];
  return Object.fromEntries(keys.filter(key => product[key] !== undefined).map(key => [key, key === 'slots' ? sanitizedSlots(product.slots) : clone(product[key])]));
}

// All image-bearing fields travel as owned bytes, including inactive colors and back surfaces.
function catalogSources(product) {
  const sources = [];
  for (const layout of product.catalog?.layouts || []) {
    for (const key of ['artworkUrl', 'secondaryArtworkUrl']) {
      if (layout[key]) sources.push([layout, key]);
    }
    for (const key of Object.keys(layout.colorArtworks || {})) {
      if (layout.colorArtworks[key]) sources.push([layout.colorArtworks, key]);
    }
    for (const layer of layout.layers || []) {
      if (layer.type === 'image' && layer.src) sources.push([layer, 'src']);
    }
  }
  return sources;
}

function assertBridgeProduct(product) {
  if (!product || typeof product !== 'object' || Array.isArray(product) || !Array.isArray(product.slots) ||
    typeof product.id !== 'string' || typeof product.title !== 'string' || product.title.length > 240 ||
    !PRODUCT_KIND_SET.has(product.kind)) {
    throw Object.assign(new Error('Product bridge payload không hợp lệ.'), { status: 400 });
  }
  validateTemplateProduct(product);
}

function safeRemoteAssetUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname))) return null;
    if (!/^\/api\/customize\/assets\/[A-Za-z0-9_-]{32,}$/.test(parsed.pathname)) return null;
    return parsed.toString();
  } catch { return null; }
}

function safePublishedUrl(value, token) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname))) return null;
    if (parsed.pathname !== `/customize/${token}`) return null;
    return parsed.toString();
  } catch { return null; }
}

function sanitizeRemoteSnapshot(value) {
  if (!value || typeof value !== 'object' || !value.template || !value.template.product || !Array.isArray(value.template.slots) || !value.values) {
    throw Object.assign(new Error('Backend customize trả snapshot không hợp lệ.'), { status: 502 });
  }
  const previewUrl = safeRemoteAssetUrl(value.previewUrl);
  if (!previewUrl) throw Object.assign(new Error('Backend customize trả preview URL không hợp lệ.'), { status: 502 });
  const values = {};
  for (const slot of value.template.slots) {
    const item = value.values[slot.id];
    if (!item) continue;
    if (item.type === 'text' && typeof item.value === 'string') values[slot.id] = { type: 'text', value: item.value };
    if (item.type === 'image' && ALLOWED_IMAGE_TYPES.has(item.mimeType)) {
      const url = safeRemoteAssetUrl(item.url);
      if (!url) throw Object.assign(new Error('Backend customize trả asset URL không hợp lệ.'), { status: 502 });
      values[slot.id] = { type: 'image', name: String(item.name || ''), mimeType: item.mimeType, url };
    }
  }
  return {
    id: String(value.id || ''),
    productId: String(value.productId || ''),
    createdAt: String(value.createdAt || ''),
    template: {
      version: String(value.template.version || ''),
      product: {
        id: String(value.template.product.id || ''),
        title: String(value.template.product.title || ''),
        kind: String(value.template.product.kind || ''),
        color: String(value.template.product.color || ''),
      },
      slots: sanitizedSlots(value.template.slots),
    },
    values,
    previewUrl,
    expiresIn: Number(value.expiresIn) || ACCESS_TTL_MS / 1000,
  };
}

function normalizeVariantId(value) {
  if (typeof value !== 'string') return null;
  const match = /^(?:gid:\/\/shopify\/ProductVariant\/)?([1-9]\d*)$/.exec(value);
  return match?.[1] || null;
}

async function listingMetadata(store, product, storeId) {
  if (storeId === undefined) return undefined;
  const mapping = await readShopifyMapping(store, storeId, product.id);
  if (!mapping?.remoteId) throw Object.assign(new Error('Cần đồng bộ listing trước khi phát hành tùy chỉnh.'), { status: 409 });
  const variants = {};
  const localVariants = product.catalog ? mapping.catalogVariantIds || {} : assertLegacyVariantMapping(product, mapping);
  for (const [localId, remoteId] of Object.entries(localVariants)) {
    const variant = resolveListingVariant(product, localId);
    const id = normalizeVariantId(remoteId);
    if (id && variant) variants[id] = localId;
  }
  if (!Object.keys(variants).length) throw Object.assign(new Error('Listing chưa có variant được ánh xạ. Vui lòng đồng bộ lại sản phẩm rồi gắn lại cá nhân hóa.'), { status: 409 });
  const shopifyBinding = {storeId, remoteProductId: mapping.remoteId};
  validateShopifyBinding(shopifyBinding);
  return {shopifyVariants: variants, shopifyBinding};
}

function validateShopifyBinding(binding) {
  if (!exactKeys(binding, ['storeId', 'remoteProductId']) || typeof binding.storeId !== 'string' || !binding.storeId || binding.storeId.length > 255 ||
    !/^gid:\/\/shopify\/Product\/\d+$/.test(binding.remoteProductId || '')) {
    throw Object.assign(new Error('Immutable Shopify listing binding không hợp lệ.'), {status: 400});
  }
}

function selectSnapshotVariant(template, variantId) {
  if (variantId === undefined) {
    if (template.shopifyVariants) throw Object.assign(new Error('Vui lòng chọn variant Shopify.'), { status: 400 });
    return;
  }
  if (!template.shopifyVariants) throw Object.assign(new Error('Mẫu này chưa được gắn với listing Shopify. Chủ shop cần gắn lại cá nhân hóa cho cửa hàng.'), { status: 409 });
  const localId = template.shopifyVariants[variantId];
  const variant = resolveListingVariant(template.product, localId);
  if (!variant) throw Object.assign(new Error('Variant không thuộc listing hoặc đã bị tắt.'), { status: 400 });
  if (template.product.catalog) {
    template.product.catalog.selectedColorId = variant.colorId;
    template.product.catalog.selectedSizeId = variant.sizeId;
    template.product.color = variant.colorHex;
  }
  template.shopifyVariantId = variantId;
}

async function publishTemplate(store, product, origin, shopifyVariants, storefrontOrigins = [], shopifyBinding, ownedWrite = {}) {
  validateTemplateProduct(product);
  const token = ownedWrite.token || randomToken();
  const id = ownedWrite.id || crypto.randomUUID();
  const now = ownedWrite.createdAt || new Date().toISOString();
  const template = { version: `${product.id}:${now}`, product: clone(product), storefrontOrigins: registeredOrigins(storefrontOrigins), slots: clone(product.slots), ...(shopifyVariants ? { shopifyVariants } : {}), ...(shopifyBinding ? {shopifyBinding: clone(shopifyBinding)} : {}) };
  const persistTemplate = async () => {
    const active = await activePublication(store, shopifyBinding);
    const publication = shopifyBinding ? {expectedTemplateId: active?.templateId || null, expectedVersion: active?.version || 0,
      ...(!ownedWrite.writeId ? {standalonePreview: true} : {})} : undefined;
    await store.upsert('customizations', { id, kind: 'template', productId: product.id, template, ...(publication ? {publication} : {}), ...(ownedWrite.writeId ? {importOwnership: {writeId: ownedWrite.writeId, ownedAssetIds: clone(ownedWrite.ownedAssetIds), ...(ownedWrite.importAttemptId ? {importAttemptId: ownedWrite.importAttemptId} : {})}} : {}), createdAt: now }, {writeId: ownedWrite.writeId});
  };
  if (ownedWrite.lockHeld) await persistTemplate();
  else await withPublicationLock(store, bindingKey(shopifyBinding), persistTemplate);
  for (const registeredOrigin of template.storefrontOrigins) {
    const originId = tokenKey(registeredOrigin);
    if ((await store.get('storefrontOrigins', originId))?.origin === registeredOrigin) continue;
    // Origin registration is shared across templates and remains independently admin-authorized.
    await store.upsert('storefrontOrigins', {id: originId, origin: registeredOrigin, createdAt: now}, {writeId: ownedWrite.writeId});
  }
  await store.setSecret('storefront-publish', tokenKey(token), id, {writeId: ownedWrite.writeId});
  return { token, ...(ownedWrite.writeId ? {templateId: id} : {}), url: `${origin}/customize/${token}`, registeredOrigins: template.storefrontOrigins, ...(shopifyBinding ? {shopifyBinding: clone(shopifyBinding), activationRequired: true} : {}) };
}

export function normalizeRemote(remoteUrl, remoteToken) {
  if (!remoteUrl && !remoteToken) return null;
  if (!remoteUrl || !remoteToken) throw new TypeError('POD_CUSTOMIZE_REMOTE_URL and POD_CUSTOMIZE_REMOTE_TOKEN must be configured together');
  if (remoteToken.length < 32) throw new TypeError('POD_CUSTOMIZE_REMOTE_TOKEN must contain at least 32 characters');
  let parsed;
  try { parsed = new URL(remoteUrl); } catch { throw new TypeError('POD_CUSTOMIZE_REMOTE_URL must be an HTTPS origin'); }
  const loopbackHttp = parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname);
  if ((!loopbackHttp && parsed.protocol !== 'https:') || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new TypeError('POD_CUSTOMIZE_REMOTE_URL must be an HTTPS origin');
  }
  return { origin: parsed.origin, token: remoteToken };
}

export async function remoteJson(remote, pathname, options = {}) {
  let response;
  try {
    response = await fetch(`${remote.origin}${pathname}`, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: { ...options.headers, authorization: `Bearer ${remote.token}` },
    });
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(new Error('Không kết nối được backend customize đã cấu hình.'), { status: 502 });
  }
  const failureStatus = response.status >= 400 && response.status < 500 ? response.status : 502;
  let bytes;
  try { bytes = Buffer.from(await response.arrayBuffer()); }
  catch { throw Object.assign(new Error('Không đọc được phản hồi backend customize.'), {status: failureStatus}); }
  if (bytes.length > REMOTE_RESPONSE_LIMIT) throw Object.assign(new Error('Backend customize trả dữ liệu quá lớn.'), { status: failureStatus });
  let value;
  try { value = JSON.parse(bytes.toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Backend customize trả JSON không hợp lệ.'), { status: failureStatus }); }
  if (!response.ok) throw Object.assign(new Error(typeof value?.error === 'string' && value.error || 'Backend customize từ chối yêu cầu.'), { status: failureStatus });
  return value;
}

async function compatibleBridgePayload(remote, body, modernPayload) {
  if (!body.product.artworkUrl && !body.product.backArtworkUrl) return modernPayload;
  let capabilities;
  try { capabilities = await remoteJson(remote, '/api/customize/admin/bridge-capabilities', {method: 'GET'}); }
  catch (error) {
    if (error.status !== 404 && error.status !== 405) throw error;
    // Old importers only understand reserved flat artwork assets. Reuse normalized bytes,
    // but enforce the serialized limit before the one and only publication dispatch.
    const legacyProduct = {...body.product};
    const required = new Set(catalogSources(legacyProduct).map(([owner, key]) => internalAssetId(owner[key])));
    const legacyAssets = Object.fromEntries(Object.entries(body.assets).filter(([key]) => required.has(key)));
    for (const [field, key] of [['artworkUrl', 'artwork'], ['backArtworkUrl', 'backArtwork']]) {
      if (legacyProduct[field]) legacyAssets[key] = body.assets[internalAssetId(legacyProduct[field])];
      delete legacyProduct[field];
    }
    const payload = JSON.stringify({...body, product: legacyProduct, assets: legacyAssets});
    if (Buffer.byteLength(payload) > JSON_LIMIT) throw Object.assign(new Error('Cần nâng cấp backend customize để truyền artwork dùng chung trong giới hạn bridge 18 MB.'), {status: 426});
    return payload;
  }
  if (!exactKeys(capabilities, ['version', 'topArtworkReferences']) || capabilities.version !== 2 || capabilities.topArtworkReferences !== true) {
    throw Object.assign(new Error('Backend customize trả bridge capabilities không hợp lệ.'), {status: 502});
  }
  return modernPayload;
}

function importPayloadHash(body) {
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return tokenKey(JSON.stringify(canonical(body)));
}
function importAttemptKey(attemptId) {return `bridge-import-attempt-${attemptId}`;}
function importIdentity(remote) {return tokenKey(JSON.stringify([remote.origin, tokenKey(remote.token)]));}
function importConflict(message = 'Import attempt chưa được xác nhận. Hãy reconcile trước khi thử lại.') {
  return Object.assign(new Error(message), {status: 409});
}
async function importAttemptProtocol(remote) {
  let capability;
  try {capability = await remoteJson(remote, '/api/customize/admin/import-attempt-capabilities', {method: 'GET'});}
  catch (error) {if ([404, 405].includes(error.status)) return 'legacy'; throw error;}
  if (!exactKeys(capability, ['version', 'idempotentImport']) || capability.version !== 1 || capability.idempotentImport !== true) {
    throw Object.assign(new Error('Backend customize trả import capabilities không hợp lệ.'), {status: 502});
  }
  return 'attempt';
}
async function verifiedImportReceipt(store, attempt) {
  if (attempt.state !== 'committed' || !attempt.receipt) throw importConflict();
  const receipt = attempt.receipt, published = await resolvePublished(store, receipt.token);
  if (!published || published.id !== attempt.ownerId || published.id !== receipt.templateId ||
    published.importOwnership?.writeId !== attempt.ownerId || published.importOwnership?.importAttemptId !== attempt.attemptId ||
    JSON.stringify(published.importOwnership.ownedAssetIds) !== JSON.stringify(attempt.assetIds) ||
    !sameBinding(published.template.shopifyBinding, attempt.shopifyBinding)) throw importConflict('Import receipt không còn ownership hợp lệ. Hãy reconcile.');
  for (const id of attempt.assetIds) if (!await store.assetById(id)) throw importConflict('Import receipt thiếu asset được sở hữu. Hãy reconcile.');
  return clone(receipt);
}
async function prepareLocalImportAttempt(store, product, remote, body, protocol, storeId, expectedMutationVersion) {
  const id = `bridge-import-intent-${tokenKey(JSON.stringify([product.id, storeId || null]))}`;
  const previous = await store.get('customizations', id), identity = importIdentity(remote), payloadHash = importPayloadHash(body);
  if (previous?.state === 'pending') {
    if (previous.remoteIdentity !== identity || previous.payloadHash !== payloadHash || previous.protocol !== protocol) throw importConflict('Publication pending khác credential hoặc nội dung. Hãy reconcile trước khi phát hành lại.');
    if (protocol === 'legacy' && previous.dispatched) throw importConflict('Backend cũ chưa xác nhận import. Không thể retry an toàn; cần nâng cấp và reconcile.');
    return previous;
  }
  const intent = {id, kind: 'bridge-import-intent', state: 'pending', attemptId: crypto.randomUUID(), remoteIdentity: identity,
    payloadHash, protocol, dispatched: false, productId: product.id, storefrontOrigins: clone(body.storefrontOrigins), ...(body.shopifyBinding ? {shopifyBinding: clone(body.shopifyBinding)} : {}), createdAt: new Date().toISOString()};
  return store.compareImportAttempt(intent, previous, {expectedMutationVersion});
}
async function abandonImportAttempt(store, attempt) {
  if (!attempt || !['pending', 'failed', 'committed', 'abandoned'].includes(attempt.state)) throw importConflict();
  if (attempt.state === 'abandoned' && attempt.cleanupComplete) return attempt;
  const published = await store.get('customizations', attempt.ownerId);
  if (published) {
    if (published.importOwnership?.writeId !== attempt.ownerId || published.importOwnership?.importAttemptId !== attempt.attemptId ||
      JSON.stringify(published.importOwnership.ownedAssetIds) !== JSON.stringify(attempt.assetIds) || !sameBinding(published.template?.shopifyBinding, attempt.shopifyBinding)) throw importConflict('Import ownership không khớp.');
    const active = await activePublication(store, attempt.shopifyBinding);
    if (active?.templateId === attempt.ownerId || published.publication?.activationAttempted ||
      await store.hasSnapshotReferences({templateId: published.id, templateVersion: published.template.version, productId: published.productId})) {
      throw importConflict('Import đã có activation hoặc snapshot; giữ lịch sử để reconcile.');
    }
  }
  let terminal = attempt;
  if (terminal.state !== 'abandoned') terminal = await store.fenceImportAttempt({...attempt, state: 'abandoned', cleanupComplete: false}, attempt);
  const journal = {id: `template-import-write-${attempt.ownerId}`, kind: 'template-import-write', state: 'pending', scopeKey: attempt.scopeKey,
    snapshotId: attempt.ownerId, assets: clone(attempt.assetIds), secrets: [{scope: 'storefront-publish', id: tokenKey(attempt.token)}], createdAt: attempt.createdAt, importAttemptId: attempt.attemptId};
  await store.upsert('customizations', journal);
  await rollbackSnapshotWrites(store, journal);
  return store.compareImportAttempt({...terminal, cleanupComplete: true}, terminal);
}

export async function readRemotePublicationCheckpoint(store, productId, remote, published, {storeId} = {}) {
  const id = `bridge-import-intent-${tokenKey(JSON.stringify([productId, storeId || null]))}`;
  const intent = await store.get('customizations', id);
  if (!intent || intent.state !== 'known' || intent.remoteIdentity !== importIdentity(remote) || intent.receipt?.token !== published?.token ||
    !sameBinding(intent.shopifyBinding, published?.shopifyBinding)) throw importConflict('Publication ownership đã đổi. Giữ checkpoint để reconcile.');
  if (!/^[A-Za-z0-9_-]{32,}$/.test(intent.receipt.token || '') || !safePublishedUrl(intent.receipt.url, intent.receipt.token) ||
    intent.receipt.activationRequired !== true || !sameBinding(intent.receipt.shopifyBinding, intent.shopifyBinding) ||
    JSON.stringify(registeredOrigins(intent.receipt.registeredOrigins)) !== JSON.stringify(intent.storefrontOrigins)) throw importConflict('Publication receipt không còn hợp lệ. Giữ checkpoint để reconcile.');
  return intent;
}

export async function recordRemotePublicationPhase(store, productId, remote, published, phase, {storeId, attached} = {}) {
  const intent = await readRemotePublicationCheckpoint(store, productId, remote, published, {storeId});
  if (!['attaching', 'attached', 'activating', 'active', 'discarding', 'discarded'].includes(phase)) throw importConflict();
  return store.compareImportAttempt({...intent, ...(phase === 'discarded' ? {state: 'reconciled'} : {}), attachmentPhase: phase, ...(attached ? {attached: clone(attached)} : {})}, intent);
}

function remotePublicationResult(published, origins, shopifyBinding) {
  return {...(shopifyBinding ? {shopifyBinding, activationRequired: true} : {}), registeredOrigins: origins,
    ...(typeof published.templateId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(published.templateId) ? {templateId: published.templateId} : {}),
    token: published.token, url: published.url, mode: 'remote', notice: 'Template đã được sao chép tới backend customize luôn bật.'};
}

export async function reconcileRemoteImportAttempt(store, productId, remote, {storeId, currentProduct, expectedRemoteProductId, beforeDispatch, beforeClear} = {}) {
  const id = `bridge-import-intent-${tokenKey(JSON.stringify([productId, storeId || null]))}`, intent = await store.get('customizations', id);
  if (!intent || !['pending', 'known'].includes(intent.state) || intent.remoteIdentity !== importIdentity(remote)) throw importConflict('Không có pending import thuộc credential hiện tại.');
  if (currentProduct) {
    if (currentProduct.id !== productId) throw importConflict();
    const currentBody = await remoteImportBody(store, currentProduct, {storeId, storefrontOrigins: intent.storefrontOrigins, expectedRemoteProductId});
    if (importPayloadHash(currentBody) !== intent.payloadHash) throw importConflict('Nội dung hiện tại khác pending import. Giữ ownership để reconcile.');
  }
  if (intent.state === 'known') {
    if (!intent.shopifyBinding || !intent.receipt?.token) throw importConflict('Publication không có attachment ownership.');
    await readRemotePublicationCheckpoint(store, productId, remote, intent.receipt, {storeId});
    return {ok: true, attemptId: intent.attemptId, state: 'publication', published: remotePublicationResult(intent.receipt, intent.storefrontOrigins, intent.shopifyBinding)};
  }
  if (!intent.dispatched) {
    const expectedMutationVersion = await beforeClear?.();
    await store.compareImportAttempt({...intent, state: 'reconciled'}, intent, {expectedMutationVersion});
    return {ok: true, attemptId: intent.attemptId, state: 'undispatched'};
  }
  await beforeDispatch?.();
  if (intent.protocol !== 'attempt') throw importConflict('Backend cũ không có receipt idempotent. Cần nâng cấp và reconcile thủ công; không gửi lại import.');
  const receipt = await remoteJson(remote, '/api/customize/admin/reconcile-import-attempt', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({attemptId: intent.attemptId, payloadHash: intent.payloadHash, ...(intent.shopifyBinding ? {shopifyBinding: intent.shopifyBinding} : {})})});
  if (receipt?.ok !== true || receipt.attemptId !== intent.attemptId || !['abandoned', 'failed'].includes(receipt.state)) throw importConflict('Backend chưa xác nhận cleanup import; giữ pending intent.');
  const expectedMutationVersion = await beforeClear?.();
  await store.compareImportAttempt({...intent, state: 'reconciled'}, intent, {expectedMutationVersion});
  return {ok: true, attemptId: intent.attemptId, state: receipt.state};
}

async function remoteImportBody(store, product, {storeId, storefrontOrigins = [], expectedRemoteProductId} = {}) {
  validateTemplateProduct(product);
  const origins = registeredOrigins(storefrontOrigins);
  const assets = {};
  const bridgedProduct = bridgeProduct(resolveStoreTemplateProduct(product, storeId));
  const references = new Map();
  // Exact source identities share one encoded asset across flat mirrors and catalog fields.
  const sources = [...['artworkUrl', 'backArtworkUrl'].filter(key => product[key]).map(key => {
    bridgedProduct[key] = product[key];
    return [bridgedProduct, key];
  }), ...catalogSources(bridgedProduct)];
  for (const [owner, key] of sources) {
    const source = owner[key];
    if (!references.has(source)) {
      const assetKey = `catalog-${references.size}`;
      assets[assetKey] = await bridgeArtwork(store, source, assetKey);
      references.set(source, `/assets/${assetKey}`);
    }
    owner[key] = references.get(source);
  }
  const {shopifyVariants, shopifyBinding} = await listingMetadata(store, product, storeId) || {};
  if (expectedRemoteProductId !== undefined && shopifyBinding?.remoteProductId !== expectedRemoteProductId) throw Object.assign(new Error('Shopify listing mapping changed before publication. Reconcile before retrying.'), {status: 409});
  const body = { product: bridgedProduct, assets, storefrontOrigins: origins, ...(shopifyBinding ? {shopifyBinding} : {}), ...(shopifyVariants ? { shopifyVariants } : {}) };
  return body;
}

export async function publishRemoteTemplate(store, product, remote, { storeId, storefrontOrigins = [], expectedRemoteProductId, beforeDispatch, resumeAttachment = false, expectedMutationVersion = store.mutationVersion?.() } = {}) {
  const body = await remoteImportBody(store, product, {storeId, storefrontOrigins, expectedRemoteProductId});
  const {storefrontOrigins: origins, shopifyVariants, shopifyBinding} = body;
  if (!product.catalog && shopifyBinding) {
    let capabilities;
    try { capabilities = await remoteJson(remote, '/api/customize/admin/legacy-variant-capabilities', {method: 'GET'}); }
    catch (error) {
      if (![404, 405].includes(error.status)) throw error;
      throw Object.assign(new Error('Cần nâng cấp backend customize để hỗ trợ Shopify variants của sản phẩm legacy.'), {status: 426});
    }
    if (!exactKeys(capabilities, ['version', 'legacyVariants']) || capabilities.version !== 1 || capabilities.legacyVariants !== true) throw Object.assign(new Error('Backend customize trả legacy variant capabilities không hợp lệ.'), {status: 502});
  }
  const modernPayload = JSON.stringify(body);
  let payload = modernPayload;
  if (Buffer.byteLength(payload) > JSON_LIMIT) throw Object.assign(new Error('Product snapshot vượt giới hạn bridge 18 MB.'), { status: 413 });
  const localAnchor = `bridge-import-intent-${tokenKey(JSON.stringify([product.id, storeId || null]))}`;
  const pendingIntent = await store.get('customizations', localAnchor);
  if ((pendingIntent?.state === 'pending' || resumeAttachment && pendingIntent?.state === 'known' && pendingIntent.attachmentPhase !== 'active') && (pendingIntent.remoteIdentity !== importIdentity(remote) || pendingIntent.payloadHash !== importPayloadHash(body))) {
    throw importConflict('Publication pending khác credential hoặc nội dung. Hãy reconcile trước khi phát hành lại.');
  }
  if (!resumeAttachment && pendingIntent?.state === 'known' && pendingIntent.attachmentPhase && pendingIntent.attachmentPhase !== 'active') throw importConflict('Publication attachment chưa được xác nhận. Hãy reconcile trước khi phát hành lại.');
  if (resumeAttachment && pendingIntent?.state === 'known' && pendingIntent.attachmentPhase !== 'active') {
    await readRemotePublicationCheckpoint(store, product.id, remote, pendingIntent.receipt, {storeId});
    await beforeDispatch?.();
    return remotePublicationResult(pendingIntent.receipt, origins, shopifyBinding);
  }
  payload = await compatibleBridgePayload(remote, body, modernPayload);
  const protocol = await importAttemptProtocol(remote);
  let intent = await prepareLocalImportAttempt(store, product, remote, body, protocol, storeId, expectedMutationVersion);
  if (protocol === 'attempt') payload = JSON.stringify({...JSON.parse(payload), attemptId: intent.attemptId});
  if (Buffer.byteLength(payload) > JSON_LIMIT) throw Object.assign(new Error('Product snapshot vượt giới hạn bridge 18 MB.'), {status: 413});
  await beforeDispatch?.();
  intent = await store.compareImportAttempt({...intent, dispatched: true}, intent, {expectedMutationVersion});
  await beforeDispatch?.();
  const published = await remoteJson(remote, '/api/customize/admin/import-publish', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: payload,
  });
  if (!/^[A-Za-z0-9_-]{32,}$/.test(published.token || '') || !safePublishedUrl(published.url, published.token)) {
    throw Object.assign(new Error('Backend customize trả public link không hợp lệ.'), { status: 502 });
  }
  if (origins.length && JSON.stringify(registeredOrigins(published.registeredOrigins)) !== JSON.stringify(origins)) {
    throw Object.assign(new Error('Backend customize chưa xác nhận origin cửa hàng. Hãy nâng cấp backend rồi gắn cá nhân hóa lại.'), {status: 502});
  }
  if (shopifyBinding && (published.activationRequired !== true || !sameBinding(published.shopifyBinding, shopifyBinding))) throw Object.assign(new Error('Backend customize chưa hỗ trợ activation cho listing. Hãy nâng cấp backend.'), {status: 502});
  await store.compareImportAttempt({...intent, state: 'known', receipt: clone(published), ...(resumeAttachment ? {attachmentPhase: 'staged'} : {})}, intent);
  return remotePublicationResult(published, origins, shopifyBinding);
}

export async function discardRemoteStagedPublication(remote, published) {
  if (!published?.templateId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(published.templateId)
    || !/^[A-Za-z0-9_-]{32,}$/.test(published.token || '')) {
    throw Object.assign(new Error('Backend customize chưa cung cấp ownership của staged template. Giữ template để reconcile.'), {status: 409});
  }
  validateShopifyBinding(published.shopifyBinding);
  const receipt = await remoteJson(remote, '/api/customize/admin/abandon-publication', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({token: published.token, templateId: published.templateId, shopifyBinding: published.shopifyBinding})});
  if (receipt.ok !== true || receipt.templateId !== published.templateId || typeof receipt.discarded !== 'boolean') {
    throw Object.assign(new Error('Backend customize chưa xác nhận staged cleanup. Giữ trạng thái để reconcile.'), {status: 502});
  }
  return receipt;
}

function assertSnapshotValueShape(template, submitted) {
  // Only a bounded, shallow list of known slot scalars may reach replay canonicalization.
  // Raw strings retain their historical whitespace and the HTTP body's 18 MB bound.
  if (!Array.isArray(submitted) || !Array.isArray(template.slots) || template.slots.length > 100 || submitted.length > template.slots.length) {
    throw Object.assign(new Error('Dữ liệu slot không hợp lệ.'), {status: 400});
  }
  const slots = new Map(template.slots.map(slot => [slot.id, slot]));
  const seen = new Set();
  for (const item of submitted) {
    if (!exactKeys(item, ['slotId', 'value', 'dataUrl']) || typeof item.slotId !== 'string' || seen.has(item.slotId)) {
      throw Object.assign(new Error('Dữ liệu slot không hợp lệ hoặc có dấu hiệu thay đổi bố cục.'), {status: 400});
    }
    const slot = slots.get(item.slotId);
    if (!slot) throw Object.assign(new Error('Slot không thuộc template đã phát hành.'), {status: 400});
    seen.add(item.slotId);
    const field = slot.type === 'text' ? 'value' : 'dataUrl';
    if (!exactKeys(item, ['slotId', field]) || (item[field] !== undefined && typeof item[field] !== 'string')) {
      throw Object.assign(new Error(`Nội dung ${slot.label} không hợp lệ.`), {status: 400});
    }
    const value = item[field];
    if (typeof value === 'string') {
      if (value.length > JSON_LIMIT) throw Object.assign(new Error('Dữ liệu slot vượt giới hạn yêu cầu.'), {status: 400});
      if (slot.type === 'text' && value.trim().length > slot.maxLength) {
        throw Object.assign(new Error(`${slot.label} tối đa ${slot.maxLength} ký tự.`), {status: 400});
      }
      if (slot.type === 'image' && value && !/^data:image\/(?:png|jpeg|webp);base64,/.test(value)) {
        throw Object.assign(new Error('Ảnh phải là PNG, JPEG hoặc WebP tải trực tiếp từ thiết bị.'), {status: 400});
      }
    }
  }
}

async function validateValues(store, template, submitted) {
  const slotTarget = customizationSlotTarget(template.product.catalog);
  const {width, height} = printArtworkDimensions(template.product, slotTarget.view, slotTarget.surface?.id);
  if (!Array.isArray(submitted)) throw Object.assign(new Error('Dữ liệu slot không hợp lệ.'), { status: 400 });
  const byId = new Map();
  for (const item of submitted) {
    if (!exactKeys(item, ['slotId', 'value', 'dataUrl']) || typeof item.slotId !== 'string' || byId.has(item.slotId)) {
      throw Object.assign(new Error('Dữ liệu slot không hợp lệ hoặc có dấu hiệu thay đổi bố cục.'), { status: 400 });
    }
    byId.set(item.slotId, item);
  }
  const known = new Set(template.slots.map(slot => slot.id));
  if ([...byId.keys()].some(id => !known.has(id))) throw Object.assign(new Error('Slot không thuộc template đã phát hành.'), { status: 400 });
  const prepared = {};
  for (const slot of template.slots) {
    const item = byId.get(slot.id);
    if (!item || (slot.type === 'text' ? !String(item.value || '').trim() : !item.dataUrl)) {
      if (slot.required) throw Object.assign(new Error(`Vui lòng nhập ${slot.label}.`), { status: 400 });
      continue;
    }
    if (slot.type === 'text') {
      if (!exactKeys(item, ['slotId', 'value']) || typeof item.value !== 'string') throw Object.assign(new Error(`Nội dung ${slot.label} không hợp lệ.`), { status: 400 });
      const value = item.value.trim();
      if (value.length > slot.maxLength) throw Object.assign(new Error(`${slot.label} tối đa ${slot.maxLength} ký tự.`), { status: 400 });
      wrapText(value, slot, width, height);
      prepared[slot.id] = { type: 'text', value };
    } else {
      if (!exactKeys(item, ['slotId', 'dataUrl'])) throw Object.assign(new Error(`Ảnh ${slot.label} không hợp lệ.`), { status: 400 });
      const parsed = parseDataUrl(item.dataUrl);
      try {
        const metadata = await sharp(parsed.buffer, {limitInputPixels: 40_000_000}).metadata();
        if (!Number.isSafeInteger(metadata.width) || !Number.isSafeInteger(metadata.height) || metadata.width < 1 || metadata.height < 1
          || metadata.width * metadata.height > 40_000_000) throw new Error('Image exceeds the 40 million pixel limit');
        if (metadata.format !== parsed.mimeType.split('/')[1]) throw new Error('Image media type does not match its bytes');
      } catch { throw Object.assign(new Error(`Không đọc được ảnh ${slot.label}.`), { status: 400 }); }
      prepared[slot.id] = { type: 'pending-image', dataUrl: item.dataUrl, mimeType: parsed.mimeType };
    }
  }
  return prepared;
}

async function persistSnapshotValues(store, prepared, assetIds, writeId) {
  const values = {};
  for (const [slotId, item] of Object.entries(prepared)) {
    if (item.type === 'text') values[slotId] = item;
    else {
      const asset = await store.saveAsset({id: assetIds[slotId], writeId, name: `custom-${slotId}.${item.mimeType.split('/')[1]}`, dataUrl: item.dataUrl});
      values[slotId] = {type: 'image', assetId: asset.id, name: asset.name, mimeType: item.mimeType};
    }
  }
  return values;
}

function snapshotCleanupError(cause) {
  return Object.assign(new Error('Chưa dọn xong dữ liệu của bản xem trước bị lỗi. Vui lòng thử lại.', {cause}), {status: 503});
}

async function rollbackSnapshotWrites(store, journal) {
  // The backend fence must be acknowledged before deleting anything: a timed-out PUT may still be running.
  try { await store.cancelWrite(journal.snapshotId, {scopeKey: journal.scopeKey, assetIds: journal.assets}); }
  catch (cause) { throw snapshotCleanupError(cause); }
  // Every key was durably journaled before its write, including writes with lost acknowledgements.
  const operations = [
    ...journal.secrets.map(({scope, id}) => () => store.clearSecret(scope, id)),
    () => store.delete('customizations', journal.snapshotId),
    ...journal.assets.map(id => () => store.deleteAsset(id)),
  ];
  const outcomes = await Promise.allSettled(operations.map(operation => Promise.resolve().then(operation)));
  const failures = outcomes.filter(outcome => outcome.status === 'rejected').map(outcome => outcome.reason);
  if (failures.length) throw snapshotCleanupError(new AggregateError(failures, 'Snapshot rollback incomplete'));
  try { await store.delete('customizations', journal.id); }
  catch (cause) { throw snapshotCleanupError(cause); }
}

async function recoverSnapshotWrites(store, scopeKey) {
  try { await store.recoverCanceledAssets(scopeKey); }
  catch (cause) { throw snapshotCleanupError(cause); }
  // Recovery runs under the same publication lock as commits. Other bindings remain independent.
  const journals = await store.listSnapshotWriteJournals(scopeKey);
  for (const journal of journals.slice(0, 16)) {
    if (journal.importAttemptId) {
      const attempt = await store.get('customizations', importAttemptKey(journal.importAttemptId));
      if (attempt?.state === 'pending' && attempt.ownerId === journal.snapshotId) throw importConflict('Pending import cần explicit reconcile; không tự hủy owner đang hoạt động.');
      if (attempt?.state === 'committed' && attempt.ownerId === journal.snapshotId) {
        await verifiedImportReceipt(store, attempt);
        await store.delete('customizations', journal.id);
        continue;
      }
    }
    if (journal.state === 'committed') {
      try { await store.delete('customizations', journal.id); }
      catch (cause) { throw snapshotCleanupError(cause); }
    } else {
      await rollbackSnapshotWrites(store, journal);
    }
  }
  if (journals.length > 16) throw snapshotCleanupError(new Error('Snapshot recovery batch limit reached'));
}

function configureCors(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const parsedOrigin = parseOrigin(origin);
  if (!parsedOrigin) return false;
  const local = isLoopbackHostname(new URL(parsedOrigin).hostname);
  if (!local && !allowedOrigins.includes(parsedOrigin)) return false;
  res.setHeader('access-control-allow-origin', parsedOrigin);
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type, authorization');
  return true;
}

export function createStorefrontHandler({
  store,
  publicBaseUrl = '',
  allowedOrigins = [],
  adminToken = '',
  remoteUrl = process.env.POD_CUSTOMIZE_REMOTE_URL || '',
  remoteToken = process.env.POD_CUSTOMIZE_REMOTE_TOKEN || '',
  resolveRemote,
  trustedClientIpHeader = '',
  snapshotLimits = {},
  now = Date.now,
} = {}) {
  if (!store) throw new TypeError('createStorefrontHandler requires store');
  let publicUrl = null;
  if (publicBaseUrl) {
    try { publicUrl = new URL(publicBaseUrl); } catch { throw new TypeError('publicBaseUrl must be a valid HTTPS origin'); }
    if (publicUrl.protocol !== 'https:' || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password) {
      throw new TypeError('publicBaseUrl must be a valid HTTPS origin');
    }
  }
  const baseUrl = publicUrl?.origin || '';
  const normalizedOrigins = [...new Set(allowedOrigins.map(parseOrigin).filter(Boolean))];
  if (publicUrl) normalizedOrigins.push(publicUrl.origin);
  const remote = normalizeRemote(remoteUrl, remoteToken);
  const limits = { ...DEFAULT_SNAPSHOT_LIMITS, ...snapshotLimits };
  for (const name of Object.keys(DEFAULT_SNAPSHOT_LIMITS)) {
    if (!Number.isInteger(limits[name]) || limits[name] < 1) throw new TypeError(`snapshotLimits.${name} must be a positive integer`);
  }
  const clientRates = new Map();
  const templateRates = new Map();
  const snapshotAttempts = new Map();
  let activeSnapshots = 0;

  function consumeSnapshotRate(req, token) {
    const timestamp = now();
    trimRateMap(clientRates, timestamp - limits.clientWindowMs, limits.maxClientKeys);
    trimRateMap(templateRates, timestamp - limits.templateWindowMs, limits.maxTemplateKeys);
    const clientKey = tokenKey(`${clientAddress(req, trustedClientIpHeader)}:${token}`);
    const templateKey = tokenKey(token);
    const client = clientRates.get(clientKey) || { timestamps: [] };
    const template = templateRates.get(templateKey) || { timestamps: [] };
    if (client.timestamps.length >= limits.perClient) {
      return Math.max(1, Math.ceil((client.timestamps[0] + limits.clientWindowMs - timestamp) / 1000));
    }
    if (template.timestamps.length >= limits.perTemplate) {
      return Math.max(1, Math.ceil((template.timestamps[0] + limits.templateWindowMs - timestamp) / 1000));
    }
    client.timestamps.push(timestamp);
    template.timestamps.push(timestamp);
    clientRates.set(clientKey, client);
    templateRates.set(templateKey, template);
    return 0;
  }
  const adminAuthorized = req => {
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (baseUrl) return secretMatches(bearer, adminToken);
    if (!isLoopback(req)) return false;
    if (!req.headers.origin) return true;
    const origin = parseOrigin(req.headers.origin);
    return Boolean(origin) && isLoopbackHostname(new URL(origin).hostname);
  };
  return async function storefrontHandler(req, res, url) {
    const pathname = url.pathname;
    const relevant = pathname === '/api/customize/admin/legacy-variant-capabilities' || pathname === '/api/customize/admin/import-attempt-capabilities' || pathname === '/api/customize/admin/reconcile-import-attempt' || pathname === '/api/customize/admin/bridge-capabilities' || pathname === '/api/customize/admin/activate-publication' || pathname === '/api/customize/admin/abandon-publication' || pathname === '/api/customize/admin/status' || pathname === '/api/customize/publish' || pathname === '/api/customize/admin/import-publish' || pathname === '/api/customize/snapshots' || pathname.startsWith('/api/customize/snapshots/') ||
      pathname.startsWith('/api/customize/admin/snapshot-binding/') || pathname.startsWith('/api/customize/template/') || pathname.startsWith('/api/customize/assets/') ||
      pathname.startsWith('/customize/') || pathname.startsWith('/storefront/');
    if (!relevant) return false;
    try {
      const host = req.headers.host;
      let hostname;
      try { hostname = new URL(`http://${host}`).hostname; } catch { return sendError(res, 400, 'Host header không hợp lệ.'), true; }
      if (!host || (!isLoopbackHostname(hostname) && hostname !== publicUrl?.hostname)) return sendError(res, 403, 'Host storefront chưa được cho phép.'), true;
      const requestOrigin = parseOrigin(req.headers.origin);
      const receipt = requestOrigin && await store.get('storefrontOrigins', tokenKey(requestOrigin));
      const registered = receipt?.origin === requestOrigin ? [requestOrigin] : [];
      if (!configureCors(req, res, [...normalizedOrigins, ...registered])) return sendError(res, 403, 'Origin storefront chưa được cho phép.'), true;
      if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return true; }

      if (req.method === 'GET' && pathname === '/api/customize/admin/status') {
        if (!adminAuthorized(req)) return sendError(res, 403, 'Trạng thái kết nối chỉ dành cho quản trị viên.'), true;
        return sendJson(res, 200, { ok: true, service: 'pod-studio-storefront' }), true;
      }

      if (req.method === 'POST' && pathname === '/api/customize/admin/activate-publication') {
        assertJsonRequest(req);
        if (!adminAuthorized(req)) return sendError(res, 403, 'Activation chỉ dành cho quản trị viên.'), true;
        const body = await readJson(req);
        if (!exactKeys(body, ['token', 'shopifyBinding']) || typeof body.token !== 'string') return sendError(res, 400, 'Activation không hợp lệ.'), true;
        validateShopifyBinding(body.shopifyBinding);
        const published = await resolvePublished(store, body.token);
        if (!published || !published.publication || !sameBinding(published.template.shopifyBinding, body.shopifyBinding)) return sendError(res, 409, 'Publication binding không khớp.'), true;
        const result = await withPublicationLock(store, bindingKey(body.shopifyBinding), async () => {
          await assertPublishedExists(store, published);
          const active = await activePublication(store, body.shopifyBinding);
          if (active?.templateId === published.id) return active;
          if ((active?.templateId || null) !== published.publication.expectedTemplateId || (active?.version || 0) !== published.publication.expectedVersion) {
            throw Object.assign(new Error('Publication đã thay đổi. Hãy reconcile Shopify trước khi phát hành lại.'), {status: 409});
          }
          // Mark before the pointer write: any lost acknowledgement conservatively prevents abandonment.
          if (published.importOwnership) await store.upsert('customizations', {...published, publication: {...published.publication, activationAttempted: true}}, {writeId: published.importOwnership.writeId});
          return store.upsert('customizations', {id: bindingKey(body.shopifyBinding), kind: 'publication', shopifyBinding: body.shopifyBinding, templateId: published.id, version: (active?.version || 0) + 1, activatedAt: new Date().toISOString()}, {writeId: published.importOwnership?.writeId});
        });
        return sendJson(res, 200, {ok: true, templateId: result.templateId, version: result.version, shopifyBinding: result.shopifyBinding}), true;
      }

      if (req.method === 'POST' && pathname === '/api/customize/admin/abandon-publication') {
        assertJsonRequest(req);
        if (!secretMatches(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), adminToken)) return sendError(res, 403, 'Thu hồi staged template chỉ dành cho quản trị viên.'), true;
        const body = await readJson(req);
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!exactKeys(body, ['token', 'templateId', 'shopifyBinding']) || !/^[A-Za-z0-9_-]{32,}$/.test(body.token || '') || typeof body.templateId !== 'string' || !uuid.test(body.templateId)) {
          return sendError(res, 400, 'Ownership staged template không hợp lệ.'), true;
        }
        validateShopifyBinding(body.shopifyBinding);
        const scopeKey = bindingKey(body.shopifyBinding);
        const discarded = await withPublicationLock(store, scopeKey, async () => {
          await recoverSnapshotWrites(store, scopeKey);
          const published = await resolvePublished(store, body.token);
          if (!published) return false;
          const ownership = published.importOwnership;
          if (published.id !== body.templateId || !sameBinding(published.template.shopifyBinding, body.shopifyBinding)
            || !published.publication || ownership?.writeId !== published.id || !Array.isArray(ownership.ownedAssetIds)
            || ownership.ownedAssetIds.some(id => typeof id !== 'string' || !uuid.test(id))
            || new Set(ownership.ownedAssetIds).size !== ownership.ownedAssetIds.length) {
            throw Object.assign(new Error('Staged template không có ownership import khớp.'), {status: 409});
          }
          const active = await activePublication(store, body.shopifyBinding);
          const referenced = await store.hasSnapshotReferences({templateId: published.id, templateVersion: published.template.version, productId: published.productId});
          if (active?.templateId === published.id || published.publication.activationAttempted || referenced) {
            throw Object.assign(new Error('Template đã có activation hoặc snapshot; giữ lịch sử để reconcile.'), {status: 409});
          }
          if (ownership.importAttemptId) {
            const attempt = await store.get('customizations', importAttemptKey(ownership.importAttemptId));
            if (!attempt || attempt.ownerId !== published.id || attempt.token !== body.token || attempt.authIdentity !== tokenKey(adminToken)) throw importConflict('Import receipt không có ownership khớp.');
            await abandonImportAttempt(store, attempt);
            return true;
          }
          const journal = {id: `template-import-write-${published.id}`, kind: 'template-import-write', state: 'pending', scopeKey,
            snapshotId: ownership.writeId, assets: clone(ownership.ownedAssetIds), secrets: [{scope: 'storefront-publish', id: tokenKey(body.token)}], createdAt: published.createdAt};
          // Re-arm durable recovery before fencing the original import owner and deleting only its resources.
          await store.upsert('customizations', journal);
          await rollbackSnapshotWrites(store, journal);
          return true;
        });
        return sendJson(res, 200, {ok: true, discarded, templateId: body.templateId}), true;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/customize/admin/snapshot-binding/')) {
        const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (!secretMatches(bearer, adminToken)) return sendError(res, 403, 'Snapshot binding chỉ dành cho quản trị viên.'), true;
        const token = decodeURIComponent(pathname.slice('/api/customize/admin/snapshot-binding/'.length));
        if (token.length > 4096 || !/^[A-Za-z0-9_-]{32,}$/.test(token)) return sendError(res, 404, 'Không tìm thấy snapshot.'), true;
        const snapshot = await resolveSnapshot(store, token);
        if (!snapshot) return sendError(res, 404, 'Không tìm thấy snapshot.'), true;
        return sendJson(res, 200, {kind: 'snapshot', id: snapshot.id, productId: snapshot.productId,
          template: {shopifyBinding: snapshot.template?.shopifyBinding, shopifyVariantId: snapshot.template?.shopifyVariantId, shopifyVariants: snapshot.template?.shopifyVariants}}), true;
      }

      if (req.method === 'POST' && pathname === '/api/customize/publish') {
        assertJsonRequest(req);
        const requestOrigin = req.headers.origin ? parseOrigin(req.headers.origin) : '';
        const publishOriginAllowed = !req.headers.origin || (requestOrigin && (isLoopbackHostname(new URL(requestOrigin).hostname) || requestOrigin === publicUrl?.origin));
        if (!publishOriginAllowed) return sendError(res, 403, 'Origin quản trị không được phép phát hành.'), true;
        if (!adminAuthorized(req)) return sendError(res, 403, 'Endpoint phát hành chỉ dành cho quản trị viên.'), true;
        const body = await readJson(req);
        if (!exactKeys(body, ['productId', 'storeId']) || typeof body.productId !== 'string' || (body.storeId !== undefined && typeof body.storeId !== 'string')) return sendError(res, 400, 'productId không hợp lệ.'), true;
        const entryVersion = store.mutationVersion?.();
        const product = await store.get('products', body.productId);
        if (!product) return sendError(res, 404, 'Không tìm thấy sản phẩm.'), true;
        validateTemplateProduct(product);
        const currentRemote = resolveRemote ? await resolveRemote() : remote;
        if (currentRemote) return sendJson(res, 201, await publishRemoteTemplate(store, product, currentRemote, { storeId: body.storeId, expectedMutationVersion: entryVersion })), true;
        const localOrigin = `http://${req.headers.host || '127.0.0.1'}`;
        const origin = baseUrl || localOrigin;
        const {shopifyVariants, shopifyBinding} = await listingMetadata(store, product, body.storeId) || {};
        const published = await publishTemplate(store, resolveStoreTemplateProduct(product, body.storeId), origin, shopifyVariants, [], shopifyBinding);
        return sendJson(res, 201, {
          ...published,
          mode: baseUrl ? 'configured' : 'local-preview',
          notice: baseUrl ? 'Liên kết dùng endpoint HTTPS đã cấu hình.' : 'Bản xem trước local chỉ hoạt động khi POD Studio đang mở.',
        }), true;
      }

      if (req.method === 'POST' && pathname === '/api/customize/admin/reconcile-import-attempt') {
        assertJsonRequest(req);
        if (!secretMatches(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), adminToken)) return sendError(res, 403, 'Reconcile import chỉ dành cho quản trị viên.'), true;
        const body = await readJson(req);
        if (!exactKeys(body, ['attemptId', 'payloadHash', 'shopifyBinding']) || typeof body.attemptId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.attemptId) || typeof body.payloadHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.payloadHash)) return sendError(res, 400, 'Import reconcile không hợp lệ.'), true;
        if (body.shopifyBinding !== undefined) validateShopifyBinding(body.shopifyBinding);
        const key = importAttemptKey(body.attemptId);
        let initial = await store.get('customizations', key);
        if (!initial) {
          // Null CAS makes an unclaimed cancellation terminal before acknowledging cleanup.
          const terminal = {id: key, kind: 'bridge-import-attempt', attemptId: body.attemptId, state: 'abandoned', cleanupComplete: true, unclaimed: true,
            authIdentity: tokenKey(adminToken), payloadHash: body.payloadHash, ...(body.shopifyBinding ? {shopifyBinding: clone(body.shopifyBinding)} : {}), createdAt: new Date().toISOString()};
          try {initial = await store.compareImportAttempt(terminal, null);}
          catch (error) {
            if (error.code !== 'REVISION_CONFLICT') throw error;
            initial = await store.get('customizations', key);
          }
        }
        if (!initial || initial.authIdentity !== tokenKey(adminToken) || initial.payloadHash !== body.payloadHash || !sameBinding(initial.shopifyBinding, body.shopifyBinding)) throw importConflict('Import attempt không thuộc request hiện tại.');
        const result = await withPublicationLock(store, initial.scopeKey, async () => {
          const current = await store.get('customizations', key);
          if (!current || current.authIdentity !== initial.authIdentity || current.payloadHash !== initial.payloadHash || current.ownerId !== initial.ownerId) throw importConflict();
          return abandonImportAttempt(store, current);
        });
        return sendJson(res, 200, {ok: true, attemptId: result.attemptId, state: result.state}), true;
      }

      if (req.method === 'GET' && pathname === '/api/customize/admin/import-attempt-capabilities') {
        if (!secretMatches(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), adminToken)) return sendError(res, 403, 'Import capabilities chỉ dành cho quản trị viên.'), true;
        return sendJson(res, 200, {version: 1, idempotentImport: true}), true;
      }

      if (req.method === 'GET' && pathname === '/api/customize/admin/legacy-variant-capabilities') {
        if (!secretMatches(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), adminToken)) return sendError(res, 403, 'Legacy variant capabilities chỉ dành cho quản trị viên.'), true;
        return sendJson(res, 200, {version: 1, legacyVariants: true}), true;
      }

      if (req.method === 'GET' && pathname === '/api/customize/admin/bridge-capabilities') {
        if (!adminAuthorized(req)) return sendError(res, 403, 'Bridge capabilities chỉ dành cho quản trị viên.'), true;
        return sendJson(res, 200, {version: 2, topArtworkReferences: true}), true;
      }

      if (req.method === 'POST' && pathname === '/api/customize/admin/import-publish') {
        assertJsonRequest(req);
        if (!adminAuthorized(req)) return sendError(res, 403, 'Import template chỉ dành cho quản trị viên.'), true;
        const body = await readJson(req);
        if (!exactKeys(body, ['product', 'assets', 'shopifyVariants', 'storefrontOrigins', 'shopifyBinding', 'attemptId']) || !body.product || !body.assets || typeof body.assets !== 'object' || Array.isArray(body.assets) ||
          Object.keys(body.assets).some(key => !['artwork', 'backArtwork'].includes(key) && !/^catalog-\d+$/.test(key))) {
          return sendError(res, 400, 'Product bridge payload không hợp lệ.'), true;
        }
        if (!body.product || typeof body.product !== 'object' || Array.isArray(body.product) || !Array.isArray(body.product.slots)) {
          return sendError(res, 400, 'Product bridge payload không hợp lệ.'), true;
        }
        if (body.attemptId !== undefined && (typeof body.attemptId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.attemptId))) return sendError(res, 400, 'Import attempt ID không hợp lệ.'), true;
        if (body.attemptId && !secretMatches(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), adminToken)) return sendError(res, 403, 'Import attempt chỉ dành cho quản trị viên.'), true;
        const topReferences = {};
        for (const [field, legacyKey] of [['artworkUrl', 'artwork'], ['backArtworkUrl', 'backArtwork']]) {
          if (body.product[field] === undefined || body.product[field] === '') continue;
          const key = internalAssetId(body.product[field]);
          if (!key || body.product[field] !== `/assets/${key}` || !/^catalog-\d+$/.test(key) || !Object.hasOwn(body.assets, key) || Object.hasOwn(body.assets, legacyKey)) {
            return sendError(res, 400, 'Bridge không chấp nhận artwork URL ngoài một reference asset đi kèm.'), true;
          }
          topReferences[field] = key;
        }
        if ((body.shopifyVariants !== undefined || !body.product.catalog && body.shopifyBinding !== undefined) && !validListingVariantMap(body.product, body.shopifyVariants)) {
          return sendError(res, 400, 'Ánh xạ variant không hợp lệ.'), true;
        }
        const origins = registeredOrigins(body.storefrontOrigins);
        if (body.shopifyBinding !== undefined) validateShopifyBinding(body.shopifyBinding);
        const product = bridgeProduct(body.product);
        assertBridgeProduct(product);
        const sources = catalogSources(product);
        for (const [owner, key] of sources) {
          const assetKey = internalAssetId(owner[key]);
          if (!assetKey || !/^catalog-\d+$/.test(assetKey) || !Object.hasOwn(body.assets, assetKey)) {
            return sendError(res, 400, 'Bridge catalog chỉ chấp nhận asset đi kèm.'), true;
          }
        }
        const prepared = {};
        for (const [key, value] of Object.entries(body.assets)) {
          if (!exactKeys(value, ['name', 'dataUrl']) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 240) {
            return sendError(res, 400, 'Bridge asset không hợp lệ.'), true;
          }
          const parsed = parseDataUrl(value.dataUrl);
          try { await sharp(parsed.buffer).metadata(); }
          catch { return sendError(res, 400, 'Bridge asset không đọc được.'), true; }
          prepared[key] = value;
        }
        const origin = baseUrl || `http://${req.headers.host || '127.0.0.1'}`;
        const scopeKey = bindingKey(body.shopifyBinding) || `template-import-${tokenKey(product.id)}`;
        const published = await withPublicationLock(store, scopeKey, async () => {
          let attempt;
          const payloadHash = importPayloadHash(Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'attemptId')));
          const authIdentity = tokenKey(adminToken || 'local-preview');
          if (body.attemptId) {
            const prior = await store.get('customizations', importAttemptKey(body.attemptId));
            if (prior) {
              if (prior.authIdentity !== authIdentity || prior.payloadHash !== payloadHash || !sameBinding(prior.shopifyBinding, body.shopifyBinding)) throw importConflict('Import attempt thuộc credential hoặc nội dung khác.');
              return verifiedImportReceipt(store, prior);
            }
          }
          const id = crypto.randomUUID(), token = randomToken(), createdAt = new Date().toISOString();
          const requiredKeys = new Set([...sources.map(([owner, key]) => internalAssetId(owner[key])), ...Object.values(topReferences)]);
          for (const key of ['artwork', 'backArtwork']) if (prepared[key]) requiredKeys.add(key);
          const assetIds = Object.fromEntries([...requiredKeys].map(key => [key, crypto.randomUUID()]));
          if (body.attemptId) {
            attempt = {id: importAttemptKey(body.attemptId), kind: 'bridge-import-attempt', attemptId: body.attemptId, state: 'pending', authIdentity, payloadHash, productId: product.id,
              ownerId: id, token, assetIds: Object.values(assetIds), scopeKey, ...(body.shopifyBinding ? {shopifyBinding: clone(body.shopifyBinding)} : {}), createdAt};
            try {await store.compareImportAttempt(attempt, null);}
            catch (error) {
              if (error.code !== 'REVISION_CONFLICT') throw error;
              const winner = await store.get('customizations', attempt.id);
              if (winner?.authIdentity !== authIdentity || winner?.payloadHash !== payloadHash || !sameBinding(winner?.shopifyBinding, body.shopifyBinding)) throw importConflict();
              return verifiedImportReceipt(store, winner);
            }
          }
          await recoverSnapshotWrites(store, scopeKey);
          const journal = {id: `template-import-write-${id}`, kind: 'template-import-write', state: 'pending', scopeKey, snapshotId: id,
            assets: Object.values(assetIds), secrets: [{scope: 'storefront-publish', id: tokenKey(token)}], createdAt,
            ...(attempt ? {importAttemptId: attempt.attemptId} : {})};
          let rollbackAllowed = true;
          try {
            await store.upsert('customizations', journal, {writeId: id});
            const importedSources = new Map();
            const importSource = async (assetKey) => {
              if (!importedSources.has(assetKey)) {
                const asset = await store.saveAsset({...prepared[assetKey], id: assetIds[assetKey], writeId: id});
                importedSources.set(assetKey, asset.url);
              }
              return importedSources.get(assetKey);
            };
            for (const [owner, key] of sources) owner[key] = await importSource(internalAssetId(owner[key]));
            product.artworkUrl = topReferences.artworkUrl ? await importSource(topReferences.artworkUrl)
              : prepared.artwork ? await importSource('artwork') : '';
            if (topReferences.backArtworkUrl || prepared.backArtwork) product.backArtworkUrl = await importSource(topReferences.backArtworkUrl || 'backArtwork');
            const result = await publishTemplate(store, product, origin, body.shopifyVariants, origins, body.shopifyBinding, {id, token, writeId: id, ownedAssetIds: journal.assets, createdAt, lockHeld: true, ...(attempt ? {importAttemptId: attempt.attemptId} : {})});
            if (attempt) {
              try {await store.compareImportAttempt({...attempt, state: 'committed', receipt: clone(result)}, attempt);}
              catch (error) {
                rollbackAllowed = false;
                const savedAttempt = await store.get('customizations', attempt.id);
                if (savedAttempt?.state !== 'committed' || savedAttempt.ownerId !== id) throw snapshotCleanupError(error);
                await verifiedImportReceipt(store, savedAttempt);
              }
              // A durable receipt owns the committed publication even if journal acknowledgement is lost.
              rollbackAllowed = false;
            }
            try { await store.upsert('customizations', {...journal, state: 'committed'}, {writeId: id}); }
            catch (cause) {
              if (attempt) throw snapshotCleanupError(cause);
              // Do not trust an in-memory marker after a failed local disk acknowledgement.
              try { await store.upsert('customizations', journal, {writeId: id}); }
              catch (resetError) { rollbackAllowed = false; throw snapshotCleanupError(resetError); }
              throw cause;
            }
            try { await store.delete('customizations', journal.id); } catch {}
            return result;
          } catch (cause) {
            if (rollbackAllowed) {
              await rollbackSnapshotWrites(store, journal);
              if (attempt) await store.compareImportAttempt({...attempt, state: 'failed'}, attempt);
            }
            throw cause;
          }
        });
        return sendJson(res, 201, { ...published, mode: baseUrl ? 'configured' : 'local-preview' }), true;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/customize/template/')) {
        const token = decodeURIComponent(pathname.slice('/api/customize/template/'.length));
        const record = await resolvePublished(store, token);
        if (!record) return sendError(res, 404, 'Liên kết tùy chỉnh không tồn tại.'), true;
        await assertActivePublication(store, record);
        return sendJson(res, 200, publicTemplate(record)), true;
      }

      if (req.method === 'POST' && pathname === '/api/customize/snapshots') {
        assertJsonRequest(req);
        const body = await readJson(req);
        if (!exactKeys(body, ['token', 'values', 'attemptId', 'variantId']) || typeof body.token !== 'string' ||
          (body.attemptId !== undefined && (typeof body.attemptId !== 'string' || !ATTEMPT_ID_PATTERN.test(body.attemptId)))) {
          return sendError(res, 400, 'Yêu cầu tùy chỉnh không hợp lệ.'), true;
        }
        const published = await resolvePublished(store, body.token);
        if (!published) return sendError(res, 404, 'Template đã phát hành không tồn tại.'), true;
        const template = clone(published.template);
        const variantId = body.variantId === undefined ? undefined : normalizeVariantId(body.variantId);
        if (variantId === null) return sendError(res, 400, 'Variant Shopify không hợp lệ.'), true;
        selectSnapshotVariant(template, variantId);
        const origin = baseUrl || `http://${req.headers.host || '127.0.0.1'}`;
        const refreshPreview = async result => {
          const snapshot = await resolveSnapshot(store, result.customizationToken);
          if (!snapshot) throw Object.assign(new Error('Không tìm thấy snapshot tùy chỉnh.'), { status: 404 });
          const grant = await grantAssetAccess(store, { assetId: snapshot.previewAssetId, snapshotId: snapshot.id, origin });
          return { ...result, previewUrl: grant.url, expiresIn: Math.max(0, Math.floor((grant.expiresAt - Date.now()) / 1000)) };
        };
        const scopeKey = bindingKey(published.template.shopifyBinding) || `snapshot-template-${published.id}`;
        assertSnapshotValueShape(template, body.values);
        const payloadHash = body.attemptId ? snapshotPayloadHash(body.values, variantId) : '';
        const attemptKey = body.attemptId ? tokenKey(`${body.token}:${body.attemptId}`) : '';
        if (attemptKey) {
          const priorInflight = snapshotAttempts.get(attemptKey);
          if (priorInflight) {
            if (priorInflight.payloadHash !== payloadHash) return sendError(res, 409, 'attemptId đã được dùng với nội dung khác.'), true;
            return sendJson(res, 201, await priorInflight.promise), true;
          }
          let completed = await store.getSecret('storefront-attempt', attemptKey);
          if (completed) {
            await withPublicationLock(store, scopeKey, () => recoverSnapshotWrites(store, scopeKey));
            completed = await store.getSecret('storefront-attempt', attemptKey);
            if (completed) {
              let replay;
              try { replay = JSON.parse(completed); } catch { throw new Error('Invalid snapshot attempt state'); }
              if (replay.payloadHash !== payloadHash) return sendError(res, 409, 'attemptId đã được dùng với nội dung khác.'), true;
              const retryAfter = consumeSnapshotRate(req, body.token);
              if (retryAfter) throw Object.assign(new Error('Bạn đã tạo quá nhiều bản xem trước. Vui lòng thử lại sau.'), {status: 429, retryAfter});
              return sendJson(res, 201, await refreshPreview(replay.result)), true;
            }
          }
          const inflight = snapshotAttempts.get(attemptKey);
          if (inflight) {
            if (inflight.payloadHash !== payloadHash) return sendError(res, 409, 'attemptId đã được dùng với nội dung khác.'), true;
            return sendJson(res, 201, await inflight.promise), true;
          }
        }

        const createSnapshot = async () => {
          if (activeSnapshots >= limits.concurrent) {
            throw Object.assign(new Error('Hệ thống đang xử lý nhiều bản xem trước. Vui lòng thử lại.'), { status: 429, retryAfter: 1 });
          }
          const retryAfter = consumeSnapshotRate(req, body.token);
          if (retryAfter) throw Object.assign(new Error('Bạn đã tạo quá nhiều bản xem trước. Vui lòng thử lại sau.'), { status: 429, retryAfter });
          activeSnapshots += 1;
          try {
            await assertActivePublication(store, published);
            const prepared = await validateValues(store, template, body.values);
            const preview = await renderArtwork(store, template, prepared);
            return await withPublicationLock(store, scopeKey, async () => {
              await recoverSnapshotWrites(store, scopeKey);
              await assertActivePublication(store, published);
              const id = crypto.randomUUID();
              const customizationToken = randomToken();
              const createdAt = new Date().toISOString();
              const assetIds = Object.fromEntries(Object.entries(prepared).filter(([, item]) => item.type === 'pending-image').map(([slotId]) => [slotId, crypto.randomUUID()]));
              const previewAssetId = crypto.randomUUID();
              const expiresAt = Date.now() + ACCESS_TTL_MS;
              const accessToken = `g1_${expiresAt}_${randomToken()}`;
              const parentWriteId = published.importOwnership?.writeId;
              const journal = {id: `snapshot-write-${id}`, kind: 'snapshot-write', state: 'pending', scopeKey, snapshotId: id,
                ...(parentWriteId ? {templateId: published.id, parentWriteId} : {}),
                assets: [...Object.values(assetIds), previewAssetId], createdAt,
                secrets: [{scope: 'storefront-snapshot', id: tokenKey(customizationToken)}, {scope: 'storefront-asset-access', id: tokenKey(accessToken)},
                  ...(attemptKey ? [{scope: 'storefront-attempt', id: attemptKey}] : [])]};
              let rollbackAllowed = true;
              try {
                await store.upsert('customizations', journal, {writeId: id, parentWriteId});
                const values = await persistSnapshotValues(store, prepared, assetIds, id);
                const previewAsset = await store.saveAsset({ id: previewAssetId, writeId: id, name: 'customization-preview.png', dataUrl: `data:image/png;base64,${preview.toString('base64')}` });
                await store.upsert('customizations', { id, kind: 'snapshot', productId: template.product.id, templateId: published.id, template, values, previewAssetId: previewAsset.id, createdAt, ...(parentWriteId ? {parentWriteId} : {}) }, {writeId: id, parentWriteId});
                await store.setSecret('storefront-snapshot', tokenKey(customizationToken), id, {writeId: id});
                const previewGrant = await grantAssetAccess(store, { assetId: previewAsset.id, snapshotId: id, origin, expiresAt, accessToken, writeId: id });
                const result = { customizationToken, previewUrl: previewGrant.url, expiresIn: ACCESS_TTL_MS / 1000 };
                if (attemptKey) await store.setSecret('storefront-attempt', attemptKey, JSON.stringify({ payloadHash, result }), {writeId: id});
                // This durable marker is the commit point, after assets, record, token, grant and replay state.
                try { await store.upsert('customizations', {...journal, state: 'committed'}, {writeId: id}); }
                catch (cause) {
                  // Reassert pending durably before deleting anything: local get() may expose
                  // an in-memory committed marker whose disk persistence actually failed.
                  try { await store.upsert('customizations', journal, {writeId: id, parentWriteId}); }
                  catch (resetError) { rollbackAllowed = false; throw snapshotCleanupError(resetError); }
                  throw cause;
                }
                // A failed journal removal must preserve the completed immutable snapshot for recovery/replay.
                try { await store.delete('customizations', journal.id); } catch {}
                return result;
              } catch (cause) {
                if (rollbackAllowed) await rollbackSnapshotWrites(store, journal);
                throw cause;
              }
            });
          } finally {
            activeSnapshots -= 1;
          }
        };

        const promise = createSnapshot();
        if (attemptKey) snapshotAttempts.set(attemptKey, { payloadHash, promise });
        try { return sendJson(res, 201, await promise), true; }
        finally { if (attemptKey && snapshotAttempts.get(attemptKey)?.promise === promise) snapshotAttempts.delete(attemptKey); }
      }

      if (req.method === 'GET' && pathname.startsWith('/api/customize/snapshots/')) {
        if (!adminAuthorized(req)) return sendError(res, 403, 'Snapshot chỉ dành cho quản trị viên.'), true;
        const token = decodeURIComponent(pathname.slice('/api/customize/snapshots/'.length));
        const snapshot = await resolveSnapshot(store, token);
        const currentRemote = !snapshot && resolveRemote ? await resolveRemote() : remote;
        if (!snapshot && currentRemote) {
          const result = await remoteJson(currentRemote, `/api/customize/snapshots/${encodeURIComponent(token)}`);
          return sendJson(res, 200, sanitizeRemoteSnapshot(result)), true;
        }
        if (!snapshot) return sendError(res, 404, 'Không tìm thấy snapshot tùy chỉnh.'), true;
        const origin = baseUrl || `http://${req.headers.host || '127.0.0.1'}`;
        const values = {};
        for (const slot of snapshot.template.slots) {
          const value = snapshot.values[slot.id];
          if (!value) continue;
          if (value.type === 'text') values[slot.id] = { type: 'text', value: value.value };
          if (value.type === 'image') {
            const grant = await grantAssetAccess(store, { assetId: value.assetId, snapshotId: snapshot.id, mimeType: value.mimeType, origin });
            values[slot.id] = { type: 'image', name: value.name, mimeType: value.mimeType, url: grant.url };
          }
        }
        const previewGrant = await grantAssetAccess(store, { assetId: snapshot.previewAssetId, snapshotId: snapshot.id, origin });
        return sendJson(res, 200, {
          id: snapshot.id,
          productId: snapshot.productId,
          createdAt: snapshot.createdAt,
          template: {
            version: snapshot.template.version,
            product: {
              id: snapshot.template.product.id,
              title: snapshot.template.product.title,
              kind: snapshot.template.product.kind,
              color: snapshot.template.product.color,
            },
            slots: sanitizedSlots(snapshot.template.slots),
          },
          values,
          previewUrl: previewGrant.url,
          expiresIn: ACCESS_TTL_MS / 1000,
        }), true;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/customize/assets/')) {
        const token = decodeURIComponent(pathname.slice('/api/customize/assets/'.length));
        const datedToken = /^g1_(\d+)_[A-Za-z0-9_-]{32,}$/.exec(token);
        if (datedToken && Number(datedToken[1]) <= Date.now()) return sendError(res, 410, 'Liên kết ảnh đã hết hạn.'), true;
        const secret = await store.getSecret('storefront-asset-access', tokenKey(token));
        if (!secret) return sendError(res, 404, 'Liên kết ảnh không tồn tại.'), true;
        let grant;
        try { grant = JSON.parse(secret); } catch { return sendError(res, 404, 'Liên kết ảnh không hợp lệ.'), true; }
        if (!grant.expiresAt || grant.expiresAt <= Date.now()) return sendError(res, 410, 'Liên kết ảnh đã hết hạn.'), true;
        const buffer = await loadAssetBuffer(store, grant.assetId);
        setSecurityHeaders(res);
        res.statusCode = 200;
        res.setHeader('content-type', ALLOWED_IMAGE_TYPES.has(grant.mimeType) ? grant.mimeType : 'image/png');
        res.setHeader('cache-control', 'private, max-age=300');
        res.end(buffer);
        return true;
      }

      if (req.method === 'GET' && pathname.startsWith('/customize/')) {
        const token = decodeURIComponent(pathname.slice('/customize/'.length));
        const record = await resolvePublished(store, token);
        if (!record) return sendError(res, 404, 'Liên kết tùy chỉnh không tồn tại.'), true;
        await assertActivePublication(store, record);
        const html = (await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8')).replaceAll('{{PUBLIC_TOKEN}}', escapeXml(token));
        setSecurityHeaders(res);
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
        res.end(html);
        return true;
      }

      if (req.method === 'GET' && pathname.startsWith('/storefront/')) {
        const name = pathname.slice('/storefront/'.length);
        if (!['customize.css', 'customize.js'].includes(name)) return sendError(res, 404, 'Không tìm thấy tệp.'), true;
        const content = await readFile(path.join(PUBLIC_DIR, name));
        setSecurityHeaders(res);
        res.statusCode = 200;
        res.setHeader('content-type', name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
        res.setHeader('cache-control', 'public, max-age=300');
        res.end(content);
        return true;
      }

      return sendError(res, 405, 'Phương thức không được hỗ trợ.'), true;
    } catch (error) {
      if (!res.headersSent) {
        if (error.retryAfter) res.setHeader('retry-after', String(error.retryAfter));
        sendError(res, error.status || 500, error.status ? error.message : 'Không thể xử lý yêu cầu tùy chỉnh.');
      }
      else res.end();
      return true;
    }
  };
}
