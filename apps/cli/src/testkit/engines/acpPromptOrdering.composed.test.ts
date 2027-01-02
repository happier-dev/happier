import { expect, it, vi } from 'vitest';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withCodeBuddyEngine, withCustomAcpEngine, withFxEngine, withGeminiEngine, withGrokEngine, withOhMyPiEngine } from './acp';
import { openSession, startRun, withRuntimeObserver } from './host';

const reply = (stopReason: 'cancelled' | 'end_turn') => ({ id: '$prompt', result: { stopReason } });
const update = (fields: object) => ({ method: 'session/update', params: { sessionId: '$conversation', update: fields } });
const say = (text: string) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const tool = (toolCallId: string, title: string, status: string) =>
  update({ sessionUpdate: 'tool_call', toolCallId, title, kind: 'execute', status });
const finishTool = (toolCallId: string, status: string) =>
  update({ sessionUpdate: 'tool_call_update', toolCallId, status });

it('reoffers a refused Oh My Pi ACP steer from Home as exactly one new Session turn', () => withOhMyPiEngine(async engine => {
  const { vendor } = engine;
  const first = 'Explain the change';
  const second = 'Add a regression test';
  const answer = 'The regression test is in place.';
  const home = await createProtectedFirstInputHomeHarness();
  try {
    const stored = await home.createSession(first, { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
    try {
      const session = await openSession(engine, null, undefined, undefined, stored);
      try {
        await vi.waitFor(async () => {
          expect(vendor.prompts).toHaveLength(1);
          expect((await stored.client.readSessionTurnsProjection())?.turns.at(-1)).toMatchObject({ status: 'in_progress' });
        }, { timeout: 5_000 });
        vendor.requireOwnTurnForNextSteer();
        const localId = await stored.enqueueOwnerInput(second, undefined, undefined, { v: 1, kind: 'steer_if_active' });
        await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining(second)]), { timeout: 5_000 });
        await vi.waitFor(async () => {
          expect((await stored.readPending()).find(row => row.localId === localId)).toMatchObject({
            status: 'queued', deliveryState: null, deliveryBlockedReason: 'conditional_steer_unavailable',
          });
        }, { timeout: 5_000 });
        expect(vendor.prompts).toHaveLength(1);
        await vendor.say('The change is explained.');
        await vendor.finishTurn();

        const expectedPrompts = [expect.stringContaining(first), expect.stringContaining(second)];
        await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(expectedPrompts), { timeout: 5_000 });
        await vendor.say(answer);
        await vendor.finishTurn();

        await vi.waitFor(async () => {
          expect((await stored.readPending()).map(row => row.localId)).not.toContain(localId);
          const projection = await stored.client.readSessionTurnsProjection();
          expect(projection?.turns.map(turn => turn.status)).toEqual(['completed', 'completed']);
          expect((await stored.readTranscript()).filter(row => JSON.stringify(row.content).includes(answer))).toHaveLength(1);
        }, { timeout: 5_000 });
        expect(vendor.prompts.map(prompt => prompt.text)).toEqual(expectedPrompts);
        expect(vendor.steers).toEqual([expect.stringContaining(second)]);
        expect(vendor.stops).toBe(0);
      } finally {
        await session.dispose();
      }
    } finally {
      await stored.close();
    }
  } finally {
    await home.close();
  }
}));

// G1 wire excerpts, out-cancel-wait-R/{agent}-tool-stop-and-send-{run,session}.
// Local ids and command contents are reduced to fields needed to replay the handoff.
const stopRecordings = [
  { agent: 'Gemini', engine: withGeminiEngine, start: tool('shell', 'sleep 6', 'pending'), stop: [finishTool('shell', 'completed')] },
  { agent: 'CodeBuddy', engine: withCodeBuddyEngine, start: tool('shell', '`sleep 6`', 'pending'), stop: [finishTool('shell', 'failed')] },
  { agent: 'FX', engine: withFxEngine, start: tool('shell', 'Running', 'in_progress'), stop: [finishTool('shell', 'failed')] },
  { agent: 'Goose', engine: withCustomAcpEngine, start: tool('shell', 'shell · sleep 6', 'in_progress'), stop: [] },
] as const;

