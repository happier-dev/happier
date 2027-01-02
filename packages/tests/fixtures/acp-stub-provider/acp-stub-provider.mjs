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
 *
 * `--scripted-tools` accepts a final prompt line `ACP_STUB_SCRIPT=["command", "next command"]`.
 * Each shell command runs in the Session cwd. Its actual result is published before the next
 * command starts, including when a failed command is followed by a retry in the same turn.
 * `ACP_STUB_EDIT=replacement` in that mode asks for two edits under one tool call ID in the same turn.
 */

import { exec, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { Readable, Writable } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadAcpSdk() {
  const fromEnv = typeof process.env.HAPPIER_E2E_ACP_SDK_ENTRY === 'string'
    ? process.env.HAPPIER_E2E_ACP_SDK_ENTRY.trim()
    : '';

  // Default to the CLI workspace dependency (monorepo installs can be non-hoisted).
  if (fromEnv) {
    try {
      return await import(pathToFileURL(fromEnv).href);
    } catch {
      // Fall back to the CLI workspace when the configured entry cannot load.
    }
  }
  const repoRoot = resolve(__dirname, '../../../..');
  const requireFromHere = createRequire(import.meta.url);
  const entry = requireFromHere.resolve('@agentclientprotocol/sdk/unstable', {
    paths: [resolve(repoRoot, 'apps', 'cli')],
  });
  return await import(pathToFileURL(entry).href);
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
const scriptPrefix = 'ACP_STUB_SCRIPT=';

function parseScript(text) {
  if (process.argv[2] !== '--scripted-tools') return null;
  const lastLine = text.trimEnd().split('\n').at(-1);
  if (!lastLine.startsWith(scriptPrefix)) return null;
  const commands = JSON.parse(lastLine.slice(scriptPrefix.length));
  if (!Array.isArray(commands) || !commands.length || commands.some(command => typeof command !== 'string' || !command.trim())) {
    throw new Error('ACP_STUB_SCRIPT expects a nonempty JSON array of shell commands');
  }
  return commands;
}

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

const runShell = promisify(exec);
const shellCommand = "rm -rf build && printf 'ran\\n' >> shell-runs.txt && cat shell-runs.txt";
const sleepCommand = ['sleep', '120'];
const plan = '# Fixture plan\n\n1. Write plan-result.txt in this folder.\n2. Report that the plan is complete.';
const permissionOptions = [
  { optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
  { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
];

// Only callers exercising an explicit native model opt in to model controls.
const modelIds = (process.env.HAPPIER_E2E_ACP_STUB_MODEL_IDS ?? '').split(',').filter(Boolean);
const availableModels = modelIds.map(modelId => ({ modelId, name: modelId }));

function sessionModelFields(state) {
  return state.modelId ? { models: { currentModelId: state.modelId, availableModels } } : {};
}

function createSessionState(params) {
  return {
    cwd: params.cwd,
    mcpServers: params.mcpServers ?? [],
    modelId: modelIds[0],
    inFlight: false,
    primary: null,
    steer: null,
    steerDeferred: null,
    canceled: false,
    toolProcess: null,
  };
}

// Tests can observe the accepted session opens without recording prompt or MCP configuration.
const sessionOpenLogPath = process.argv[2] === '--session-open-log' ? process.argv[3] : undefined;

function recordSessionOpen(method, sessionId, mcpServers) {
  if (!sessionOpenLogPath) return;
  const mcpServerNames = (mcpServers ?? []).map(server => server.name);
  appendFileSync(sessionOpenLogPath, JSON.stringify({ method, sessionId, mcpServerNames }) + '\n');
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
    const state = createSessionState(params);
    this.sessions.set(sessionId, state);
    recordSessionOpen('session/new', sessionId, params.mcpServers);
    return { sessionId, ...sessionModelFields(state) };
  }

  async loadSession(params) {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, createSessionState(params));
    }
    recordSessionOpen('session/load', sessionId, params?.mcpServers);
    return sessionModelFields(this.sessions.get(sessionId));
  }

  async setSessionModel(params) {
    const state = this.sessions.get(params?.sessionId);
    if (!state || !modelIds.includes(params?.modelId)) throw acp.RequestError.invalidParams();
    state.modelId = params.modelId;
    return sessionModelFields(state);
  }

  async cancel(params) {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.canceled = true;
    state.toolProcess?.kill();
    if (state.steerDeferred) {
      try {
        state.steerDeferred.reject(new Error('canceled'));
      } catch {
        // ignore
      }
    }
  }

  async runApprovedTool(sessionId, tool, perform, marker, toolCallId = randomUUID()) {
    await this.connection.sessionUpdate({ sessionId, update: {
      sessionUpdate: 'tool_call', toolCallId, status: 'pending', ...tool,
    } });
    const { outcome } = await this.connection.requestPermission({
      sessionId, toolCall: { toolCallId, ...tool }, options: permissionOptions,
    });
    if (outcome.outcome !== 'selected' || outcome.optionId !== 'allow') {
      await this.connection.sessionUpdate({ sessionId, update: {
        sessionUpdate: 'tool_call_update', toolCallId, status: 'failed',
      } });
      await this.reply(sessionId, marker + '_DENIED');
      return { stopReason: 'end_turn' };
    }
    const output = await perform();
    await this.connection.sessionUpdate({ sessionId, update: {
      sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
      ...(output ? { rawOutput: { stdout: output } } : {}),
    } });
    const result = output ? marker + '_DONE ' + output.trimEnd() : marker + '_DONE';
    await this.reply(sessionId, result);
    return { stopReason: 'end_turn' };
  }

  async reply(sessionId, text) {
    await this.connection.sessionUpdate({ sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    } });
  }

  async requestEdit(sessionId, cwd, filename, toolCallId) {
    const path = resolve(cwd, filename);
    const oldText = await readFile(path, 'utf8');
    const newText = oldText.replace(/^before\n/, 'after\n');
    return this.runApprovedTool(sessionId, {
      kind: 'edit', title: 'Edit file', content: [{ type: 'diff', path, oldText, newText }],
    }, () => writeFile(path, newText), 'ACP_STUB_EDIT', toolCallId);
  }

  async runScript(sessionId, state, commands) {
    state.canceled = false;
    try {
      for (const command of commands) {
        const toolCallId = randomUUID();
        await this.connection.sessionUpdate({ sessionId, update: {
          sessionUpdate: 'tool_call', toolCallId, kind: 'execute', title: command,
          status: 'in_progress', rawInput: { command },
        } });
        if (state.canceled) return { stopReason: 'cancelled' };

        const running = runShell(command, { cwd: state.cwd });
        state.toolProcess = running.child;
        const rawOutput = await running.then(
          ({ stdout, stderr }) => ({ stdout, stderr, exitCode: 0 }),
          error => ({ stdout: error.stdout, stderr: error.stderr,
            exitCode: typeof error.code === 'number' ? error.code : null,
            ...(error.signal ? { signal: error.signal } : {}),
          }),
        );
        state.toolProcess = null;
        if (state.canceled) return { stopReason: 'cancelled' };

        await this.connection.sessionUpdate({ sessionId, update: {
          sessionUpdate: 'tool_call_update', toolCallId,
          status: rawOutput.exitCode === 0 ? 'completed' : 'failed', rawOutput,
        } });
        if (state.canceled) return { stopReason: 'cancelled' };
      }
      await this.reply(sessionId, 'ACP_STUB_SCRIPT_DONE');
      return { stopReason: 'end_turn' };
    } finally {
      state.toolProcess = null;
      state.canceled = false;
    }
  }

  async runSleep(sessionId, state) {
    const toolCallId = randomUUID();
    const [file, seconds] = sleepCommand;
    const command = sleepCommand.join(' ');
    const child = spawn(file, [seconds], { cwd: state.cwd, stdio: 'ignore' });
    state.toolProcess = child;
    const closed = once(child, 'close');
    try {
      await this.connection.sessionUpdate({ sessionId, update: {
        sessionUpdate: 'tool_call', toolCallId, kind: 'execute', title: command,
        status: 'in_progress', rawInput: { command },
      } });
      const [code] = await closed;
      if (state.canceled) return { stopReason: 'cancelled' };
      await this.connection.sessionUpdate({ sessionId, update: {
        sessionUpdate: 'tool_call_update', toolCallId, status: code === 0 ? 'completed' : 'failed',
      } });
      return { stopReason: 'end_turn' };
    } finally {
      state.toolProcess = null;
      state.canceled = false;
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
      const label = process.env.HAPPIER_E2E_ACP_STUB_COMMAND_LABEL;
      const preset = process.env.HAPPIER_E2E_ACP_STUB_COMMAND_PRESET;
      const fingerprint = process.env.HAPPIER_E2E_ACP_STUB_SECRET_FINGERPRINT;
      const secret = process.env.HAPPIER_E2E_ACP_STUB_SECRET;
      const checkedSecret = fingerprint
        ? (secret && createHash('sha256').update(secret).digest('hex') === fingerprint ? 'secret-verified' : 'secret-missing')
        : undefined;
      let text = 'ACP_STUB_COMMAND_DONE';
      if (label) {
        const tag = parseTaggedValue(rawText, 'ACP_STUB_REPLY_TAG=');
        const summary = [text, label, preset, checkedSecret, tag].filter(Boolean).join(' ');
        text = JSON.stringify({ summary, deliverables: [] });
      }
      await this.reply(sessionId, text);
      return { stopReason: 'end_turn', usage: sessionCommands.usage };
    }

    const script = parseScript(rawText);
    if (script) return this.runScript(sessionId, state, script);

    if (parseTaggedValue(rawText, 'ACP_STUB_SHELL=') === 'run') {
      return this.runApprovedTool(sessionId, {
        kind: 'execute', title: shellCommand, rawInput: { command: shellCommand },
      }, async () => (await runShell(shellCommand, { cwd: state.cwd })).stdout, 'ACP_STUB_SHELL');
    }

    const edit = parseTaggedValue(rawText, 'ACP_STUB_EDIT=');
    if (edit === 'small' || edit === 'large') {
      return this.requestEdit(sessionId, state.cwd, edit === 'large' ? 'large.txt' : 'note.txt');
    }

    if (edit === 'replacement' && process.argv[2] === '--scripted-tools') {
      const toolCallId = randomUUID();
      state.canceled = false;
      await this.requestEdit(sessionId, state.cwd, 'note.txt', toolCallId);
      if (state.canceled) return { stopReason: 'cancelled' };
      return this.requestEdit(sessionId, state.cwd, 'replacement-note.txt', toolCallId);
    }

    if (parseTaggedValue(rawText, 'ACP_STUB_QUESTION=') === 'ask') {
      const result = await this.connection.createElicitation({
        mode: 'form', sessionId, message: 'Which option should I use?',
        requestedSchema: {
          type: 'object',
          properties: { value: { type: 'string', oneOf: [
            { const: 'first', title: 'First' }, { const: 'second', title: 'Second' },
          ] } },
          required: ['value'],
        },
      });
      if (result.action === 'cancel') return { stopReason: 'cancelled' };
      await this.reply(sessionId, result.action === 'accept'
        ? 'ACP_STUB_QUESTION_DONE ' + result.content.value : 'ACP_STUB_QUESTION_DECLINED');
      return { stopReason: 'end_turn' };
    }

    if (parseTaggedValue(rawText, 'ACP_STUB_PLAN=') === 'review') {
      return this.runApprovedTool(sessionId, {
        kind: 'switch_mode', title: 'Review plan', rawInput: { plan },
        content: [{ type: 'content', content: { type: 'text', text: plan } }],
      }, () => writeFile(resolve(state.cwd, 'plan-result.txt'), 'plan accepted\n'), 'ACP_STUB_PLAN');
    }

    if (parseTaggedValue(rawText, 'ACP_STUB_SLEEP=') === 'run') return this.runSleep(sessionId, state);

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
      requestPermission: (params) => client.request('session/request_permission', params),
      createElicitation: (params) => client.request('elicitation/create', params),
    });
  })
  .onRequest('initialize', ({ params }) => currentAgent().initialize(params))
  .onRequest('authenticate', ({ params }) => currentAgent().authenticate(params))
  .onRequest('session/new', ({ params }) => currentAgent().newSession(params))
  .onRequest('session/load', ({ params }) => currentAgent().loadSession(params))
  .onRequest('session/prompt', ({ params }) => currentAgent().prompt(params))
  .onNotification('session/cancel', ({ params }) => currentAgent().cancel(params));
if (modelIds.length > 0) {
  app.onRequest('session/set_model', { parse: value => value }, ({ params }) => currentAgent().setSessionModel(params));
}
const connection = app.connect(stream);
await connection.closed;
