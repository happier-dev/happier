import { withGeminiEngine, withKiloEngine } from './acp';
import { expect, it, vi } from 'vitest';
import { describeEngine } from './engineContract';
import { openSession } from './host';

describeEngine('Gemini', withGeminiEngine);
describeEngine('Kilo', withKiloEngine);

it('leaves no turn running when the Agent refuses a message it already holds, and takes the next one', async () => {
  await withGeminiEngine(async engine => {
    const { vendor } = engine;
    const conversation = await openSession(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await vendor.finishTurn();
      await conversation.outcome();
      vendor.refuseNextMessage!('This image format is not supported.');
      await conversation.send('Refused message');
      await vi.waitFor(() => expect(conversation.shown()).toContain('acp_input_rejected_before_effect'), { timeout: 5_000 });
      await vi.waitFor(() => expect(conversation.working).toBe(false));
      await conversation.outcome();
      await conversation.send('Next message');
      await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(
        ['First message', 'Next message'].map(text => expect.stringContaining(text))), { timeout: 5_000 });
      await vi.waitFor(() => expect(conversation.working).toBe(true));
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
    } finally {
      await conversation.dispose();
    }
  });
});
