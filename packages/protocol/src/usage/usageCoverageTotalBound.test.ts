import { describe, expect, it } from 'vitest';

import { aggregateUsageContributionCosts, createEmptyUsageTokens } from './usageAggregation.js';
import { readUsageCoverageTotalBound, type UsageAccountingCoverageReason, type UsageObservationCost } from './usageAnalyticsContracts.js';
import { readUsageCostTotalBound, serializeUsageCostBasis, type UsageCostMode } from './usageCostFacts.js';

const coverage = (reasons: UsageAccountingCoverageReason[], rangeComplete = true) =>
  ({ status: reasons.length || !rangeComplete ? 'partial' as const : 'complete' as const, reasons, range: { complete: rangeComplete } });

describe('readUsageCoverageTotalBound', () => {
  it('claims a lower bound only when usage can only be missing', () => {
    expect(readUsageCoverageTotalBound(coverage(['incomplete_history']), 'tokens')).toBe('at_least');
    expect(readUsageCoverageTotalBound(coverage(['unknown_token_categories']), 'tokens')).toBe('at_least');
    expect(readUsageCoverageTotalBound(coverage([], false), 'cost')).toBe('at_least');
  });

  it('keeps tokens exact when only prices or rankings are missing', () => {
    expect(readUsageCoverageTotalBound(coverage(['unpriced_tokens', 'ranked_truncation']), 'tokens')).toBe('exact');
    expect(readUsageCoverageTotalBound(coverage([]), 'cost')).toBe('exact');
  });

  it('lets the selected cost say whether a part has no amount, also after the answer was sent', () => {
    const none = { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' } as const;
    const reported = { ...none, reportedUsd: 2, costSource: 'provider_reported' } as const;
    const priced = { ...reported, apiEquivalentUsd: 1 };
    const bound = (costs: UsageObservationCost[], mode: UsageCostMode, reasons: UsageAccountingCoverageReason[] = ['unpriced_tokens'], rangeComplete = true) => {
      const total = aggregateUsageContributionCosts(costs.map((cost, id) => ({ id: String(id), cost })), mode);
      const read = (cost: UsageObservationCost) => readUsageCostTotalBound({ coverage: { ...coverage(reasons, rangeComplete), missingDimensions: [], ranked: [], sources: [] },
        totals: { eventCount: costs.length, tokens: createEmptyUsageTokens(), cost } }, mode);
      const result = read(total);
      expect(read(JSON.parse(JSON.stringify(serializeUsageCostBasis(total, mode))))).toBe(result);
      return result;
    };
    expect(bound([reported, reported], 'auto')).toBe('exact');
    expect(bound([reported, reported], 'reported', ['unpriced_tokens', 'unattributed_model', 'unknown_token_categories'])).toBe('exact');
    expect(bound([priced, reported], 'api_equivalent')).toBe('at_least');
    expect(bound([reported, none], 'auto')).toBe('at_least');
    expect(bound([], 'auto', [])).toBe('exact');
    expect(bound([reported], 'reported', ['incomplete_history'])).toBe('at_least');
    expect(bound([reported], 'reported', [], false)).toBe('at_least');
    expect(bound([reported], 'reported', ['ambiguous_overlap'])).toBe('partial');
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
