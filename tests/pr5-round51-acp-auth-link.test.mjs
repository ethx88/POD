import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {testAIConnection} from '../server/ai.mjs';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round51-auth-'));
  const sourceHome = path.join(dataDir, 'host'); await fs.mkdir(sourceHome);
  const oldHome = process.env.CODEX_HOME; process.env.CODEX_HOME = sourceHome;
  t.after(async () => {if (oldHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome; await fs.rm(dataDir, {recursive: true, force: true});});
  const source = path.join(sourceHome, 'auth.json'), target = path.join(dataDir, 'agent-runtime', 'codex-acp', 'auth.json');
  const store = {dataDir, async getSecret() {return '';}};
  const spawnLog = path.join(dataDir, 'spawn.log');
  const connection = {id: 'test', provider: 'codex-acp', command: process.execPath, args: ['--input-type=module', '-e', `process.env.FAKE_ACP_SPAWN_LOG=${JSON.stringify(spawnLog)};await import(${JSON.stringify(new URL('./fixtures/fake-acp-agent.mjs',import.meta.url).href)});`]};
  return {source, target, spawnLog, async run() {return testAIConnection(connection, store);}};
}

test('auth linking errors fail before adapter startup without exposing credential paths', async t => {
  const f = await fixture(t); await fs.writeFile(f.source, '{"credential":"private"}');
  const original = fs.symlink;
  t.after(() => {fs.symlink = original;});
  for (const code of ['EACCES', 'EPERM']) {
    fs.symlink = async () => {throw Object.assign(new Error(`private path ${f.source}`), {code});};
    await assert.rejects(f.run(), error => /credential.*link|link.*credential/i.test(error.message) && !error.message.includes(f.source));
    assert.equal(await fs.readFile(f.source, 'utf8'), '{"credential":"private"}');
    await assert.rejects(fs.lstat(f.spawnLog), {code: 'ENOENT'});
  }
});

test('missing host auth permits adapter auth without dangling links; matching links are reused', async t => {
  const f = await fixture(t); assert.equal((await f.run()).provider, 'codex-acp');
  await assert.rejects(fs.lstat(f.target), {code: 'ENOENT'});
  await fs.writeFile(f.source, 'private'); assert.equal((await f.run()).provider, 'codex-acp'); assert.equal(await fs.readlink(f.target), f.source);
  assert.equal((await f.run()).provider, 'codex-acp'); assert.equal(await fs.readFile(f.source, 'utf8'), 'private');
});

test('wrong, dangling and regular runtime auth are never overwritten or accepted', async t => {
  const f = await fixture(t); await fs.writeFile(f.source, 'private'); await fs.mkdir(path.dirname(f.target), {recursive: true});
  const other = path.join(path.dirname(f.source), 'other.json'); await fs.writeFile(other, 'other');
  for (const destination of [other, `${other}-missing`]) {
    await fs.symlink(destination, f.target); await assert.rejects(f.run(), /credential.*link|link.*credential/i); assert.equal(await fs.readlink(f.target), destination); await fs.unlink(f.target);
  }
  await fs.writeFile(f.target, 'isolated-auth'); await assert.rejects(f.run(), /credential.*link|link.*credential/i); assert.equal(await fs.readFile(f.target, 'utf8'), 'isolated-auth'); assert.equal(await fs.readFile(f.source, 'utf8'), 'private'); await assert.rejects(fs.lstat(f.spawnLog), {code: 'ENOENT'});
});

test('source access failures stop startup, and raced EEXIST verifies exact target ownership', async t => {
  const f = await fixture(t); await fs.writeFile(f.source, 'private');
  const access = fs.access, symlink = fs.symlink;
  t.after(() => {fs.access = access; fs.symlink = symlink;});
  fs.access = async (file, mode) => {if (file === f.source) throw Object.assign(new Error('private'), {code: 'EACCES'}); return access(file, mode);};
  await assert.rejects(f.run(), /Cannot link ACP credentials/); await assert.rejects(fs.lstat(f.target), {code: 'ENOENT'});
  fs.access = access;
  fs.symlink = async (source, target) => {await symlink(source, target); throw Object.assign(new Error('raced'), {code: 'EEXIST'});};
  assert.equal((await f.run()).provider, 'codex-acp'); assert.equal(await fs.readlink(f.target), f.source);
  await fs.unlink(f.target);
  const other = path.join(path.dirname(f.source), 'other'); await fs.writeFile(other, 'other');
  fs.symlink = async (_source, target) => {await symlink(other, target); throw Object.assign(new Error('raced'), {code: 'EEXIST'});};
  await assert.rejects(f.run(), /Cannot link ACP credentials/); assert.equal(await fs.readlink(f.target), other); assert.equal(await fs.readFile(f.source, 'utf8'), 'private');
});

test('missing host auth allows isolated own-auth files but rejects unproven symlinks before spawn', async t => {
  const f = await fixture(t); await fs.mkdir(path.dirname(f.target), {recursive: true});
  const other = path.join(path.dirname(f.source), 'other'); await fs.writeFile(other, 'other');
  for (const destination of [other, `${other}-missing`, f.source]) {
    await fs.symlink(destination, f.target); await assert.rejects(f.run(), /Cannot link ACP credentials/); assert.equal(await fs.readlink(f.target), destination); await assert.rejects(fs.lstat(f.spawnLog), {code: 'ENOENT'}); await fs.unlink(f.target);
  }
  await fs.writeFile(f.target, 'isolated-own-auth'); assert.equal((await f.run()).provider, 'codex-acp'); assert.equal(await fs.readFile(f.target, 'utf8'), 'isolated-own-auth'); assert.equal(await fs.readFile(f.spawnLog, 'utf8'), 'spawn\n'); await assert.rejects(fs.lstat(f.source), {code: 'ENOENT'});
});
