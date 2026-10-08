import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createAIManager} from '../server/ai.mjs';
import {AI_REFERENCE_LIMITS, validateAIReferences, readAIReferences} from '../server/ai-references.mjs';

const nativeFetch = globalThis.fetch;
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-reference-budget-'));
  const app = await startServer({dataDir: dir});
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dir, {recursive: true, force: true});});
  const api = (route, body) => nativeFetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  await api('/api/records/connections', {id: 'reference-provider', name: 'Fixture', provider: 'openai', secret: 'fixture-only'});
  async function asset(width = 2, height = 2, format = 'png') {
    const bytes = await sharp({create: {width, height, channels: 4, background: '#ff5522'}})[format]().toBuffer();
    const mime = format === 'jpeg' ? 'image/jpeg' : `image/${format}`;
    const response = await api('/api/assets', {name: `source.${format}`, dataUrl: `data:${mime};base64,${bytes.toString('base64')}`});
    assert.equal(response.status, 201);
    const value = await response.json();
    return {...value, ...(await app.store.assetById(value.id)), bytes};
  }
  const run = ids => api('/api/ai/run', {connectionId: 'reference-provider', kind: 'chat', prompt: 'Exact sk-summer2026 prompt', referenceAssetIds: ids});
  return {app, api, asset, run};
}
async function waitJob(app, id) {
  for (let i = 0; i < 200; i++) {
    const job = await app.store.get('jobs', id);
    if (['succeeded', 'failed', 'cancelled'].includes(job?.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Fixture job did not settle');
}

test('API deduplicates references in first occurrence order and preserves provider source bytes', async t => {
  const {app, asset, run} = await fixture(t);
  const first = await asset(), second = await asset(3, 2, 'jpeg'), third = await asset(2, 3, 'webp');
  let body;
  globalThis.fetch = async (url, options) => {body = JSON.parse(options.body); return Response.json({output_text: 'Done'});};
  const response = await run([first.id, second.id, first.id, third.id, second.id, ...Array(15).fill(first.id)]);
  assert.equal(response.status, 202);
  const job = await response.json();
  assert.deepEqual(job.referenceAssetIds, [first.id, second.id, third.id]);
  assert.equal((await waitJob(app, job.id)).status, 'succeeded');
  assert.equal(body.input[0].content[0].text, 'Exact sk-summer2026 prompt');
  assert.deepEqual(body.input[0].content.slice(1).map(item => Buffer.from(item.image_url.split(',')[1], 'base64')), [first.bytes, second.bytes, third.bytes]);
  assert.deepEqual((await app.store.get('jobs', job.id)).referenceAssetIds, [first.id, second.id, third.id]);
  assert.deepEqual(await fs.readFile(first.path), first.bytes);
});

test('API aggregate bytes rejects before full reads/job admission and accepts exact 25 MiB', async t => {
  const {app, asset, run} = await fixture(t);
  const first = await asset(), second = await asset();
  await fs.appendFile(first.path, Buffer.alloc(AI_REFERENCE_LIMITS.bytes - first.bytes.length));
  const originalRead = fs.readFile;
  let fullReads = 0, providerCalls = 0;
  fs.readFile = async (file, ...args) => {if ([first.path, second.path].includes(file)) fullReads++; return originalRead(file, ...args);};
  t.after(() => {fs.readFile = originalRead;});
  globalThis.fetch = async () => {providerCalls++; return Response.json({output_text: 'Done'});};
  let response = await run([first.id, second.id]);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /25 MiB/);
  assert.equal(fullReads, 0);
  assert.equal(providerCalls, 0);
  assert.deepEqual(await app.store.list('jobs'), []);
  response = await run(Array(20).fill(first.id));
  assert.equal(response.status, 202);
  assert.equal((await waitJob(app, (await response.json()).id)).status, 'succeeded');
  assert.equal(providerCalls, 1);
  response = await run([second.id]);
  assert.equal(response.status, 202);
  assert.equal((await waitJob(app, (await response.json()).id)).status, 'succeeded');
  await fs.appendFile(first.path, Buffer.from([0]));
  response = await run([first.id]);
  assert.equal(response.status, 400);
  assert.equal((await app.store.list('jobs')).length, 2);
});

test('API aggregate pixels accepts exact 40M and rejects another pixel without admitting a job', async t => {
  const {app, asset, run} = await fixture(t);
  const first = await asset(8000, 5000), second = await asset(1, 1);
  globalThis.fetch = async () => Response.json({output_text: 'Done'});
  let response = await run([first.id]);
  assert.equal(response.status, 202);
  assert.equal((await waitJob(app, (await response.json()).id)).status, 'succeeded');
  response = await run([first.id, second.id]);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /40 million/);
  assert.equal((await app.store.list('jobs')).length, 1);
});

test('missing/unreadable/invalid references fail before job writes, while storage EIO stays server failure', async t => {
  const {app, asset, run} = await fixture(t);
  const first = await asset(), second = await asset();
  await fs.writeFile(first.path, 'invalid source');
  let response = await run([first.id, 'unknown-reference']);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /not found/);
  response = await run([first.id]);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /invalid/);
  await fs.rm(second.path);
  response = await run([second.id]);
  assert.equal(response.status, 400);
  const lookup = app.store.assetById;
  app.store.assetById = async () => {throw Object.assign(new Error('Fixture storage unavailable'), {code: 'EIO'});};
  response = await run([first.id]);
  assert.equal(response.status, 500);
  app.store.assetById = lookup;
  assert.deepEqual(await app.store.list('jobs'), []);
});

