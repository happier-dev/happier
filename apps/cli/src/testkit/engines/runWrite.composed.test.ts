import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { EXECUTION_RUN_TOOL_REFUSED } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { PLAN_WRITE_REFUSED_REASON_V1, READ_ONLY_WRITE_REFUSED_REASON_V1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { expect, it, vi } from 'vitest';

import { withAcpTestTargetWorkspace } from '@/agent/acp/testkit/subprocessHarness';

import { withGrokEngine, withKimiEngine } from './acp';
import { createRunParentSession, openSession, startRun } from './host';
import type { EngineConversation } from './host';
import { withPiEngine } from './pi';
import type { SimulatedEngine } from './types';

const options = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
];

async function withPersonAnswer<T>(conversation: EngineConversation, operation: Promise<T>) {
  let settled = false;
  void operation.then(() => { settled = true; }, () => { settled = true; });
  await vi.waitFor(() => expect(settled || conversation.openAsks > 0).toBe(true), { timeout: 5_000 });
  if (conversation.openAsks) await conversation.answer('approved');
  return await operation;
}

const scopes = ['Session', 'attached Run', 'detached kept Run', 'one-time Run'] as const;
const modes = ['default', 'workspace_write', 'read_only', 'yolo'] as const;
type Scope = typeof scopes[number];
type Mode = typeof modes[number];

function open(engine: SimulatedEngine, scope: Scope, permissionMode: Mode) {
  const text = 'Write a short note';
  if (scope === 'Session') {
    return openSession(engine, text, undefined, undefined, undefined, executionRunPermissionIntentV1(permissionMode));
  }
  return startRun(engine, text, {
    ...(scope === 'attached Run' ? { attached: createRunParentSession(engine) } : {}),
    ...(scope === 'one-time Run' ? { bounded: true } : {}),
    permissionMode,
  });
}

const listedCommand = 'printf note > notes.txt';

function requestCommand(engine: SimulatedEngine, command: string) {
  return engine.vendor.requestAcpExtension!('session/request_permission', {
    toolCall: { toolCallId: command, kind: 'execute', title: `Run ${command}`, rawInput: { command } },
    options,
  });
}

it.each(['attached Run', 'detached kept Run', 'one-time Run'] as const)(
  'uses Allow once for the command listed by a %s', { timeout: 25_000 },
  scope => withGrokEngine(async engine => {
    const run = await startRun(engine, 'Write a short note', {
      ...(scope === 'attached Run' ? { attached: createRunParentSession(engine) } : {}),
      ...(scope === 'one-time Run' ? { bounded: true } : {}),
      allowedTools: [`Bash(${listedCommand})`],
    });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await expect(withPersonAnswer(run, requestCommand(engine, listedCommand)))
        .resolves.toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
      expect(run.asked).toBe(0);

      await expect(withPersonAnswer(run, requestCommand(engine, 'printf other > other.txt')))
        .resolves.toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
      expect(run.asked).toBe(1);
    } finally { await run.dispose(); }
  }),
);

it('refuses a listed writing command in a read-only Run', { timeout: 25_000 }, () => withGrokEngine(async engine => {
  const run = await startRun(engine, 'Inspect the workspace', {
    permissionMode: 'read_only', allowedTools: [`Bash(${listedCommand})`],
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await expect(requestCommand(engine, listedCommand))
      .resolves.toMatchObject({ outcome: { outcome: 'selected', optionId: 'deny' } });
    expect(run.asked).toBe(0);
  } finally { await run.dispose(); }
}));

it('still asks about the same command in the main Session', { timeout: 25_000 }, () => withGrokEngine(async engine => {
  const session = await openSession(engine, 'Write a short note');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await expect(withPersonAnswer(session, requestCommand(engine, listedCommand)))
      .resolves.toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(session.asked).toBe(1);
  } finally { await session.dispose(); }
}));

