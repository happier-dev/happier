import { describe, expect, it } from 'vitest';

import { readUsageCoverageTotalBound, type UsageAccountingCoverageReason } from './usageAnalyticsContracts.js';

const coverage = (reasons: UsageAccountingCoverageReason[], rangeComplete = true) =>
  ({ status: reasons.length || !rangeComplete ? 'partial' as const : 'complete' as const, reasons, range: { complete: rangeComplete } });

describe('readUsageCoverageTotalBound', () => {
  it('claims a lower bound only when usage can only be missing', () => {
    expect(readUsageCoverageTotalBound(coverage(['incomplete_history']), 'tokens')).toBe('at_least');
    expect(readUsageCoverageTotalBound(coverage(['unknown_token_categories']), 'tokens')).toBe('at_least');
    expect(readUsageCoverageTotalBound(coverage([], false), 'cost')).toBe('at_least');
    expect(readUsageCoverageTotalBound(coverage(['unpriced_tokens']), 'cost')).toBe('at_least');
  });

  it('keeps tokens exact when only prices or rankings are missing', () => {
    expect(readUsageCoverageTotalBound(coverage(['unpriced_tokens', 'ranked_truncation']), 'tokens')).toBe('exact');
    expect(readUsageCoverageTotalBound(coverage([]), 'cost')).toBe('exact');
  });

  it('makes no bound claim when a total may be off either way', () => {
    for (const reason of ['ambiguous_overlap', 'counter_discontinuity', 'missing_baseline'] as const)
      expect(readUsageCoverageTotalBound(coverage(['incomplete_history', reason]), 'cost')).toBe('partial');
  });

  it('never turns unknown coverage into a claim', () => {
    expect(readUsageCoverageTotalBound(undefined, 'cost')).toBe('unknown');
    expect(readUsageCoverageTotalBound({ status: 'unknown', reasons: [], range: { complete: true } }, 'tokens')).toBe('unknown');
  });
});
