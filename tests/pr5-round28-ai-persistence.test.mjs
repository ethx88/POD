import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const managerUrl = new URL('../server/ai.mjs', import.meta.url).href;

function persistenceProbe(stage, failure) {
  return `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import os from 'node:os';
    import path from 'node:path';
    import { createAIManager } from ${JSON.stringify(managerUrl)};
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-ai-persistence-'));
    const target = path.join(directory, 'jobs.json');
    const records = new Map();
    let writes = 0;
    let providerCalls = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const threshold = ${stage === 'initial' ? 2 : 3};
    const store = {
      async upsert(collection, record) {
        writes++;
        if (writes === 2) await gate;
        if (writes >= threshold && ${JSON.stringify(failure)} === 'EIO') {
          throw Object.assign(new Error('fixture persistence EIO'), { code: 'EIO' });
        }
        const temporary = path.join(directory, 'pending.json');
        await fs.writeFile(temporary, JSON.stringify(record));
        if (writes === threshold) {
          await fs.rm(target, { force: true });
          await fs.mkdir(target);
        }
        await fs.rename(temporary, target);
        records.set(record.id, structuredClone(record));
      },
      async get(collection, id) { return structuredClone(records.get(id)); },
      async list() { return [...records.values()].map(record => structuredClone(record)); },
      async getSecret() { providerCalls++; return 'fixture-secret'; }
    };
    globalThis.fetch = async () => new Response(JSON.stringify({ output_text: 'Fixture response' }));
    const manager = createAIManager(store);
    const job = { id: 'persistence-job', kind: 'chat', status: 'queued', prompt: 'fixture', connectionId: 'openai' };
    const events = [];
    try {
      await manager.run(job, { id: 'openai', provider: 'openai' });
      assert.equal(manager.isActive(job.id), true, 'pending persistence retains deletion guard');
      assert.ok(manager.subscribe(job.id, event => events.push(event)));
      release();
      // close waits for executions, including their rejected persistence attempts.
      await new Promise(resolve => setTimeout(resolve, 50));
      await manager.close();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(manager.isActive(job.id), false);
      assert.equal(manager.subscribe(job.id, () => {}), null);
      const durable = await store.get('jobs', job.id);
      const done = events.find(event => event.type === 'done');
      assert.ok(done, 'stream listeners receive settlement');
      assert.equal(done.job.status, durable.status, 'done cannot advertise an unpersisted terminal status');
      assert.equal(job.status, durable.status);
      assert.equal(durable.status, ${JSON.stringify(stage === 'initial' ? 'queued' : 'running')});
      assert.equal(providerCalls, ${stage === 'initial' ? 0 : 1});
      assert.equal(events.filter(event => event.type === 'done').length, 1);
      console.log(JSON.stringify({ durableStatus: durable.status, active: manager.isActive(job.id), streamOpen: manager.subscribe(job.id, () => {}) !== null, writes }));
    } finally {
      release();
      await manager.close();
      await fs.rm(directory, { recursive: true, force: true });
    }
  `;
}

for (const stage of ['initial', 'terminal']) {
  for (const failure of ['EIO', 'rename']) {
    test(`${stage} persistence ${failure} settles without an unhandled rejection or false durable status`, () => {
      const child = spawnSync(process.execPath, ['--unhandled-rejections=strict', '--input-type=module', '-e', persistenceProbe(stage, failure)], { encoding: 'utf8', timeout: 10000 });
      assert.equal(child.error, undefined);
      assert.equal(child.status, 0, child.stderr);
      assert.match(child.stderr, /AI job execution could not be persisted:/);
      assert.match(child.stderr, failure === 'EIO' ? /EIO/ : /rename/);
      const evidence = JSON.parse(child.stdout.trim());
      assert.equal(evidence.active, false);
      assert.equal(evidence.streamOpen, false);
    });
  }
}
