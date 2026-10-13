import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function resolveNotaryCredentials(env = process.env) {
  if (env.NOTARYTOOL_PROFILE) return { mode: 'keychain-profile', profile: env.NOTARYTOOL_PROFILE };
  const names = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
  const missing = names.filter(name => !env[name]);
  if (missing.length) {
    throw new Error(`macOS notarization credentials unavailable. Configure NOTARYTOOL_PROFILE or GitHub secrets: ${missing.join(', ')}`);
  }
  return {
    mode: 'apple-id',
    appleId: env.APPLE_ID,
    password: env.APPLE_APP_SPECIFIC_PASSWORD,
    teamId: env.APPLE_TEAM_ID,
  };
}

function run(command, args, { json = false } = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `${command} failed`).trim());
  if (!json) return result.stdout;
  try { return JSON.parse(result.stdout); }
  catch { throw new Error(`Cannot parse ${command} JSON output`); }
}

export function buildCredentialArguments(credentials) {
  return credentials.mode === 'keychain-profile'
    ? ['--keychain-profile', credentials.profile]
    : ['--apple-id', credentials.appleId, '--password', credentials.password, '--team-id', credentials.teamId];
}

export function assertAcceptedSubmission(submission) {
  if (submission?.status !== 'Accepted' || !submission?.id) {
    throw new Error(`Apple notarization was not accepted (status: ${submission?.status || 'unknown'}, id: ${submission?.id || 'unknown'})`);
  }
}

export function notarizeMacApp(appArgument, evidenceArgument, env = process.env) {
  if (process.platform !== 'darwin') throw new Error('macOS notarization must run on macOS');
  if (!appArgument) throw new Error('Usage: node scripts/notarize-macos.mjs APP_PATH [EVIDENCE_PATH]');
  const app = fs.realpathSync(path.resolve(appArgument));
  if (!app.endsWith('.app')) throw new Error('Expected an app bundle');
  const credentials = resolveNotaryCredentials(env);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-notary-'));
  const archive = path.join(temporary, 'POD-Studio-notarization.zip');
  try {
    run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, archive]);
    const submission = run('/usr/bin/xcrun', [
      'notarytool', 'submit', archive, '--wait', '--output-format', 'json',
      ...buildCredentialArguments(credentials),
    ], { json: true });
    assertAcceptedSubmission(submission);
    run('/usr/bin/xcrun', ['stapler', 'staple', app]);
    run('/usr/bin/xcrun', ['stapler', 'validate', app]);
    run('/usr/sbin/spctl', ['-a', '-vv', '-t', 'exec', app]);
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    const evidence = {
      date: new Date().toISOString(),
      app,
      submissionId: submission.id,
      status: submission.status,
      stapled: true,
      gatekeeperAccepted: true,
      signatureVerified: true,
      credentialMode: credentials.mode,
    };
    if (evidenceArgument) fs.writeFileSync(path.resolve(evidenceArgument), JSON.stringify(evidence, null, 2));
    console.log(`Notarized, stapled and verified ${app} (submission ${submission.id}).`);
    return evidence;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  notarizeMacApp(process.argv[2], process.argv[3]);
}
