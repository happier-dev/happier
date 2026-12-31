import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { withKimiCloseEngine } from './acp';
import { KIMI_WAKE_TEXT, withKimiBackgroundWake } from './backgroundWake';
import { openSession, startRun } from './host';

it.each(['Session', 'Run'] as const)('shows Kimi’s first answer after stopping a background wake in a %s', (surface) =>
  withKimiBackgroundWake(async (engine, { wakeAndAsk }) => {
    const { vendor } = engine;
    const initialPrompt = 'Start the helper.';
    const run = surface === 'Run'
      ? await startRun(engine, initialPrompt, { provedStarter: true })
      : null;
    const conversation = run ?? await openSession({ ...engine, nativePendingPresentOwner: true }, initialPrompt);
    const countText = (text: string) => conversation.readAppTranscriptSources().rows.flatMap(row =>
      row.role === 'agent' ? row.content.filter(part => part.type === 'text' && part.text === text) : []).length;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const permission = await wakeAndAsk(conversation, async () => { throw new Error('Stop must cancel the write'); });
      void permission.reply.catch(() => undefined);
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));

      // Kimi 2.11.1 closes the native Session, cancels the Bash request, then replays
      // its history on load. The replay ends with the text from the stopped wake.
      const loading = vendor.holdNextLoad();
      const stopping = conversation.stop();
      void stopping.catch(() => undefined);
      const load = await Promise.race([loading, stopping.then(() => { throw new Error('Stop finished without loading the Session'); })]);
      try {
        expect(vendor.stops).toBe(1);
        expect(load.method).toBe('session/load');
        expect(load.sessionId).toBe(vendor.prompts[0]?.conversation);
        const journal = join(engine.env!.KIMI_CODE_HOME!, 'sessions', 'workspace', load.sessionId, 'agents', 'main', 'wire.jsonl');
        await appendFile(journal, JSON.stringify({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'cancelled' }) + '\n');
        await load.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: initialPrompt } });
        await load.update({ sessionUpdate: 'agent_message_chunk', messageId: 'replay_msg_3',
          content: { type: 'text', text: KIMI_WAKE_TEXT } });
      } finally {
        load.finish();
      }
      await stopping;
      expect(await permission.reply).toBe('refused');

      const followUps = [
        { prompt: 'What should I do next?', answer: 'Read the report.', messageId: 'msg_2_1' },
        { prompt: 'What should I do after that?', answer: 'Write a summary.', messageId: 'msg_3_1' },
      ];
      for (const [index, { prompt, answer, messageId }] of followUps.entries()) {
        await conversation.send(prompt);
        await vi.waitFor(() => expect(vendor.prompts[index + 1]).toMatchObject({
          text: expect.stringContaining(prompt), resumed: load.sessionId,
        }));
        // Reduced recording: the reply chunk comes first, with no user echo.
        await vendor.replay!([
          { method: 'session/update', params: { sessionId: '$conversation', update: {
            sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: answer },
          } } },
          { id: '$prompt', result: { stopReason: 'end_turn' } },
        ]);
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        if (run) expect(run.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: answer });
        // Detached Runs publish turn completion and transcript updates separately.
        await vi.waitFor(() => expect(countText(answer)).toBe(1));
      }
      for (const { answer } of followUps) expect(countText(answer)).toBe(1);
      expect(countText(KIMI_WAKE_TEXT)).toBe(1);
    } finally {
      await conversation.dispose();
    }
  }, withKimiCloseEngine), 30_000);
