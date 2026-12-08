import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createTestAcpRuntime } from '@/testkit/backends/acpRuntime';
import { createBasicSessionClientWithOverrides } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { MessageBuffer } from '@/ui/ink/messageBuffer';

import { agent as agyCatalogEntry } from '../index';
import { createAgyAcpBackend } from './backend';

afterEach(() => vi.unstubAllEnvs());

const SESSION_ID = 'main-conversation';
const SUBAGENT_ID = '84c22f3a-6377-480c-a1e2-3891dbeceaa0';
const SUBAGENT_CALL_ID = `${SUBAGENT_ID}:call_7076348451807557601`;
const INVOKE_CALL_ID = 'call_15838892019824293794';

/**
 * A synthetic `agy acp` replaying the shape agy 1.5.18 streams when its main agent launches a subagent
 * (captured live): `invoke_subagent` completes at once without naming the subagent, agy records the
 * subagent under the parent conversation, and the subagent's own tool calls (ids prefixed with its
 * conversation id, no `_meta` link, permission request included) interleave with the main reply.
 */
async function writeSubagentAgyFixture(dir: string): Promise<string> {
  const script = writeAcpTestAgentScript({ dir, fileName: 'agy', source: `#!${process.execPath}
    const fs = require('node:fs');
    const path = require('node:path');
    const argv = process.argv.slice(2);
    const profile = argv[argv.indexOf('--gemini-dir') + 1];
    const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
    const update = (body) => send({ method: 'session/update', params: { sessionId: ${JSON.stringify(SESSION_ID)}, update: body } });
    const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    const invokeInput = { Prompt: 'Run echo alpha and report back.', Role: 'Alpha Runner', TypeName: 'self' };
    const commandInput = { CommandLine: 'echo alpha', WaitMsBeforeAsync: 5000, toolSummary: 'Run echo alpha' };
    const subagentCall = { toolCallId: ${JSON.stringify(SUBAGENT_CALL_ID)}, name: 'run_command', args: commandInput,
      kind: 'execute', title: 'echo alpha', rawInput: commandInput };
    let promptId = null;
    let permissionRequestId = 900;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    async function playTurn() {
      update({ sessionUpdate: 'tool_call', toolCallId: ${JSON.stringify(INVOKE_CALL_ID)}, name: 'invoke_subagent', args: invokeInput,
        status: 'in_progress', kind: 'other', title: 'Run invoke_subagent', rawInput: invokeInput });
      const record = path.join(profile, 'antigravity-cli', 'brain', ${JSON.stringify(SESSION_ID)}, '.system_generated', 'subagents');
      fs.mkdirSync(record, { recursive: true });
      fs.writeFileSync(path.join(record, ${JSON.stringify(`${SUBAGENT_ID}.json`)}), JSON.stringify({
        conversationId: ${JSON.stringify(SUBAGENT_ID)}, subagentDescriptor: { typeName: 'self', role: 'Alpha Runner' },
        state: 'SUBAGENT_STATE_ALIVE', spawnStepIndex: 4 }));
      update({ sessionUpdate: 'tool_call_update', toolCallId: ${JSON.stringify(INVOKE_CALL_ID)}, name: 'invoke_subagent', args: invokeInput,
        status: 'completed', kind: 'other', title: 'Run invoke_subagent', rawInput: invokeInput });
      await wait(30);
      chunk('I asked a subagent to run \`ec');
      await wait(30);
      update({ sessionUpdate: 'tool_call', ...subagentCall, status: 'pending' });
      send({ id: permissionRequestId, method: 'session/request_permission', params: { sessionId: ${JSON.stringify(SESSION_ID)},
        toolCall: { sessionUpdate: 'tool_call', ...subagentCall, status: 'pending' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] } });
    }
    async function finishTurn() {
      update({ sessionUpdate: 'tool_call_update', ...subagentCall, status: 'completed',
        rawOutput: { output: 'alpha', exit_code: 0 }, content: [{ type: 'content', content: { type: 'text', text: 'alpha' } }] });
      await wait(30);
      chunk('ho alpha\` and it printed alpha.');
      await wait(30);
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    }
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.method === undefined && message.id === permissionRequestId) { void finishTurn(); return; }
      if (message.method === 'initialize') {
        send({ id: message.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18' },
          agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } });
      } else if (message.method === 'session/new') {
        send({ id: message.id, result: { sessionId: ${JSON.stringify(SESSION_ID)} } });
      } else if (message.method === 'session/prompt') {
        promptId = message.id;
        void playTurn();
      } else if (message.id !== undefined) {
        send({ id: message.id, result: {} });
      }
    });
  ` });
  await chmod(script, 0o755);
  return script;
}


