import fs from 'node:fs/promises';
import sharp from 'sharp';

// libvips may keep the source open after metadata() resolves. Windows forbids
// replacing or deleting such an asset while its cached file handle is held.
if (process.platform === 'win32') sharp.cache({files:0});

export const AI_REFERENCE_LIMITS = {bytes: 25 * 1024 * 1024, pixels: 40_000_000};
const FORMATS = {'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp'};

function invalid(message) {
  return Object.assign(new Error(message), {status: 400});
}

function fileError(error) {
  if (['ENOENT', 'EACCES', 'EPERM', 'EISDIR'].includes(error.code)) throw invalid('Reference asset is unavailable');
  throw error;
}

// Check the whole set before reading source bytes or creating provider payloads.
export async function validateAIReferences(store, ids = []) {
  const uniqueIds = [...new Set(ids)];
  const assets = [];
  let bytes = 0, pixels = 0;
  for (const id of uniqueIds) {
    const asset = await store.assetById(id);
    if (!asset) throw invalid('Reference asset not found');
    let stat;
    try { stat = await fs.stat(asset.path); } catch (error) { fileError(error); }
    if (!stat.isFile() || !stat.size) throw invalid('Reference asset is unavailable');
    bytes += stat.size;
    if (bytes > AI_REFERENCE_LIMITS.bytes) throw invalid('AI references exceed the 25 MiB total byte limit');
    assets.push(asset);
  }
  for (const asset of assets) {
    let metadata;
    try { metadata = await sharp(asset.path, {limitInputPixels: AI_REFERENCE_LIMITS.pixels}).metadata(); }
    catch (error) {
      if (error.code) fileError(error);
      throw invalid('Reference image data is invalid or exceeds the pixel limit');
    }
    if (!FORMATS[asset.mimeType] || metadata.format !== FORMATS[asset.mimeType]) throw invalid('Reference image media type does not match its source');
    const count = metadata.width * metadata.height * (metadata.pages || 1);
    if (!Number.isSafeInteger(count) || count <= 0) throw invalid('Reference image dimensions are invalid');
    pixels += count;
    if (pixels > AI_REFERENCE_LIMITS.pixels) throw invalid('AI references exceed the 40 million total pixel limit');
  }
  return {ids: uniqueIds, assets};
}

export async function readAIReferences(store, ids = []) {
  const {assets} = await validateAIReferences(store, ids);
  const references = [];
  let totalBytes = 0;
  for (const asset of assets) {
    let bytes;
    try { bytes = await fs.readFile(asset.path); } catch (error) { fileError(error); }
    totalBytes += bytes.length;
    if (!bytes.length || totalBytes > AI_REFERENCE_LIMITS.bytes) throw invalid('AI references exceed the 25 MiB total byte limit');
    // Recheck changed files before any bytes are encoded or dispatched.
    let metadata;
    try { metadata = await sharp(bytes, {limitInputPixels: AI_REFERENCE_LIMITS.pixels}).metadata(); }
    catch { throw invalid('Reference image data is invalid or exceeds the pixel limit'); }
    if (metadata.format !== FORMATS[asset.mimeType]) throw invalid('Reference image media type does not match its source');
    references.push({asset, bytes, pixels: metadata.width * metadata.height * (metadata.pages || 1)});
  }
  const pixels = references.reduce((sum, item) => sum + item.pixels, 0);
  if (!Number.isSafeInteger(pixels) || pixels <= 0 && references.length || pixels > AI_REFERENCE_LIMITS.pixels) throw invalid('AI references exceed the 40 million total pixel limit');
  return references;
}