it.each(scopes.flatMap(scope => modes.flatMap(mode =>
  (mode === 'read_only' ? [false] : [true, false]).map(asksFirst => ({ scope, mode, asksFirst })),
)))('$scope handles a target workspace write in $mode (native offer: $asksFirst)', { timeout: 25_000 },
  ({ scope, mode, asksFirst }) => (asksFirst ? withGrokEngine : withKimiEngine)(engine => withAcpTestTargetWorkspace(engine.cwd, async () => {
    const conversation = await open(engine, scope, mode);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const request = engine.vendor.requestAcpExtension!;
      const path = join(engine.cwd, 'notes.txt');
      const content = 'An approved workspace note.\n';
      if (asksFirst) {
        expect(await withPersonAnswer(conversation, request('session/request_permission', {
          toolCall: { toolCallId: 'edit-note', kind: 'edit', title: 'Write notes.txt',
            rawInput: { path }, locations: [{ path }] },
          options,
        }))).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
        if (mode === 'workspace_write' && scope !== 'Session') expect(conversation.asked).toBe(0);
        if (mode === 'default') expect(conversation.asked).toBe(1);
      }
      const previousAsks = conversation.asked;
      const write = request('fs/write_text_file', { path, content });
      if (mode === 'read_only') {
        await expect(write).rejects.toMatchObject({
          code: 403,
          data: { path, reasonCode: 'permission_exceeds_ceiling' },
        });
        await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        if (scope === 'attached Run') {
          await vi.waitFor(() => {
            const { rows, sidechainId } = conversation.readAppTranscriptSources();
            const state = createReducer();
            reducer(state, rows, null, []);
            expect(projectSidechainMessages(state, sidechainId!)).toContainEqual(expect.objectContaining({
              kind: 'tool-call',
              tool: expect.objectContaining({ name: 'writeTextFile', permission: expect.objectContaining({
                reason: 'read_only_write_refused',
              }) }),
            }));
          });
        }
      } else {
        await withPersonAnswer(conversation, write);
        expect(await readFile(path, 'utf8')).toBe(content);
      }
      expect(conversation.asked).toBe(previousAsks);
      expect(conversation.openAsks).toBe(0);
      if (mode === 'read_only') {
        if (scope === 'Session') {
          expect(Object.values(conversation.readAppTranscriptSources().agentState.completedRequests ?? {}))
            .toContainEqual(expect.objectContaining({ tool: 'writeTextFile', reason: 'read_only_write_refused' }));
        } else {
          await engine.vendor.finishTurn();
          await expect(conversation.outcome()).resolves.toMatchObject({
            status: 'failed',
            reason: expect.stringMatching(/writeTextFile.*permission_exceeds_ceiling/),
          });
        }
      }
    } finally {
      await conversation.dispose();
    }
  })),
);

it.each([
  { scope: 'Session', hasEditRow: true, mode: 'read_only' },
  { scope: 'attached Run', hasEditRow: true, mode: 'read_only' },
  { scope: 'background Run', hasEditRow: true, mode: 'read_only' },
  { scope: 'background Run', hasEditRow: false, mode: 'read_only' },
  { scope: 'Session', hasEditRow: true, mode: 'plan' },
] as const)('shows a settled Kimi host write refusal in $scope in $mode (vendor edit row: $hasEditRow)', { timeout: 25_000 },
  ({ scope, hasEditRow, mode }) => withKimiEngine(engine => withAcpTestTargetWorkspace(engine.cwd, async () => {
    const run = scope === 'Session' ? null : await startRun(engine, 'Write a short note', {
      permissionMode: mode,
      ...(scope === 'attached Run' ? { attached: createRunParentSession(engine) } : { provedStarter: true }),
    });
    const conversation = run ?? await openSession(engine, 'Write a short note', undefined, undefined, undefined,
      executionRunPermissionIntentV1(mode));
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const path = join(engine.cwd, 'notes.txt');
      const content = 'Workspace note.\n';
      const toolCallId = '1:toolu_ok2uac9wfv';
      const notify = engine.vendor.acp!.notify;
      // Kimi's recorded edit update and host write are separate frames. The write has no toolCallId.
      if (hasEditRow) {
        notify('session/update', { sessionUpdate: 'tool_call', toolCallId, title: 'Write', kind: 'edit', status: 'pending' });
        notify('session/update', {
          sessionUpdate: 'tool_call_update', toolCallId, title: `Writing ${path}`, kind: 'edit',
          status: 'in_progress', rawInput: { path, content },
        });
      }
      const write = engine.vendor.requestAcpExtension!('fs/write_text_file', { path, content });
      await expect(write).rejects.toMatchObject({
        code: 403, data: { path, toolCallId: expect.stringMatching(/^acp-fs-write:/) },
      });
      if (hasEditRow) {
        notify('session/update', {
          sessionUpdate: 'tool_call_update', toolCallId, status: 'failed',
          rawOutput: 'Permission denied for writeTextFile',
        });
      }
      await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      await engine.vendor.say('The note was not written.');
      await engine.vendor.finishTurn();
      await conversation.outcome();

      await vi.waitFor(async () => {
        const state = createReducer();
        const messages = scope === 'background Run'
          ? reducer(state, normalizeRawMessages((await run!.readAppTranscript()).transcript?.messages.flatMap(row =>
            row.content.t === 'plain' ? [{
              id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt,
              messageRole: row.messageRole, sidechainId: row.sidechainId, raw: row.content.v,
            }] : []) ?? [])).messages
          : (() => {
            const { rows, sidechainId } = conversation.readAppTranscriptSources();
            const projection = reducer(state, rows, null, []);
            return sidechainId ? projectSidechainMessages(state, sidechainId) : projection.messages;
          })();
        const calls = messages.flatMap(message => message.kind === 'tool-call' ? [message.tool] : []);
        const reason = mode === 'plan' ? PLAN_WRITE_REFUSED_REASON_V1 : READ_ONLY_WRITE_REFUSED_REASON_V1;
        expect(calls.filter(tool => tool.permission?.reason === reason)).toEqual([
          expect.objectContaining({ state: 'error' }),
        ]);
        if (hasEditRow) {
          expect(calls).toHaveLength(2);
          expect(calls).toContainEqual(expect.objectContaining({ input: expect.objectContaining({ path }) }));
        } else {
          expect(calls).toHaveLength(1);
        }
      });
    } finally { await conversation.dispose(); }
  })),
);

