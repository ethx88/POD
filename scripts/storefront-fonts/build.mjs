// Run after npm ci. Requires Python fontTools 4.61.1 and Brotli support.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { TEXT_FONTS } from '../../shared/fonts.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(repo, 'assets/storefront-fonts');
const fonts = [];
for (const font of TEXT_FONTS) {
  const packageId = font.id.toLowerCase().replaceAll(' ', '-');
  const packageDir = path.join(repo, 'node_modules/@fontsource', packageId);
  const metadata = JSON.parse(await fs.readFile(path.join(packageDir, 'metadata.json'), 'utf8'));
  const pkg = JSON.parse(await fs.readFile(path.join(packageDir, 'package.json'), 'utf8'));
  if (metadata.family !== font.id) throw new Error(`Unexpected family: ${packageId}`);
  fonts.push({ family: font.id, internalFamily: `POD Storefront ${font.id}`, packageId,
    packageVersion: pkg.version, weights: font.weights, subsets: metadata.subsets });
}
execFileSync('python3', [fileURLToPath(new URL('./convert.py', import.meta.url)), repo, output], {
  input: JSON.stringify(fonts), stdio: ['pipe', 'inherit', 'inherit'],
});
