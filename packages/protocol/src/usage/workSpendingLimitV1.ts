import type { UsageQueryBatchInput } from '../inputs/usageQuery.js';
import type { UsageQueryBatchResult } from './projectUsageQueryDelivery.js';
import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { digestTodoWorkerSessionIdV1 } from '../todos/todoWorkerSessionDigestV1.js';
import { addUsageMeasuredTokens, aggregateUsageCostPartitions, createEmptyUsageTokens, resolveUsageMeasuredTokens } from './usageAggregation.js';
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

export type WorkSpendingLimitCheckInputV1 = Readonly<{
  limit: WorkSpendingLimitV1;
  members: readonly Readonly<{ kind: 'session'; sessionId: string }>[];
  workerSessionDigests?: readonly string[];
  leadSessionId?: string;
  requester: Readonly<{ serverId: string; accountId: string }>;
  omitsOtherAccounts: boolean;
}>;

export type WorkSpendingLimitCheckResultV1 =
  | WorkSpendingLimitDecisionV1
  | Readonly<{ status: 'limit_not_known_here' }>;

export type WorkSpendingLimitCheckV1 = (input: WorkSpendingLimitCheckInputV1) => Promise<WorkSpendingLimitCheckResultV1>;

export async function checkWorkSpendingLimitV1(
  { limit, members, workerSessionDigests, omitsOtherAccounts }: WorkSpendingLimitCheckInputV1,
  readUsage: (request: UsageQueryBatchInput) => Promise<UsageQueryBatchResult | ActionExecuteFailure>,
  signal?: AbortSignal,
): Promise<WorkSpendingLimitDecisionV1> {
  const sessionIds = new Set(members.map(({ sessionId }) => sessionId));
  const unmatched = new Set(workerSessionDigests);
  if (unmatched.size > 0) for (const id of sessionIds) unmatched.delete(digestTodoWorkerSessionIdV1(id));
  // Usage normalizes an empty Session filter to Account-wide scope.
  if (sessionIds.size === 0 && unmatched.size === 0) return decideWorkSpendingLimitV1(limit, undefined, omitsOtherAccounts);
  const [{ normalizeUsageQuery }, { resolveUsageBucketBounds }] = await Promise.all([
    import('../inputs/usageQuery.js'),
    import('./usageCalendar.js'),
  ]);
  const timeZoneOffsetMinutes = limit.period.kind === 'month' ? limit.period.timeZoneOffsetMinutes : 0;
  const month = limit.period.kind === 'month' ? resolveUsageBucketBounds('month', Date.now(), timeZoneOffsetMinutes) : undefined;
  const measure = workSpendingLimitMeasureV1(limit.basis);
  const query = {
    period: month ? { startMs: month.bucketStartMs, endMs: month.bucketEndMs } : { relative: 'all' },
    timeZoneOffsetMinutes,
    costBasis: measure === 'tokens' ? 'reported' : measure,
    includeSeries: false,
    includeComparison: false,
    includeQuotaHistory: false,
    includeQuota: false,
    includeSessionEvidence: false,
    includeTranscriptEvidence: false,
    includeWorkEvidence: false,
  };
  const read = async (filters: Parameters<typeof normalizeUsageQuery>[0]) => {
    const result = await readUsage({ queries: [normalizeUsageQuery(filters)] });
    signal?.throwIfAborted();
    return 'results' in result ? result.results[0] : undefined;
  };
  const readScoped = (ids: Iterable<string>) => read({ ...query, session: [...ids] });
  const refused = (slice: Awaited<ReturnType<typeof readScoped>>) =>
    slice?.sources.some(source => source.source === 'accounting' && source.errorCode === 'denied');

  if (unmatched.size === 0) {
    const scoped = await readScoped(sessionIds);
    if (!refused(scoped)) return decideWorkSpendingLimitV1(limit, scoped?.accounting, omitsOtherAccounts);
  }

  // Account Usage can still hold counted history for a Session the scoped read cannot admit.
  const accounting = (await read({ ...query, breakdown: ['session'], topLimit: Number.MAX_SAFE_INTEGER }))?.accounting;
  const ranking = accounting?.coverage?.ranked.find(row => row.dimension === 'session');
  const matched = accounting?.breakdowns?.session?.filter(row => sessionIds.has(row.key)
    || (unmatched.size > 0 && unmatched.has(digestTodoWorkerSessionIdV1(row.key)))) ?? [];

  if (unmatched.size > 0) {
    const resolved = new Set(matched.map(row => row.key));
    if (!ranking?.complete) for (const id of sessionIds) resolved.add(id);
    if (resolved.size > 0) {
      const scoped = await readScoped(resolved);
      if (scoped?.accounting) return decideWorkSpendingLimitV1(limit, scoped.accounting,
        omitsOtherAccounts || !ranking?.complete);
    }
  }

  const matchedAccounting = accounting && matched.length > 0 ? {
    coverage: accounting.coverage,
    totals: {
      eventCount: matched.reduce((sum, row) => sum + row.eventCount, 0),
      tokens: matched.reduce((sum, row) => addUsageMeasuredTokens(sum, row.tokens), createEmptyUsageTokens()),
      cost: aggregateUsageCostPartitions(matched.map(row => row.cost), measure === 'tokens' ? 'reported' : measure),
    },
  } : undefined;
  return decideWorkSpendingLimitV1(limit, matchedAccounting, omitsOtherAccounts || !ranking?.complete);
}