const PARENT_MODEL = 'parent-model-redacted';
const SUBAGENT_MODEL = 'subagent-model-redacted';
const LATE_SUBAGENT_CALL_ID = `${SUBAGENT_ID}:call_late`;

/**
 * agy 1.5 shapes for a subagent that outlives its launch: the launch call completes at once, the main
 * turn ends, the subagent keeps working (its calls stream into the parent session), then reports to the
 * parent's inbox with `send_message` and agy wakes the parent, which answers. The parent's and the
 * subagent's transcripts name the model on each `PLANNER_RESPONSE` step. Values are redacted.
 */
async function writeDetachedSubagentAgyFixture(dir: string): Promise<string> {
  const script = writeAcpTestAgentScript({ dir, fileName: 'agy', source: `#!${process.execPath}
    const fs = require('node:fs');
    const path = require('node:path');
    const argv = process.argv.slice(2);
    const profile = argv[argv.indexOf('--gemini-dir') + 1];
    const brain = (id, ...rest) => path.join(profile, 'antigravity-cli', 'brain', id, '.system_generated', ...rest);
    const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
    const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
    const update = (body) => send({ method: 'session/update', params: { sessionId: ${JSON.stringify(SESSION_ID)}, update: body } });
    const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const invokeInput = { Prompt: 'Run echo alpha and report back.', Role: 'Alpha Runner', TypeName: 'self' };
    const lateInput = { CommandLine: 'echo alpha', WaitMsBeforeAsync: 5000 };
    const step = (type, extra) => JSON.stringify({ step_index: 1, source: 'MODEL', type, status: 'DONE', created_at: '2026-12-07T10:00:00Z', ...extra });
    let promptId = null;
    async function playTurn() {
      write(brain(${JSON.stringify(SESSION_ID)}, 'logs', 'transcript.jsonl'),
        [step('USER_INPUT', { content: 'Launch a subagent' }), step('PLANNER_RESPONSE', { model: ${JSON.stringify(PARENT_MODEL)}, content: 'Launching.' })].join('\\n') + '\\n');
      update({ sessionUpdate: 'tool_call', toolCallId: ${JSON.stringify(INVOKE_CALL_ID)}, name: 'invoke_subagent', args: invokeInput,
        status: 'in_progress', kind: 'other', title: 'Run invoke_subagent', rawInput: invokeInput });
      write(brain(${JSON.stringify(SESSION_ID)}, 'subagents', ${JSON.stringify(`${SUBAGENT_ID}.json`)}), {
        conversationId: ${JSON.stringify(SUBAGENT_ID)}, subagentDescriptor: { typeName: 'self', role: 'Alpha Runner' },
        state: 'SUBAGENT_STATE_ALIVE', spawnStepIndex: 4, workspaceUris: [] });
      write(brain(${JSON.stringify(SUBAGENT_ID)}, 'messages', 'launch.json'), {
        id: 'm1', sender: ${JSON.stringify(SESSION_ID)}, recipient: ${JSON.stringify(SUBAGENT_ID)}, content: invokeInput.Prompt,
        priority: 'MESSAGE_PRIORITY_HIGH', timestamp: new Date().toISOString(), renderDetails: { messageTitle: 'Task' },
        sourceMetadata: { contentKind: 'CONTENT_KIND_CONVERSATION', conversationId: ${JSON.stringify(SESSION_ID)}, rootConversationId: ${JSON.stringify(SESSION_ID)}, stepIndex: 4,
          tool: { conversationId: ${JSON.stringify(SESSION_ID)}, stepIndex: 4, toolCall: { id: ${JSON.stringify(INVOKE_CALL_ID)}, name: 'invoke_subagent', argumentsJson: '{}' } } } });
      update({ sessionUpdate: 'tool_call_update', toolCallId: ${JSON.stringify(INVOKE_CALL_ID)}, name: 'invoke_subagent', args: invokeInput,
        status: 'completed', kind: 'other', title: 'Run invoke_subagent', rawInput: invokeInput,
        content: [{ type: 'content', content: { type: 'text', text: 'Created the following subagent.' } }] });
      chunk('I launched a subagent.');
      update({ sessionUpdate: 'usage_update', used: 100, size: 1000 });
      send({ id: promptId, result: { stopReason: 'end_turn' } });
      await wait(300);
      // The subagent keeps working after the main turn ended.
      update({ sessionUpdate: 'tool_call', toolCallId: ${JSON.stringify(LATE_SUBAGENT_CALL_ID)}, name: 'run_command', kind: 'execute',
        title: 'echo alpha', status: 'in_progress', rawInput: lateInput });
      await wait(100);
      update({ sessionUpdate: 'tool_call_update', toolCallId: ${JSON.stringify(LATE_SUBAGENT_CALL_ID)}, status: 'completed',
        rawOutput: { output: 'alpha', exit_code: 0 } });
      await wait(100);
      write(brain(${JSON.stringify(SUBAGENT_ID)}, 'logs', 'transcript.jsonl'), step('PLANNER_RESPONSE', { model: ${JSON.stringify(SUBAGENT_MODEL)}, content: 'alpha done' }) + '\\n');
      write(brain(${JSON.stringify(SESSION_ID)}, 'messages', 'report.json'), {
        id: 'm2', sender: ${JSON.stringify(SUBAGENT_ID)}, recipient: ${JSON.stringify(SESSION_ID)}, content: 'alpha done',
        priority: 'MESSAGE_PRIORITY_HIGH', timestamp: new Date().toISOString(), renderDetails: { messageTitle: 'Report' },
        sourceMetadata: { contentKind: 'CONTENT_KIND_CONVERSATION', conversationId: ${JSON.stringify(SUBAGENT_ID)}, rootConversationId: ${JSON.stringify(SESSION_ID)}, stepIndex: 9 } });
      await wait(100);
      // agy wakes the parent with the report.
      chunk('The subagent reported alpha.');
      update({ sessionUpdate: 'usage_update', used: 120, size: 1000 });
    }
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.method === 'initialize') {
        send({ id: message.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.25' },
          agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } });
      } else if (message.method === 'session/new') {
        send({ id: message.id, result: { sessionId: ${JSON.stringify(SESSION_ID)} } });
      } else if (message.method === 'session/prompt') {
        promptId = message.id;
        void playTurn();
      } else if (message.id !== undefined) {
        send({ id: message.id, result: {} });
      }
    });
  ` });
  await chmod(script, 0o755);
  return script;
}

