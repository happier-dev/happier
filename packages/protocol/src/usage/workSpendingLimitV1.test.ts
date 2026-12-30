import { describe, expect, it } from 'vitest';

import { aggregateUsageContributionCosts, createEmptyUsageTokens } from './usageAggregation.js';
import { UsageAnalyticsQueryResponseSchema, type UsageAccountingCoverageReason, type UsageObservationCost } from './usageAnalyticsContracts.js';
import { serializeUsageCostBasis } from './usageCostFacts.js';
import * as spending from './workSpendingLimitV1.js';

const billed = { reportedUsd: 2, estimatedUsd: null, apiEquivalentUsd: 1, currency: 'USD', costSource: 'provider_reported' } as const;
const unpriced = { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' } as const;
const moneyLimit = {
  amount: '2', unit: 'cost_usd', basis: 'money_billed', period: { kind: 'job' }, response: 'pause',
} as const;

function accounting(costs: readonly UsageObservationCost[], reasons: UsageAccountingCoverageReason[] = [], tokens = 10,
  mode: 'reported' | 'api_equivalent' = 'reported') {
  const cost = aggregateUsageContributionCosts(costs.map((value, index) => ({ id: String(index), cost: value })), mode);
  return UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify({
    v: 1,
    totals: { eventCount: costs.length, tokens: { ...createEmptyUsageTokens(), total: tokens }, cost: serializeUsageCostBasis(cost, mode) },
    coverage: { status: reasons.length ? 'partial' : 'complete', reasons, range: { complete: true },
      missingDimensions: [], ranked: [], sources: [] },
  })));
}

describe('job spending limit', () => {
  it('reaches at equality, keeps a lower-bound crossing, and leaves overlap or absent evidence unresolved', () => {
    const limit = spending.WorkSpendingLimitV1Schema.parse(moneyLimit);
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([billed, billed])))
      .toEqual({ status: 'reached', amount: 4, bound: 'exact', response: 'pause' });
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([billed, unpriced], ['unpriced_tokens'])))
      .toEqual({ status: 'reached', amount: 2, bound: 'at_least', response: 'pause' });
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([billed, billed], ['ambiguous_overlap'])))
      .toEqual({ status: 'unresolved', amount: 4, bound: 'partial' });
    expect(spending.decideWorkSpendingLimitV1(limit, undefined))
      .toEqual({ status: 'unresolved', amount: null, bound: 'unknown' });
  });

  it('treats a measured empty population as zero in the selected money basis', () => {
    const limit = spending.WorkSpendingLimitV1Schema.parse(moneyLimit);
    const empty = accounting([], [], 0);
    expect(spending.readWorkUsageTotalV1(empty, 'reported')).toEqual({ amount: 0, bound: 'exact' });
    expect(spending.decideWorkSpendingLimitV1(limit, empty))
      .toEqual({ status: 'below_limit', amount: 0, bound: 'exact' });
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([unpriced], ['unpriced_tokens'])))
      .toMatchObject({ status: 'unresolved', amount: null });
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([{ ...billed, currency: 'EUR' }])))
      .toMatchObject({ status: 'unresolved', amount: null });
  });

  it('keeps API value separate from billing and compares a newly settled charge on the next read', () => {
    const apiLimit = spending.WorkSpendingLimitV1Schema.parse({ ...moneyLimit, basis: 'value_at_api_prices', response: 'tell' });
    expect(spending.decideWorkSpendingLimitV1(apiLimit, accounting([billed], [], 10, 'api_equivalent')))
      .toEqual({ status: 'below_limit', amount: 1, bound: 'exact' });
    const limit = spending.WorkSpendingLimitV1Schema.parse({ ...moneyLimit, amount: '3', response: 'ask' });
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([billed, unpriced], ['unpriced_tokens'])))
      .toEqual({ status: 'below_limit', amount: 2, bound: 'at_least' });
    const settled = accounting([billed, billed]);
    expect(spending.decideWorkSpendingLimitV1(limit, settled))
      .toEqual({ status: 'reached', amount: 4, bound: 'exact', response: 'ask' });
    expect(spending.decideWorkSpendingLimitV1(limit, settled))
      .toEqual({ status: 'reached', amount: 4, bound: 'exact', response: 'ask' });
  });

  it('keeps the decimal threshold exact, including when a job omits usage from another Account', () => {
    const limit = spending.WorkSpendingLimitV1Schema.parse({
      ...moneyLimit, amount: '9007199254740993', unit: 'total_tokens', basis: 'tokens',
    });
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([billed], [], 9007199254740992), true))
      .toEqual({ status: 'below_limit', amount: 9007199254740992, bound: 'at_least' });
    expect(spending.decideWorkSpendingLimitV1(limit, accounting([billed], [], 9007199254740994), true))
      .toEqual({ status: 'reached', amount: 9007199254740994, bound: 'at_least', response: 'pause' });
  });

  it('rejects mixed accounting and denominations different from the chosen basis', () => {
    expect(spending.WorkSpendingLimitV1Schema.safeParse({ ...moneyLimit, basis: 'auto' }).success).toBe(false);
    expect(spending.WorkSpendingLimitV1Schema.safeParse({ ...moneyLimit, unit: 'total_tokens' }).success).toBe(false);
    expect(spending.WorkSpendingLimitV1Schema.safeParse({ ...moneyLimit, basis: 'tokens', unit: 'total_tokens', amount: '1.1' }).success).toBe(false);
  });
});
