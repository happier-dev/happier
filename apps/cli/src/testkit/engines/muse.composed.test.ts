import { expect, it, vi } from 'vitest';
import { describeEngine } from './engineContract';
import { openSession, startRun } from './host';
import { withMuseEngine } from './muse';

describeEngine('Muse', withMuseEngine);

it.each([['Session', openSession], ['background Run', startRun]] as const)(
  'finishes a %s when the terminal notification falls in a Muse gap', async (_surface, start) => {
    await withMuseEngine(async engine => {
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
        engine.vendor.finishAcrossGap('Answer recovered from Muse history');
        const outcome = await conversation.outcome();
        expect(outcome.status, outcome.reason).toBe('completed');
        expect(conversation.shown()).toContain('Answer recovered from Muse history');
      } finally { await conversation.dispose(); }
    });
  },
);
