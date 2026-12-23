import { withKimiEngine, withQwenEngine, withKiroEngine, withAuggieEngine, withQuietAntigravityEngine, withQuietKimiEngine } from './acp';
import { expect, it, vi } from 'vitest';
import { describeEngine } from './engineContract';
import { openSession, startRun } from './host';

describeEngine('Kimi', withKimiEngine);
describeEngine('Qwen', withQwenEngine);
describeEngine('Kiro', withKiroEngine);
describeEngine('Auggie', withAuggieEngine);

it.each([
  ['Kimi', 'Session', withQuietKimiEngine, openSession], ['Kimi', 'background Run', withQuietKimiEngine, startRun],
  ['Antigravity', 'Session', withQuietAntigravityEngine, openSession], ['Antigravity', 'background Run', withQuietAntigravityEngine, startRun],
] as const)('%s, %s: a turn stopped before the Agent shows anything ends as stopped, and the next message is answered', async (_agent, _surface, withEngine, start) => {
  await withEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ status: 'cancelled', reason: '' });
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
    } finally {
      await conversation.dispose();
    }
  });
});
