import { isAsyncSubAgentLaunchToolResult } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isGenericSubAgentToolName, readSubAgentToolSidechainId } from '@happier-dev/protocol/tools/v2';

import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { resolveToolStatusIndicatorKind } from '@happier-dev/session-core/tools';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import { canonicalizeToolNameV2 } from '@/agent/tools/normalization';

import { withGrokEngine, withKiroEngine, withVersionedKimiEngine } from './acp';
import { createRunParentSession, openSession, startRun, withRuntimeObserver } from './host';

const parentText = 'The parent answer';
const message = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

function foreground(events: readonly AgentMessage[]): string {
  return events.flatMap(event => event.type === 'model-output' ? [event.textDelta ?? event.fullText ?? ''] : []).join('');
}

function expectChild(shown: string, events: AgentMessage[], surface: 'Session' | 'Run', text: string, providerId: string): string {
  if (surface === 'Run') {
    const launch = events.find(event => event.type === 'tool-call' && event.callId === providerId);
    expect(launch).toMatchObject({ type: 'tool-call', toolName: 'SubAgent', args: { sidechainId: expect.any(String) } });
    const chunk = events.find(event => event.type === 'native-subagent-chunk' && event.text === text);
    expect(chunk).toMatchObject({ launchToolCallId: (launch as { args: { sidechainId: string } }).args.sidechainId });
    if (chunk?.type !== 'native-subagent-chunk') throw new Error('Child text was not emitted');
    return chunk.launchToolCallId;
  }
  const rows = JSON.parse(shown).filter(Array.isArray).map((row: unknown[]) => row[1]).filter(Boolean);
  const child = rows.find((row: { message?: string }) => row.message === text);
  expect(child).toMatchObject({ type: 'message', sidechainId: expect.any(String) });
  expect(rows).toContainEqual(expect.objectContaining({ type: 'tool-call', name: 'SubAgent',
    input: expect.objectContaining({ sidechainId: child.sidechainId }) }));
  expect(rows).toContainEqual(expect.objectContaining({ type: 'message', message: parentText }));
  expect(rows.find((row: { message?: string }) => row.message === parentText)?.sidechainId).toBeFalsy();
  return child.sidechainId;
}

describe.each(['Session', 'Run'] as const)('ACP children in a %s', surface => {
  it('keeps Grok child text on its sidechain and answers a registered child permission', async () => {
    await withGrokEngine(async engine => {
      const { vendor } = engine;
      const events: AgentMessage[] = [];
      const conversation = surface === 'Session' ? await openSession(engine, 'First message')
        : await startRun(engine, 'First message', { observeMessage: event => { events.push(event); } });
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        const acp = vendor.acp!;
        // Recorded with the real program: the lifecycle is on a vendor notification,
        // while standard ACP text is sent under child_session_id.
        const child = 'subagent-1';
        const childText = "I'll list the current folder and reply with the file names only.";
        const request = { sessionId: child,
          toolCall: { toolCallId: 'child-tool', title: 'Run printf', kind: 'execute', rawInput: { command: 'printf child' } },
          options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] };
        // The audit's F26 uses standard ACP permission on the child's ID.
        expect(await acp.requestPermission(request)).toBe('refused');
        expect(conversation.asked).toBe(0);
        const foreignText = 'Unrelated conversation';
        acp.notify('session/update', message(foreignText), child);
        acp.notify('_x.ai/session_notification', { sessionUpdate: 'subagent_spawned', subagent_id: child,
          child_session_id: child, parent_session_id: vendor.prompts[0]!.conversation,
          subagent_type: 'general-purpose', description: 'List folder files' });
        acp.notify('session/update', message(childText), child);
        await vendor.say(parentText);
        await vi.waitFor(() => expect(surface === 'Session' ? conversation.shown() : foreground(events)).toContain(parentText), { timeout: 5_000 });
        const permission = acp.requestPermission(request);
        await expect(Promise.race([permission, conversation.answer('approved').then(() => permission)])).resolves.toBe('allowed');
        acp.notify('_x.ai/session_notification', { sessionUpdate: 'subagent_finished', subagent_id: child,
          child_session_id: child, status: 'completed' });
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        const shown = conversation.shown();
        expectChild(shown, events, surface, childText, child);
        expect(shown).not.toContain(foreignText);
        expect(foreground(events)).not.toContain(foreignText);
        expect(foreground(events)).not.toContain(childText);
      } finally {
        await conversation.dispose();
      }
    });
  });

  it('keeps two Kiro children distinct when their chunks carry the parent conversation ID', async () => {
    await withKiroEngine(async engine => {
      const { vendor } = engine;
      const events: AgentMessage[] = [];
      const conversation = surface === 'Session' ? await openSession(engine, 'First message')
        : await startRun(engine, 'First message', { observeMessage: event => { events.push(event); } });
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        const acp = vendor.acp!;
        // Recorded with the real program. Each subtask ID differs from its tool call ID.
        const first = { id: 'invoke_subagent_tooluse_2NMymmwiK17KB0YUNtZgLP',
          alias: '00000000-0000-4000-9000-000000000004', text: "'ll read the package.json file from" };
        const second = { id: 'invoke_subagent_tooluse_1DMwxJSARi2dusfsSZGm1O',
          alias: '00000000-0000-4000-9000-000000000005', text: "I'll read the tsconfig.json" };
        for (const child of [first, second]) {
          acp.notify('session/update', { sessionUpdate: 'tool_call', toolCallId: child.id,
            title: 'Sub-agent: general-task-execution', kind: 'other', status: 'pending',
            rawInput: { name: 'general-task-execution' },
            _meta: { kiro: { kind: 'agent-subtask', agentSubtaskId: child.alias } } });
        }
        for (const child of [first, second]) {
          acp.notify('session/update', { ...message(child.text),
            _meta: { kiro: { agentSubtaskId: child.alias } } });
        }
        await vendor.say(parentText);
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        const shown = conversation.shown();
        expect(shown).toContain(parentText);
        expect(foreground(events)).not.toContain(first.text);
        expect(foreground(events)).not.toContain(second.text);
        // A child's text is stored on its own, not by the end of the parent's turn.
        await vi.waitFor(() => {
          const stored = conversation.shown();
          const firstSidechain = expectChild(stored, events, surface, first.text, first.id);
          const secondSidechain = expectChild(stored, events, surface, second.text, second.id);
          expect(firstSidechain).not.toBe(secondSidechain);
        }, { timeout: 5_000 });
      } finally {
        await conversation.dispose();
      }
    });
  });
});

