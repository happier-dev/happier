#!/usr/bin/env node
/**
 * Deterministic ACP stub provider for Happier E2E tests.
 *
 * Goal: exercise "in-flight steer" behavior without any real vendor credentials.
 *
 * Behavior:
 * - First prompt starts a long-running turn and emits an early marker:
 *   `ACP_STUB_RUNNING primary=<primary>`
 * - A second prompt received while the first is still running is treated as a "steer" input.
 * - Once the steer input is received, the first prompt completes and emits:
 *   `ACP_STUB_DONE primary=<primary> steer=<steer>`
 *
 * Note: the E2E harness gates step2 ("steer") on observing the RUNNING marker while the first
 * turn is still in flight. The CLI can optionally record these markers into tool-trace via
 * `HAPPIER_E2E_ACP_TRACE_MARKERS=1`, but the stub itself only emits plain agent message chunks.
 *
 * `--session-commands <log> <input tokens> <output tokens>` answers each prompt at once instead,
 * with that usage. A prompt whose last line is `{ id, name, arguments }` first calls the tool through
 * the Session's own Happier MCP server and logs its outcome in the fake Claude's format.
 */

import { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadAcpSdk() {
  const fromEnv = typeof process.env.HAPPIER_E2E_ACP_SDK_ENTRY === 'string'
    ? process.env.HAPPIER_E2E_ACP_SDK_ENTRY.trim()
    : '';

  // Default to the CLI workspace dependency (monorepo installs can be non-hoisted).
  const repoRoot = resolve(__dirname, '../../../..');
  const requireFromHere = createRequire(import.meta.url);
  const defaultEntry = requireFromHere.resolve('@agentclientprotocol/sdk/unstable', {
    paths: [resolve(repoRoot, 'apps', 'cli')],
  });

  const candidates = [fromEnv, defaultEntry].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return await import(pathToFileURL(candidate).href);
    } catch {
      // try next candidate
    }
  }

  throw new Error(
    `Unable to load ACP SDK. Set HAPPIER_E2E_ACP_SDK_ENTRY or ensure ${defaultEntry} exists.`,
  );
}

const acp = await loadAcpSdk();

function parseTaggedValue(text, tag) {
  if (typeof text !== 'string' || !text) return null;
  const idx = text.indexOf(tag);
  if (idx < 0) return null;
  const rest = text.slice(idx + tag.length);
  const m = rest.match(/^([^\s\r\n]+)/);
  return m ? m[1] : null;
}

function extractPromptText(blocks) {
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n');
}

const sessionCommands = process.argv[2] === '--session-commands'
  ? { logPath: process.argv[3], usage: { input_tokens: Number(process.argv[4]), output_tokens: Number(process.argv[5]),
    total_tokens: Number(process.argv[4]) + Number(process.argv[5]) } } : null;

