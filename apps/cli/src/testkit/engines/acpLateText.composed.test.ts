import { expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { withCodeBuddyEngine, withGeminiEngine, withGrokEngine } from './acp';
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

const lateCloseReply = (stopReason: 'cancelled' | 'end_turn') => ({ id: '$prompt', result: { stopReason } });
const lateCloseUpdate = (sessionUpdate: 'agent_message_chunk' | 'tool_call_update', text: string) => ({
  method: 'session/update', params: { sessionId: '$conversation', update: sessionUpdate === 'agent_message_chunk'
    ? { sessionUpdate, content: { type: 'text', text } }
    : { sessionUpdate, toolCallId: 'late-close-tool', status: text } },
});

const lateCloseRecordings = [
  { agent: 'Gemini', engine: withGeminiEngine, stop: lateCloseUpdate('tool_call_update', 'completed') },
  { agent: 'CodeBuddy', engine: withCodeBuddyEngine, stop: lateCloseUpdate('tool_call_update', 'failed') },
] as const;

for (const { agent, engine, stop } of lateCloseRecordings) {
  it.each([{ surface: 'Session', open: openSession }, { surface: 'kept Run', open: startRun }])(
    `shows ${agent === 'CodeBuddy' ? 'the empty-answer notice' : 'the next answer'} after a slow ${agent} stop in a $surface`,
    async ({ open }) => {
      const stoppedReply = Promise.withResolvers<(confirmRead?: boolean) => Promise<void>>();
      await engine(async fixture => {
        const { vendor } = fixture;
        const conversation = await open(fixture, 'First question');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
          await vendor.replay!([
            lateCloseUpdate('agent_message_chunk', 'LATEA'),
            lateCloseUpdate('tool_call_update', 'pending'),
          ]);
          await vendor.replay!(agent === 'CodeBuddy' ? [
            lateCloseUpdate('agent_message_chunk', 'LATEOLD'),
            lateCloseReply('end_turn'),
          ] : [
            stop,
            lateCloseUpdate('agent_message_chunk', 'LATEOLD'),
            lateCloseReply('cancelled'),
          ], true);
          const replacement = conversation.sendWhileBusy('Next question', 'stop and send');
          void replacement.catch(() => undefined);
          const releaseStoppedReply = await stoppedReply.promise;
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 7_000 });
          if (agent === 'CodeBuddy') {
            const prompt = vendor.captureAcpPrompt();
            await vendor.replay!([lateCloseReply('end_turn')]);
            await releaseStoppedReply(false);
            prompt.notify('session/update', lateCloseUpdate('agent_message_chunk', 'Late answer').params.update);
            await replacement;
            await vi.waitFor(() => expect(conversation.shown()).toContain('The agent finished without returning an answer.'), { timeout: 5_000 });
          } else {
            await vendor.replay!([
              lateCloseUpdate('agent_message_chunk', 'Next answer'),
              lateCloseReply('end_turn'),
            ]);
            await replacement;
            await vi.waitFor(() => expect(conversation.shown()).toContain('Next answer'), { timeout: 5_000 });
            await releaseStoppedReply();
          }
          expect(conversation.shown()).not.toContain('LATEOLD');
        } finally {
          await conversation.dispose();
        }
      }, stoppedReply.resolve);
    },
  );

  it.each([{ surface: 'Session', open: openSession }, { surface: 'kept Run', open: startRun }])(
    `drops old ${agent} words when stop closes before the next prompt in a $surface`,
    async ({ open }) => {
      const stoppedReply = Promise.withResolvers<() => Promise<void>>();
      await engine(async fixture => {
        const { vendor } = fixture;
        const conversation = await open(fixture, 'First question');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
          await vendor.replay!([
            lateCloseUpdate('agent_message_chunk', 'LATEA'),
            lateCloseUpdate('tool_call_update', 'pending'),
          ]);
          await vendor.replay!([
            stop,
            lateCloseUpdate('agent_message_chunk', 'LATEOLD'),
            lateCloseReply('cancelled'),
          ], true);
          const firstStop = conversation.stop();
          const secondStop = conversation.stop();
          const releaseStoppedReply = await stoppedReply.promise;
          await releaseStoppedReply();
          await Promise.all([firstStop, secondStop]);
          await conversation.send('Next question');
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
          await vendor.replay!([lateCloseUpdate('agent_message_chunk', 'Next answer'), lateCloseReply('end_turn')]);
          await vi.waitFor(() => expect(conversation.shown()).toContain('Next answer'));
          expect(conversation.shown()).not.toContain('LATEOLD');
        } finally {
          await conversation.dispose();
        }
      }, stoppedReply.resolve);
    },
  );
}

it.each([{ surface: 'Session', open: openSession }, { surface: 'kept Run', open: startRun }])(
  'keeps the start of a Gemini answer that streams across the old cancelled reply in a $surface',
  async ({ open }) => {
    const stoppedReply = Promise.withResolvers<() => Promise<void>>();
    await withGeminiEngine(async fixture => {
      const { vendor } = fixture;
      const conversation = await open(fixture, 'First question');
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        await vendor.replay!([
          lateCloseUpdate('agent_message_chunk', 'Checking first'),
          { method: 'session/update', params: { sessionId: '$conversation', update: {
            sessionUpdate: 'tool_call', toolCallId: 'late-close-tool', title: 'Run command', kind: 'execute', status: 'pending',
          } } },
        ]);
        await vi.waitFor(() => expect(conversation.shown()).toContain('late-close-tool'));
        await vendor.replay!([
          lateCloseUpdate('tool_call_update', 'completed'),
          lateCloseReply('cancelled'),
        ], true);
        const replacement = conversation.sendWhileBusy('Next question', 'stop and send');
        void replacement.catch(() => undefined);
        const releaseStoppedReply = await stoppedReply.promise;
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 7_000 });
        // Extend the recorded successor answer past the stopped prompt's reply.
        await vendor.replay!([lateCloseUpdate('agent_message_chunk', 'The answer starts here')]);
        await releaseStoppedReply();
        await vendor.replay!([
          lateCloseUpdate('agent_message_chunk', ' and keeps going.'),
          lateCloseReply('end_turn'),
        ]);
        await replacement;
        await vi.waitFor(() => expect(conversation.shown()).toContain('and keeps going.'));
        expect(conversation.shown()).toContain('The answer starts here and keeps going.');
      } finally {
        await conversation.dispose();
      }
    }, stoppedReply.resolve);
  },
);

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
