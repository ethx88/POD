// Isolate fonts from the host and force macOS Pango to use Fontconfig, as Linux does.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const dir = fileURLToPath(new URL('../../assets/storefront-fonts', import.meta.url));
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-fontconfig-'));
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
try {
  const config = path.join(tmp, 'fonts.conf');
  await fs.writeFile(config, `<fontconfig><dir>${escape(dir)}</dir><cachedir>${escape(tmp)}/cache</cachedir><include>${escape(dir)}/99-pod-storefront.conf</include></fontconfig>`);
  const env = { ...process.env, FONTCONFIG_FILE: config, FONTCONFIG_PATH: tmp, PANGOCAIRO_BACKEND: 'fc' };
  execFileSync('fc-cache', ['-f'], { env, stdio: 'inherit' });
  execFileSync(process.execPath, [fileURLToPath(new URL('./smoke.mjs', import.meta.url)), dir], { env, stdio: 'inherit' });
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