async function runSessionCommand(text, mcpServers, report) {
  let command;
  try { command = JSON.parse(text.trimEnd().split('\n').at(-1)); } catch { return; }
  if (typeof command?.id !== 'string' || typeof command.name !== 'string') return;
  const outcome = { type: 'session_mcp_tool_outcome', commandId: command.id, ts: Date.now() };
  const log = facts => appendFileSync(sessionCommands.logPath, `${JSON.stringify({ ...outcome, ...facts })}\n`);
  // Agents report their MCP calls; the conversation has no row for a call that isn't reported.
  const toolCallId = `stub-${command.id}`;
  await report({ sessionUpdate: 'tool_call', toolCallId, title: `mcp__happier__${command.name}`, kind: 'other',
    status: 'in_progress', rawInput: command.arguments ?? {} });
  let client;
  let phase = 'relay_config';
  try {
    const relay = mcpServers.find(server => server.name === 'happier');
    if (!relay?.command) throw new Error('Session MCP relay unavailable');
    phase = 'initialize';
    const requireCli = createRequire(resolve(__dirname, '../../../../apps/cli/package.json'));
    const { Client } = requireCli('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = requireCli('@modelcontextprotocol/sdk/client/stdio.js');
    client = new Client({ name: 'acp-stub', version: '1' });
    await client.connect(new StdioClientTransport({ command: relay.command, args: relay.args ?? [],
      env: Object.fromEntries((relay.env ?? []).map(({ name, value }) => [name, value])), stderr: 'ignore' }));
    phase = 'tool_call';
    const result = await client.callTool({ name: command.name, arguments: command.arguments,
      _meta: { 'happier/tool-call-id': toolCallId } });
    log({ result });
    await report({ sessionUpdate: 'tool_call_update', toolCallId, status: result.isError ? 'failed' : 'completed',
      content: result.content.map(content => ({ type: 'content', content })), rawOutput: result });
  } catch (error) {
    await report({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
    log({ failure: { phase, ...(typeof error?.code === 'number' ? { code: error.code } : {}) } });
  } finally { await client?.close(); }
}

function withTimeout(promise, timeoutMs, label) {
  let t = null;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (t) clearTimeout(t);
  });
}

function resolveSteerWaitMs() {
  const raw = typeof process.env.HAPPIER_E2E_ACP_STUB_STEER_WAIT_MS === 'string'
    ? process.env.HAPPIER_E2E_ACP_STUB_STEER_WAIT_MS.trim()
    : '';
  if (!raw) return 45_000;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1_000) return 45_000;
  return Math.min(parsed, 10 * 60_000);
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class AcpStubAgent {
  constructor(connection) {
    this.connection = connection;
    this.sessions = new Map();
  }

  async initialize(_params) {
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
      },
    };
  }

  async authenticate(_params) {
    return {};
  }

  async newSession(params) {
    const sessionId = randomUUID();
    this.sessions.set(sessionId, {
      mcpServers: params?.mcpServers ?? [],
      inFlight: false,
      primary: null,
      steer: null,
      steerDeferred: null,
      canceled: false,
    });
    return { sessionId };
  }

  async loadSession(params) {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, {
        mcpServers: params?.mcpServers ?? [],
        inFlight: false,
        primary: null,
        steer: null,
        steerDeferred: null,
        canceled: false,
      });
    }
    return {};
  }

  async cancel(params) {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.canceled = true;
    if (state.steerDeferred) {
      try {
        state.steerDeferred.reject(new Error('canceled'));
      } catch {
        // ignore
      }
    }
  }

  async prompt(params) {
    const sessionId = params?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error('Missing sessionId');
    }

    const state = this.sessions.get(sessionId);
    if (!state) {
      throw new Error('Unknown sessionId');
    }

    const rawText = extractPromptText(params.prompt);
    if (sessionCommands) {
      await runSessionCommand(rawText, state.mcpServers, update => this.connection.sessionUpdate({ sessionId, update }));
      await this.connection.sessionUpdate({ sessionId, update: { sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'ACP_STUB_COMMAND_DONE' } } });
      return { stopReason: 'end_turn', usage: sessionCommands.usage };
    }
    const primaryTag = 'ACP_STUB_PRIMARY=';
    const steerTag = 'ACP_STUB_STEER=';
    const usageUpdateTag = 'ACP_STUB_USAGE_UPDATE=';
    const maybePrimary = parseTaggedValue(rawText, primaryTag);
    const maybeSteer = parseTaggedValue(rawText, steerTag);
    const maybeUsage = parseTaggedValue(rawText, usageUpdateTag);

    if (maybeUsage) {
      await this.connection.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `ACP_STUB_USAGE_UPDATE_DONE ${maybeUsage}` },
        },
      });

      // Emit deterministic usage so the CLI forwards a token_count message.
      return {
        stopReason: 'end_turn',
        usage: { input_tokens: 12, output_tokens: 3 },
      };
    }

    if (!state.inFlight) {
      // Primary prompt: start a "long-running" turn.
      const primary = maybePrimary ?? `primary_${randomUUID()}`;
      state.inFlight = true;
      state.primary = primary;
      state.steer = null;
      state.canceled = false;
      state.steerDeferred = createDeferred();

      await this.connection.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `ACP_STUB_RUNNING primary=${primary}` },
        },
      });

      let steer = null;
      try {
        // The harness step2 enqueue is gated on trace-marker observation, which can be delayed
        // by buffering or test load. Keep this timeout comfortably below provider inactivity caps.
        steer = await withTimeout(state.steerDeferred.promise, resolveSteerWaitMs(), 'waiting for steer');
      } catch (error) {
        if (state.canceled) {
          // ACP: a prompt the client cancelled settles with stopReason "cancelled", not an error.
          state.inFlight = false;
          state.primary = null;
          state.canceled = false;
          return { stopReason: 'cancelled' };
        }
        // Surface a deterministic failure marker; the harness will time out anyway if the CLI gets stuck.
        const message = error instanceof Error ? error.message : String(error);
        await this.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `ACP_STUB_ERROR ${message}` },
          },
        });
        state.inFlight = false;
        throw error;
      } finally {
        state.steerDeferred = null;
      }

      const steerValue = typeof steer === 'string' ? steer : String(steer ?? '');
      const doneMarker = `ACP_STUB_DONE primary=${primary} steer=${steerValue}`;

      await this.connection.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: doneMarker },
        },
      });

      state.inFlight = false;
      state.primary = null;
      state.steer = null;
      state.canceled = false;

      return { stopReason: 'end_turn' };
    }

    // In-flight prompt: treat as steer input. (Should be called by client via in-flight steer.)
    const trimmed = rawText.trim();
    const steer = maybeSteer ?? maybePrimary ?? (trimmed ? trimmed : `steer_${randomUUID()}`);
    state.steer = steer;
    if (state.steerDeferred) {
      try {
        state.steerDeferred.resolve(steer);
      } catch {
        // ignore
      }
    }

    // Ack marker helps step satisfaction in case timing is tight.
    await this.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `ACP_STUB_STEER_RECEIVED steer=${steer}` },
      },
    });

    return { stopReason: 'end_turn' };
  }
}

const stream = acp.ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin),
);

let stubAgent = null;
const currentAgent = () => {
  if (!stubAgent) throw new Error('ACP stub connection has not opened');
  return stubAgent;
};
const app = acp.agent({ name: 'happier-e2e-acp-stub' })
  .onConnect(({ client }) => {
    stubAgent = new AcpStubAgent({
      sessionUpdate: (params) => client.notify('session/update', params),
    });
  })
  .onRequest('initialize', ({ params }) => currentAgent().initialize(params))
  .onRequest('authenticate', ({ params }) => currentAgent().authenticate(params))
  .onRequest('session/new', ({ params }) => currentAgent().newSession(params))
  .onRequest('session/load', ({ params }) => currentAgent().loadSession(params))
  .onRequest('session/prompt', ({ params }) => currentAgent().prompt(params))
  .onNotification('session/cancel', ({ params }) => currentAgent().cancel(params));
const connection = app.connect(stream);
await connection.closed;
