import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const deployDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoDir = path.resolve(deployDir, '../..');
const target = path.join(deployDir, 'container');

await fs.rm(path.join(target, 'server'), { recursive: true, force: true });
await fs.rm(path.join(target, 'public'), { recursive: true, force: true });
await fs.rm(path.join(target, 'shared'), { recursive: true, force: true });
await fs.rm(path.join(target, 'fonts'), { recursive: true, force: true });
await fs.rm(path.join(target, 'src'), { recursive: true, force: true });
await fs.mkdir(path.join(target, 'server'), { recursive: true });
await fs.mkdir(path.join(target, 'public'), { recursive: true });
await fs.mkdir(path.join(target, 'shared'), { recursive: true });

for (const name of ['native-snapshot.mjs', 'storefront.mjs', 'publication-recovery.mjs', 'shopify-mapping.mjs', 'legacy-variants.mjs', 'cloud-storage.mjs', 'cloud-storefront.mjs']) {
  await fs.copyFile(path.join(repoDir, 'server', name), path.join(target, 'server', name));
}
for (const name of ['catalog.mjs', 'fonts.mjs', 'print-layout.mjs', 'product-kinds.mjs', 'product-print-calibration.mjs', 'calendar.mjs', 'text-raster-budget.mjs']) {
  await fs.copyFile(path.join(repoDir, 'shared', name), path.join(target, 'shared', name));
}
await fs.cp(path.join(repoDir, 'public', 'storefront'), path.join(target, 'public', 'storefront'), { recursive: true });
await fs.cp(path.join(repoDir, 'public', 'samples'), path.join(target, 'public', 'samples'), { recursive: true });
await fs.cp(path.join(repoDir, 'assets', 'storefront-fonts'), path.join(target, 'fonts'), { recursive: true });

await fs.mkdir(path.join(target, 'src', 'lib'), { recursive: true });
await fs.copyFile(path.join(repoDir, 'src', 'lib', 'product-surfaces.mjs'), path.join(target, 'src', 'lib', 'product-surfaces.mjs'));
await fs.cp(path.join(repoDir, 'public', 'mockup-templates', 'v4'), path.join(target, 'public', 'mockup-templates', 'v4'), { recursive: true });
