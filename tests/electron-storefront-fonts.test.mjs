import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const repo = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const pkg = JSON.parse(await fs.readFile(path.join(repo, 'package.json'), 'utf8'));

test('desktop packages native fonts, licenses and aliases as real files', async () => {
  assert.ok(pkg.build.files.includes('assets/storefront-fonts/**/*'));
  assert.ok(pkg.build.asarUnpack.includes('assets/storefront-fonts/**/*'));
  const manifest = JSON.parse(await fs.readFile(path.join(repo, 'assets/storefront-fonts/manifest.json'), 'utf8'));
  assert.equal(manifest.fonts.length, 8);
  assert.equal(manifest.fonts.flatMap(font => font.files).length, 104);
});

test('desktop initializes fonts before importing the server and Sharp', async () => {
  const main = await fs.readFile(path.join(repo, 'electron/main.cjs'), 'utf8');
  const initialize = main.indexOf('await initializeStorefrontFonts(');
  const serverImport = main.indexOf('const {startServer}=await import(');
  assert.ok(initialize >= 0 && serverImport >= 0 && initialize < serverImport);
  assert.ok(main.includes('app.getAppPath()'));
});

test('native font paths resolve outside ASAR on macOS and Windows', () => {
  const { storefrontFontDirectory } = require('../electron/storefront-fonts.cjs');
  assert.equal(storefrontFontDirectory('/Applications/POD.app/Contents/Resources/app.asar', path.posix), '/Applications/POD.app/Contents/Resources/app.asar.unpacked/assets/storefront-fonts');
  assert.equal(storefrontFontDirectory('C:\\Program Files\\POD Studio\\resources\\app.asar', path.win32), 'C:\\Program Files\\POD Studio\\resources\\app.asar.unpacked\\assets\\storefront-fonts');
  assert.equal(storefrontFontDirectory('/dev/POD-Shopify', path.posix), '/dev/POD-Shopify/assets/storefront-fonts');
});

test('missing packaged fonts fail startup without changing environment', async () => {
  const { initializeStorefrontFonts } = require('../electron/storefront-fonts.cjs');
  const env = { FONTCONFIG_FILE: 'original', PANGOCAIRO_BACKEND: 'original' };
  await assert.rejects(initializeStorefrontFonts({ appPath: '/missing/pod/app.asar', env }), /ENOENT/);
  assert.deepEqual(env, { FONTCONFIG_FILE: 'original', PANGOCAIRO_BACKEND: 'original' });
});

test('ASAR unpacked desktop fonts render all aliases and weights in isolated Sharp/Pango', async () => {
  const { createPackageWithOptions, listPackage } = require('@electron/asar');
  const { initializeStorefrontFonts } = require('../electron/storefront-fonts.cjs');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'pod desktop & fonts-'));
  let fonts;
  try {
    const source = path.join(temporary, 'source');
    const appPath = path.join(temporary, 'app.asar');
    await fs.mkdir(path.join(source, 'assets'), { recursive: true });
    await fs.cp(path.join(repo, 'assets/storefront-fonts'), path.join(source, 'assets/storefront-fonts'), { recursive: true });
    await createPackageWithOptions(source, appPath, { unpack: path.join(source, pkg.build.asarUnpack.find(pattern => pattern.startsWith('assets/'))) });
    assert.equal(listPackage(appPath).filter(file => file.endsWith('.ttf')).length, 104);
    const env = { ...process.env, FONTCONFIG_FILE: '/missing/host/fonts.conf', FONTCONFIG_PATH: '/missing/host' };
    fonts = await initializeStorefrontFonts({ appPath, env });
    const config = await fs.readFile(env.FONTCONFIG_FILE, 'utf8');
    assert.ok(config.includes('pod desktop &amp; fonts-'));
    assert.equal(env.PANGOCAIRO_BACKEND, 'fc');
    const sharpUrl = pathToFileURL(require.resolve('sharp')).href;
    const manifestPath = path.join(fonts.fontDirectory, 'manifest.json');
    const script = `import assert from 'node:assert/strict';
      import fs from 'node:fs/promises';
      import {createHash} from 'node:crypto';
      import sharp from ${JSON.stringify(sharpUrl)};
      const manifest = JSON.parse(await fs.readFile(${JSON.stringify(manifestPath)}, 'utf8'));
      const regular = new Set(); let pairs = 0;
      for (const font of manifest.fonts) for (const weight of font.weights) {
        const render = async family => {
          const markup = '<span font_family="'+family+'" weight="'+weight+'" size="53248">Việt Nam: Đặng Mỹ 123</span>';
          const {data,info} = await sharp({text:{text:markup,rgba:true,dpi:72}}).raw().toBuffer({resolveWithObject:true});
          assert.ok(info.width > 20 && info.height > 20);
          assert.ok(data.some((value,index)=>index%4===3&&value>0));
          return createHash('sha256').update(JSON.stringify(info)).update(data).digest('hex');
        };
        const hash = await render(font.family);
        assert.equal(hash,await render(font.internalFamily),font.family+' '+weight);
        if(weight===400) regular.add(hash);
        pairs++;
      }
      assert.equal(regular.size,8);
      console.log(JSON.stringify({aliasRenderPairs:pairs,distinctRegularFamilies:regular.size}));`;
    const result = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(result), { aliasRenderPairs: 22, distinctRegularFamilies: 8 });
  } finally {
    await fonts?.cleanup();
    const nativeFs = process.versions.electron ? require('original-fs').promises : fs;
    await nativeFs.rm(temporary, { recursive: true, force: true });
  }
});
