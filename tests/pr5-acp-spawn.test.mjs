import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run = promisify(execFile);
for (const failure of ['ENOENT', 'EACCES']) {
  test(`ACP ${failure} reaches job, connection and discovery errors without terminating the host`, {skip: failure === 'EACCES' && process.platform === 'win32'}, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-acp-spawn-'));
    t.after(() => fs.rm(directory, {recursive: true, force: true}));
    const command = path.join(directory, 'adapter');
    if (failure === 'EACCES') await fs.writeFile(command, '#!/bin/sh\nexit 0\n', {mode: 0o600});
    const script = `
      import assert from 'node:assert/strict';
      import {createAIManager, testAIConnection} from ${JSON.stringify(new URL('../server/ai.mjs', import.meta.url).href)};
      const records = new Map();
      const store = {
        dataDir: ${JSON.stringify(directory)},
        async getSecret() { return null; },
        async list(collection) { return [...records.values()].filter(record => record.collection === collection).map(record => structuredClone(record.value)); },
        async get(collection, id) { return structuredClone(records.get(collection + ':' + id)?.value ?? null); },
        async upsert(collection, value) { records.set(collection + ':' + value.id, {collection, value: structuredClone(value)}); return value; }
      };
      for (const provider of ['codex-acp', 'claude-acp']) {
        const connection = {id: provider, provider, command: ${JSON.stringify(command)}, args: []};
        await assert.rejects(testAIConnection(connection, store), /${failure}/);
        const manager = createAIManager(store);
        await assert.rejects(manager.commands(connection), /${failure}/);
        const job = {id: provider, connectionId: provider, kind: 'chat', status: 'queued', prompt: 'Disposable spawn test'};
        await manager.run(job, connection);
        const terminal = await new Promise(resolve => {
          const unsubscribe = manager.subscribe(job.id, event => {if (event.type === 'done') resolve(event.job);});
          if (!unsubscribe) store.get('jobs', job.id).then(resolve);
        });
        assert.equal(terminal.status, 'failed');
        assert.match(terminal.error, /${failure}/);
        await manager.close();
      }
      console.log('HOST_ALIVE_AFTER_FAILURES');
    `;
    const started = Date.now();
    const result = await run(process.execPath, ['--input-type=module', '-e', script], {timeout: 6000,env:{...process.env,CODEX_HOME:path.join(directory,'fixture-home')}});
    assert.match(result.stdout, /HOST_ALIVE_AFTER_FAILURES/);
    assert.ok(Date.now() - started < 5000, 'spawn errors settle before the 15/30 second ACP timeout');
    assert.doesNotMatch(result.stderr, /Unhandled|unhandled/i);
  });
}
