import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { resolveUsageMeasuredTokens } from './usageAggregation.js';
import {
  readUsageCoverageTotalBound,
  UsageAnalyticsQueryRequestSchema,
  type UsageAnalyticsQueryResponse,
  type UsageCoverageTotalBound,
} from './usageAnalyticsContracts.js';
import { readUsageCostTotalBound, resolveEffectiveUsageCostUsd, resolveUsageCostBasis, type UsageCostMode } from './usageCostFacts.js';
import { readUsageMoney, subtractUsageMoney, UsageLimitAmountV1Schema, usageMoneyFromDecimalText, usageMoneyFromNumber } from './usageMoney.js';

export const WorkSpendingLimitV1Schema = lazyZodSchema(() => {
  const terms = {
    period: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('job') }),
      z.strictObject({
        kind: z.literal('month'),
        timeZoneOffsetMinutes: UsageAnalyticsQueryRequestSchema.shape.timeZoneOffsetMinutes._zod.def.innerType,
      }),
    ]),
    response: z.enum(['tell', 'ask', 'pause']),
  };
  return z.discriminatedUnion('basis', [
    z.strictObject({ ...terms, basis: z.literal('tokens'), unit: z.literal('total_tokens'),
      amount: UsageLimitAmountV1Schema.check(z.regex(/^\d+$/u)) }),
    z.strictObject({ ...terms, basis: z.enum(['money_billed', 'value_at_api_prices']), unit: z.literal('cost_usd'),
      amount: UsageLimitAmountV1Schema }),
  ]);
});

export type WorkSpendingLimitV1 = z.infer<typeof WorkSpendingLimitV1Schema>;
type WorkUsageMeasure = 'tokens' | UsageCostMode;
type WorkUsageAccounting = Pick<UsageAnalyticsQueryResponse, 'totals' | 'coverage'>;
type WorkUsageTotal = Readonly<{ amount: number | null; bound: UsageCoverageTotalBound }>;
export type WorkSpendingLimitDecisionV1 = WorkUsageTotal & (
  | Readonly<{ status: 'unresolved' | 'below_limit' }>
  | Readonly<{ status: 'reached'; response: WorkSpendingLimitV1['response'] }>
);

export function workSpendingLimitMeasureV1(basis: WorkSpendingLimitV1['basis']) {
  switch (basis) {
    case 'tokens': return 'tokens';
    case 'money_billed': return 'reported';
    case 'value_at_api_prices': return 'api_equivalent';
  }
}

function readWorkUsageMeasurement(accounting: WorkUsageAccounting | undefined, measure: WorkUsageMeasure,
  omitsOtherAccounts: boolean) {
  const cost = measure === 'tokens' || !accounting ? null : resolveUsageCostBasis(accounting.totals.cost, measure);
  const amount = !accounting ? null : measure === 'tokens'
    ? resolveUsageMeasuredTokens(accounting.totals.tokens).total
    : cost ? (cost.currency === 'USD' ? cost.amountUsd : null)
      : resolveEffectiveUsageCostUsd(accounting.totals.cost, measure);
  const bound = measure === 'tokens' ? readUsageCoverageTotalBound(accounting?.coverage, 'tokens')
    : readUsageCostTotalBound(accounting, measure);
  return { cost, amount, bound: omitsOtherAccounts && bound === 'exact' ? 'at_least' as const : bound };
}

export function readWorkUsageTotalV1(accounting: WorkUsageAccounting | undefined, measure: WorkUsageMeasure,
  omitsOtherAccounts = false): WorkUsageTotal {
  const { amount, bound } = readWorkUsageMeasurement(accounting, measure, omitsOtherAccounts);
  return { amount, bound };
}

/** Decide against the latest admitted Usage report for this limit's period and population. */
export function decideWorkSpendingLimitV1(limit: WorkSpendingLimitV1, accounting: WorkUsageAccounting | undefined,
  omitsOtherAccounts = false): WorkSpendingLimitDecisionV1 {
  const measure = workSpendingLimitMeasureV1(limit.basis);
  const { amount, bound, cost } = readWorkUsageMeasurement(accounting, measure, omitsOtherAccounts);
  if (!accounting || amount === null || bound === 'unknown' || bound === 'partial') return { status: 'unresolved', amount, bound };
  const measured = measure === 'tokens' ? readUsageMoney(accounting.totals.tokens, 'total', amount)
    : cost ? readUsageMoney(cost, 'amountUsd', amount) : usageMoneyFromNumber(amount);
  if (subtractUsageMoney(measured, usageMoneyFromDecimalText(limit.amount)).units < 0n) return { status: 'below_limit', amount, bound };
  return { status: 'reached', amount, bound, response: limit.response };
}