describe.each(['Session', 'Run'] as const)('%s helper after the foreground answer', surface => {
  it.each([
    { terminal: 'completed', status: 'completed', acknowledgementFirst: false },
    { terminal: 'killed', status: 'cancelled', acknowledgementFirst: true },
    { terminal: 'failed', status: 'failed', acknowledgementFirst: false },
  ] as const)('settles the original Kimi launch only after the detached task is $terminal', async scenario => {
    await withVersionedKimiEngine('2.11.1')(async engine => {
      const { vendor } = engine;
      const events: Parameters<Parameters<typeof withRuntimeObserver>[1]>[0][] = [];
      const watched = withRuntimeObserver(engine, event => { events.push(event); });
      const conversation = await (surface === 'Session' ? openSession : startRun)(watched, 'First message');
      const taskId = 'agent-xlc2w4fa';
      const nativeCallId = 'toolu_yichjhp7n1';
      const launchId = `0:${nativeCallId}`;
      const input = { description: 'Look it up', run_in_background: true };
      const shell = { taskId: 'bash-er24i4co', description: 'Tick', kind: 'process', detached: true,
        parentToolCallId: 'toolu_x81u0f2y7n', status: 'running' };
      const helper = { taskId, description: input.description, kind: 'agent', detached: true,
        agentId: 'agent-0', parentToolCallId: nativeCallId, status: 'running' };
      const launchAcknowledgement = [{ type: 'text', text: `task_id: ${taskId}
status: running
agent_id: agent-0
actual_subagent_type: coder
automatic_notification: true

description: Look it up` }];
      const result = () => events.find(event => event.kind === 'tool-result' && event.toolCallId === launchId
        && !isAsyncSubAgentLaunchToolResult(event.output));
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        const path = join(engine.env!.KIMI_CODE_HOME!, 'sessions', 'workspace', vendor.prompts[0]!.conversation,
          'agents', 'main', 'wire.jsonl');
        const write = (...rows: object[]) => appendFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
        const shellInput = { command: 'for i in $(seq 1 36); do echo x >> parent-tick; sleep 0.5; done',
          description: shell.description, run_in_background: true };
        const shellCallId = `0:${shell.parentToolCallId}`;
        vendor.acp!.notify('session/update', { sessionUpdate: 'tool_call', toolCallId: shellCallId,
          title: 'Bash', kind: 'execute', status: 'pending', rawInput: shellInput });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          kind: 'tool-call', toolCallId: shellCallId,
        })), { timeout: 5_000 });
        write(
          { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', turnId: '0',
            uuid: '08c9ece4-4b32-4ca8-a4ef-ba95a57ec17e', toolCallId: shell.parentToolCallId, name: 'Bash', args: shellInput } },
          { type: 'task.started', agentId: 'main', info: shell },
        );
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          kind: 'provider-continuation-registered', continuationId: shell.taskId, parentToolCallId: shellCallId,
        })), { timeout: 5_000 });
        write(
          { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', turnId: '0',
            uuid: 'tool-uuid', toolCallId: nativeCallId, name: 'Agent', args: input } },
          { type: 'subagent.spawned', subagentId: 'agent-0', parentAgentId: 'main', parentToolCallId: nativeCallId,
            description: input.description, runInBackground: true, taskId },
          { type: 'subagent.started', subagentId: 'agent-0' },
        );
        const writeLaunch = () => write(
          { type: 'task.started', agentId: 'main', info: helper },
          { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result',
            parentUuid: 'tool-uuid', toolCallId: nativeCallId, result: { output: launchAcknowledgement, isError: false } } },
        );
        if (!scenario.acknowledgementFirst) writeLaunch();
        vendor.acp!.notify('session/update', { sessionUpdate: 'tool_call', toolCallId: launchId,
          title: 'Agent', kind: 'other', status: 'pending', content: [{ type: 'content', content: { type: 'text', text: '' } }] });
        vendor.acp!.notify('session/update', { sessionUpdate: 'tool_call_update', toolCallId: launchId,
          title: input.description, kind: 'other', status: 'in_progress', rawInput: input });
        vendor.acp!.notify('session/update', { sessionUpdate: 'tool_call_update', toolCallId: launchId,
          status: 'completed', rawOutput: launchAcknowledgement, content: launchAcknowledgement.map(content => ({ type: 'content', content })) });
        if (scenario.acknowledgementFirst) {
          await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
            kind: 'tool-call', toolName: 'SubAgent', toolCallId: launchId,
          })), { timeout: 5_000 });
          writeLaunch();
        }
        await vendor.say('SAYMAIN3.');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.shown()).toContain('SAYMAIN3.');
        const helperRows = events.flatMap(event => {
          if (event.kind !== 'tool-call') return [];
          const name = canonicalizeToolNameV2({ protocol: 'acp', toolName: event.toolName });
          return isGenericSubAgentToolName(name) && readSubAgentToolSidechainId({ id: event.toolCallId, input: event.input }, name) ? [event.toolCallId] : [];
        });
        expect([...new Set(helperRows)]).toEqual([launchId]);
        expect(result()).toBeUndefined();
        if (surface === 'Session') await expect(conversation.stop()).resolves.toBeUndefined();
        else await expect(conversation.stop()).rejects.toThrow();
        expect(vendor.stops).toBe(0);
        write({ type: 'task.terminated', agentId: 'main', info: { ...helper, status: scenario.terminal } });
        await vi.waitFor(() => expect(result()).toMatchObject({
          output: expect.objectContaining({ status: scenario.status }),
        }), { timeout: 5_000 });
        await conversation.send('Second message');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
        await vendor.say('Second answer');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.shown()).toContain('Second answer');
      } finally {
        await conversation.dispose();
      }
    });
  });
});

