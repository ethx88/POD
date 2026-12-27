import { spawn } from 'node:child_process';
import {validateAIReferences, readAIReferences} from './ai-references.mjs';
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
// Recent Claude models omit thinking text unless the client asks for the summarized display.
const ACP_SESSION_META = {
  'claude-acp': { claudeCode: { options: { thinking: { type: 'adaptive', display: 'summarized' } } } }
};
// Every store write exports the whole database, so streamed blocks are persisted on a timer instead of per chunk.
const STREAM_PERSIST_INTERVAL_MS = 1000;
const COMMAND_CACHE_MS = 5 * 60 * 1000;
const COMMAND_WAIT_MS = 10000;
// Every job opens a fresh session, so commands that manage the session or the account have nothing to act on here.
const SESSION_COMMANDS = new Set(['clear', 'compact', 'config', 'extra-usage', 'goal', 'heapdump', 'login', 'logout', 'model', 'plan', 'rename']);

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

// A Windows adapter still owns its working directory until process exit.
async function stopAdapter(child) {
  if (!child.pid || child.exitCode!==null || child.signalCode!==null) return;
  await new Promise(resolve=>{
    const timer=setTimeout(()=>{
      child.off('exit',finished);
      resolve();
    },2000);
    function finished() {clearTimeout(timer);resolve();}
    child.once('exit',finished);
    child.kill('SIGTERM');
  });
}

