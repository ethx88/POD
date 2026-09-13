import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';

const DEFAULT_ACP = {
  'codex-acp': { packageName: '@agentclientprotocol/codex-acp', binName: 'codex-acp' },
  'claude-acp': { packageName: '@agentclientprotocol/claude-agent-acp', binName: 'claude-agent-acp' }
};
const require = createRequire(import.meta.url);

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    if (typeof error.message === 'string') return error.message;
    if (typeof error.error?.message === 'string') return error.error.message;
    try { return JSON.stringify(error); } catch {}
  }
  return String(error);
}

async function withTimeout(promise, milliseconds, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function responseJson(response) {
  const text = await response.text();
  let value;
  try { value = text ? JSON.parse(text) : {}; } catch { value = {}; }
  if (!response.ok) {
    const message = value?.error?.message || value?.message || `Provider request failed (${response.status})`;
    throw new Error(message);
  }
  return value;
}

async function referenceContent(store, ids = []) {
  const content = [];
  for (const id of ids) {
    const asset = await store.assetById(id);
    if (!asset) throw new Error(`Reference asset not found: ${id}`);
    const bytes = await fs.readFile(asset.path);
    content.push({ type: 'input_image', image_url: `data:${asset.mimeType};base64,${bytes.toString('base64')}` });
  }
  return content;
}

async function runOpenAI({ connection, secret, job, store, signal }) {
  const content = [{ type: 'input_text', text: job.prompt }, ...(await referenceContent(store, job.referenceAssetIds))];
  const body = {
    model: connection.model || (job.kind === 'chat' ? 'gpt-5.1' : 'gpt-5.1'),
    input: [{ role: 'user', content }]
  };
  if (job.kind !== 'chat') body.tools = [{ type: 'image_generation' }];
  const value = await responseJson(await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', signal,
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }));
  const image = value.output?.find(item => item.type === 'image_generation_call' && item.result)?.result;
  if (image) {
    const saved = await store.saveAsset({ name: `${job.kind}-${job.id}.png`, dataUrl: `data:image/png;base64,${image}` });
    return { output: value.output_text || 'Image generated.', assetUrl: saved.url };
  }
  const text = value.output_text || value.output?.flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('\n');
  if (!text) throw new Error('OpenAI returned no usable output');
  return { output: text };
}

async function runAnthropic({ connection, secret, job, store, signal }) {
  if (job.kind !== 'chat') throw new Error('Anthropic API connection does not provide image output in this adapter');
  const content = [];
  for (const id of job.referenceAssetIds || []) {
    const asset = await store.assetById(id);
    if (!asset) throw new Error(`Reference asset not found: ${id}`);
    content.push({ type: 'image', source: { type: 'base64', media_type: asset.mimeType, data: (await fs.readFile(asset.path)).toString('base64') } });
  }
  content.push({ type: 'text', text: job.prompt });
  const value = await responseJson(await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', signal,
    headers: { 'x-api-key': secret, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: connection.model || 'claude-sonnet-4-5', max_tokens: 4096, messages: [{ role: 'user', content }] })
  }));
  const output = value.content?.filter(item => item.type === 'text').map(item => item.text).join('\n');
  if (!output) throw new Error('Anthropic returned no usable output');
  return { output };
}

function acpCommand(connection) {
  const preset = DEFAULT_ACP[connection.provider];
  let command = connection.command;
  let args = connection.args || [];
  if (!command && preset) {
    try {
      const packageJsonPath = require.resolve(`${preset.packageName}/package.json`);
      const packageJson = JSON.parse(fsSync.readFileSync(packageJsonPath, 'utf8'));
      const relativeBin = typeof packageJson.bin === 'string' ? packageJson.bin : packageJson.bin?.[preset.binName];
      if (!relativeBin) throw new Error('Package has no adapter executable');
      command = process.execPath;
      const entryPath = path.resolve(path.dirname(packageJsonPath), relativeBin);
      const unpackedEntry = entryPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
      args = [fsSync.existsSync(unpackedEntry) ? unpackedEntry : entryPath, ...args];
    } catch {
      command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      args = ['--yes', preset.packageName, ...args];
    }
  }
  if (typeof command !== 'string' || !command || command.includes('\0')) throw new Error('Invalid ACP command');
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw new Error('Invalid ACP arguments');
  if (!path.isAbsolute(command) && !['npx', 'npx.cmd', 'codex-acp', 'claude-agent-acp'].includes(command)) {
    throw new Error('ACP command must be an absolute executable path or a known adapter');
  }
  return { command, args };
}

function childEnvironment() {
  return process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
}

async function linkCredential(source, target) {
  try {
    await fs.access(source);
    await fs.lstat(target);
  } catch (error) {
    if (error.code !== 'ENOENT') return;
    try { await fs.symlink(source, target); } catch (linkError) {
      if (linkError.code !== 'EEXIST') return;
    }
  }
}