describe.each(['Session', 'Run'] as const)('Grok helper in a %s after the foreground answer', surface => {
  it.each(['finished', 'process exits'] as const)('keeps the helper row running until the vendor %s', async end => {
    await withGrokEngine(async engine => {
      const { vendor } = engine;
      const events: Parameters<Parameters<typeof withRuntimeObserver>[1]>[0][] = [];
      const watched = withRuntimeObserver(engine, event => { events.push(event); });
      const conversation = await (surface === 'Session' ? openSession : startRun)(watched, 'First message');
      const child = '6ed28395-ed3d-44fd-9574-2bdd7538c886';
      const lifecycle = (update: object) => ({ method: '_x.ai/session_notification',
        params: { sessionId: '$conversation', update } });
      const chunk = (sessionId: string, text: string) => ({ method: 'session/update',
        params: { sessionId, update: message(text) } });
      const result = () => events.find(event => event.kind === 'tool-result' && event.toolCallId === child);
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        // The F4 recording sends typed child lifecycle outside the foreground prompt.
        await vendor.replay!([
          lifecycle({ sessionUpdate: 'subagent_spawned', subagent_id: child, child_session_id: child,
            parent_session_id: '$conversation', subagent_type: 'general-purpose', description: 'Look it up' }),
          chunk('$conversation', parentText),
          { id: '$prompt', result: { stopReason: 'end_turn' } },
          chunk(child, 'Still working on the helper task.'),
        ]);
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        expect(conversation.shown()).toContain(parentText);
        expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-call', toolCallId: child, toolName: 'SubAgent' }));
        expect(result()).toBeUndefined();
        if (surface === 'Session') await expect(conversation.stop()).resolves.toBeUndefined();
        else await expect(conversation.stop()).rejects.toThrow();
        expect(vendor.stops).toBe(0);
        expect(result()).toBeUndefined();

        await conversation.send('Second message');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
        if (end === 'process exits') {
          vendor.exitProgram();
          await vi.waitFor(() => expect(events).toContainEqual(
            expect.objectContaining({ kind: 'runtime-ended', cause: 'processExited' })), { timeout: 5_000 });
        } else {
          await vendor.replay!([lifecycle({ sessionUpdate: 'subagent_finished', subagent_id: child,
            child_session_id: child, status: 'completed', will_wake: false }),
          chunk('$conversation', 'Second answer'), { id: '$prompt', result: { stopReason: 'end_turn' } }]);
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
          expect(conversation.shown()).toContain('Second answer');
          await vi.waitFor(() => expect(result()).toMatchObject({ isError: false }), { timeout: 5_000 });
        }
        expect(events.some(event => event.kind === 'runtime-activity-snapshot' && event.state === 'active')).toBe(false);
      } finally {
        await conversation.dispose();
      }
    });
  });
});

