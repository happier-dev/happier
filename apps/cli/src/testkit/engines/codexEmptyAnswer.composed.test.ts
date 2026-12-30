import { expect, it, vi } from 'vitest';

import { withCodexEngine } from './codex';
import { openSession, startRun } from './host';

const completed = {
  method: 'turn/completed',
  params: { threadId: '$conversation', turn: { id: '$turn', status: 'completed', error: null, items: [], itemsView: 'notLoaded' } },
};

it.each([['Session', openSession], ['Run', startRun]] as const)(
  'explains the missing Codex answer in a %s',
  (_surface, open) => withCodexEngine(async engine => {
    const conversation = await open(engine, 'First prompt');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([completed]);
      const missingAnswer = expect.stringContaining('The agent finished without returning an answer.');
      if ('readAppRun' in conversation) {
        const localInputId = 'input-1';
        expect(await conversation.readAppRun(localInputId)).toMatchObject({ run: { inputTurns: { last: {
          inputIds: [localInputId], state: 'failed', error: { message: missingAnswer },
        } } } });
      } else {
        expect(await conversation.outcome()).toEqual({ status: 'failed', reason: missingAnswer });
      }
    } finally { await conversation.dispose(); }
  }),
);

it.each([['Session', openSession], ['Run', startRun]] as const)(
  'answers a text that was cut inside an emoji, and the message after it, in a %s',
  (_surface, open) => withCodexEngine(async engine => {
    const conversation = await open(engine, 'Summarize this: \ud83d');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      expect(engine.vendor.prompts[0]!.text).toContain('Summarize this: \ufffd');
      await engine.vendor.say('A short summary.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });

      await conversation.send('And a whole one: \u{1f600}');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      expect(engine.vendor.prompts[1]!.text).toContain('And a whole one: \u{1f600}');
      await engine.vendor.say('The second summary.');
      await engine.vendor.finishTurn();
      await vi.waitFor(() => expect(conversation.shown()).toContain('The second summary.'));
    } finally { await conversation.dispose(); }
  }),
);

it('completes a Codex turn that delivered only a tool result', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'Run a command.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const item = { type: 'commandExecution', id: 'command_1', command: 'pwd', cwd: '$workspace' };
    await engine.vendor.replay!([
      { method: 'item/started', params: { threadId: '$conversation', turnId: '$turn', item: { ...item, status: 'inProgress' } } },
      { method: 'item/completed', params: { threadId: '$conversation', turnId: '$turn',
        item: { ...item, status: 'completed', aggregatedOutput: 'Current directory', exitCode: 0 } } },
      completed,
    ]);
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    expect(session.shown()).toContain('Current directory');
  } finally { await session.dispose(); }
}));

it('keeps the answer delivered before an unloaded Codex terminal summary', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'Say hello.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      { method: 'item/completed', params: { threadId: '$conversation', turnId: '$turn',
        item: { type: 'agentMessage', id: 'answer_1', text: 'Hello there.', phase: 'final_answer' } } },
      completed,
    ]);
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    expect(session.shown()).toContain('Hello there.');
  } finally { await session.dispose(); }
}));

it('shows the reason when a prompt hook stops an otherwise empty turn', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'First prompt');
  const reason = 'Run this from the review workspace.';
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      { method: 'hook/completed', params: { threadId: '$conversation', turnId: '$turn',
        run: { id: 'hook-1', eventName: 'userPromptSubmit', status: 'stopped',
          entries: [{ kind: 'stop', text: reason }] } } },
      completed,
    ]);
    await vi.waitFor(() => expect(session.shown()).toContain(reason));
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });

    await session.send('Second prompt');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    await engine.vendor.replay!([completed]);
    await vi.waitFor(() => expect(session.readOutcomes()).toEqual([
      { status: 'completed', reason: '' },
      { status: 'failed', reason: expect.stringContaining('The agent finished without returning an answer.') },
    ]));
  } finally { await session.dispose(); }
}));

it('cancels the empty Codex turn when the person stops it', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'First prompt');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([{
      ...completed, params: { ...completed.params, turn: { ...completed.params.turn, status: 'interrupted' } },
    }], true);
    await session.stop();
    expect((await session.outcome()).status).toBe('cancelled');
  } finally { await session.dispose(); }
}));