test('direct manager admission deduplicates and rejects oversized sets before any persisted job', async t => {
  const {app, asset} = await fixture(t);
  const first = await asset(), second = await asset();
  await fs.appendFile(first.path, Buffer.alloc(AI_REFERENCE_LIMITS.bytes - first.bytes.length));
  const manager = createAIManager(app.store);
  t.after(() => manager.close());
  const job = {id: 'direct-job', kind: 'chat', status: 'queued', prompt: 'Preserved', referenceAssetIds: [first.id, second.id]};
  await assert.rejects(() => manager.run(job, {id: 'reference-provider', provider: 'openai'}), /25 MiB/);
  assert.equal(await app.store.get('jobs', job.id), null);
  assert.deepEqual(job.referenceAssetIds, [first.id, second.id]);
});

test('provider recheck rejects changed reference after admission before transport and preserves job/source history', async t => {
  const {app, asset, run} = await fixture(t);
  const first = await asset();
  const getSecret = app.store.getSecret;
  let release, entered;
  const held = new Promise(resolve => {release = resolve;});
  const gate = new Promise(resolve => {entered = resolve;});
  app.store.getSecret = async (...args) => {entered(); await held; return getSecret(...args);};
  let providerCalls = 0;
  globalThis.fetch = async () => {providerCalls++; return Response.json({output_text: 'Done'});};
  const response = await run([first.id, first.id]);
  assert.equal(response.status, 202);
  const job = await response.json();
  await gate;
  await fs.appendFile(first.path, Buffer.alloc(AI_REFERENCE_LIMITS.bytes + 1));
  release();
  const final = await waitJob(app, job.id);
  assert.equal(final.status, 'failed');
  assert.match(final.error, /25 MiB/);
  assert.equal(providerCalls, 0);
  assert.equal(final.prompt, 'Exact sk-summer2026 prompt');
  assert.deepEqual(final.referenceAssetIds, [first.id]);
});

test('full-read TOCTOU byte budget is rechecked before base64 conversion', async t => {
  const {app, asset} = await fixture(t);
  const first = await asset();
  const originalRead = fs.readFile;
  fs.readFile = async (file, ...args) => file === first.path ? Buffer.alloc(AI_REFERENCE_LIMITS.bytes + 1) : originalRead(file, ...args);
  t.after(() => {fs.readFile = originalRead;});
  await assert.rejects(() => readAIReferences(app.store, [first.id]), /25 MiB/);
  assert.deepEqual(await validateAIReferences(app.store, [first.id, first.id]), {ids: [first.id], assets: [await app.store.assetById(first.id)]});
  assert.deepEqual(await app.store.list('jobs'), []);
});


test('Anthropic keeps source MIME and bytes while references deduplicate', async t => {
  const {app, api, asset, run} = await fixture(t);
  const first = await asset(3, 2, 'webp');
  await api('/api/records/connections', {id: 'reference-provider', name: 'Fixture', provider: 'anthropic', secret: 'fixture-only'});
  let body;
  globalThis.fetch = async (url, options) => {body = JSON.parse(options.body); return Response.json({content: [{type: 'text', text: 'Done'}]});};
  const response = await run([first.id, first.id]);
  assert.equal(response.status, 202);
  const job = await response.json();
  assert.equal((await waitJob(app, job.id)).status, 'succeeded');
  const content = body.messages[0].content;
  assert.equal(content.length, 2);
  assert.equal(content[0].source.media_type, 'image/webp');
  assert.deepEqual(Buffer.from(content[0].source.data, 'base64'), first.bytes);
  assert.equal(content[1].text, 'Exact sk-summer2026 prompt');
});

test('actual ACP adapter receives one unchanged image for repeated reference IDs', async t => {
  const {app, asset} = await fixture(t);
  const first = await asset(3, 2, 'jpeg');
  const captured = path.join(app.store.dataDir, 'acp-reference.json');
  const adapter = path.join(app.store.dataDir, 'reference-agent.mjs');
  await fs.writeFile(adapter, `
import fs from 'node:fs';
import {Readable, Writable} from 'node:stream';
import * as acp from ${JSON.stringify(import.meta.resolve('@agentclientprotocol/sdk'))};
new acp.AgentSideConnection(connection => ({
 async initialize() {return {protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {promptCapabilities: {image: true}}};},
 async newSession() {return {sessionId: 'reference-session'};},
 async prompt(params) {
  fs.writeFileSync(${JSON.stringify(captured)}, JSON.stringify(params.prompt));
  await connection.sessionUpdate({sessionId: params.sessionId, update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: 'Done'}}});
  return {stopReason: 'end_turn'};
 },
 async cancel() {}
}), acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`);
  const manager = createAIManager(app.store);
  t.after(() => manager.close());
  const job = {id: 'acp-reference-job', kind: 'chat', status: 'queued', prompt: 'Exact reference prompt', referenceAssetIds: [first.id, first.id], connectionId: 'acp'};
  await manager.run(job, {id: 'acp', provider: 'claude-acp', command: process.execPath, args: [adapter]});
  assert.equal((await waitJob(app, job.id)).status, 'succeeded');
  const prompt = JSON.parse(await fs.readFile(captured, 'utf8'));
  assert.equal(prompt.length, 2);
  assert.equal(prompt[0].text, 'Exact reference prompt');
  assert.equal(prompt[1].mimeType, 'image/jpeg');
  assert.deepEqual(Buffer.from(prompt[1].data, 'base64'), first.bytes);
  assert.deepEqual((await app.store.get('jobs', job.id)).referenceAssetIds, [first.id]);
});