describe.each(['Session', 'Run'] as const)('Kimi background launch in a %s', surface => {
  it.each(['completed', 'failed', 'process exit', 'Stop'] as const)('keeps the late-refined launch open until %s', async end => {
    await withVersionedKimiEngine('2.11.1')(async engine => {
      const { vendor } = engine;
      const session = surface === 'Session' ? await openSession(engine, 'First message') : null;
      const run = surface === 'Run' ? await startRun(engine, 'First message', { attached: createRunParentSession(engine) }) : null;
      const conversation = (session ?? run)!;
      const nativeCallId = 'toolu_b994u1fmpx';
      const launchId = `0:${nativeCallId}`;
      const input = { description: 'Look it up', prompt: 'CHILDTASK say the word', run_in_background: true };
      const helper = { taskId: 'agent-xlc2w4fa', description: input.description, kind: 'agent', detached: true,
        agentId: 'agent-0', parentToolCallId: nativeCallId, status: 'running' };
      const status = () => {
        const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
        const state = createReducer();
        const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
        const cards = sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
        const id = sidechainId ? namespaceSidechainCallId({ sidechainId, toolCallId: launchId }) : launchId;
        const card = cards.find(card => card.kind === 'tool-call' && card.tool.id === id);
        return card?.kind === 'tool-call' ? resolveToolStatusIndicatorKind(card.tool) : undefined;
      };
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        const prompt = vendor.captureAcpPrompt!();
        const path = join(engine.env!.KIMI_CODE_HOME!, 'sessions', 'workspace', vendor.prompts[0]!.conversation,
          'agents', 'main', 'wire.jsonl');
        const write = (...rows: object[]) => appendFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
        const content = (text: string) => [{ type: 'content', content: { type: 'text', text } }];
        const acp = vendor.acp!;
        const update = (frame: object) => acp.notify('session/update', { toolCallId: launchId, ...frame });
        // Kimi 2.11.1 sends a pending row, a text-only update, and then the typed launch input.
        update({ sessionUpdate: 'tool_call', title: 'Agent', kind: 'other', status: 'pending', content: content('') });
        update({ sessionUpdate: 'tool_call_update', status: 'in_progress', content: content(JSON.stringify(input)) });
        write(
          { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', turnId: '0',
            uuid: 'tool-uuid', toolCallId: nativeCallId, name: 'Agent', args: input } },
          { type: 'subagent.spawned', subagentId: 'agent-0', parentAgentId: 'main', parentToolCallId: nativeCallId,
            description: input.description, runInBackground: true, taskId: helper.taskId },
          { type: 'subagent.started', subagentId: 'agent-0' },
          { type: 'task.started', agentId: 'main', info: helper },
        );
        update({ sessionUpdate: 'tool_call_update', title: 'Launching background coder agent: Look it up',
          kind: 'other', status: 'in_progress', rawInput: input, content: content(JSON.stringify(input)) });
        await vendor.say('SAYMSGAANSWER.');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        await vi.waitFor(() => expect(status()).toBe('running'));

        await conversation.send('Second message');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
        await vendor.say('Second answer');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(status()).toBe('running');

        if (end === 'process exit') prompt.exitProgram();
        else if (end === 'Stop') {
          if (session) expect(await session.stopSession()).toEqual({ status: 'requested' });
          else await run!.stopRun();
        } else write({ type: 'task.terminated', agentId: 'main', info: { ...helper, status: end } });
        await vi.waitFor(() => expect(status()).toBe(end === 'completed' ? 'completed'
          : end === 'Stop' ? 'stopped' : 'error'), { timeout: 5_000 });
      } finally {
        await conversation.dispose();
      }
    });
  });
});
