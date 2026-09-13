import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const deployDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoDir = path.resolve(deployDir, '../..');
const target = path.join(deployDir, 'container');

await fs.rm(path.join(target, 'server'), { recursive: true, force: true });
await fs.rm(path.join(target, 'public'), { recursive: true, force: true });
await fs.mkdir(path.join(target, 'server'), { recursive: true });
await fs.mkdir(path.join(target, 'public'), { recursive: true });

for (const name of ['storefront.mjs', 'cloud-storage.mjs', 'cloud-storefront.mjs']) {
  await fs.copyFile(path.join(repoDir, 'server', name), path.join(target, 'server', name));
}
await fs.cp(path.join(repoDir, 'public', 'storefront'), path.join(target, 'public', 'storefront'), { recursive: true });
await fs.cp(path.join(repoDir, 'public', 'samples'), path.join(target, 'public', 'samples'), { recursive: true });
