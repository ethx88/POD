import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function waitForRuntime({ debugPort, child, timeoutMs = 60000, fetchImpl = fetch }) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Packaged Electron exited before startup (code ${child.exitCode})`);
    try {
      const response = await fetchImpl(`http://127.0.0.1:${debugPort}/json/list`);
      if (!response.ok) throw new Error(`debug endpoint returned ${response.status}`);
      const pages = await response.json();
      const page = pages.find(item => item.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\/?(?:#\/home)?$/.test(item.url));
      if (page) return { page, origin: new URL(page.url).origin };
      lastError = new Error('POD Studio page is not available at the debug endpoint');
    } catch (error) { lastError = error; }
    await delay(250);
  }
  throw new Error(`Timed out waiting for packaged Electron: ${lastError?.message || 'runtime unavailable'}`);
}

export async function cdpCommand(webSocketDebuggerUrl, method, params = {}, timeoutMs = 15000) {
  if (typeof WebSocket !== 'function') throw new Error('Node.js WebSocket support is required for renderer verification');
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl);
    const timer = setTimeout(() => { socket.close(); reject(new Error(`CDP ${method} timed out`)); }, timeoutMs);
    const finish = callback => value => { clearTimeout(timer); socket.close(); callback(value); };
    socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method, params })));
    socket.addEventListener('error', finish(() => reject(new Error(`CDP ${method} connection failed`))));
    socket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.id !== 1) return;
      if (message.error) finish(reject)(new Error(`CDP ${method} failed: ${message.error.message}`));
      else finish(resolve)(message.result);
    });
  });
}

export function assertRendererState(value) {
  assert.equal(value?.readyState, 'complete', 'Renderer document did not finish loading');
  assert.equal(value?.heading, 'Tổng quan', `Unexpected renderer heading: ${value?.heading || 'missing'}`);
  assert.ok(value?.bodyText?.includes('Tạo sản phẩm mới'), 'Renderer did not render the home page content');
  // BrowserWindow minimum bounds include the native frame; CDP reports only its content viewport.
  assert.ok(value?.width >= 1000 && value?.height >= 640, `Unexpected renderer viewport: ${value?.width}x${value?.height}`);
}

async function waitForRenderer(page, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await cdpCommand(page.webSocketDebuggerUrl, 'Runtime.evaluate', {
        expression: `({ readyState: document.readyState, heading: document.querySelector('h1')?.textContent?.trim() || '', bodyText: document.body?.innerText || '', width: innerWidth, height: innerHeight })`,
        returnByValue: true,
      });
      const value = response?.result?.value;
      assertRendererState(value);
      return value;
    } catch (error) { lastError = error; }
    await delay(250);
  }
  throw new Error(`Timed out waiting for rendered POD Studio UI: ${lastError?.message || 'renderer unavailable'}`);
}

async function captureRenderer(page, outputPath) {
  const response = await cdpCommand(page.webSocketDebuggerUrl, 'Page.captureScreenshot', { format: 'png', fromSurface: true });
  if (!response?.data) throw new Error('CDP did not return a renderer screenshot');
  const image = Buffer.from(response.data, 'base64');
  assert.ok(image.length > 10000, `Renderer screenshot is unexpectedly small (${image.length} bytes)`);
  fs.writeFileSync(path.resolve(outputPath), image);
  return image.length;
}

async function stopProcess(child) {
  if (child.exitCode !== null) return;
  const exitPromise = new Promise(resolve => child.once('exit', resolve));
  const killed = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true });
  if (killed.status !== 0) {
    await Promise.race([exitPromise, delay(250)]);
    if (child.exitCode === null) throw new Error(`Cannot stop packaged Electron process tree: ${(killed.stderr || killed.stdout).trim()}`);
    return;
  }
  const exited = await Promise.race([
    exitPromise,
    delay(10000).then(() => false),
  ]);
  if (exited === false && child.exitCode === null) throw new Error('Packaged Electron process tree did not exit');
}

async function launch(executable, dataDir, debugPort, downloadDir) {
  // Use a deterministic test DPI. At 200% the Win32 frame can leave a 639px content viewport.
  const child = spawn(executable, ['--force-device-scale-factor=1'], {
    env: { ...process.env, POD_EDITOR_ONLY: '1', POD_DATA_DIR: dataDir, POD_DEBUG_PORT: String(debugPort), POD_DOWNLOAD_DIR: downloadDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += chunk.toString(); if (stderr.length > 12000) stderr = stderr.slice(-12000); });
  try {
    const runtime = await waitForRuntime({ debugPort, child });
    const stateResponse = await fetch(`${runtime.origin}/api/state`);
    assert.equal(stateResponse.status, 200, `GET /api/state failed: ${stateResponse.status}`);
    const state = await stateResponse.json();
    assert.ok(Array.isArray(state.designs), 'Runtime state is missing designs');
    const renderer = await waitForRenderer(runtime.page);
    return { child, ...runtime, renderer, stderr: () => stderr };
  } catch (error) {
    await stopProcess(child);
    throw new Error(`${error.message}${stderr ? `\nPackaged stderr:\n${stderr}` : ''}`);
  }
}

export async function runWindowsPackagedSmoke({ executableArgument, evidenceArgument, screenshotArgument } = {}) {
  if (process.platform !== 'win32') throw new Error('Windows packaged smoke must run on Windows');
  if (!executableArgument) throw new Error('Usage: node scripts/qa/windows-packaged-smoke.mjs EXE_PATH [EVIDENCE_PATH]');
  const executable = fs.realpathSync(path.resolve(executableArgument));
  if (!executable.toLowerCase().endsWith('.exe')) throw new Error('Expected a packaged .exe');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-windows-smoke-'));
  const dataDir = path.join(root, 'profile');
  const downloadDir = path.join(root, 'downloads');
  const marker = `windows-smoke-${Date.now()}`;
  let first;
  let second;
  try {
    first = await launch(executable, dataDir, await reservePort(), downloadDir);
    const create = await fetch(`${first.origin}/api/records/designs`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: marker, title: 'Windows packaged persistence smoke' }),
    });
    assert.equal(create.status, 200, `Record write failed: ${create.status} ${await create.text()}`);
    await stopProcess(first.child);
    first = null;

    second = await launch(executable, dataDir, await reservePort(), downloadDir);
    const state = await (await fetch(`${second.origin}/api/state`)).json();
    assert.ok(state.designs.some(record => record.id === marker), 'Record did not survive packaged Electron restart');
    const screenshotPath = screenshotArgument || (evidenceArgument ? path.join(path.dirname(path.resolve(evidenceArgument)), 'windows-runtime.png') : path.resolve('windows-runtime.png'));
    const screenshotBytes = await captureRenderer(second.page, screenshotPath);
    const evidence = {
      date: new Date().toISOString(), executable, platform: process.platform,
      appTitle: second.page.title, rendererHeading: second.renderer.heading,
      rendererReady: true, startupVerified: true, apiVerified: true,
      persistedRecordId: marker, restartVerified: true, screenshotPath, screenshotBytes,
    };
    if (evidenceArgument) fs.writeFileSync(path.resolve(evidenceArgument), JSON.stringify(evidence, null, 2));
    console.log(`Packaged Windows runtime passed startup, API, persistence and restart smoke (${marker}).`);
    return evidence;
  } finally {
    if (first) await stopProcess(first.child);
    if (second) await stopProcess(second.child);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runWindowsPackagedSmoke({ executableArgument: process.argv[2], evidenceArgument: process.argv[3], screenshotArgument: process.argv[4] });
}
