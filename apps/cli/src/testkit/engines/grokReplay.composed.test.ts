import { expect, it, vi } from 'vitest';

import { withGrokEngine } from './acp';
import { createRunParentSession, openSession, startRun, withRuntimeObserver, type EngineConversation } from './host';

const loadTimeoutMs = 60_000;
const row = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

function useControlledLoadClock(): () => void {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fakeSetTimeout = globalThis.setTimeout;
  const fakeClearTimeout = globalThis.clearTimeout;
  const virtualTimers = new Set<ReturnType<typeof setTimeout>>();
  // Process startup, exit and teardown still cross real stdio and use the real clock.
  vi.stubGlobal('setTimeout', (callback: () => void, delay?: number, ...args: unknown[]) => {
    if (delay !== loadTimeoutMs) return realSetTimeout(callback, delay, ...args);
    const timer = fakeSetTimeout(callback, delay, ...args);
    virtualTimers.add(timer);
    return timer;
  });
  vi.stubGlobal('clearTimeout', (timer: ReturnType<typeof setTimeout>) => {
    if (virtualTimers.delete(timer)) fakeClearTimeout(timer);
    else realClearTimeout(timer);
  });
  return () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
}

it('keeps the Grok draft when stopped after a retry notice and before any replacement', () =>
  withGrokEngine(async engine => {
    const { vendor } = engine;
    const draft = 'The first answer is unfinished.';
    let retryAttempt: number | undefined;
    const session = await openSession(withRuntimeObserver(engine, event => {
      if (event.kind === 'turn-progress') retryAttempt = event.retry?.attempt;
    }), 'Write a report');
    const answerText = () => session.readAppTranscriptSources().rows.flatMap(row =>
      row.role === 'agent' ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : [],
    ).join('');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say(draft);
      await vi.waitFor(() => expect(answerText()).toBe(draft));

      await vendor.acp!.notify('x.ai/session_notification', { sessionUpdate: 'retry_state', type: 'retrying', attempt: 1 });
      await vi.waitFor(() => expect(retryAttempt).toBe(1));
      await session.stop();

      expect(await session.outcome()).toMatchObject({ status: 'cancelled' });
      expect(answerText()).toBe(draft);
    } finally { await session.dispose(); }
  }));

for (const surface of ['Session', 'retained Run'] as const) {
  it.each(['replays history', 'stays silent', 'stalls after a row', 'exits during replay'] as const)(
    `reopens a Grok ${surface} when the Agent %s`,
    scenario => withGrokEngine(async engine => {
      const { vendor } = engine;
      const run = surface === 'retained Run' ? await startRun(engine, 'First message') : undefined;
      const first = run ?? await openSession(engine, 'First message');
      let reopened: EngineConversation | undefined;
      let restoreClock: (() => void) | undefined;
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 10_000 });
        await vendor.say('The first answer.');
        await vendor.finishTurn();
        expect(await first.outcome()).toMatchObject({ status: 'completed' });

        const loading = vendor.holdNextLoad();
        restoreClock = useControlledLoadClock();
        const opening = (run ? run.reopenAfterHostExit('Continue') : first.reopen('Continue')).then(conversation => {
          reopened = conversation;
          return conversation;
        });
        void opening.catch(() => undefined);
        const load = await loading;
        expect(load.method).toBe('session/load');
        expect(load.sessionId).toBe(vendor.prompts[0]!.conversation);

        if (scenario === 'stays silent') {
          await vi.advanceTimersByTimeAsync(loadTimeoutMs);
        } else {
          await vi.advanceTimersByTimeAsync(24_000);
          await load.update(row('An old answer. '));
          if (scenario === 'exits during replay') {
            load.exit();
          } else if (scenario === 'stalls after a row') {
            await vi.advanceTimersByTimeAsync(loadTimeoutMs - 1_000);
            // Only replay progress renews the wait. This reports usage while history is stalled.
            await load.update({ sessionUpdate: 'usage_update', used: 1, size: 2 });
            await vi.advanceTimersByTimeAsync(1_000);
          } else {
            await vi.advanceTimersByTimeAsync(24_000);
            await load.update(row('More of the old answer. '));
            await vi.advanceTimersByTimeAsync(42_000);
            load.finish();
          }
        }

        if (scenario === 'replays history') {
          const conversation = await opening;
          await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
            resumed: load.sessionId, conversation: load.sessionId,
          }), { timeout: 5_000 });
          await vendor.say('The next answer.');
          await vendor.finishTurn();
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        } else {
          const outcome = await opening.then(
            conversation => conversation.outcome(),
            (error: Error) => ({ status: 'failed', reason: error.message }),
          );
          expect(outcome.status).toBe('failed');
          if (scenario !== 'exits during replay') {
            expect(outcome.reason).toContain('Load session timeout after 60000ms');
          } else {
            expect(outcome.reason).toMatch(/closed|disconnect|exited|transport/i);
            expect(outcome.reason).not.toContain('Load session timeout');
          }
        }
      } finally {
        restoreClock?.();
        await reopened?.dispose();
        await first.dispose();
      }
    }), 30_000,
  );
}

