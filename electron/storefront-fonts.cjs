const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function storefrontFontDirectory(appPath, paths = path) {
  // Native Fontconfig cannot read Electron's virtual ASAR filesystem.
  const root = appPath.endsWith('.asar') ? `${appPath}.unpacked` : appPath;
  return paths.join(root, 'assets', 'storefront-fonts');
}

const escapeXml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
const fontconfigPath = value => escapeXml(value.replaceAll('\\', '/'));

async function initializeStorefrontFonts({ appPath, env = process.env }) {
  const fontDirectory = storefrontFontDirectory(appPath);
  const manifest = JSON.parse(await fs.readFile(path.join(fontDirectory, 'manifest.json'), 'utf8'));
  const aliases = path.join(fontDirectory, '99-pod-storefront.conf');
  // Fail startup if packaging omitted assets instead of silently using host fonts.
  await Promise.all([
    fs.access(aliases),
    ...manifest.fonts.flatMap(font => [font.license, ...font.files.map(file => file.file)]).map(file => fs.access(path.join(fontDirectory, file))),
  ]);
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-storefront-fonts-'));
  const cleanup = () => fs.rm(temporary, { recursive: true, force: true });
  try {
    const config = path.join(temporary, 'fonts.conf');
    await fs.mkdir(path.join(temporary, 'cache'));
    await fs.writeFile(config, `<?xml version="1.0"?>\n<fontconfig><dir>${fontconfigPath(fontDirectory)}</dir><cachedir>${fontconfigPath(path.join(temporary, 'cache'))}</cachedir><include>${fontconfigPath(aliases)}</include></fontconfig>\n`, 'utf8');
    // Set these before importing Sharp: Pango/Fontconfig retain process-wide state.
    // Explicit fc also avoids the macOS CoreText backend ignoring these aliases.
    env.FONTCONFIG_FILE = config;
    env.FONTCONFIG_PATH = temporary;
    env.PANGOCAIRO_BACKEND = 'fc';
    return { fontDirectory, config, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

module.exports = { storefrontFontDirectory, initializeStorefrontFonts };
