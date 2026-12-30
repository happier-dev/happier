import { describe, expect, it } from 'vitest';

import { isUsageWidgetCaptionNamed } from './usageWidgetCaption';

// The frame holds the caption line from the first paint, so a card never moves when its body names what it shows.
describe('Usage widget caption', () => {
  it('holds the line for every card that names its period, and none for Sources', () => {
    for (const id of ['usage_daily', 'usage_period_summary', 'usage_cost_facts', 'usage_breakdowns', 'usage_human_loop'] as const)
      expect(isUsageWidgetCaptionNamed(id)).toBe(true);
    expect(isUsageWidgetCaptionNamed('usage_sources')).toBe(false);
  });
});
