import { expect, it, vi } from 'vitest';

import { withAuggieEngine, withCopilotEngine, withKiroEngine } from './acp';
import { openSession } from './host';

it.each([
  ['Copilot', withCopilotEngine],
  ['Kiro', withKiroEngine],
  ['Auggie', withAuggieEngine],
] as const)('uses the newly selected model on the next %s prompt in the same Session', async (_name, withEngine) => {
  await withEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, effort: null }, 'Before the model change');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const [before] = vendor.prompts;
      expect(before).toMatchObject({ model: engine.model, effort: 'medium' });
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');

      const outcome = await session.updateConfiguration({ modelId: 'default-model', modelSelectionSource: 'explicit' });
      await session.send('After the model change');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      expect(vendor.prompts[1]).toMatchObject({
        text: expect.stringContaining('After the model change'),
        model: 'default-model',
        effort: 'medium',
        conversation: before!.conversation,
      });
      expect(outcome).toMatchObject({ status: 'applied' });
    } finally {
      await session.dispose();
    }
  });
});

it('uses the new model default until the person explicitly changes effort in Copilot', async () => {
  await withCopilotEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'With the original effort');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      expect(vendor.prompts[0]).toMatchObject({ model: engine.model, effort: engine.effort });
      await vendor.finishTurn();
      await session.outcome();

      await session.updateConfiguration({ modelId: 'default-model', modelSelectionSource: 'explicit' });
      await session.send('With the new model default');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      await vendor.finishTurn();
      await session.outcome();
      expect(vendor.prompts[1]).toMatchObject({ model: 'default-model', effort: 'medium' });

      const outcome = await session.updateConfiguration({ configOption: { id: engine.effortOption, value: 'high' } });
      await session.send('With explicitly chosen high effort');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3), { timeout: 15_000 });
      await vendor.finishTurn();
      await session.outcome();
      expect(vendor.prompts[2]).toMatchObject({ model: 'default-model', effort: 'high' });
      expect(outcome).toMatchObject({ status: 'applied' });
    } finally {
      await session.dispose();
    }
  });
});
