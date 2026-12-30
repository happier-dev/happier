import { expect, it, vi } from 'vitest';

import { withRecordedAntigravityModelEngine } from './acp';
import { openSession } from './host';

// Model IDs and ACP family/effort shape from agy 1.5.18. The wire fixture
// varies the offered levels by family to exercise target catalog selection.
const flash = 'gemini-3.8-flash';
const neon = 'gemini-4-neon';
const exact = 'gpt-oss-120b-medium';
const models = [
  { id: flash, name: 'Gemini 3.8 Flash', effort: { currentValue: 'low', options: ['low', 'medium', 'high'] } },
  { id: neon, name: 'Gemini 4 Neon', effort: { currentValue: 'medium', options: ['low', 'medium', 'high', 'xhigh'] } },
  { id: exact, name: 'GPT-OSS 120B (Medium)' },
];

it.each([
  { source: flash, sourceEffort: 'low', saved: `${neon}-xhigh`, model: neon, effort: 'xhigh' },
  { source: exact, sourceEffort: null, saved: `${neon}-xhigh`, model: neon, effort: 'xhigh' },
  { source: neon, sourceEffort: 'medium', saved: `${flash}-xhigh`, model: flash, effort: 'low' },
  { source: neon, sourceEffort: 'medium', saved: exact, model: exact, effort: null },
])('applies saved model $saved when switching from $source', ({ source, sourceEffort, saved, model, effort }) =>
  withRecordedAntigravityModelEngine({ currentModelId: source, models })(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Before the model change');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      expect(vendor.prompts[0]).toMatchObject({ model: source, effort: sourceEffort });
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      const outcome = await session.updateConfiguration({ modelId: saved, modelSelectionSource: 'explicit' });
      expect(outcome).toMatchObject({ status: 'applied' });

      await session.send('After the model change');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      expect(vendor.prompts[1]).toMatchObject({ model, effort, conversation: vendor.prompts[0]!.conversation });
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect(session.shownChoice()).toEqual({ model, effort });
    } finally {
      await session.dispose();
    }
  }),
);
