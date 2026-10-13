// Run inside the built container, or with an isolated FONTCONFIG_FILE locally.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const dir = process.argv[2] ?? '/usr/local/share/fonts/pod-storefront';
const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
const weightNames = { 400: 'regular', 600: 'demibold', 700: 'bold' };
const escape = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const results = [];
for (const font of manifest.fonts) {
  for (const weight of font.weights) {
    const matches = [];
    for (const char of ['0041', '1ec7']) {
      const query = `${font.family}:weight=${weightNames[weight]}:charset=${char}`;
      const result = execFileSync('fc-match', ['-f', '%{family}|%{file}', query], { encoding: 'utf8' });
      const [family, file] = result.split('|');
      assert.equal(family, font.internalFamily, query);
      assert.ok(file.startsWith(`${path.resolve(dir)}/`), result);
      assert.ok(file.endsWith(`-${weight}-normal.ttf`), result);
      matches.push(path.basename(file));
    }
    const render = async family => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="140"><rect width="700" height="140" fill="white"/><text x="10" y="90" font-family="${escape(family)}" font-weight="${weight}" font-size="52">Việt Nam: Đặng Mỹ 123</text></svg>`;
      const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.width, 700);
      assert.ok(data.some((byte, index) => index % 4 !== 3 && byte < 200), family);
      return createHash('sha256').update(data).digest('hex');
    };
    const aliasHash = await render(font.family);
    assert.equal(aliasHash, await render(font.internalFamily), `${font.family} ${weight} alias render differs`);
    results.push({ family: font.family, weight, matches, rgbaSha256: aliasHash });
  }
}
// Every family must render a different silhouette at regular weight.
assert.equal(new Set(results.filter(item => item.weight === 400).map(item => item.rgbaSha256)).size, manifest.fonts.length);
console.log(JSON.stringify({ fontconfigMatches: results.length * 2, aliasRenderPairs: results.length, results }, null, 2));
