import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { createAIManager } from '../server/ai.mjs';
import { startServer } from '../server/index.mjs';

const nativeFetch = globalThis.fetch;

async function tempDir() {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'pod-studio-test-'));
}

async function pngPixelFixture() {
  return (await sharp({ create: { width: 2, height: 2, channels: 4, background: '#ef7c46' } }).png().toBuffer()).toString('base64');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function api(app, pathname, options = {}) {
  return await nativeFetch(`http://127.0.0.1:${app.port}${pathname}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
}

function validProduct(overrides = {}) {
  return {
    id: 'product-1', title: 'Fixture shirt', kind: 'tshirt', color: '#ffffff', price: 24,
    artworkUrl: '', placement: { x: 0.2, y: 0.2, width: 0.6, height: 0.6, rotation: 0 },
    createdAt: '2026-09-12T00:00:00.000Z', status: 'draft', ...overrides
  };
}

test('product validation checks rotated corners in output pixel aspect', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const squareOnlyValid = { x: -.046447, y: .3, width: .8, height: .2, rotation: 45 };
  let response = await api(app, '/api/records/products', {method:'POST', body:JSON.stringify(validProduct({exportWidth:1800,exportHeight:2400,placement:squareOnlyValid}))});
  assert.equal(response.status,400,'the left corner extends outside the portrait output');
  const landscapeValid = { x: .25, y: .1, width: .2, height: .8, rotation: 90 };
  response = await api(app, '/api/records/products', {method:'POST', body:JSON.stringify(validProduct({exportWidth:2400,exportHeight:1800,placement:landscapeValid}))});
  assert.equal(response.status,200,'landscape output accommodates the rotated tall rectangle');
  response = await api(app, '/api/records/products', {method:'POST', body:JSON.stringify(validProduct({exportWidth:0}))});
  assert.equal(response.status,400);
});

test('admin API persists records and assets without persisting plaintext secrets', async t => {
  const dataDir = await tempDir();
  let app = await startServer({ dataDir });
  t.after(async () => { await app.close().catch(() => {}); await fs.rm(dataDir, { recursive: true, force: true }); });

  let response = await api(app, '/api/records/connections', {
    method: 'POST', body: JSON.stringify({ id: 'openai-1', name: 'OpenAI fixture', provider: 'openai', secret: 'fixture-secret', connected: true })
  });
  assert.equal(response.status, 200);
  const savedConnection = await response.json();
  assert.equal(savedConnection.hasSecret, true);
  assert.equal(savedConnection.connected, undefined);
  assert.equal(savedConnection.credentialStorage.persisted, false);

  response = await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct()) });
  assert.equal(response.status, 200);

  const pixel = await pngPixelFixture();
  response = await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: '../pixel.png', dataUrl: `data:image/png;base64,${pixel}` }) });
  assert.equal(response.status, 201);
  const asset = await response.json();
  assert.equal(asset.name, 'pixel.png');
  assert.match(asset.url, /^\/assets\//);
  assert.equal((await api(app, asset.url)).status, 200);

  const dbBytes = await fs.readFile(path.join(dataDir, 'pod-studio.sqlite'));
  assert.equal(dbBytes.includes(Buffer.from('fixture-secret')), false);
  await app.close();
  app = await startServer({ dataDir });
  const state = await (await api(app, '/api/state')).json();
  assert.equal(state.products.length, 1);
  assert.equal(state.connections[0].hasSecret, false);
  assert.equal(JSON.stringify(state).includes('fixture-secret'), false);
});

test('secure storage adapters persist encrypted credentials across restart', async t => {
  const dataDir = await tempDir();
  const key = Buffer.from('fixture-key');
  const encrypt = value => Buffer.from(value).map((byte, index) => byte ^ key[index % key.length]);
  const decrypt = value => Buffer.from(value).map((byte, index) => byte ^ key[index % key.length]).toString('utf8');
  let app = await startServer({ dataDir, encrypt, decrypt });
  t.after(async () => { await app.close().catch(() => {}); await fs.rm(dataDir, { recursive: true, force: true }); });
  let response = await api(app, '/api/records/stores', {
    method: 'POST', body: JSON.stringify({ id: 'secure-store', name: 'Secure fixture', domain: 'secure.myshopify.com', secret: 'fixture-secure-secret' })
  });
  const saved = await response.json();
  assert.equal(saved.credentialStorage.persisted, true);
  assert.equal((await fs.readFile(path.join(dataDir, 'pod-studio.sqlite'))).includes(Buffer.from('fixture-secure-secret')), false);
  await app.close();
  app = await startServer({ dataDir, encrypt, decrypt });
  const state = await (await api(app, '/api/state')).json();
  assert.equal(state.stores[0].hasSecret, true);
  assert.equal(await app.store.getSecret('store', 'secure-store'), 'fixture-secure-secret');
  assert.equal(JSON.stringify(state).includes('fixture-secure-secret'), false);
  await app.close();
  app = await startServer({dataDir, encrypt, decrypt:async()=>{throw new Error('Keychain locked');}});
  const lockedState = await api(app, '/api/state');
  assert.equal(lockedState.status, 200);
  assert.equal((await lockedState.json()).stores[0].hasSecret, true);
  await assert.rejects(()=>app.store.getSecret('store', 'secure-store'), /Keychain locked/);
});

test('admin API rejects invalid collections, placements, origins, and host headers', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  let response = await api(app, '/api/records/customizations', { method: 'POST', body: '{}' });
  assert.equal(response.status, 404);
  response = await api(app, '/api/records/products', {
    method: 'POST', body: JSON.stringify(validProduct({ placement: { x: 0.8, y: 0.8, width: 0.4, height: 0.4, rotation: 45 } }))
  });
  assert.equal(response.status, 400);
  response = await api(app, '/api/state', { headers: { origin: 'https://attacker.example' } });
  assert.equal(response.status, 403);
  response = await api(app, '/api/state', { headers: { origin: 'null' } });
  assert.equal(response.status, 403);
  response = await api(app, '/api/state', { headers: { origin: 'http://127.0.0.1:9999' } });
  assert.equal(response.status, 403);
  response = await nativeFetch(`http://127.0.0.1:${app.port}/api/records/designs`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 415);

  const hostStatus = await new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: app.port, path: '/api/state', headers: { host: 'attacker.example' } }, result => {
      result.resume(); result.on('end', () => resolve(result.statusCode));
    });
    request.on('error', reject); request.end();
  });
  assert.equal(hostStatus, 403);
  const otherDataDir = await tempDir();
  await assert.rejects(() => startServer({ dataDir: otherDataDir, host: '0.0.0.0' }), /loopback/);
  await fs.rm(otherDataDir, { recursive: true, force: true });
});