async function prepareACPRuntime(store, provider, jobId) {
  const runtimeHome = path.join(store.dataDir, 'agent-runtime', provider);
  const cwd = path.join(store.dataDir, 'agent-jobs', jobId);
  await fs.mkdir(runtimeHome, { recursive: true });
  await fs.mkdir(cwd, { recursive: true });
  const env = { ...childEnvironment() };
  if (provider === 'codex-acp') {
    const sourceHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    await linkCredential(path.join(sourceHome, 'auth.json'), path.join(runtimeHome, 'auth.json'));
    env.CODEX_HOME = runtimeHome;
  }
  return { cwd, env };
}

function findImageCandidate(value) {
  if (typeof value === 'string') {
    if (/^data:image\/(?:png|jpeg|webp);base64,/.test(value)) return { dataUrl: value };
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  if (value.type === 'image' && typeof value.data === 'string' && typeof value.mimeType === 'string') {
    return { dataUrl: `data:${value.mimeType};base64,${value.data}` };
  }
  for (const child of Object.values(value)) {
    const found = findImageCandidate(child);
    if (found) return found;
  }
  return null;
}

async function runACP({ connection, job, store, signal, registerCancel, onProgress }) {
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  const { command, args } = acpCommand(connection);
  const runtime = await prepareACPRuntime(store, connection.provider, job.id);
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  const child = spawn(command, args, { cwd: runtime.cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: runtime.env });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4000); });
  const chunks = [];
  let imageCandidate = null;
  let sessionId;
  const client = {
    async requestPermission(params) {
      const safeImageTool = job.kind !== 'chat' && /(?:image|generate|render)/i.test(params.toolCall?.title || '');
      const allow = safeImageTool && params.options.find(option => option.kind === 'allow_once');
      if (allow) return { outcome: { outcome: 'selected', optionId: allow.optionId } };
      const reject = params.options.find(option => option.kind === 'reject_once' || option.kind === 'reject_always');
      return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' } };
    },
    async sessionUpdate(params) {
      const update = params.update;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        chunks.push(update.content.text);
        await onProgress('Receiving agent response');
      }
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        imageCandidate ||= findImageCandidate(update.content) || findImageCandidate(update.rawOutput);
        await onProgress(update.title ? `Agent tool: ${String(update.title).slice(0, 120)}` : 'Agent tool is running');
      }
    },
    async readTextFile() { throw new Error('Filesystem access is not enabled'); },
    async writeTextFile() { throw new Error('Filesystem access is not enabled'); }
    ,async extNotification() {}
    ,async extMethod() { return {}; }
  };
  const stream = acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
  const rpc = new acp.ClientSideConnection(() => client, stream);
  const abort = async () => {
    if (sessionId) await withTimeout(rpc.cancel({ sessionId }), 1000, 'ACP cancellation timed out').catch(() => {});
    child.kill('SIGTERM');
  };
  registerCancel(abort);
  if (signal.aborted) {
    await abort();
    throw new DOMException('Cancelled', 'AbortError');
  }
  signal.addEventListener('abort', abort, { once: true });
  try {
    const initialized = await withTimeout(rpc.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} }), 30000, 'ACP adapter initialization timed out');
    const session = await withTimeout(rpc.newSession({ cwd: runtime.cwd, mcpServers: [] }), 30000, 'ACP session creation timed out');
    sessionId = session.sessionId;
    const prompt = [{ type: 'text', text: job.prompt }];
    for (const id of job.referenceAssetIds || []) {
      const asset = await store.assetById(id);
      if (!asset) throw new Error(`Reference asset not found: ${id}`);
      if (!initialized.agentCapabilities?.promptCapabilities?.image) throw new Error('ACP agent does not support image input');
      prompt.push({ type: 'image', mimeType: asset.mimeType, data: (await fs.readFile(asset.path)).toString('base64') });
    }
    const result = await rpc.prompt({ sessionId, prompt });
    if (result.stopReason === 'cancelled' || signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    let assetUrl;
    if (imageCandidate?.dataUrl) assetUrl = (await store.saveAsset({ name: `${job.kind}-${job.id}.png`, dataUrl: imageCandidate.dataUrl })).url;
    const output = chunks.join('');
    if (!output && !assetUrl) throw new Error(`ACP agent returned no usable output${stderr ? `: ${stderr.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
    return { output: output || 'Image generated.', assetUrl };
  } finally {
    signal.removeEventListener('abort', abort);
    child.kill('SIGTERM');
  }
}

export function createAIManager(store) {
  const active = new Map();
  const executions = new Set();

  async function update(job, patch) {
    Object.assign(job, patch);
    await store.upsert('jobs', job);
  }

  async function execute(job, connection) {
    const controller = new AbortController();
    let cancelProvider = async () => controller.abort();
    active.set(job.id, async () => { controller.abort(); await cancelProvider(); });
    await update(job, { status: 'running' });
    try {
      const secret = await store.getSecret('connection', connection.id);
      if ((connection.provider === 'openai' || connection.provider === 'anthropic') && !secret) throw new Error('Connection secret is missing');
      const history = (await store.list('jobs'))
        .filter(previous => previous.id !== job.id && previous.connectionId === connection.id && previous.kind === 'chat' && previous.status === 'succeeded' && previous.output)
        .slice(0, 6).reverse();
      const contextualJob = history.length ? {
        ...job,
        prompt: `${history.map(previous => `User: ${previous.prompt.slice(0, 2000)}\nAssistant: ${previous.output.slice(0, 4000)}`).join('\n\n')}\n\nUser: ${job.prompt}`
      } : job;
      const common = {
        connection, secret, job: contextualJob, store, signal: controller.signal,
        registerCancel: fn => {
          cancelProvider = fn;
          if (controller.signal.aborted) void fn();
        },
        onProgress: async progress => { if (!controller.signal.aborted) await update(job, { progress }); }
      };
      if (controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const result = connection.provider === 'openai' ? await runOpenAI(common)
        : connection.provider === 'anthropic' ? await runAnthropic(common)
          : await runACP(common);
      if (controller.signal.aborted) await update(job, { status: 'cancelled' });
      else if (job.kind !== 'chat' && !result.assetUrl) throw new Error('Provider completed without returning an image artifact');
      else await update(job, { status: 'succeeded', ...result });
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') await update(job, { status: 'cancelled' });
      else await update(job, { status: 'failed', error: errorMessage(error).slice(0, 1000) });
    } finally {
      active.delete(job.id);
    }
  }

  async function run(job, connection) {
    await store.upsert('jobs', job);
    const execution = execute(job, connection);
    executions.add(execution);
    void execution.finally(() => executions.delete(execution));
    return job;
  }

  async function cancel(id) {
    const job = await store.get('jobs', id);
    if (!job) return null;
    const cancelActive = active.get(id);
    if (cancelActive) {
      await cancelActive();
      await update(job, { status: 'cancelled' });
    } else if (job.status === 'queued' || job.status === 'running') await update(job, { status: 'cancelled' });
    return await store.get('jobs', id);
  }

  async function interruptStale() {
    for (const job of await store.list('jobs')) {
      if (job.status === 'queued' || job.status === 'running') await update(job, { status: 'interrupted', error: 'The application stopped before this job completed.' });
    }
  }

  async function close() {
    await Promise.allSettled([...active.values()].map(cancelActive => cancelActive()));
    await Promise.allSettled([...executions]);
  }

  return { run, cancel, interruptStale, close };
}

export async function testAIConnection(connection, store) {
  const secret = await store.getSecret('connection', connection.id);
  if (connection.provider === 'openai' || connection.provider === 'anthropic') {
    if (!secret) throw new Error('Connection secret is missing');
    const url = connection.provider === 'openai' ? 'https://api.openai.com/v1/models' : 'https://api.anthropic.com/v1/models?limit=1';
    const headers = connection.provider === 'openai'
      ? { authorization: `Bearer ${secret}` }
      : { 'x-api-key': secret, 'anthropic-version': '2023-06-01' };
    await responseJson(await fetch(url, { headers, signal: AbortSignal.timeout(15000) }));
    return { provider: connection.provider, capabilities: connection.provider === 'openai'
      ? { chat: true, imageInput: true, imageOutput: true }
      : { chat: true, imageInput: true, imageOutput: false } };
  }
  const { command, args } = acpCommand(connection);
  const runtime = await prepareACPRuntime(store, connection.provider, 'connection-test');
  const child = spawn(command, args, { cwd: runtime.cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: runtime.env });
  child.stderr.resume();
  const stream = acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
  const client = {
    async requestPermission() { return { outcome: { outcome: 'cancelled' } }; },
    async sessionUpdate() {},
    async readTextFile() { throw new Error('Filesystem access is not enabled'); },
    async writeTextFile() { throw new Error('Filesystem access is not enabled'); }
    ,async extNotification() {}
    ,async extMethod() { return {}; }
  };
  const rpc = new acp.ClientSideConnection(() => client, stream);
  try {
    const initialized = await withTimeout(rpc.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} }), 15000, 'ACP adapter initialization timed out');
    const session = await withTimeout(rpc.newSession({ cwd: runtime.cwd, mcpServers: [] }), 15000, 'ACP session creation timed out');
    if (!session.sessionId) throw new Error('ACP adapter returned no session ID');
    return {
      provider: connection.provider,
      protocolVersion: initialized.protocolVersion,
      capabilities: {
        chat: true,
        imageInput: Boolean(initialized.agentCapabilities?.promptCapabilities?.image),
        imageOutput: connection.provider === 'codex-acp'
      }
    };
  } catch (error) {
    throw new Error(errorMessage(error));
  } finally {
    child.kill('SIGTERM');
  }
}

export { DEFAULT_ACP };
