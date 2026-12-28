import { expect, it } from 'vitest';

import { withRecordedKiloEngine } from './acp';
import { openSession, startRun } from './host';
import pendingQuestion from './recordings/kilo-question.json';

it.each([['Session', openSession], ['Run', startRun]] as const)(
  'lets the Kilo model continue in text and complete the %s',
  async (_surface, open) => {
    const toolOffered = Promise.withResolvers<boolean>();
    const withKilo = withRecordedKiloEngine(env => {
      const policy = JSON.parse(env.KILO_PERMISSION ?? '{}');
      const offered = (policy.question ?? policy['*']) !== 'deny';
      toolOffered.resolve(offered);
      if (offered) return pendingQuestion;
      // The recorded continuation of Kilo 7.11.3 when the question is not offered.
      return [
        ...pendingQuestion,
        { update: { ...pendingQuestion[2]!.update, status: 'failed',
          rawOutput: { error: "Model tried to call unavailable tool 'question'." } } },
        { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'SAYLAST.' } } },
        { stopReason: 'end_turn' },
      ];
    });

    await withKilo(async engine => {
      const conversation = await open(engine, 'MSGA ask me');
      try {
        expect(await toolOffered.promise, 'the native question tool must be unavailable over ACP').toBe(false);
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.shown()).toContain('SAYLAST.');
        expect(conversation.asked).toBe(0);
      } finally {
        await conversation.dispose();
      }
    });
  },
);
