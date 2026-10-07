import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEXT_FONTS } from '../shared/fonts.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const dir = path.join(repo, 'assets/storefront-fonts');
const sha = data => createHash('sha256').update(data).digest('hex');
const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));

function table(font, tag) {
  for (let index = 0; index < font.readUInt16BE(4); index++) {
    const entry = 12 + index * 16;
    if (font.toString('ascii', entry, entry + 4) === tag) {
      return font.subarray(font.readUInt32BE(entry + 8), font.readUInt32BE(entry + 8) + font.readUInt32BE(entry + 12));
    }
  }
  throw new Error(`Missing sfnt table: ${tag}`);
}
function characterRanges(font) {
  const cmap = table(font, 'cmap');
  const codepoints = new Set();
  for (let index = 0; index < cmap.readUInt16BE(2); index++) {
    const record = 4 + index * 8;
    const platform = cmap.readUInt16BE(record);
    if (platform !== 0 && !(platform === 3 && [1, 10].includes(cmap.readUInt16BE(record + 2)))) continue;
    const offset = cmap.readUInt32BE(record + 4);
    const format = cmap.readUInt16BE(offset);
    if (format === 12) {
      for (let group = 0; group < cmap.readUInt32BE(offset + 12); group++) {
        const start = offset + 16 + group * 12;
        const first = cmap.readUInt32BE(start);
        const last = cmap.readUInt32BE(start + 4);
        const glyph = cmap.readUInt32BE(start + 8);
        for (let cp = first; cp <= last; cp++) if (glyph + cp - first) codepoints.add(cp);
      }
    } else if (format === 4) {
      const count = cmap.readUInt16BE(offset + 6) / 2;
      for (let segment = 0; segment < count; segment++) {
        const last = cmap.readUInt16BE(offset + 14 + segment * 2);
        const first = cmap.readUInt16BE(offset + 16 + count * 2 + segment * 2);
        const delta = cmap.readInt16BE(offset + 16 + count * 4 + segment * 2);
        const rangePos = offset + 16 + count * 6 + segment * 2;
        const range = cmap.readUInt16BE(rangePos);
        for (let cp = first; cp <= last && cp !== 0xffff; cp++) {
          const raw = range ? cmap.readUInt16BE(rangePos + range + (cp - first) * 2) : cp;
          const glyph = range && !raw ? 0 : (raw + delta) & 0xffff;
          if (glyph) codepoints.add(cp);
        }
      }
    }
  }
  const ranges = [];
  for (const cp of [...codepoints].sort((a, b) => a - b)) {
    if (ranges.length && ranges.at(-1)[1] + 1 === cp) ranges.at(-1)[1] = cp;
    else ranges.push([cp, cp]);
  }
  return ranges;
}

test('container font assets cover editor families, weights and upstream character maps', async () => {
  assert.deepEqual(manifest.fonts.map(font => [font.family, font.weights]), TEXT_FONTS.map(font => [font.id, font.weights]));
  const aliases = await fs.readFile(path.join(dir, '99-pod-storefront.conf'), 'utf8');
  const editor = await fs.readFile(path.join(repo, 'src/main.tsx'), 'utf8');
  for (const font of manifest.fonts) {
    const upstreamDir = path.join(repo, 'node_modules/@fontsource', font.packageId);
    const metadata = JSON.parse(await fs.readFile(path.join(upstreamDir, 'metadata.json'), 'utf8'));
    const pkg = JSON.parse(await fs.readFile(path.join(upstreamDir, 'package.json'), 'utf8'));
    assert.equal(font.packageVersion, pkg.version);
    assert.deepEqual(font.subsets, metadata.subsets);
    const license = await fs.readFile(path.join(dir, font.license));
    assert.equal(sha(license), font.licenseSha256);
    assert.deepEqual(license, await fs.readFile(path.join(upstreamDir, 'LICENSE')));
    assert.ok(aliases.includes(`<family>${font.family}</family>`));
    assert.ok(aliases.includes(`<family>${font.internalFamily}</family>`));
    assert.equal(font.files.length, font.weights.length * font.subsets.length);
    for (const weight of font.weights) {
      assert.ok(editor.includes(`@fontsource/${font.packageId}/${weight}.css`));
      assert.deepEqual(font.files.filter(file => file.weight === weight).map(file => file.subset), font.subsets);
    }
    for (const file of font.files) {
      const data = await fs.readFile(path.join(dir, file.file));
      assert.equal(data.readUInt32BE(0), 0x00010000, file.file);
      assert.equal(sha(data), file.sha256, file.file);
      assert.equal(sha(await fs.readFile(path.join(repo, file.source))), file.sourceSha256, file.source);
      assert.equal(table(data, 'OS/2').readUInt16BE(4), file.weight, file.file);
      assert.deepEqual(characterRanges(data), file.unicodeRanges, file.file);
      assert.ok(table(data, 'name').includes(Buffer.from(font.internalFamily, 'utf16le').swap16()), file.file);
    }
  }
});

test('Cloudflare image installs and caches prepared fonts', async () => {
  const docker = await fs.readFile(path.join(repo, 'deploy/cloudflare/Dockerfile'), 'utf8');
  const prepare = await fs.readFile(path.join(repo, 'deploy/cloudflare/scripts/prepare-container.mjs'), 'utf8');
  assert.match(docker, /apt-get install[^\n]*fontconfig/);
  assert.match(docker, /COPY container\/fonts \/usr\/local\/share\/fonts\/pod-storefront/);
  assert.match(docker, /\/etc\/fonts\/conf\.d\/99-pod-storefront\.conf/);
  assert.match(docker, /fc-cache -f/);
  assert.match(prepare, /'assets', 'storefront-fonts'/);
  assert.match(prepare, /'fonts\.mjs'/);
});
