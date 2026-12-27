import { expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { withGrokEngine } from './acp';
import { createRunParentSession, openSession, startRun, withRuntimeObserver } from './host';

const completeBackgroundReply = (promptId: string, sessionId = '$conversation') => ({
  method: '_x.ai/session_notification',
  params: { sessionId, update: { sessionUpdate: 'turn_completed', prompt_id: promptId, stop_reason: 'end_turn',
    usage: { inputTokens: 34928, outputTokens: 219, cachedReadTokens: 34688, cacheCreationTokens: 0 }, elapsed_ms: 4520 } },
});

const chunk = (promptId: string, text: string, sessionId = '$conversation') => ({ method: 'session/update', params: {
  sessionId, _meta: { promptId, turnStartMs: 1000 },
  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
} });

it('shows Grok background replies independently of foreground answers in the Session', () => withGrokEngine(async engine => {
  const conversation = await openSession(engine, 'Start background work');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // Recorded Grok ACP frames: the original RPC ends ahead of the task-completed reply.
    await engine.vendor.replay!([
      chunk('prompt:p1:original', 'Work started'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
      chunk('task-completed-2', 'Background '),
      chunk('task-completed-2', 'work finished'),
    ]);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      expect(conversation.shown().includes('Background work finished')).toBe(true);
    }, { timeout: 5_000 });
    const reportStates = () => conversation.readTranscriptSources().rows
      .filter(row => row.role === 'agent' && row.content.some(content => content.type === 'text' && content.text === 'Background work finished'))
      .map(row => row.meta?.happierStreamSegmentV1?.segmentState);
    expect(reportStates().at(-1)).toBe('streaming');
    await conversation.send('Next question');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    await engine.vendor.replay!([
      chunk('prompt:p2:next', 'The next '),
      chunk('task-completed-3', 'Another task finished'),
      chunk('task-completed-4', 'Foreign conversation text', 'another-conversation'),
      completeBackgroundReply('task-completed-3', 'another-conversation'),
      completeBackgroundReply('task-completed-2'),
      chunk('prompt:p2:next', 'answer'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      expect(conversation.shown().includes('The next answer')).toBe(true);
      expect(conversation.shown().includes('Another task finished')).toBe(true);
    }, { timeout: 5_000 });
    expect(conversation.shown()).not.toContain('Foreign conversation text');
    await vi.waitFor(() => expect(reportStates().at(-1)).toBe('complete'), { timeout: 15_000 });
    const otherReport = conversation.readTranscriptSources().rows.find(row => row.role === 'agent'
      && row.content.some(content => content.type === 'text' && content.text === 'Another task finished'));
    expect(otherReport?.meta?.happierStreamSegmentV1?.segmentState).toBe('streaming');
  } finally { await conversation.dispose(); }
}));

it('receives the finished Grok background reply without adding it to the kept Run answer', () => withGrokEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const run = await startRun(withRuntimeObserver(engine, event => { events.push(event); }), 'Start background work');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.replay!([
      chunk('prompt:p1:original', 'Work started'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
      chunk('task-completed-2', 'The'),
      chunk('task-completed-2', ' background'),
      completeBackgroundReply('task-completed-2'),
    ]);
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    expect(run.shown()).toContain('Work started');
    expect(run.shown()).not.toContain('The background');
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'transcript-message-committed', messageId: 'task-completed-2', text: 'The background',
    })));
  } finally { await run.dispose(); }
}));

it.each(['detached', 'attached'] as const)('keeps %s Run answers whole when a report arrives halfway through, including after reopening', (scope) => withGrokEngine(async engine => {
  const parent = scope === 'attached' ? createRunParentSession(engine) : undefined;
  const commits = parent && vi.spyOn(parent.session, 'enqueueAgentMessageCommitted');
  const run = await startRun(engine, 'Start background work', parent && { attached: parent });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.replay!([
      chunk('prompt:p1:original', 'Work started'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await run.send('Next question');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    await engine.vendor.replay!([
      chunk('prompt:p2:next', 'The next '),
      chunk('task-completed-2', 'Background work finished'),
      completeBackgroundReply('task-completed-2'),
      chunk('prompt:p2:next', 'answer'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    const state = run.readRun();
    expect(state?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'The next answer' });
    if (commits) {
      expect(commits.mock.calls.filter(([, body]) => body.type === 'message' && body.message === 'Background work finished'))
        .toEqual([[expect.any(String), expect.objectContaining({ sidechainId: state?.sidechainId }), expect.any(Object)]]);
    }

    const reopened = await run.reopenAfterHostExit('Question after reopening');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(3), { timeout: 15_000 });
      expect(engine.vendor.prompts[2]?.resumed).toBe(engine.vendor.prompts[0]?.conversation);
      await engine.vendor.replay!([
        chunk('prompt:p3:reopened', 'The reopened '),
        chunk('task-completed-3', 'Another task finished'),
        completeBackgroundReply('task-completed-3'),
        chunk('prompt:p3:reopened', 'answer'),
        { id: '$prompt', result: { stopReason: 'end_turn' } },
      ]);
      expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
      expect(reopened.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'The reopened answer' });
      if (commits) {
        expect(commits.mock.calls.flatMap(([, body]) => body.type === 'message' && body.sidechainId === state?.sidechainId
          && ['Background work finished', 'Another task finished'].includes(body.message) ? [body.message] : []))
          .toEqual(['Background work finished', 'Another task finished']);
      }
    } finally { await reopened.dispose(); }
  } finally { await run.dispose(); }
}));

it.each(['detached', 'attached'] as const)('keeps a late report out of the %s one-task Run form answer', (scope) => withGrokEngine(async engine => {
  const parent = scope === 'attached' ? createRunParentSession(engine) : undefined;
  const commits = parent && vi.spyOn(parent.session, 'enqueueAgentMessageCommitted');
  const run = await startRun(engine, 'Return the form', { attached: parent, bounded: true, notifyParentOnCompletion: false, resultContract: {
    kind: 'json', schema: { type: 'object', properties: { changed: { type: 'boolean' } }, required: ['changed'] },
  } });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.replay!([
      chunk('prompt:p1:original', '{"changed":'),
      chunk('task-completed-2', 'Background work finished'),
      completeBackgroundReply('task-completed-2'),
      chunk('prompt:p1:original', 'true}'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    const state = run.readRun();
    expect(state?.inputTurns?.last?.result).toEqual({ kind: 'json', value: { changed: true } });
    if (commits) {
      expect(commits.mock.calls.filter(([, body]) => body.type === 'message' && body.message === 'Background work finished'))
        .toEqual([[expect.any(String), expect.objectContaining({ sidechainId: state?.sidechainId }), expect.any(Object)]]);
    }
  } finally { await run.dispose(); }
}));
