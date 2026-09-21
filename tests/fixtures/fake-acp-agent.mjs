// Scripted ACP agent for tests: streams thought and message chunks with a delay, then ends the turn.
// FAKE_ACP_SCRIPT is a JSON array of [sessionUpdate, text, extraFields] entries, where a tool_call uses the text as
// its title; FAKE_ACP_HANG keeps the turn open until cancelled
// and FAKE_ACP_CRASH kills the adapter before the turn answers. FAKE_ACP_COMMANDS is advertised right after the session
// opens, FAKE_ACP_SPAWN_LOG gets one line per adapter start and FAKE_ACP_PROMPT_FILE records the prompt text of a turn.
import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';

const script = JSON.parse(process.env.FAKE_ACP_SCRIPT || '[]');
const delay = Number(process.env.FAKE_ACP_DELAY || 15);
const hang = process.env.FAKE_ACP_HANG === '1';
let cancelled = false;
let release = () => {};
if (process.env.FAKE_ACP_SPAWN_LOG) fs.appendFileSync(process.env.FAKE_ACP_SPAWN_LOG, 'spawn\n');

new acp.AgentSideConnection(connection => ({
  async initialize() {
    return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { promptCapabilities: { image: true } } };
  },
  async newSession(params) {
    if (process.env.FAKE_ACP_META_FILE) fs.writeFileSync(process.env.FAKE_ACP_META_FILE, JSON.stringify(params._meta ?? null));
    if (process.env.FAKE_ACP_COMMANDS) {
      const update = { sessionUpdate: 'available_commands_update', availableCommands: JSON.parse(process.env.FAKE_ACP_COMMANDS) };
      setTimeout(() => { void connection.sessionUpdate({ sessionId: 'fake-session', update }); }, 5);
    }
    return { sessionId: 'fake-session' };
  },
  async authenticate() { return {}; },
  async prompt(params) {
    if (process.env.FAKE_ACP_PROMPT_FILE) fs.writeFileSync(process.env.FAKE_ACP_PROMPT_FILE, params.prompt[0].text);
    for (const [sessionUpdate, text, extra] of script) {
      if (cancelled) return { stopReason: 'cancelled' };
      const update = sessionUpdate === 'tool_call' ? { sessionUpdate, toolCallId: 'tool-1', title: text } : { sessionUpdate, content: { type: 'text', text } };
      await connection.sessionUpdate({ sessionId: params.sessionId, update: { ...update, ...extra } });
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    if (process.env.FAKE_ACP_CRASH === '1') process.exit(1);
    if (hang) await new Promise(resolve => { release = resolve; });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  },
  async cancel() { cancelled = true; release(); }
}), acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