test('OpenAI fixture job succeeds and cancelled jobs never become successful', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  await api(app, '/api/records/connections', {
    method: 'POST', body: JSON.stringify({ id: 'openai-1', name: 'OpenAI fixture', provider: 'openai', secret: 'fixture-secret' })
  });
  let mode = 'success';
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return nativeFetch(url, options);
    if (mode === 'success') return new Response(JSON.stringify({ output_text: 'Fixture response', output: [] }), { status: 200 });
    if (options.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    return await new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
    });
  };

  let response = await api(app, '/api/ai/run', { method: 'POST', body: JSON.stringify({ connectionId: 'openai-1', prompt: 'fixture prompt', kind: 'chat' }) });
  assert.equal(response.status, 202);
  const first = await response.json();
  await new Promise(resolve => setTimeout(resolve, 20));
  let state = await (await api(app, '/api/state')).json();
  assert.equal(state.jobs.find(job => job.id === first.id).status, 'succeeded');
  assert.equal(state.jobs.find(job => job.id === first.id).output, 'Fixture response');

  mode = 'hang';
  response = await api(app, '/api/ai/run', { method: 'POST', body: JSON.stringify({ connectionId: 'openai-1', prompt: 'cancel fixture', kind: 'chat' }) });
  const second = await response.json();
  response = await api(app, `/api/ai/cancel/${second.id}`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  await new Promise(resolve => setTimeout(resolve, 20));
  state = await (await api(app, '/api/state')).json();
  assert.equal(state.jobs.find(job => job.id === second.id).status, 'cancelled');

  mode = 'success';
  response = await api(app, '/api/ai/run', { method: 'POST', body: JSON.stringify({ connectionId: 'openai-1', prompt: 'image fixture', kind: 'image' }) });
  const imageJob = await response.json();
  await new Promise(resolve => setTimeout(resolve, 20));
  state = await (await api(app, '/api/state')).json();
  assert.equal(state.jobs.find(job => job.id === imageJob.id).status, 'failed');
  assert.match(state.jobs.find(job => job.id === imageJob.id).error, /image artifact/);
});