// Observe spawn errors immediately, before stream construction can yield to the child error event.
function acpSpawnFailure(child) {
  const failed = new Promise((_, reject) => child.once('error', reject));
  failed.catch(() => {});
  return failed;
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

async function runOpenAI({ connection, secret, job, store, signal, references }) {
  const content = [{ type: 'input_text', text: job.prompt }, ...references.map(({asset, bytes}) => ({type: 'input_image', image_url: `data:${asset.mimeType};base64,${bytes.toString('base64')}`}))];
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

async function runAnthropic({ connection, secret, job, store, signal, references }) {
  if (job.kind !== 'chat') throw new Error('Anthropic API connection does not provide image output in this adapter');
  const content = [];
  for (const {asset, bytes} of references) {
    content.push({ type: 'image', source: { type: 'base64', media_type: asset.mimeType, data: bytes.toString('base64') } });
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
  const failure = () => new Error('Cannot link ACP credentials. Check credential access and the isolated runtime auth configuration.');
  try {
    await fs.access(source, fsSync.constants.R_OK);
  } catch (error) {
    if (error.code !== 'ENOENT') throw failure();
    // Own-auth files are allowed when host auth is absent; unknown links are not.
    try {
      const targetStat = await fs.lstat(target);
      if (!targetStat.isFile()) throw failure();
    } catch (targetError) {
      if (targetError.code !== 'ENOENT') throw failure();
    }
    return;
  }
  const verifyTarget = async () => {
    const stat = await fs.lstat(target);
    if (!stat.isSymbolicLink()) throw failure();
    const destination = path.resolve(path.dirname(target), await fs.readlink(target));
    if (destination !== path.resolve(source)) throw failure();
    await fs.access(target, fsSync.constants.R_OK);
  };
  try {
    await verifyTarget();
    return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw failure();
    // A dangling existing link must not be replaced or mistaken for a missing target.
    try { await fs.lstat(target); throw failure(); }
    catch (targetError) { if (targetError.code !== 'ENOENT') throw failure(); }
  }
  try {
    await fs.symlink(source, target);
    await verifyTarget();
  } catch (error) {
    if (error.code !== 'EEXIST') throw failure();
    try { await verifyTarget(); } catch { throw failure(); }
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

// The Codex adapter reports its own warnings as message chunks. Its model text always carries the id of its item,
// so a bare chunk with a warning prefix is adapter chatter and must not become part of the answer.
function isAdapterNotice(provider, update) {
  return provider === 'codex-acp' && !update.messageId && /^(?:Config warning|Warning): /.test(update.content.text);
}

// Codex marks a skill with a leading $, everything else is a slash command whether or not the adapter spells the slash.
function normalizeAgentCommands(availableCommands) {
  const commands = new Map();
  for (const command of Array.isArray(availableCommands) ? availableCommands : []) {
    if (typeof command?.name !== 'string') continue;
    const prefix = command.name.startsWith('$') ? '$' : '/';
    const name = command.name.replace(/^[/$]/, '');
    // A leading underscore marks plumbing the adapter exposes for its own clients, not something to type.
    if (!name || name.startsWith('_') || /\s/.test(name) || name.length > 120 || SESSION_COMMANDS.has(name) || commands.has(prefix + name)) continue;
    const description = typeof command.description === 'string' ? command.description.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const hint = typeof command.input?.hint === 'string' ? command.input.hint.trim().slice(0, 120) : '';
    commands.set(prefix + name, { name, prefix, ...(description ? { description } : {}), ...(hint ? { hint } : {}) });
  }
  return [...commands.values()];
}

// Adapters read a slash command only as the first word of a prompt, so replayed turns must not push it down.
function contextualPrompt(provider, history, prompt) {
  if (!history.length) return prompt;
  const replay = history.map(previous => `User: ${previous.prompt.slice(0, 2000)}\nAssistant: ${previous.output.slice(0, 4000)}`).join('\n\n');
  const isACP = provider === 'codex-acp' || provider === 'claude-acp';
  if (!isACP || !prompt.trimStart().startsWith('/')) return `${replay}\n\nUser: ${prompt}`;
  // A Codex slash command acts on the session itself and takes the rest of the prompt as its argument.
  if (provider === 'codex-acp') return prompt.trim();
  return `${prompt.trim()}\n\nEarlier turns of this conversation, for context only:\n${replay}`;
}

function blocksOutput(blocks = []) {
  return blocks.filter(block => block.type === 'text').map(block => block.text).join('');
}

async function runACP({ references, connection, job, store, signal, registerCancel, onProgress, onChunk, onCommands }) {
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  const { command, args } = acpCommand(connection);
  const runtime = await prepareACPRuntime(store, connection.provider, job.id);
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  const child = spawn(command, args, { cwd: runtime.cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: runtime.env });
  const spawnFailure = acpSpawnFailure(child);
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4000); });
  let output = '';
  let imageCandidate = null;
  let sessionId;
  const client = {
    async requestPermission(params) {
      // ACP tool titles, kinds and raw inputs are adapter-supplied display data, not authenticated tool identities.
      // Until a trusted permission contract exists, image generation must return artifacts without elevation.
      onProgress('Agent permission was denied: privileged tools are not enabled');
      const reject = params.options.find(option => option.kind === 'reject_once' || option.kind === 'reject_always');
      return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' } };
    },
    async sessionUpdate(params) {
      const update = params.update;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        if (isAdapterNotice(connection.provider, update)) onProgress(update.content.text.trim().slice(0, 240));
        else {
          output += update.content.text;
          onChunk('text', update.content.text);
        }
      }
      if (update.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text') onChunk('thinking', update.content.text);
      if (update.sessionUpdate === 'available_commands_update') onCommands(update.availableCommands);
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        imageCandidate ||= findImageCandidate(update.content) || findImageCandidate(update.rawOutput);
        onProgress(update.title ? `Agent tool: ${String(update.title).slice(0, 120)}` : 'Agent tool is running');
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
    const initialized = await withTimeout(Promise.race([spawnFailure, rpc.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })]), 30000, 'ACP adapter initialization timed out');
    const session = await withTimeout(Promise.race([spawnFailure, rpc.newSession({ cwd: runtime.cwd, mcpServers: [], ...(ACP_SESSION_META[connection.provider] ? { _meta: ACP_SESSION_META[connection.provider] } : {}) })]), 30000, 'ACP session creation timed out');
    sessionId = session.sessionId;
    const prompt = [{ type: 'text', text: job.prompt }];
    for (const {asset, bytes} of references) {
      if (!initialized.agentCapabilities?.promptCapabilities?.image) throw new Error('ACP agent does not support image input');
      prompt.push({ type: 'image', mimeType: asset.mimeType, data: bytes.toString('base64') });
    }
    // The SDK leaves a pending request unsettled when the adapter dies, so the turn also ends when the connection closes.
    const result = await Promise.race([
      spawnFailure,
      rpc.prompt({ sessionId, prompt }),
      rpc.closed.then(() => { throw signal.aborted ? new DOMException('Cancelled', 'AbortError') : new Error(`ACP adapter closed before the turn finished${stderr ? `: ${stderr.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`); })
    ]);
    if (result.stopReason === 'cancelled' || signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    let assetUrl;
    if (imageCandidate?.dataUrl) assetUrl = (await store.saveAsset({ name: `${job.kind}-${job.id}.png`, dataUrl: imageCandidate.dataUrl })).url;
    if (!output && !assetUrl) throw new Error(`ACP agent returned no usable output${stderr ? `: ${stderr.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
    return { output: output || 'Image generated.', assetUrl };
  } finally {
    signal.removeEventListener('abort', abort);
    await stopAdapter(child);
  }
}

// Opens a session the way a job does and leaves as soon as the adapter has advertised its commands. No prompt is sent,
// so the list costs no model call. An adapter that never advertises anything simply has no commands.
async function discoverACPCommands(connection, store, waitMs, signal) {
  const { command, args } = acpCommand(connection);
  const runtime = await prepareACPRuntime(store, connection.provider, 'command-discovery');
  const child = spawn(command, args, { cwd: runtime.cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: runtime.env });
  const spawnFailure = acpSpawnFailure(child);
  child.stderr.resume();
  const stop = () => child.kill('SIGTERM');
  signal.addEventListener('abort', stop, { once: true });
  let advertise;
  const advertised = new Promise(resolve => { advertise = resolve; });
  const client = {
    async requestPermission() { return { outcome: { outcome: 'cancelled' } }; },
    async sessionUpdate(params) { if (params.update.sessionUpdate === 'available_commands_update') advertise(params.update.availableCommands); },
    async readTextFile() { throw new Error('Filesystem access is not enabled'); },
    async writeTextFile() { throw new Error('Filesystem access is not enabled'); },
    async extNotification() {},
    async extMethod() { return {}; }
  };
  const rpc = new acp.ClientSideConnection(() => client, acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));
  const failed = new Promise((_, reject) => {
    spawnFailure.catch(reject);
    rpc.closed.then(() => reject(new Error('ACP adapter closed before it listed its commands')));
  });
  failed.catch(() => {});
  let timer;
  try {
    await Promise.race([failed, withTimeout(Promise.race([spawnFailure, rpc.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })]), 30000, 'ACP adapter initialization timed out')]);
    await Promise.race([failed, withTimeout(Promise.race([spawnFailure, rpc.newSession({ cwd: runtime.cwd, mcpServers: [] })]), 30000, 'ACP session creation timed out')]);
    return normalizeAgentCommands(await Promise.race([failed, advertised, new Promise(resolve => { timer = setTimeout(resolve, waitMs, []); })]));
  } catch (error) {
    throw new Error(errorMessage(error));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    await stopAdapter(child);
  }
}

export function createAIManager(store, { commandWaitMs = COMMAND_WAIT_MS } = {}) {
  const active = new Map();
  const executions = new Map();
  const streams = new Map();
  const commandCache = new Map();
  const discovery = new AbortController();

  // The list belongs to the adapter a connection starts, so editing the command or its arguments asks again.
  const commandKey = connection => JSON.stringify([connection.id, connection.provider, connection.command ?? '', connection.args ?? []]);

  async function commands(connection, { refresh = false } = {}) {
    if (connection.provider !== 'codex-acp' && connection.provider !== 'claude-acp') return [];
    const key = commandKey(connection);
    const cached = commandCache.get(key);
    if (cached && !refresh && (cached.pending || Date.now() - cached.at < COMMAND_CACHE_MS)) return cached.pending ?? cached.commands;
    const pending = discoverACPCommands(connection, store, commandWaitMs, discovery.signal);
    const entry = { pending };
    commandCache.set(key, entry);
    try {
      Object.assign(entry, { commands: await pending, at: Date.now(), pending: null });
      return entry.commands;
    } catch (error) {
      if (commandCache.get(key) === entry) commandCache.delete(key);
      throw error;
    }
  }

  async function update(job, patch) {
    // Publish status changes only after storage accepts them.
    await store.upsert('jobs', { ...job, ...patch });
    Object.assign(job, patch);
  }

  function openStream(job) {
    const stream = { listeners: new Set(), timer: null };
    const emit = event => { for (const listener of [...stream.listeners]) listener(event); };
    const closeBlock = () => {
      const last = job.blocks?.at(-1);
      if (last?.type === 'thinking' && last.durationMs == null) last.durationMs = Date.now() - last.startedAt;
      delete last?.startedAt;
    };
    const persistSoon = () => {
      stream.timer ||= setTimeout(() => {
        stream.timer = null;
        if (streams.get(job.id) === stream) void update(job, {}).catch(() => {});
      }, STREAM_PERSIST_INTERVAL_MS);
    };
    // Blocks keep the order the agent produced them in, so a switch between thinking and text starts a new block.
    stream.chunk = (type, text) => {
      if (!text) return;
      job.blocks ||= [];
      if (job.blocks.at(-1)?.type !== type) {
        closeBlock();
        job.blocks.push({ type, text: '', ...(type === 'thinking' ? { startedAt: Date.now() } : {}) });
      }
      job.blocks.at(-1).text += text;
      if (type === 'text') job.output = blocksOutput(job.blocks);
      // A tool label only describes the wait; once the agent thinks or writes again the tool is over.
      delete job.progress;
      emit({ type, text });
      persistSoon();
    };
    stream.progress = progress => {
      job.progress = progress;
      emit({ type: 'progress', text: progress });
      persistSoon();
    };
    stream.snapshot = () => ({ type: 'snapshot', blocks: structuredClone(job.blocks || []), progress: job.progress });
    stream.finish = () => {
      clearTimeout(stream.timer);
      closeBlock();
      delete job.progress;
    };
    stream.done = () => {
      streams.delete(job.id);
      emit({ type: 'done', job: structuredClone(job) });
      stream.listeners.clear();
    };
    streams.set(job.id, stream);
    return stream;
  }

  // Returns null once the job has settled; the stored record is then the whole truth.
  function subscribe(id, listener) {
    const stream = streams.get(id);
    if (!stream) return null;
    listener(stream.snapshot());
    stream.listeners.add(listener);
    return () => stream.listeners.delete(listener);
  }

  async function execute(job, connection) {
    const controller = new AbortController();
    let cancelProvider = async () => controller.abort();
    active.set(job.id, async () => { controller.abort(); await cancelProvider(); });
    const stream = openStream(job);
    try {
      await update(job, { status: 'running' });
      const secret = await store.getSecret('connection', connection.id, connection.provider);
      if ((connection.provider === 'openai' || connection.provider === 'anthropic') && !secret) throw new Error('Connection secret is missing');
      const history = (await store.list('jobs'))
        .filter(previous => previous.id !== job.id && previous.connectionId === connection.id && previous.kind === 'chat' && previous.status === 'succeeded' && previous.output)
        .slice(0, 6).reverse();
      const contextualJob = history.length ? { ...job, prompt: contextualPrompt(connection.provider, history, job.prompt) } : job;
      const references = await readAIReferences(store, job.referenceAssetIds);
      const common = {
        references,
        connection, secret, job: contextualJob, store, signal: controller.signal,
        registerCancel: fn => {
          cancelProvider = fn;
          if (controller.signal.aborted) void fn();
        },
        onProgress: progress => { if (!controller.signal.aborted) stream.progress(progress); },
        onChunk: (type, text) => { if (!controller.signal.aborted) stream.chunk(type, text); },
        // A real turn advertises the same list the composer asks for, so it keeps the cache fresh at no cost.
        onCommands: advertised => commandCache.set(commandKey(connection), { commands: normalizeAgentCommands(advertised), at: Date.now(), pending: null })
      };
      if (controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const result = connection.provider === 'openai' ? await runOpenAI(common)
        : connection.provider === 'anthropic' ? await runAnthropic(common)
          : await runACP(common);
      stream.finish();
      if (controller.signal.aborted) await update(job, { status: 'cancelled' });
      else if (job.kind !== 'chat' && !result.assetUrl) throw new Error('Provider completed without returning an image artifact');
      else await update(job, { status: 'succeeded', ...result });
    } catch (error) {
      // Whatever already streamed stays on the record, so a cancelled or failed turn keeps its partial answer.
      stream.finish();
      if (controller.signal.aborted || error?.name === 'AbortError') await update(job, { status: 'cancelled' });
      else await update(job, { status: 'failed', error: errorMessage(error).slice(0, 1000) });
    } finally {
      stream.finish();
      active.delete(job.id);
      stream.done();
    }
  }

  async function run(job, connection) {
    const references = await validateAIReferences(store, job.referenceAssetIds);
    job.referenceAssetIds = references.ids;
    await store.upsert('jobs', job);
    const execution = execute(job, connection);
    executions.set(job.id, execution);
    void execution.then(
      () => executions.delete(job.id),
      error => {
        executions.delete(job.id);
        console.error('AI job execution could not be persisted:', errorMessage(error));
      }
    );
    return job;
  }

  async function cancel(id) {
    const job = await store.get('jobs', id);
    if (!job) return null;
    const cancelActive = active.get(id);
    if (cancelActive) {
      await cancelActive();
      // The execution owns the live record and writes the partial blocks; only fall back if it fails to settle.
      const settled = await withTimeout(executions.get(id) ?? Promise.resolve(), 5000, 'AI job did not settle').then(() => true, () => false);
      if (!settled) await update(job, { status: 'cancelled' });
    } else if (job.status === 'queued' || job.status === 'running') await update(job, { status: 'cancelled' });
    return await store.get('jobs', id);
  }

  async function interruptStale() {
    for (const job of await store.list('jobs')) {
      if (job.status === 'queued' || job.status === 'running') await update(job, { status: 'interrupted', error: 'The application stopped before this job completed.' });
    }
  }

  async function close() {
    discovery.abort();
    await Promise.allSettled([...active.values()].map(cancelActive => cancelActive()));
    await Promise.allSettled([...executions.values()]);
  }

  // Persisted status can be stale; deletion must also respect the execution that owns the record.
  const isActive = id => active.has(id) || executions.has(id);
  return { run, cancel, subscribe, commands, interruptStale, close, isActive };
}

export async function testAIConnection(connection, store) {
  const secret = await store.getSecret('connection', connection.id, connection.provider);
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
  const spawnFailure = acpSpawnFailure(child);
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
    const initialized = await withTimeout(Promise.race([spawnFailure, rpc.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })]), 15000, 'ACP adapter initialization timed out');
    const session = await withTimeout(Promise.race([spawnFailure, rpc.newSession({ cwd: runtime.cwd, mcpServers: [] })]), 15000, 'ACP session creation timed out');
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
    await stopAdapter(child);
  }
}

export { DEFAULT_ACP };