it.each(['read-only', 'plan'] as const)('decides native ACP workspace requests in a %s Session', mode => withGrokEngine(async engine => {
  const session = await openSession(engine, 'Inspect the workspace', undefined, undefined, undefined, mode);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const request = engine.vendor.requestAcpExtension!;
    await expect(request('session/request_permission', {
      toolCall: { toolCallId: 'inspect', kind: 'execute', title: 'Run ls', rawInput: { command: 'ls' } },
      options,
    })).resolves.toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
    await expect(request('session/request_permission', {
      toolCall: { toolCallId: 'edit-note', kind: 'edit', title: 'Edit notes.txt', rawInput: { path: 'notes.txt' } },
      options,
    })).resolves.toMatchObject({ outcome: { outcome: 'selected', optionId: 'deny' } });
    expect(session.asked).toBe(0);
    expect(Object.values(session.readAppTranscriptSources().agentState.completedRequests ?? {}))
      .toContainEqual(expect.objectContaining({
        toolCallId: 'edit-note',
        decision: 'denied',
        reason: expect.any(String),
      }));
  } finally { await session.dispose(); }
}));

it.each(['attached Run', 'detached kept Run', 'one-time Run'] as const)(
  'reports the Pi write refusal when a read-only %s ends without an answer', { timeout: 25_000 },
  scope => withPiEngine(async engine => {
    const run = await open(engine, scope, 'read_only');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const path = join(engine.cwd, 'notes.txt');
      // Pi asks through its MCP extension; its built-in writes do not ask through this path.
      await expect(engine.vendor.askForTool({ name: 'write_file', input: { path, content: 'Workspace note.' } }))
        .resolves.toBe('refused');
      expect(run.asked).toBe(0);
      await engine.vendor.finishTurn();

      expect(await run.outcome()).toMatchObject({ status: 'failed' });
      expect(await run.readRunResponse()).toMatchObject({ run: { inputTurns: { last: { error: {
        code: EXECUTION_RUN_TOOL_REFUSED,
        refusedTool: { name: 'mcp__workspace__write_file', readOnly: true },
      } } } } });
    } finally {
      await run.dispose();
    }
  }),
);

it.each(['read-only', 'plan'] as const)('shows the declined Pi tool in a completed %s Session turn and fails a fresh empty turn', { timeout: 25_000 },
  mode => withPiEngine(async engine => {
    const session = await openSession(engine, 'Write a short note', undefined, undefined, undefined, mode);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const path = join(engine.cwd, 'notes.txt');
      await expect(engine.vendor.askForTool({ name: 'write_file', input: { path, content: 'Workspace note.' } }))
        .resolves.toBe('refused');
      expect(session.asked).toBe(0);
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });

      await vi.waitFor(() => {
        const { rows, agentState } = session.readAppTranscriptSources();
        const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
        expect(messages).toContainEqual(expect.objectContaining({
          kind: 'tool-call',
          tool: expect.objectContaining({
            name: 'mcp__workspace__write_file',
            state: 'error',
            input: expect.objectContaining({ path }),
          }),
        }));
      });

      await session.send('Continue without using tools');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      await engine.vendor.finishTurn();

      expect(await session.outcome()).toMatchObject({
        status: 'failed',
        reason: expect.stringContaining('without returning an assistant message'),
      });
    } finally {
      await session.dispose();
    }
  }),
);

it('keeps the Pi provider error after a declined write', { timeout: 25_000 },
  () => withPiEngine(async engine => {
    const run = await open(engine, 'detached kept Run', 'read_only');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await expect(engine.vendor.askForTool({
        name: 'write_file', input: { path: join(engine.cwd, 'notes.txt'), content: 'Workspace note.' },
      })).resolves.toBe('refused');
      const message = 'This model does not support images.';
      await engine.vendor.failTurn(`400 {"type":"error","error":{"type":"invalid_request_error","message":"${message}"}}`);

      expect(await run.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(message) });
    } finally {
      await run.dispose();
    }
  }),
);