/**
 * A reloaded `agy acp` whose records show a subagent an earlier process launched still at work (agy 1.5.25
 * shapes, values redacted): the load replays nothing about it, then the subagent reports to the parent's inbox
 * and agy speaks (a usage report).
 */
async function writeReloadedSubagentAgyFixture(dir: string): Promise<string> {
  const script = writeAcpTestAgentScript({ dir, fileName: 'agy', source: `#!${process.execPath}
    const fs = require('node:fs');
    const path = require('node:path');
    const argv = process.argv.slice(2);
    const profile = argv[argv.indexOf('--gemini-dir') + 1];
    const brain = (id, ...rest) => path.join(profile, 'antigravity-cli', 'brain', id, '.system_generated', ...rest);
    const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
    const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
    const update = (body) => send({ method: 'session/update', params: { sessionId: ${JSON.stringify(SESSION_ID)}, update: body } });
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.method === 'initialize') {
        send({ id: message.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.25' },
          agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } });
      } else if (message.method === 'session/list') {
        send({ id: message.id, result: { sessions: [{ sessionId: ${JSON.stringify(SESSION_ID)}, cwd: process.cwd() }] } });
      } else if (message.method === 'session/load') {
        send({ id: message.id, result: {} });
        setTimeout(() => {
          write(brain(${JSON.stringify(SESSION_ID)}, 'messages', 'report.json'), {
            id: 'm2', sender: ${JSON.stringify(SUBAGENT_ID)}, recipient: ${JSON.stringify(SESSION_ID)}, content: 'alpha done',
            priority: 'MESSAGE_PRIORITY_HIGH', timestamp: new Date().toISOString(),
            sourceMetadata: { contentKind: 'CONTENT_KIND_CONVERSATION', conversationId: ${JSON.stringify(SUBAGENT_ID)}, rootConversationId: ${JSON.stringify(SESSION_ID)} } });
          update({ sessionUpdate: 'usage_update', used: 120, size: 1000 });
        }, 600);
      } else if (message.id !== undefined) {
        send({ id: message.id, result: {} });
      }
    });
  ` });
  await chmod(script, 0o755);
  return script;
}

