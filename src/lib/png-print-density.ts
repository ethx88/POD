import {crc32} from './zip-archive.ts';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PHYS = [112, 72, 89, 115];
const invalidPng = () => new Error('Không đọc được cấu trúc PNG để ghi DPI.');

async function readBytes(blob: Blob, offset: number, size: number) {
  if (offset < 0 || size < 0 || offset + size > blob.size) throw invalidPng();
  const bytes = new Uint8Array(await blob.slice(offset, offset + size).arrayBuffer());
  if (bytes.length !== size) throw invalidPng();
  return bytes;
}

function chunkType(bytes: Uint8Array) {
  return String.fromCharCode(...bytes.subarray(4, 8));
}

function densityChunk(ppm: number) {
  const bytes = new Uint8Array(21);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 9); // PNG stores big-endian integers.
  bytes.set(PHYS, 4);
  view.setUint32(8, ppm);
  view.setUint32(12, ppm);
  bytes[16] = 1; // metre
  view.setUint32(17, crc32(bytes.subarray(4, 17)));
  return bytes;
}

// Only called on PNGs just encoded by our own Canvas. It does not decode the
// image or validate arbitrary upload payloads. Read chunk headers (and the
// metadata being edited), not the potentially large encoded IDAT payload.
export async function withPngPrintDensity(blob: Blob, dpi: number) {
  const ppm = Math.round(dpi / 0.0254);
  // Historical positive finite values may still fall outside pHYs's uint32
  // resolution. Keep their export bytes rather than asserting a false density.
  if (!Number.isFinite(dpi) || dpi <= 0 || !Number.isSafeInteger(ppm) || ppm <= 0 || ppm > 0xffffffff) return blob;

  // Signature, IHDR, and its CRC occupy exactly the first 33 bytes.
  const first = await readBytes(blob, 0, 33);
  const firstView = new DataView(first.buffer);
  if (!PNG_SIGNATURE.every((value, index) => first[index] === value)
      || firstView.getUint32(8) !== 13 || chunkType(first.subarray(8)) !== 'IHDR'
      || crc32(first.subarray(12, 29)) !== firstView.getUint32(29)
      || firstView.getUint32(16) === 0 || firstView.getUint32(20) === 0) throw invalidPng();

  let offset = 33, physOffset: number | undefined, oldPhys: Uint8Array | undefined;
  let idatSeen = false, idatEnded = false, iendSeen = false;
  while (offset < blob.size) {
    const header = await readBytes(blob, offset, 8);
    const length = new DataView(header.buffer).getUint32(0);
    const type = chunkType(header);
    const end = offset + 12 + length;
    if (length > 0x7fffffff || end > blob.size || !/^[A-Za-z]{4}$/.test(type) || type === 'IHDR') throw invalidPng();
    if (type === 'pHYs') {
      if (idatSeen || physOffset !== undefined || length !== 9) throw invalidPng();
      const raw = await readBytes(blob, offset, 21);
      if (crc32(raw.subarray(4, 17)) !== new DataView(raw.buffer).getUint32(17)) throw invalidPng();
      physOffset = offset;
      oldPhys = raw;
    }
    if (type === 'IDAT') {
      if (idatEnded) throw invalidPng();
      idatSeen = true;
    } else if (idatSeen) {
      idatEnded = true;
    }
    if (type === 'IEND') {
      if (!idatSeen || length !== 0 || end !== blob.size) throw invalidPng();
      const raw = await readBytes(blob, offset, 12);
      if (crc32(raw.subarray(4, 8)) !== new DataView(raw.buffer).getUint32(8)) throw invalidPng();
      iendSeen = true;
      break;
    }
    offset = end;
  }
  if (!iendSeen) throw invalidPng();

  const replacement = densityChunk(ppm);
  if (oldPhys && oldPhys.every((byte, index) => byte === replacement[index])) return blob;
  // pHYs must precede IDAT. Replace in place if present, otherwise insert
  // immediately after IHDR. Blob slices preserve every other encoded byte.
  const start = physOffset ?? 33;
  const stop = physOffset === undefined ? start : start + replacement.length;
  return new Blob([blob.slice(0, start), replacement, blob.slice(stop)], {type: blob.type});
}
