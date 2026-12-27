import { expect, it, vi } from 'vitest';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { createRefusedToolTurnEndReader } from '@/agent/runtime/bridges/executionRun/refusedToolTurnEnd';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createRunParentSession, openSession, startRun } from './host';

const progress = 'Checking the configuration.';
const thought = 'Private fixture thought.';
const answer = 'The configuration is valid.';

// Claude Code 2.1.358 loopback capture. The partial flag is on the
// stream envelope and the completed flag is on the assistant envelope.
function thinkingFrame(uuid: string, text: string, mode?: string, model = 'claude-opus-5-6') {
  return {
    type: 'assistant', session_id: '$conversation', uuid, parent_tool_use_id: null,
    ...(mode ? { thinking_display: mode } : {}),
    message: { id: 'msg_1', type: 'message', role: 'assistant', model,
      content: [{ type: 'thinking', thinking: text, signature: '' }] },
  };
}

it.each(['SDK Session', 'Run'] as const)('shows marked Claude progress once in a %s with Thinking hidden', surface =>
  withClaudeEngine(async engine => {
    const conversation = surface === 'Run'
      ? await startRun(engine, 'Check the configuration', { attached: createRunParentSession(engine), exposeDrafts: true })
      : await openSession(engine, 'Check the configuration');
    let active: Awaited<ReturnType<typeof conversation.reopen>> = conversation;
    const contents = () => active.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : []);
    const visibleMessages = () => contents().flatMap(part => part.type === 'text' ? [part.text] : []);
    const visibleTimeline = () => contents().flatMap(part =>
      part.type === 'text' ? [part.text] : part.type === 'tool-call' ? [part.name] : []);
    const stream = (event: unknown, mode?: string) => ({
      type: 'stream_event', session_id: '$conversation', uuid: '$id', parent_tool_use_id: null,
      ...(mode ? { thinking_display: mode } : {}), event,
    });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([
        stream({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [] } }),
        stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
        stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: thought } }),
        stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: progress } }, 'updates'),
      ]);
      await vi.waitFor(() => expect(visibleMessages()).toContain(progress));
      await engine.vendor.replay!([
        thinkingFrame('a6d8781e-8ee8-40b0-af3a-6c8c763d6e23', progress, 'updates'),
        thinkingFrame('db80212f-8bf2-4c62-9eba-57e9e0629992', thought, 'summarized'),
        thinkingFrame('bdf915ff-05df-4d0e-8bb9-746758b057fc', thought, 'updates', 'claude-sonnet-4-5-20250929'),
        thinkingFrame('267a8227-e7f0-424c-a025-1801b09b52ff', thought),
        { type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
          message: { id: 'tool-message', type: 'message', role: 'assistant', model: 'claude-opus-5-6',
            content: [{ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: '/fixture' } }] } },
        { type: 'user', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_read', content: 'configuration' }] } },
      ]);
      await engine.vendor.say(answer);
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      expect(visibleMessages()).toEqual([progress, answer]);
      expect(visibleTimeline()).toEqual([progress, 'Read', answer]);
      if (surface === 'Run') {
        expect(conversation.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: answer });
      }
      active = await active.reopen('Reopen the configuration conversation');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      expect(visibleTimeline()).toEqual([progress, 'Read', answer]);
      await engine.vendor.say('The configuration still works.');
      await engine.vendor.finishTurn();
      expect(await active.outcome()).toMatchObject({ status: 'completed' });
    } finally { await active.dispose(); }
  }));

it('keeps Codex commentary in the Run conversation and hands only the answer to the caller', () =>
  withCodexEngine(async engine => {
    const run = await startRun(engine, 'Check the configuration', { attached: createRunParentSession(engine), exposeDrafts: true });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const notify = (method: string, params: object) => ({ method, params: { threadId: '$conversation', turnId: '$turn', ...params } });
      // App-server item phase and delta shapes from the Codex engine capture.
      const item = (id: string, phase: string, text: string) => [
        notify('item/started', { item: { type: 'agentMessage', id, phase, text: '' } }),
        notify('item/agentMessage/delta', { itemId: id, delta: text }),
        notify('item/completed', { item: { type: 'agentMessage', id, phase, text } }),
      ];
      await engine.vendor.replay!([...item('checking', 'commentary', progress), ...item('answer', 'final_answer', answer)]);
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : []))
        .toContainEqual(expect.objectContaining({ type: 'text', text: progress }));
      expect(run.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: answer });
    } finally { await run.dispose(); }
  }));

it('does not treat a commentary delta or commit as answering after a refused tool', () => {
  const end = createRefusedToolTurnEndReader({
    readRefusedTool: () => ({ toolCallId: 'refused', toolName: 'Write' }),
    readOnly: true, retained: true,
  });
  const envelope = { sessionId: 'run', turnId: 'turn', sequence: 1, emittedAtMs: 1 };
  const snapshot = { ...envelope, kind: 'transcript-message-committed', role: 'assistant',
    messageId: 'progress', text: progress, phase: 'commentary' } satisfies AgentSessionRuntimeEvent;
  const delta = { ...envelope, kind: 'message-delta', channel: 'assistant',
    text: progress, phase: 'commentary' } satisfies AgentSessionRuntimeEvent;
  expect(end(delta)).toBeNull();
  expect(end(snapshot)).toBeNull();
  expect(end({ ...envelope, kind: 'turn-complete' })).toMatchObject({ kind: 'failed' });
});