it('keeps ACP load replay out of the reopened Run transcript', () => withGrokEngine(async engine => {
  const { vendor } = engine;
  const priorAnswer = 'The first answer is already saved.';
  const nextAnswer = 'The new answer after reopening.';
  const toolCallId = 'saved-file-read';
  const filePath = 'previous-file.txt';
  const toolOutput = 'The saved file contents.';
  const toolCall = {
    sessionUpdate: 'tool_call', toolCallId, title: 'Read', kind: 'read',
    status: 'in_progress', rawInput: { path: filePath },
  };
  const toolResult = { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: toolOutput };
  const run = await startRun(engine, 'Read the file', {
    attached: createRunParentSession(engine), exposeDrafts: true,
  });
  const readRows = (conversation: EngineConversation) => {
    const { rows, sidechainId } = conversation.readAppTranscriptSources();
    const messages = rows.flatMap(row => row.role === 'agent' && row.sidechainId === sidechainId ? row.content : []);
    const toolCalls = messages.flatMap(message => message.type === 'tool-call' && message.input?.path === filePath ? [message.id] : []);
    return {
      priorAnswers: messages.flatMap(message => message.type === 'text' && message.text.includes(priorAnswer) ? [message.text] : []),
      toolCalls,
      toolResults: messages.flatMap(message => message.type === 'tool-result'
        && toolCalls.includes(message.tool_use_id) ? [{ result: message.content, isError: message.is_error }] : []),
      nextAnswers: messages.flatMap(message => message.type === 'text' && message.text.includes(nextAnswer) ? [message.text] : []),
    };
  };
  let opening: ReturnType<typeof run.reopen> | undefined;
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 10_000 });
    await vendor.acp!.notify('session/update', toolCall);
    await vendor.acp!.notify('session/update', toolResult);
    await vendor.say(priorAnswer);
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });

    const priorRows = await vi.waitFor(() => {
      const rows = readRows(run);
      expect(rows.priorAnswers).toEqual([priorAnswer]);
      expect(rows.toolCalls).toHaveLength(1);
      expect(rows.toolResults).toEqual([{ result: expect.objectContaining({ output: toolOutput }), isError: false }]);
      return rows;
    }, { timeout: 5_000 });

    const loading = vendor.holdNextLoad();
    opening = run.reopen('Continue the work');
    void opening.catch(() => undefined);
    const load = await loading;
    try {
      expect(load.method).toBe('session/load');
      expect(load.sessionId).toBe(vendor.prompts[0]!.conversation);
      await load.update(row(priorAnswer));
      await load.update(toolCall);
      await load.update(toolResult);
    } finally { load.finish(); }

    const reopened = await opening;
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      resumed: load.sessionId, conversation: load.sessionId,
    }), { timeout: 5_000 });
    expect(readRows(reopened)).toEqual(priorRows);
    await vendor.say(nextAnswer);
    await vendor.finishTurn();
    expect(await reopened.outcome()).toMatchObject({ status: 'completed' });

    await vi.waitFor(() => {
      expect(readRows(reopened).nextAnswers).toEqual([nextAnswer]);
    }, { timeout: 5_000 });
    expect(readRows(reopened)).toEqual({ ...priorRows, nextAnswers: [nextAnswer] });
  } finally {
    await run.dispose();
    await (await opening?.catch(() => undefined))?.dispose();
  }
}), 30_000);