type Sent = Readonly<{ body: ACPMessageData; committed: boolean; localId?: string }>;

describe.skipIf(process.platform === 'win32')('Antigravity subagent activity', () => {
  it('keeps the main reply in one message and threads the subagent tool call under its invoke_subagent card', async () => {
    await withTempDir('agy-subagent-', async (dir) => {
      vi.stubEnv('GEMINI_HOME', '');
      const agy = await writeSubagentAgyFixture(dir);
      const env = { HAPPIER_AGY_PATH: agy, GEMINI_HOME: join(dir, 'profile') };
      const permissionPrompts: string[] = [];
      const permissionHandler = {
        handleToolCall: async (toolCallId: string) => {
          permissionPrompts.push(toolCallId);
          return { decision: 'approved' as const };
        },
      };
      const backend = await createAgyAcpBackend({ cwd: dir, env, permissionHandler });
      const sent: Sent[] = [];
      const runtime = createTestAcpRuntime({
        provider: 'agy',
        directory: dir,
        processEnv: { ...process.env, ...env },
        session: createBasicSessionClientWithOverrides({
          sendAgentMessage: (_provider, body) => { sent.push({ body, committed: false }); },
          sendAgentMessageCommitted: async (_provider, body, opts) => { sent.push({ body, committed: true, localId: opts.localId }); },
        }),
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: permissionHandler as never,
        onThinkingChange: () => {},
        ensureBackend: async () => backend as never,
        hooks: await agyCatalogEntry.getAcpRuntimeTurnHooks(),
      });
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        await runtime.sendPrompt('Launch a subagent');
        await runtime.flushTurn();
      } finally {
        await backend.dispose();
      }

      const mainReplies = sent.filter(({ body }) => body.type === 'message' && !('sidechainId' in body && body.sidechainId));
      expect(new Set(mainReplies.map(({ localId }) => localId)).size).toBe(1);
      expect(mainReplies.at(-1)?.body).toMatchObject({ message: 'I asked a subagent to run `echo alpha` and it printed alpha.' });

      const subagentCall = sent.find(({ body }) => body.type === 'tool-call' && body.callId === SUBAGENT_CALL_ID)?.body;
      expect(subagentCall).toMatchObject({ sidechainId: INVOKE_CALL_ID });
      expect(sent.find(({ body }) => body.type === 'tool-result' && body.callId === SUBAGENT_CALL_ID)?.body)
        .toMatchObject({ sidechainId: INVOKE_CALL_ID });
      // The launch card is the sub-agent card the UI threads the sidechain under.
      const launchCall = sent.find(({ body }) => body.type === 'tool-call' && body.callId === INVOKE_CALL_ID)?.body;
      expect(launchCall).toMatchObject({ name: 'SubAgent' });
      expect(launchCall).not.toHaveProperty('sidechainId');

      expect(permissionPrompts).toEqual([SUBAGENT_CALL_ID]);
      expect(sent.find(({ body }) => body.type === 'permission-request')?.body)
        .toMatchObject({ permissionId: SUBAGENT_CALL_ID, sidechainId: INVOKE_CALL_ID });
    });
  });
  it('keeps the subagent card running until the subagent reports, then closes it with its report and model', async () => {
    await withTempDir('agy-subagent-detached-', async (dir) => {
      vi.stubEnv('GEMINI_HOME', '');
      const agy = await writeDetachedSubagentAgyFixture(dir);
      const env = { HAPPIER_AGY_PATH: agy, GEMINI_HOME: join(dir, 'profile') };
      const permissionHandler = { handleToolCall: async () => ({ decision: 'approved' as const }) };
      const backend = await createAgyAcpBackend({ cwd: dir, env, permissionHandler });
      const sent: Sent[] = [];
      const runtime = createTestAcpRuntime({
        provider: 'agy',
        directory: dir,
        processEnv: { ...process.env, ...env },
        session: createBasicSessionClientWithOverrides({
          sendAgentMessage: (_provider, body) => { sent.push({ body, committed: false }); },
          sendAgentMessageCommitted: async (_provider, body, opts) => { sent.push({ body, committed: true, localId: opts.localId }); },
        }),
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: permissionHandler as never,
        onThinkingChange: () => {},
        ensureBackend: async () => backend as never,
        hooks: await agyCatalogEntry.getAcpRuntimeTurnHooks(),
      });
      const launchResults = () => sent.filter(({ body }) => body.type === 'tool-result' && body.callId === INVOKE_CALL_ID);
      try {
        await runtime.startOrLoad({});
        runtime.beginTurn();
        await runtime.sendPrompt('Launch a subagent');
        await runtime.flushTurn();
        // The launch acknowledgement is not the subagent's result.
        expect(launchResults()).toEqual([]);

        await vi.waitFor(() => expect(launchResults()).toHaveLength(1), { timeout: 10_000, interval: 50 });
        expect(launchResults()[0]!.body).toMatchObject({
          output: { status: 'completed', content: 'alpha done', model: SUBAGENT_MODEL },
        });
        expect(sent.find(({ body }) => body.type === 'tool-call' && body.callId === LATE_SUBAGENT_CALL_ID)?.body)
          .toMatchObject({ sidechainId: INVOKE_CALL_ID });
        expect(sent.some(({ body }) => body.type === 'token_count' && body.model === PARENT_MODEL)).toBe(true);
      } finally {
        await backend.dispose();
      }
    });
  });
  it('reopens, after a reload, the card of a subagent agy still records at work, and closes it when the subagent reports', async () => {
    await withTempDir('agy-subagent-reloaded-', async (dir) => {
      vi.stubEnv('GEMINI_HOME', '');
      const profile = join(dir, 'profile');
      const brain = (id: string, ...rest: string[]) => join(profile, 'antigravity-cli', 'brain', id, '.system_generated', ...rest);
      await mkdir(brain(SESSION_ID, 'subagents'), { recursive: true });
      await writeFile(brain(SESSION_ID, 'subagents', `${SUBAGENT_ID}.json`), JSON.stringify({
        conversationId: SUBAGENT_ID, subagentDescriptor: { typeName: 'self', role: 'Alpha Runner' }, state: 'SUBAGENT_STATE_ALIVE' }));
      await mkdir(brain(SUBAGENT_ID, 'messages'), { recursive: true });
      await writeFile(brain(SUBAGENT_ID, 'messages', 'launch.json'), JSON.stringify({
        id: 'm1', sender: SESSION_ID, recipient: SUBAGENT_ID, content: 'Run echo alpha.', timestamp: new Date(Date.now() - 60_000).toISOString(),
        sourceMetadata: { conversationId: SESSION_ID, tool: { conversationId: SESSION_ID,
          toolCall: { id: INVOKE_CALL_ID, name: 'invoke_subagent', argumentsJson: JSON.stringify({ Prompt: 'Run echo alpha.', Role: 'Alpha Runner' }) } } } }));
      const agy = await writeReloadedSubagentAgyFixture(dir);
      const env = { HAPPIER_AGY_PATH: agy, GEMINI_HOME: profile };
      const permissionHandler = { handleToolCall: async () => ({ decision: 'approved' as const }) };
      const backend = await createAgyAcpBackend({ cwd: dir, env, permissionHandler });
      const sent: Sent[] = [];
      const runtime = createTestAcpRuntime({
        provider: 'agy',
        directory: dir,
        processEnv: { ...process.env, ...env },
        session: createBasicSessionClientWithOverrides({
          sendAgentMessage: (_provider, body) => { sent.push({ body, committed: false }); },
          sendAgentMessageCommitted: async (_provider, body, opts) => { sent.push({ body, committed: true, localId: opts.localId }); },
        }),
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: permissionHandler as never,
        onThinkingChange: () => {},
        ensureBackend: async () => backend as never,
        hooks: await agyCatalogEntry.getAcpRuntimeTurnHooks(),
      });
      try {
        await runtime.startOrLoad({ resumeId: SESSION_ID });
        await vi.waitFor(() => expect(sent.find(({ body }) => body.type === 'tool-call' && body.callId === INVOKE_CALL_ID)?.body)
          .toMatchObject({ name: 'SubAgent' }), { timeout: 10_000, interval: 50 });
        await vi.waitFor(() => expect(sent.find(({ body }) => body.type === 'tool-result' && body.callId === INVOKE_CALL_ID)?.body)
          .toMatchObject({ output: { status: 'completed', content: 'alpha done' } }), { timeout: 10_000, interval: 50 });
      } finally {
        await backend.dispose();
      }
    });
  });
});
