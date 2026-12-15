import { describe, expect, it } from 'vitest';

import { resolveHappierTypeLineMetrics, resolveHappierTypeScale } from './typeScale.js';

describe('interface line metrics', () => {
  it('aligns the title and quiet line to the same baseline on web and iOS', () => {
    for (const platform of ['web', 'ios']) {
      const title = resolveHappierTypeLineMetrics('label', platform);
      const meta = resolveHappierTypeLineMetrics('meta', platform);
      const shift = title.baselinePx - meta.baselinePx;
      expect(shift).toBeGreaterThan(0);
      expect(shift + resolveHappierTypeScale('meta', platform).lineHeight).toBeLessThanOrEqual(
        resolveHappierTypeScale('label', platform).lineHeight,
      );
      expect(title.topInkGapPx).toBeLessThan(title.baselinePx);
    }
    expect(resolveHappierTypeLineMetrics('label', 'ios').baselinePx).toBeGreaterThan(
      resolveHappierTypeLineMetrics('label', 'web').baselinePx,
    );
  });
});