for (const { agent, engine, start, stop } of stopRecordings) {
  it.each([{ surface: 'Session', open: openSession }, { surface: 'kept Run', open: startRun }])(
    `waits for the stopped ${agent} prompt before replacing it in a $surface`,
    async ({ open }) => {
      const stoppedReply = Promise.withResolvers<() => Promise<void>>();
      await engine(async fixture => {
        const { vendor } = fixture;
        let replacementFailed = false;
        const conversation = await open(withRuntimeObserver(fixture, event => {
          if (event.kind === 'turn-failed') replacementFailed = true;
        }), 'Run a command');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
          await vendor.replay!([say('SAYSLEEP.'), start]);
          await vendor.replay!([...stop, reply('cancelled')], true);
          const replace = conversation.sendWhileBusy('Send B', 'stop and send');
          void replace.catch(() => undefined);
          const answerStoppedPrompt = await stoppedReply.promise;
          // Widen the recorded wire gap so an early write is visible across the engine host.
          await new Promise(resolve => setTimeout(resolve, 300));
          const promptsBeforeAnswer = vendor.prompts.length;
          await answerStoppedPrompt();
          expect(promptsBeforeAnswer).toBe(1);
          await replace;
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
          expect(vendor.prompts[1]).toMatchObject({
            text: expect.stringContaining('Send B'),
            conversation: vendor.prompts[0]!.conversation,
          });

          if (agent === 'CodeBuddy') {
            // In the recording the new request also gets cancelled, even after the right order.
            await vendor.replay!([{
              id: '$prompt', result: { stopReason: 'cancelled', _meta: { 'codebuddy.ai/outcome': 'CANCELLED' } },
            }]);
            await vi.waitFor(() => expect(replacementFailed).toBe(true));
            await vi.waitFor(() => expect(conversation.working).toBe(false));
            // A later send is a new request. The recorded later request completed.
            await conversation.send('Send B again');
            await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
          }
          await vendor.replay!([say('SAYMSGBANSWER.'), reply('end_turn')]);
          await vi.waitFor(() => expect(conversation.shown()).toContain('SAYMSGBANSWER.'));
        } finally {
          await conversation.dispose();
        }
      }, stoppedReply.resolve);
    },
  );
}

it('publishes the Session Stop while the stopped prompt still awaits a reply', async () => {
  const stoppedReply = Promise.withResolvers<() => Promise<void>>();
  await withGeminiEngine(async engine => {
    let stopped = false;
    const conversation = await openSession(withRuntimeObserver(engine, event => {
      if (event.kind === 'turn-cancelled') stopped = true;
    }), 'Run a command');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([say('SAYSLEEP.'), stopRecordings[0].start]);
      const stop = conversation.stop();
      void stop.catch(() => undefined);
      const answerStoppedPrompt = await stoppedReply.promise;
      try {
        await vi.waitFor(() => expect(stopped).toBe(true));
      } finally {
        await answerStoppedPrompt();
      }
      await stop;
      expect((await conversation.outcome()).status).toBe('cancelled');
    } finally {
      await conversation.dispose();
    }
  }, stoppedReply.resolve);
});

// G5, out-settle-R/grok-tool-wait-for-turn-run and grok-two-at-once-session:
// both correlated finish notifications precede the reply to session/prompt.
const grokUpdate = (frame: ReturnType<typeof update>) => ({
  ...frame, params: { ...frame.params, _meta: { promptId: '$correlation', turnStartMs: 1000 } },
});

const grokFinished = [
  { method: '_x.ai/session_notification', params: { sessionId: '$conversation', update: {
    sessionUpdate: 'turn_completed', prompt_id: '$correlation', stop_reason: 'end_turn',
  } } },
  { method: '_x.ai/session/prompt_complete', params: {
    sessionId: '$conversation', promptId: '$correlation', stopReason: 'end_turn', agentResult: null,
  } },
];

it('runs the queued Grok input after the prior prompt reply in a kept Run', () => withGrokEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Run a command');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await vendor.replay!([grokUpdate(say('SAYSLEEP.')), grokUpdate(tool('shell', 'run_terminal_command', 'in_progress'))]);
    await vi.waitFor(() => expect(run.working).toBe(true));
    const sent = run.sendWhileBusy('Send B', 'wait for turn');
    void sent.catch(() => undefined);
    await vendor.replay!([grokUpdate(finishTool('shell', 'completed')), grokUpdate(say('SAYMSGAANSWER.')), ...grokFinished]);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(run.readRun()?.status).toBe('running');
    expect(vendor.prompts).toHaveLength(1);
    await vendor.replay!([reply('end_turn')]);
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    await vendor.replay!([grokUpdate(say('SAYMSGBANSWER.')), ...grokFinished, reply('end_turn')]);
    await sent;
    await vi.waitFor(() => expect(run.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'SAYMSGBANSWER.' }));
  } finally {
    await run.dispose();
  }
}));

it('delivers both inputs sent together in a Grok Session', () => withGrokEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'Send A');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await Promise.all([conversation.send('Send B'), conversation.send('Send C')]);
    for (const [index, letter] of ['A', 'B', 'C'].entries()) {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(index + 1));
      expect(vendor.prompts[index]?.text).toContain(`Send ${letter}`);
      await vendor.replay!([grokUpdate(say(`SAYMSG${letter}ANSWER`)), ...grokFinished]);
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(vendor.prompts).toHaveLength(index + 1);
      await vendor.replay!([reply('end_turn')]);
      await vi.waitFor(() => expect(conversation.shown()).toContain(`SAYMSG${letter}ANSWER`));
    }
    expect(conversation.readRefusals()).toEqual([]);
  } finally {
    await conversation.dispose();
  }
}));
