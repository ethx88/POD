import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signAsync } from '@electron/osx-sign';
import { assertStableSignature } from './package-macos-local.mjs';

export function isAlreadySignedWithIdentity(details, requirement, identity) {
  try {
    assertStableSignature(details, requirement, identity);
    return true;
  } catch {
    return false;
  }
}

const magic = new Set(['cffaedfe', 'cefaedfe', 'cafebabe', 'bebafeca', 'feedfacf', 'feedface', 'cafebabf', 'bfbafeca']);
function isMachO(file) {
  const buffer = Buffer.alloc(4);
  const descriptor = fs.openSync(file, 'r');
  try { fs.readSync(descriptor, buffer, 0, 4, 0); } finally { fs.closeSync(descriptor); }
  return magic.has(buffer.toString('hex'));
}

function codesign(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || 'Code signature verification failed');
  return result.stderr + result.stdout;
}

function inspectStableSignature(app, identity) {
  const verification = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' });
  if (verification.status !== 0) return false;
  const details = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', app], { encoding: 'utf8' });
  const requirement = spawnSync('/usr/bin/codesign', ['-dr', '-', app], { encoding: 'utf8' });
  if (details.status !== 0 || requirement.status !== 0) return false;
  return isAlreadySignedWithIdentity(details.stderr + details.stdout, requirement.stderr + requirement.stdout, identity);
}

export async function signMacApp(appArgument, identityArgument, evidenceArgument, env = process.env) {
  const identity = identityArgument || env.CSC_NAME;
  if (process.platform !== 'darwin' || !appArgument || !identity) {
    throw new Error('Usage on macOS: node scripts/sign-macos.mjs APP_PATH IDENTITY [EVIDENCE_PATH]');
  }
  const app = fs.realpathSync(path.resolve(appArgument));
  if (!app.endsWith('.app')) throw new Error('Expected an app bundle');
  const alreadySigned = inspectStableSignature(app, identity);

  if (!alreadySigned) {
    const processes = spawnSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' });
    if (processes.status !== 0) throw new Error('Cannot check running applications');
    if (processes.stdout.split('\n').some(command => command.trim().startsWith(`${app}/Contents/MacOS/`))) {
      throw new Error('Quit the application before signing');
    }

    await signAsync({
      app, identity, platform: 'darwin', preAutoEntitlements: false,
      preEmbedProvisioningProfile: false, strictVerify: true,
      // Sign executable code, not PNGs, fonts, locale packs or symlink aliases.
      ignore: file => fs.realpathSync(file) !== file || (fs.statSync(file).isFile() && !isMachO(file)),
      optionsForFile: () => ({
        entitlements: path.resolve('node_modules/app-builder-lib/templates/entitlements.mac.plist'),
        hardenedRuntime: true,
      }),
    });
  }

  codesign(['--verify', '--deep', '--strict', app]);
  const binaries = [];
  function verifyDirectory(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) verifyDirectory(file);
      else if (isMachO(file)) {
        codesign(['--verify', '--strict', file]);
        binaries.push(path.relative(app, file));
      }
    }
  }
  verifyDirectory(path.join(app, 'Contents'));
  const details = codesign(['-dv', '--verbose=4', app]);
  const requirement = codesign(['-dr', '-', app]);
  assertStableSignature(details, requirement, identity);
  const evidence = { date: new Date().toISOString(), app, identity, verified: true, signingPerformed: !alreadySigned, binaries, details, requirement, notarized: false };
  if (evidenceArgument) fs.writeFileSync(evidenceArgument, JSON.stringify(evidence, null, 2));
  console.log(`${alreadySigned ? 'Already signed' : 'Signed'} and verified ${app}; ${binaries.length} Mach-O binaries verified.`);
  return evidence;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [appArgument, identityArgument, evidenceArgument] = process.argv.slice(2);
  await signMacApp(appArgument, identityArgument, evidenceArgument);
}