test('cancelling before ACP registration does not spawn the provider', async () => {
  const dataDir = await tempDir();
  const marker = path.join(dataDir, 'spawned');
  const records = new Map();
  const store = {
    dataDir,
    async upsert(collection, record) { records.set(`${collection}:${record.id}`, structuredClone(record)); return structuredClone(record); },
    async get(collection, id) { return structuredClone(records.get(`${collection}:${id}`) || null); },
    async list(collection) { return [...records.entries()].filter(([key]) => key.startsWith(`${collection}:`)).map(([, value]) => structuredClone(value)); },
    async getSecret() { await new Promise(resolve => setTimeout(resolve, 40)); return null; }
  };
  const manager = createAIManager(store);
  const job = { id: 'cancel-before-register', kind: 'chat', status: 'queued', prompt: 'fixture', createdAt: new Date().toISOString(), connectionId: 'acp' };
  await manager.run(job, { id: 'acp', provider: 'codex-acp', command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'spawned')`] });
  await manager.cancel(job.id);
  await manager.close();
  await assert.rejects(() => fs.access(marker), /ENOENT/);
  assert.equal((await store.get('jobs', job.id)).status, 'cancelled');
  await fs.rm(dataDir, { recursive: true, force: true });
});

// These adapters must never inherit credentials from the developer's profile.
const isolatedCodexHome=await fs.mkdtemp(path.join(os.tmpdir(),'pod-fake-home-'));
const previousHome=process.env.CODEX_HOME;
process.env.CODEX_HOME=isolatedCodexHome;
test.after(async()=>{
  if(previousHome===undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME=previousHome;
  await fs.rm(isolatedCodexHome,{recursive:true,force:true});
});
const FAKE_ACP_AGENT = new URL('./fixtures/fake-acp-agent.mjs',import.meta.url).href;

function memoryStore(dataDir) {
  const records = new Map();
  return {
    dataDir,
    async upsert(collection, record) { records.set(`${collection}:${record.id}`, structuredClone(record)); return structuredClone(record); },
    async get(collection, id) { return structuredClone(records.get(`${collection}:${id}`) || null); },
    async list(collection) { return [...records.entries()].filter(([key]) => key.startsWith(`${collection}:`)).map(([, value]) => structuredClone(value)); },
    async getSecret() { return null; }
  };
}

function fakeACPConnection(provider, env) {
  const assignments = Object.entries(env).map(([key, value]) => `process.env[${JSON.stringify(key)}]=${JSON.stringify(value)};`).join('');
  return { id: 'acp', provider, command: process.execPath, args: ['--input-type=module', '-e', `${assignments}await import(${JSON.stringify(FAKE_ACP_AGENT)});`] };
}

test('ACP jobs stream thinking and text blocks while the turn is still running', async () => {
  const dataDir = await tempDir();
  const metaFile = path.join(dataDir, 'meta.json');
  const store = memoryStore(dataDir);
  const manager = createAIManager(store);
  const job = { id: 'acp-stream', kind: 'chat', status: 'queued', prompt: 'fixture', createdAt: new Date().toISOString(), connectionId: 'acp' };
  const events = [];
  let runningWhenTextArrived;
  await manager.run(job, fakeACPConnection('claude-acp', {
    FAKE_ACP_META_FILE: metaFile,
    FAKE_ACP_SCRIPT: JSON.stringify([['agent_thought_chunk', 'Weigh '], ['agent_thought_chunk', 'options'], ['agent_message_chunk', '# Xin '], ['agent_message_chunk', 'chào'], ['agent_thought_chunk', 'Recheck'], ['agent_message_chunk', '\n\nDone']])
  }));
  const done = new Promise(resolve => {
    manager.subscribe(job.id, event => {
      events.push(event);
      if (event.type === 'text' && runningWhenTextArrived === undefined) runningWhenTextArrived = job.status;
      if (event.type === 'done') resolve();
    });
  });
  await done;
  await manager.close();

  assert.equal(events[0].type, 'snapshot');
  assert.equal(runningWhenTextArrived, 'running');
  assert.deepEqual(events.filter(event => event.type === 'thinking' || event.type === 'text').map(event => [event.type, event.text]), [
    ['thinking', 'Weigh '], ['thinking', 'options'], ['text', '# Xin '], ['text', 'chào'], ['thinking', 'Recheck'], ['text', '\n\nDone']
  ]);
  const saved = await store.get('jobs', job.id);
  assert.equal(saved.status, 'succeeded');
  assert.equal(saved.output, '# Xin chào\n\nDone');
  assert.deepEqual(saved.blocks.map(block => [block.type, block.text]), [['thinking', 'Weigh options'], ['text', '# Xin chào'], ['thinking', 'Recheck'], ['text', '\n\nDone']]);
  assert.ok(saved.blocks.filter(block => block.type === 'thinking').every(block => Number.isFinite(block.durationMs)));
  assert.deepEqual(events.at(-1).job.blocks, saved.blocks);
  assert.deepEqual(JSON.parse(await fs.readFile(metaFile, 'utf8')).claudeCode.options.thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(manager.subscribe(job.id, () => {}), null);
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('adapter warnings stay out of the answer and a tool label ends when the agent writes again', async () => {
  const dataDir = await tempDir();
  const store = memoryStore(dataDir);
  const manager = createAIManager(store);
  const job = { id: 'acp-notice', kind: 'chat', status: 'queued', prompt: 'fixture', createdAt: new Date().toISOString(), connectionId: 'acp' };
  const events = [];
  const progressAtText = [];
  await manager.run(job, fakeACPConnection('codex-acp', { FAKE_ACP_SCRIPT: JSON.stringify([
    ['agent_message_chunk', 'Warning: Skill descriptions were shortened.\n\n'],
    ['agent_message_chunk', 'Warning: ', { messageId: 'item-1' }],
    ['tool_call', 'Read file'],
    ['agent_message_chunk', 'kept', { messageId: 'item-1' }]
  ]) }));
  await new Promise(resolve => {
    manager.subscribe(job.id, event => {
      events.push(event);
      if (event.type === 'text') progressAtText.push(job.progress);
      if (event.type === 'done') resolve();
    });
  });
  await manager.close();

  assert.deepEqual(events.filter(event => event.type === 'progress').map(event => event.text), ['Warning: Skill descriptions were shortened.', 'Agent tool: Read file']);
  assert.deepEqual(progressAtText, [undefined, undefined]);
  const saved = await store.get('jobs', job.id);
  assert.equal(saved.output, 'Warning: kept');
  assert.deepEqual(saved.blocks.map(block => [block.type, block.text]), [['text', 'Warning: kept']]);

  // Claude chunks carry no message id, so there the same words are the answer itself.
  const claude = createAIManager(store);
  const claudeJob = { ...job, id: 'acp-notice-claude', status: 'queued' };
  await claude.run(claudeJob, fakeACPConnection('claude-acp', { FAKE_ACP_SCRIPT: JSON.stringify([['agent_message_chunk', 'Warning: wet paint']]) }));
  await new Promise(resolve => { claude.subscribe(claudeJob.id, event => { if (event.type === 'done') resolve(); }); });
  await claude.close();
  assert.equal((await store.get('jobs', claudeJob.id)).output, 'Warning: wet paint');
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('cancelling a streaming ACP job keeps the partial answer', async () => {
  const dataDir = await tempDir();
  const store = memoryStore(dataDir);
  const manager = createAIManager(store);
  const job = { id: 'acp-partial', kind: 'chat', status: 'queued', prompt: 'fixture', createdAt: new Date().toISOString(), connectionId: 'acp' };
  await manager.run(job, fakeACPConnection('codex-acp', { FAKE_ACP_HANG: '1', FAKE_ACP_SCRIPT: JSON.stringify([['agent_thought_chunk', 'Plan'], ['agent_message_chunk', 'Partial answer']]) }));
  await new Promise(resolve => {
    manager.subscribe(job.id, event => { if (event.type === 'text') resolve(); });
  });
  const cancelled = await manager.cancel(job.id);
  await manager.close();
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.output, 'Partial answer');
  assert.deepEqual(cancelled.blocks.map(block => [block.type, block.text]), [['thinking', 'Plan'], ['text', 'Partial answer']]);
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('an ACP adapter that dies mid turn fails the job and keeps what already streamed', async () => {
  const dataDir = await tempDir();
  const store = memoryStore(dataDir);
  const manager = createAIManager(store);
  const job = { id: 'acp-crash', kind: 'chat', status: 'queued', prompt: 'fixture', createdAt: new Date().toISOString(), connectionId: 'acp' };
  await manager.run(job, fakeACPConnection('codex-acp', { FAKE_ACP_CRASH: '1', FAKE_ACP_SCRIPT: JSON.stringify([['agent_message_chunk', 'Half an answer']]) }));
  await new Promise(resolve => {
    manager.subscribe(job.id, event => { if (event.type === 'done') resolve(); });
  });
  await manager.close();
  const saved = await store.get('jobs', job.id);
  assert.equal(saved.status, 'failed');
  assert.match(saved.error, /closed before the turn finished/);
  assert.equal(saved.output, 'Half an answer');
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function readEvents(response, until) {
  const events = [];
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const data = buffer.slice(0, boundary).split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
      buffer = buffer.slice(boundary + 2);
      if (!data) continue;
      events.push(JSON.parse(data));
      if (until(events.at(-1))) return events;
    }
  }
  return events;
}

test('AI stream endpoint delivers live chunks over server-sent events', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const connection = fakeACPConnection('codex-acp', { FAKE_ACP_DELAY: '40', FAKE_ACP_SCRIPT: JSON.stringify([['agent_thought_chunk', 'Think'], ['agent_message_chunk', 'Xin '], ['agent_message_chunk', 'chào **bạn**']]) });
  await api(app, '/api/records/connections', { method: 'POST', body: JSON.stringify({ ...connection, id: 'stream-connection', name: 'Fake ACP' }) });
  const job = await (await api(app, '/api/ai/run', { method: 'POST', body: JSON.stringify({ connectionId: 'stream-connection', prompt: 'fixture', kind: 'chat' }) })).json();

  const response = await nativeFetch(`http://127.0.0.1:${app.port}/api/ai/stream/${job.id}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const events = await readEvents(response, event => event.type === 'done');
  assert.equal(events[0].type, 'snapshot');
  const replayed = events[0].blocks.map(block => block.text).join('') + events.filter(event => event.type === 'thinking' || event.type === 'text').map(event => event.text).join('');
  assert.equal(replayed, 'ThinkXin chào **bạn**');
  assert.equal(events.at(-1).job.status, 'succeeded');
  assert.equal(events.at(-1).job.output, 'Xin chào **bạn**');

  const finished = await readEvents(await nativeFetch(`http://127.0.0.1:${app.port}/api/ai/stream/${job.id}`), event => event.type === 'done');
  assert.deepEqual(finished.map(event => event.type), ['done']);
  assert.equal((await nativeFetch(`http://127.0.0.1:${app.port}/api/ai/stream/${crypto.randomUUID()}`)).status, 404);
});

async function settled(manager, job) {
  await new Promise(resolve => { if (!manager.subscribe(job.id, event => { if (event.type === 'done') resolve(); })) resolve(); });
}

const FAKE_COMMANDS = [
  { name: '/review', description: '  Review   uncommitted\nchanges ', input: { hint: 'optional instructions' } },
  { name: 'frontend-design', description: 'Create distinctive interfaces', input: null },
  { name: '$brainstorming', description: 'Turn an idea into a design' },
  { name: 'frontend-design', description: 'Advertised twice' },
  { name: 'logout', description: 'Sign out of Codex.' },
  { name: 'two words', description: 'Cannot be typed as one word' },
  { name: '__remote-workflow', description: 'Adapter plumbing' }
];

test('an ACP connection lists the commands and skills its adapter advertises without sending a prompt', async () => {
  const dataDir = await tempDir();
  const spawnLog = path.join(dataDir, 'spawns.log');
  const promptFile = path.join(dataDir, 'prompt.txt');
  const manager = createAIManager(memoryStore(dataDir));
  const connection = fakeACPConnection('codex-acp', { FAKE_ACP_COMMANDS: JSON.stringify(FAKE_COMMANDS), FAKE_ACP_SPAWN_LOG: spawnLog, FAKE_ACP_PROMPT_FILE: promptFile });
  const spawns = async () => (await fs.readFile(spawnLog, 'utf8')).trim().split('\n').length;

  const [commands, concurrent] = await Promise.all([manager.commands(connection), manager.commands(connection)]);
  assert.deepEqual(commands, [
    { name: 'review', prefix: '/', description: 'Review uncommitted changes', hint: 'optional instructions' },
    { name: 'frontend-design', prefix: '/', description: 'Create distinctive interfaces' },
    { name: 'brainstorming', prefix: '$', description: 'Turn an idea into a design' }
  ]);
  assert.deepEqual(concurrent, commands);
  assert.deepEqual(await manager.commands(connection), commands);
  assert.equal(await spawns(), 1, 'concurrent and repeated reads share one adapter start');
  await assert.rejects(fs.access(promptFile), 'discovery never spends a turn');

  await manager.commands(connection, { refresh: true });
  assert.equal(await spawns(), 2);
  assert.deepEqual(await manager.commands({ id: 'api', provider: 'openai' }), []);
  await manager.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('a turn refreshes the command list for free, and a silent or broken adapter does not hang the composer', async () => {
  const dataDir = await tempDir();
  const spawnLog = path.join(dataDir, 'spawns.log');
  const store = memoryStore(dataDir);
  const manager = createAIManager(store, { commandWaitMs: 150 });
  const connection = fakeACPConnection('claude-acp', { FAKE_ACP_COMMANDS: JSON.stringify(FAKE_COMMANDS), FAKE_ACP_SPAWN_LOG: spawnLog, FAKE_ACP_SCRIPT: JSON.stringify([['agent_message_chunk', 'Done']]) });
  const job = { id: crypto.randomUUID(), kind: 'chat', status: 'queued', prompt: 'fixture', createdAt: new Date().toISOString(), connectionId: connection.id };
  await manager.run(job, connection);
  await settled(manager, job);
  assert.deepEqual((await manager.commands(connection)).map(command => `${command.prefix}${command.name}`), ['/review', '/frontend-design', '$brainstorming']);
  assert.equal((await fs.readFile(spawnLog, 'utf8')).trim().split('\n').length, 1, 'the list came from the turn itself');

  assert.deepEqual(await manager.commands({ ...fakeACPConnection('claude-acp', {}), id: 'silent' }), []);
  await assert.rejects(manager.commands({ id: 'broken', provider: 'claude-acp', command: process.execPath, args: ['-e', 'process.exit(1)'] }));
  await manager.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('a slash command stays the first word of the prompt when earlier turns are replayed as context', async () => {
  const dataDir = await tempDir();
  const store = memoryStore(dataDir);
  const manager = createAIManager(store);
  const promptFile = path.join(dataDir, 'prompt.txt');
  const script = { FAKE_ACP_PROMPT_FILE: promptFile, FAKE_ACP_SCRIPT: JSON.stringify([['agent_message_chunk', 'Done']]) };
  const turn = async (provider, prompt) => {
    const job = { id: crypto.randomUUID(), kind: 'chat', status: 'queued', prompt, createdAt: new Date().toISOString(), connectionId: 'acp' };
    await manager.run(job, fakeACPConnection(provider, script));
    await settled(manager, job);
    return fs.readFile(promptFile, 'utf8');
  };
  assert.equal(await turn('claude-acp', 'Cat mugs'), 'Cat mugs');
  assert.equal(await turn('claude-acp', 'More'), 'User: Cat mugs\nAssistant: Done\n\nUser: More');
  assert.match(await turn('claude-acp', '  /frontend-design a mug page'), /^\/frontend-design a mug page\n\n[^\n]+\n[^]*User: Cat mugs\nAssistant: Done/);
  assert.equal(await turn('codex-acp', '/review'), '/review', 'Codex built-ins act on the session, so they travel alone');
  assert.match(await turn('codex-acp', '$brainstorming mugs'), /^User: [^]*\n\nUser: \$brainstorming mugs$/);
  await manager.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('AI commands endpoint serves the list of a stored connection', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const connection = fakeACPConnection('claude-acp', { FAKE_ACP_COMMANDS: JSON.stringify(FAKE_COMMANDS) });
  await api(app, '/api/records/connections', { method: 'POST', body: JSON.stringify({ ...connection, id: 'command-connection', name: 'Fake ACP' }) });
  const response = await api(app, '/api/ai/commands/command-connection');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).commands.map(command => command.name), ['review', 'frontend-design', 'brainstorming']);
  assert.equal((await api(app, `/api/ai/commands/${crypto.randomUUID()}`)).status, 404);

  // Only the shape of a real key is masked: a name like skill-creator is an ordinary word that happens to start with sk.
  const lookalikes = [{ name: 'skill-creator', description: 'A sketchbook-style skill, keys sk-proj-abcdefgh12345678 and shpat_0123456789abcdef stay hidden' }];
  await api(app, '/api/records/connections', { method: 'POST', body: JSON.stringify({ ...fakeACPConnection('claude-acp', { FAKE_ACP_COMMANDS: JSON.stringify(lookalikes) }), id: 'lookalike-connection', name: 'Fake ACP' }) });
  assert.deepEqual((await (await api(app, '/api/ai/commands/lookalike-connection')).json()).commands, [
    { name: 'skill-creator', prefix: '/', description: 'A sketchbook-style skill, keys [redacted] and [redacted] stay hidden' }
  ]);
});

test('Shopify fixture sync is idempotent, draft by default, and paginates orders', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  await api(app, '/api/records/stores', {
    method: 'POST', body: JSON.stringify({ id: 'store-1', name: 'Shop fixture', domain: 'fixture.myshopify.com', authMode: 'token', secret: 'fixture-token' })
  });
  const pixel = await pngPixelFixture();
  const syncAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'sync.png', dataUrl: `data:image/png;base64,${pixel}` }) })).json();
  const syncProduct = validProduct({ artworkUrl: syncAsset.url, sizes: ['S', 'M'], mockupIds: ['sync-mockup'], status: 'ready' });
  const syncRecipe = {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: structuredClone(syncProduct)};
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'sync-mockup', title: 'Sync', productId: 'product-1', imageUrl: syncAsset.url, createdAt: new Date().toISOString(), status: 'approved', templateRecipe: syncRecipe }) });
  assert.equal((await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ artworkUrl: syncAsset.url, sizes: ['S', 'M'], mockupIds: ['sync-mockup'], status: 'ready' })) })).status, 200);
  const operations = [], gallery = [];
  let remoteExists = false;
  let remoteUpdatedAt = '2026-09-12T01:00:00Z';
  let remoteTitle = 'Fixture shirt';
  let remoteStatus = 'DRAFT';
  let remoteDescriptionHtml = '';
  let remoteTags = [];
  let remoteHandle = 'pod-studio-product-1';
  let remotePrice = '24.00';
  const remoteInventoryPolicy = 'CONTINUE';
  let remoteSizes = [];
  let remoteSizeValues = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return nativeFetch(url, options);
    if (String(url).startsWith('https://storage.googleapis.com/')) return new Response(null, { status: 204 });
    const body = JSON.parse(options.body);
    operations.push(body);
    if (body.query.includes('PodStudioShop')) return Response.json({ data: { shop: { id: 'gid://shopify/Shop/1', name: 'Fixture shop', myshopifyDomain: 'fixture.myshopify.com' } } });
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({ data: { product: remoteExists ? {
      id: 'gid://shopify/Product/1', title: remoteTitle, descriptionHtml: remoteDescriptionHtml, tags: remoteTags,
      status: remoteStatus, handle: remoteHandle, updatedAt: remoteUpdatedAt,
      options: remoteSizeValues.length ? [{ id: 'gid://shopify/ProductOption/size', name: 'Size', optionValues: remoteSizeValues.map(size => ({ id: `gid://shopify/ProductOptionValue/${size}`, name: size })) }] : [],
      variants: { nodes: remoteSizes.length ? remoteSizes.map(size => ({ id: `gid://shopify/ProductVariant/${size}`, price: remotePrice, inventoryPolicy: remoteInventoryPolicy, selectedOptions: [{ name: 'Size', value: size }] })) : [{ id: 'gid://shopify/ProductVariant/default', price: remotePrice, inventoryPolicy: remoteInventoryPolicy, selectedOptions: [] }], pageInfo: { hasNextPage: false } }
    } : null } });
    if (body.query.includes('PodStudioProductCreate')) {
      remoteExists = true;
      remoteTitle = body.variables.product.title;
      remoteStatus = body.variables.product.status;
      remoteDescriptionHtml = body.variables.product.descriptionHtml;
      remoteTags = body.variables.product.tags;
      remoteHandle = body.variables.product.handle;
      remoteSizeValues = (body.variables.product.productOptions?.[0]?.values || []).map(value => value.name);
      remoteSizes = remoteSizeValues.slice(0, 1);
      return Response.json({ data: { productCreate: { product: { id: 'gid://shopify/Product/1', title: body.variables.product.title, status: body.variables.product.status, updatedAt: '2026-09-12T01:00:00Z' }, userErrors: [] } } });
    }
    if (body.query.includes('PodStudioProductUpdate')) {
      remoteTitle = body.variables.product.title;
      remoteStatus = body.variables.product.status;
      remoteDescriptionHtml = body.variables.product.descriptionHtml;
      remoteTags = body.variables.product.tags;
      remoteHandle = body.variables.product.handle;
      return Response.json({ data: { productUpdate: { product: { id: body.variables.product.id, title: remoteTitle, status: remoteStatus }, userErrors: [] } } });
    }
    if (body.query.includes('PodStudioVariantPrices')) {
      remotePrice = body.variables.variants[0].price;
      return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioVariantCreate')) { remoteSizes.push(...body.variables.variants.map(variant => variant.optionValues[0].name)); return Response.json({ data: { productVariantsBulkCreate: { userErrors: [] } } }); }
    if (body.query.includes('PodStudioVariantDelete')) {
      const deletesMissingStandalone = remoteSizes.length > 0 && body.variables.variantIds.includes('gid://shopify/ProductVariant/default');
      remoteSizes = remoteSizes.filter(size => !body.variables.variantIds.includes(`gid://shopify/ProductVariant/${size}`));
      return Response.json({ data: { productVariantsBulkDelete: { userErrors: deletesMissingStandalone ? [{ field: ['variantsIds'], message: 'Variant does not exist' }] : [] } } });
    }
    if (body.query.includes('PodStudioOptionCreate')) {
      remoteSizeValues = body.variables.options[0].values.map(value => value.name);
      remoteSizes = remoteSizeValues.slice(0, 1);
      return Response.json({ data: { productOptionsCreate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioOptionValues')) {
      remoteSizeValues.push(...body.variables.valuesToAdd.map(value => value.name));
      return Response.json({ data: { productOptionUpdate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioOptionValueDelete')) {
      remoteSizeValues = remoteSizeValues.filter(size => !body.variables.valueIdsToDelete.includes(`gid://shopify/ProductOptionValue/${size}`));
      return Response.json({ data: { productOptionUpdate: { userErrors: [] } } });
    }
    if (body.query.includes('PodStudioOptionDelete')) { remoteSizes = []; remoteSizeValues = []; return Response.json({ data: { productOptionsDelete: { userErrors: [] } } }); }
    if (body.query.includes('PodStudioStage')) return Response.json({ data: { stagedUploadsCreate: { stagedTargets: [{ url: 'https://storage.googleapis.com/sync.webp', resourceUrl: 'https://storage.googleapis.com/resource-sync.webp', parameters: [] }], userErrors: [] } } });
    if (body.query.includes('PodStudioProductMedia')) return Response.json({data: {product: {media: {nodes: gallery, pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('mutation PodStudioMedia')) {
      const media = {id: 'gid://shopify/MediaImage/1', status: 'READY'}; gallery.push(media);
      return Response.json({data: {productCreateMedia: {media: [media], mediaUserErrors: []}}});
    }
    if (body.query.includes('PodStudioOrders')) {
      const secondPage = body.variables.after != null;
      return Response.json({ data: { orders: {
        nodes: [{ id: `gid://shopify/Order/${secondPage ? 2 : 1}`, name: secondPage ? '#2' : '#1', createdAt: '2026-09-12T00:00:00Z', currentTotalPriceSet: { shopMoney: { amount: '24.00', currencyCode: 'USD' } }, lineItems: { nodes: [], pageInfo: {hasNextPage: false} } }],
        pageInfo: { hasNextPage: !secondPage, endCursor: secondPage ? null : 'fixture-cursor' }
      } } });
    }
    throw new Error(`Unexpected fixture operation: ${body.query}`);
  };

  let response = await api(app, '/api/stores/test/store-1', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.deepEqual(remoteSizes, ['S', 'M']);
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1', publish: true }) });
  assert.equal(response.status, 200);
  assert.equal(operations.filter(item => item.query.includes('PodStudioProductCreate')).length, 1);
  assert.equal(operations.filter(item => item.query.includes('PodStudioProductUpdate')).length, 1);
  assert.equal(operations.find(item => item.query.includes('PodStudioProductCreate')).variables.product.status, 'DRAFT');
  assert.equal(operations.find(item => item.query.includes('PodStudioProductUpdate')).variables.product.status, 'ACTIVE');
  const variantCreate = operations.find(item => item.query.includes('PodStudioVariantCreate'));
  assert.deepEqual(variantCreate.variables.variants.map(variant => [variant.optionValues[0].name, variant.price]), [['M', '24.00']]);
  assert.equal(Object.hasOwn(variantCreate.variables.variants[0], 'inventoryPolicy'), false, 'new variants retain Shopify default inventory behavior');
  assert.equal(operations.filter(item => item.query.includes('PodStudioVariantPrices'))
    .every(item => item.variables.variants.every(variant => variant.inventoryPolicy === 'CONTINUE')), true);
  assert.equal(variantCreate.query.includes('REMOVE_STANDALONE_VARIANT'), false);
  assert.equal(operations.some(item => item.query.includes('PodStudioVariantDelete') && item.variables.variantIds.includes('gid://shopify/ProductVariant/default')), false);

  assert.equal((await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ artworkUrl: syncAsset.url, sizes: [], mockupIds: ['sync-mockup'], status: 'ready' })) })).status, 200);
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.equal(operations.filter(item => item.query.includes('PodStudioVariantPrices')).at(-1)
    .variables.variants[0].inventoryPolicy, 'CONTINUE');
  assert.deepEqual(operations.filter(item => item.query.includes('PodStudioVariantDelete')).at(-1).variables.variantIds, ['gid://shopify/ProductVariant/M']);
  assert.equal(operations.filter(item => item.query.includes('PodStudioOptionDelete')).length, 1);

  assert.equal((await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ artworkUrl: syncAsset.url, sizes: ['S', 'M'], mockupIds: ['sync-mockup'], status: 'ready' })) })).status, 200);
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.equal((await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(validProduct({ artworkUrl: syncAsset.url, sizes: ['S'], mockupIds: ['sync-mockup'], status: 'ready' })) })).status, 200);
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.deepEqual(operations.filter(item => item.query.includes('PodStudioVariantDelete')).at(-1).variables.variantIds, ['gid://shopify/ProductVariant/M']);

  remoteUpdatedAt = '2026-09-12T02:00:00Z';
  remoteTitle = 'Merchant title';
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 409);

  const interruptedMapping = await app.store.get('remoteMaps', 'store-1:product-1');
  await app.store.upsert('remoteMaps', { ...interruptedMapping, syncInProgress: true });
  const mutationCount = operations.filter(item => /\bmutation\b/.test(item.query)).length;
  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 409);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  const reviewedRemote = await response.json();
  assert.deepEqual(reviewedRemote, {
    remoteId: 'gid://shopify/Product/1', remoteTitle: 'Merchant title', remoteUpdatedAt: '2026-09-12T02:00:00Z', status: 'DRAFT', localTitle: 'Fixture shirt'
  });
  assert.equal((await app.store.get('remoteMaps', 'store-1:product-1')).syncInProgress, true);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  remoteUpdatedAt = '2026-09-12T03:00:00Z';
  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1', expectedRemoteUpdatedAt: reviewedRemote.remoteUpdatedAt }) });
  assert.equal(response.status, 409);
  assert.equal((await app.store.get('remoteMaps', 'store-1:product-1')).syncInProgress, true);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  const latestRemote = await response.json();
  response = await api(app, '/api/stores/store-1/reconcile', { method: 'POST', body: JSON.stringify({ productId: 'product-1', expectedRemoteUpdatedAt: latestRemote.remoteUpdatedAt }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reconciled, true);
  assert.equal((await app.store.get('remoteMaps', 'store-1:product-1')).syncInProgress, false);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length, mutationCount);

  response = await api(app, '/api/stores/store-1/sync', { method: 'POST', body: JSON.stringify({ productId: 'product-1' }) });
  assert.equal(response.status, 200);
  assert.equal(operations.filter(item => /\bmutation\b/.test(item.query)).length > mutationCount, true);

  await api(app, '/api/records/orders', { method: 'POST', body: JSON.stringify({ id: 'store-1:1', remoteId: 'gid://shopify/Order/1', remoteStoreDomain: 'fixture.myshopify.com', name: '#1', storeId: 'store-1', createdAt: '2026-09-12T00:00:00Z', reviewStatus: 'reviewed' }) });
  response = await api(app, '/api/stores/store-1/orders', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  const orders = (await response.json()).orders;
  assert.equal(orders.length, 2);
  assert.equal(orders[0].id, 'store-1:1');
  assert.equal(orders[0].remoteId, 'gid://shopify/Order/1');
  assert.equal(orders[0].reviewStatus, 'new', 'a legacy reviewed order without raw line content cannot preserve approval');
  const completeOrder = await app.store.get('orders', orders[0].id);
  assert.deepEqual(completeOrder.lineItems, []);
  response = await api(app, '/api/records/orders', { method: 'POST', body: JSON.stringify({id: completeOrder.id, reviewStatus: 'reviewed'}) });
  assert.equal(response.status, 200);
  response = await api(app, '/api/stores/store-1/orders', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  const unchangedOrders = (await response.json()).orders;
  assert.equal(unchangedOrders.length, 2);
  assert.equal(unchangedOrders[0].id, completeOrder.id);
  assert.equal(unchangedOrders[0].remoteId, completeOrder.remoteId);
  assert.equal(unchangedOrders[0].reviewStatus, 'reviewed', 'review of the complete unchanged raw content survives refresh');
  assert.deepEqual(unchangedOrders[0].lineItems, completeOrder.lineItems);
});

test('Shopify media checkpoints reconcile processing media without duplicate uploads', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  app.store.shopifyMediaStatusWait = async () => {};
  await api(app, '/api/records/stores', { method: 'POST', body: JSON.stringify({ id: 'media-store', name: 'Media fixture', domain: 'media.myshopify.com', secret: 'fixture-token' }) });
  const pixel = await pngPixelFixture();
  const jpegPixel = (await sharp({ create: { width: 2, height: 2, channels: 3, background: '#2463eb' } }).jpeg().toBuffer()).toString('base64');
  const webpPixel = (await sharp({ create: { width: 2, height: 2, channels: 4, background: '#22c55e' } }).webp().toBuffer()).toString('base64');
  const firstAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'first.png', dataUrl: `data:image/png;base64,${pixel}` }) })).json();
  const secondAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'second.jpg', dataUrl: `data:image/jpeg;base64,${jpegPixel}` }) })).json();
  const thirdAsset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'third.webp', dataUrl: `data:image/webp;base64,${webpPixel}` }) })).json();
  const mediaProduct = validProduct({ id: 'media-product', artworkUrl: firstAsset.url, mockupIds: ['mockup-1', 'mockup-2', 'mockup-3'], status: 'ready' });
  const mediaRecipe = {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: structuredClone(mediaProduct)};
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'mockup-1', title: 'First', productId: 'media-product', imageUrl: firstAsset.url, createdAt: new Date().toISOString(), status: 'approved', templateRecipe: mediaRecipe }) });
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'mockup-2', title: 'Second', productId: 'media-product', imageUrl: secondAsset.url, createdAt: new Date().toISOString(), status: 'approved', templateRecipe: mediaRecipe }) });
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'mockup-3', title: 'Third', productId: 'media-product', imageUrl: thirdAsset.url, createdAt: new Date().toISOString(), status: 'ready', templateRecipe: mediaRecipe }) });
  assert.equal((await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(mediaProduct) })).status, 200);

  let remoteExists = true;
  const mediaAttempts = new Map();
  const mediaStatusChecks = new Map();
  const uploadAttempts = new Map();
  const uploadedFiles = new Map();
  const logicalByMarker = new Map();
  const stagedAssets = ['first', 'second', 'third', 'third'];
  let stagedAssetIndex = 0;
  await app.store.upsert('remoteMaps', {
    id: 'media-store:media-product', storeId: 'media-store', productId: 'media-product',
    remoteId: 'gid://shopify/Product/9', remoteUpdatedAt: '2026-09-12T03:00:00Z',
    mediaAssetIds: [firstAsset.id], mediaIdsByAsset: { [firstAsset.id]: 'gid://shopify/MediaImage/first-1' }, syncInProgress: false
  });
  const gallery = new Map();
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return nativeFetch(url, options);
    if (String(url).startsWith('https://storage.googleapis.com/')) {
      const file = options.body.get('file');
      const bytes = Buffer.from(await file.arrayBuffer());
      const logicalName = logicalByMarker.get(file.name);
      assert.ok(logicalName);
      assert.equal(file.type, 'image/webp');
      assert.match(file.name, /^pod-studio-[0-9a-f]{64}\.webp$/);
      assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WEBP');
      uploadedFiles.set(`${logicalName}.webp`, bytes);
      uploadAttempts.set(`${logicalName}.webp`, (uploadAttempts.get(`${logicalName}.webp`) || 0) + 1);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(options.body);
    if (body.query.includes('PodStudioRemoteProduct')) return Response.json({ data: { product: remoteExists ? { id: 'gid://shopify/Product/9', title: 'Media fixture', status: 'DRAFT', updatedAt: '2026-09-12T03:00:00Z', options: [], variants: { nodes: [{ id: 'gid://shopify/ProductVariant/9', selectedOptions: [] }], pageInfo: { hasNextPage: false } } } : null } });
    if (body.query.includes('PodStudioProductCreate')) { remoteExists = true; return Response.json({ data: { productCreate: { product: { id: 'gid://shopify/Product/9', title: 'Media fixture', status: 'DRAFT' }, userErrors: [] } } }); }
    if (body.query.includes('PodStudioProductUpdate')) return Response.json({ data: { productUpdate: { product: { id: 'gid://shopify/Product/9', title: 'Media fixture', status: 'DRAFT' }, userErrors: [] } } });
    if (body.query.includes('PodStudioVariantPrices')) return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    if (body.query.includes('PodStudioStage')) {
      const name = body.variables.input[0].filename;
      const logicalName = stagedAssets[stagedAssetIndex++];
      assert.ok(logicalName);
      logicalByMarker.set(name, logicalName);
      assert.equal(body.variables.input[0].mimeType, 'image/webp');
      assert.equal(Object.hasOwn(body.variables.input[0], 'model'), false);
      return Response.json({ data: { stagedUploadsCreate: { stagedTargets: [{ url: `https://storage.googleapis.com/${name}`, resourceUrl: `https://storage.googleapis.com/resource-${logicalName}.webp`, parameters: [] }], userErrors: [] } } });
    }
    if (body.query.includes('PodStudioProductMedia')) return Response.json({data: {product: {media: {nodes: [...gallery.values()], pageInfo: {hasNextPage: false}}}}});
    if (body.query.includes('mutation PodStudioMedia')) {
      assert.equal(JSON.stringify(body.variables).includes('model'), false);
      const source = body.variables.media[0].originalSource;
      const count = (mediaAttempts.get(source) || 0) + 1;
      mediaAttempts.set(source, count);
      const name = /resource-([^.]+)\.webp$/.exec(source)?.[1];
      const status = name === 'third' && count > 1 ? 'READY' : 'PROCESSING';
      const media = {id: `gid://shopify/MediaImage/${name}-${count}`, status}; gallery.set(media.id, media);
      return Response.json({data: {productCreateMedia: {media: [media], mediaUserErrors: []}}});
    }
    if (body.query.includes('PodStudioMediaStatus')) {
      const mediaId = body.variables.id;
      const count = (mediaStatusChecks.get(mediaId) || 0) + 1;
      mediaStatusChecks.set(mediaId, count);
      const status = mediaId === 'gid://shopify/MediaImage/first-1'
        ? 'READY'
        : mediaId === 'gid://shopify/MediaImage/second-1'
          ? (count <= 4 ? 'PROCESSING' : 'READY')
          : mediaId === 'gid://shopify/MediaImage/third-1'
            ? 'FAILED'
            : 'READY';
      gallery.set(mediaId, {id: mediaId, status});
      return Response.json({ data: { node: { id: mediaId, status } } });
    }
    throw new Error(`Unexpected media fixture operation: ${body.query}`);
  };

  let response = await api(app, '/api/stores/media-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'media-product' }) });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /bấm đồng bộ lại/);
  let checkpoint = await app.store.get('remoteMaps', 'media-store:media-product');
  assert.equal(checkpoint.pendingMedia[`webp-v1:${secondAsset.id}`], 'gid://shopify/MediaImage/second-1');
  response = await api(app, '/api/stores/media-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'media-product' }) });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /không thể xử lý/);
  checkpoint = await app.store.get('remoteMaps', 'media-store:media-product');
  assert.equal(checkpoint.pendingMedia[`webp-v1:${thirdAsset.id}`], undefined);
  response = await api(app, '/api/stores/media-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'media-product' }) });
  assert.equal(response.status, 200);
  assert.equal(mediaAttempts.get('https://storage.googleapis.com/resource-first.webp'), 1);
  assert.equal(mediaAttempts.get('https://storage.googleapis.com/resource-second.webp'), 1);
  assert.equal(mediaAttempts.get('https://storage.googleapis.com/resource-third.webp'), 2);
  assert.equal(uploadAttempts.get('first.webp'), 1);
  assert.equal(uploadAttempts.get('second.webp'), 1);
  assert.equal(uploadAttempts.get('third.webp'), 2);
  assert.equal(uploadedFiles.has('first.webp'), true);
  assert.equal(uploadedFiles.has('second.webp'), true);
  assert.equal(uploadedFiles.has('third.webp'), true);
  assert.equal(sha256(uploadedFiles.get('third.webp')), sha256(Buffer.from(webpPixel, 'base64')), 'approved WebP bytes must pass through unchanged');
  assert.equal([...logicalByMarker].find(([, logicalName]) => logicalName === 'third')?.[0], `pod-studio-${sha256(Buffer.from(webpPixel, 'base64'))}.webp`);
  assert.deepEqual((await app.store.get('remoteMaps', 'media-store:media-product')).mediaAssetIds, [
    `webp-v1:${firstAsset.id}`, `webp-v1:${secondAsset.id}`, `webp-v1:${thirdAsset.id}`
  ]);
  const reconciled = await app.store.get('remoteMaps', 'media-store:media-product');
  assert.equal(reconciled.mediaIdsByAsset[firstAsset.id], undefined, 'verified alias checkpoint is pruned without deleting the desired media');
  assert.equal(reconciled.mediaIdsByAsset[`webp-v1:${firstAsset.id}`], 'gid://shopify/MediaImage/first-1');
});

test('Shopify mockup preflight rejects draft products and invalid media before remote writes', async t => {
  const dataDir = await tempDir();
  const app = await startServer({ dataDir });
  t.after(async () => { globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  await api(app, '/api/records/stores', { method: 'POST', body: JSON.stringify({ id: 'preflight-store', name: 'Preflight fixture', domain: 'preflight.myshopify.com', secret: 'fixture-token' }) });
  const pixel = await pngPixelFixture();
  const asset = await (await api(app, '/api/assets', { method: 'POST', body: JSON.stringify({ name: 'preview.png', dataUrl: `data:image/png;base64,${pixel}` }) })).json();
  const preflightProduct = validProduct({ id: 'preflight-product', artworkUrl: asset.url, mockupIds: ['preflight-mockup'] });
  const preflightRecipe = {version: 2, templateRevision: 'native-alpha-v4', view: 'front', product: structuredClone(preflightProduct)};
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'preflight-mockup', title: 'Preflight', productId: 'preflight-product', imageUrl: asset.url, createdAt: new Date().toISOString(), status: 'approved', templateRecipe: preflightRecipe }) });
  await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify(preflightProduct) });

  let remoteRequests = 0;
  globalThis.fetch = async () => { remoteRequests += 1; throw new Error('Remote request must not run during preflight failure'); };
  let response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /trạng thái sẵn sàng/);
  assert.equal(remoteRequests, 0);

  assert.equal((await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify({...preflightProduct, status: 'ready'}) })).status, 200);
  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'preflight-mockup', title: 'Preflight', productId: 'preflight-product', imageUrl: asset.url, createdAt: new Date().toISOString(), status: 'draft' }) });
  assert.equal((await app.store.get('products', 'preflight-product')).status, 'draft');
  response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /trạng thái sẵn sàng/);
  assert.equal(remoteRequests, 0);

  await api(app, '/api/records/mockups', { method: 'POST', body: JSON.stringify({ id: 'preflight-mockup', title: 'Preflight', productId: 'preflight-product', imageUrl: asset.url, createdAt: new Date().toISOString(), status: 'approved' }) });
  const readyResponse = await api(app, '/api/records/products', { method: 'POST', body: JSON.stringify({...await app.store.get('products', 'preflight-product'), status: 'ready'}) });
  assert.equal(readyResponse.status, 200);
  assert.equal((await readyResponse.json()).status, 'ready');
  const storedAsset = await app.store.assetById(asset.id);
  await fs.writeFile(storedAsset.path, Buffer.from('glTF\x02\x00\x00\x00fixture'));
  response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /PNG, JPEG hoặc WebP/);
  assert.equal(remoteRequests, 0);

  await fs.writeFile(storedAsset.path, Buffer.from(pixel, 'base64'));
  const assetById = app.store.assetById;
  app.store.assetById = async id => ({ ...(await assetById(id)), mimeType: 'model/gltf-binary' });
  response = await api(app, '/api/stores/preflight-store/sync', { method: 'POST', body: JSON.stringify({ productId: 'preflight-product' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /PNG, JPEG hoặc WebP/);
  assert.equal(remoteRequests, 0);
  assert.equal(await app.store.get('remoteMaps', 'preflight-store:preflight-product'), null);
});
