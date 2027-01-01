import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import type { UsageQueryBatchInput } from '../inputs/usageQuery.js';
import type { UsageQueryBatchResult } from './projectUsageQueryDelivery.js';
import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { digestTodoWorkerSessionIdV1 } from '../todos/todoWorkerSessionDigestV1.js';
import { addUsageMeasuredTokens, aggregateUsageCostPartitions, createEmptyUsageTokens, resolveUsageMeasuredTokens } from './usageAggregation.js';
import { resolveUsageBucketBounds } from './usageCalendar.js';
import {
  readUsageCoverageTotalBound, UsageCoverageTotalBoundSchema,
  UsageAnalyticsQueryRequestSchema,
  type UsageAnalyticsQueryResponse,
  type UsageCoverageTotalBound,
} from './usageAnalyticsContracts.js';
import { readUsageCostTotalBound, resolveEffectiveUsageCostUsd, resolveUsageCostBasis, type UsageCostMode } from './usageCostFacts.js';
import {
  readUsageMoney, SerializedPricedUsageMoneySchema, subtractUsageMoney, UsageLimitAmountV1Schema, usageMoneyFromDecimalText,
  usageMoneyFromNumber, usageMoneyToNumber, type ExactUsageMoney,
} from './usageMoney.js';

const tokenLimitBasis = 'tokens';
const moneyLimitBases = ['money_billed', 'value_at_api_prices'] as const;
export const WorkSpendingLimitBasisV1Schema = lazyZodSchema(() => z.enum([tokenLimitBasis, ...moneyLimitBases]));
export const WorkSpendingLimitMonthV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('month'),
  timeZoneOffsetMinutes: UsageAnalyticsQueryRequestSchema.shape.timeZoneOffsetMinutes._zod.def.innerType,
}));

export const WorkSpendingLimitV1Schema = lazyZodSchema(() => {
  const terms = {
    period: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('job') }),
      WorkSpendingLimitMonthV1Schema,
    ]),
    response: z.enum(['tell', 'ask', 'pause']),
  };
  return z.discriminatedUnion('basis', [
    z.strictObject({ ...terms, basis: z.literal(tokenLimitBasis), unit: z.literal('total_tokens'),
      amount: UsageLimitAmountV1Schema.check(z.regex(/^\d+$/u)) }),
    z.strictObject({ ...terms, basis: z.enum(moneyLimitBases), unit: z.literal('cost_usd'),
      amount: UsageLimitAmountV1Schema }),
  ]);
});

export type WorkSpendingLimitV1 = z.infer<typeof WorkSpendingLimitV1Schema>;

export function sameWorkSpendingLimitV1(previous: WorkSpendingLimitV1 | null, next: WorkSpendingLimitV1 | null): boolean {
  if (previous === next) return true;
  if (!previous || !next) return false;
  const { amount: previousAmount, ...previousTerms } = previous;
  const { amount: nextAmount, ...nextTerms } = next;
  return sameStrictJsonValue(previousTerms, nextTerms)
    && subtractUsageMoney(usageMoneyFromDecimalText(previousAmount), usageMoneyFromDecimalText(nextAmount)).units === 0n;
}

type WorkUsageMeasure = 'tokens' | UsageCostMode;
type WorkUsageAccounting = Pick<UsageAnalyticsQueryResponse, 'totals' | 'coverage'>;
type WorkUsageTotal = Readonly<{ amount: number | null; bound: UsageCoverageTotalBound }>;
export type WorkSpendingLimitDecisionV1 = WorkUsageTotal & (
  | Readonly<{ status: 'unresolved' | 'below_limit' }>
  | Readonly<{ status: 'reached'; amount: number; response: WorkSpendingLimitV1['response'] }>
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
  const tokens = measure === 'tokens' && accounting ? resolveUsageMeasuredTokens(accounting.totals.tokens) : null;
  const amount = !accounting ? null : measure === 'tokens' ? tokens?.total ?? null
    : cost ? (cost.currency === 'USD' ? cost.amountUsd : null)
      : resolveEffectiveUsageCostUsd(accounting.totals.cost, measure);
  // ACP Agents report usage without naming its source. What they measured was still used: a lower bound.
  // Not so for a total made from parts, which can hold the cache twice.
  const unnamed = amount !== null && !tokens?.fromParts && accounting?.coverage?.status === 'unknown'
    ? { ...accounting, coverage: { ...accounting.coverage, status: 'partial' as const } } : undefined;
  const measured = unnamed ?? accounting;
  const bound = measure === 'tokens' ? readUsageCoverageTotalBound(measured?.coverage, 'tokens')
    : readUsageCostTotalBound(measured, measure);
  return { cost, amount, bound: (omitsOtherAccounts || unnamed) && bound === 'exact' ? 'at_least' as const : bound };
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
  if (!accounting || amount === null || !canDecideWorkSpendingLimit(amount, bound)) return { status: 'unresolved', amount, bound };
  const measured = measure === 'tokens' ? readUsageMoney(accounting.totals.tokens, 'total', amount)
    : cost ? readUsageMoney(cost, 'amountUsd', amount) : usageMoneyFromNumber(amount);
  return decideMeasuredWorkSpendingLimit(limit, measured, amount, bound);
}

/** "At least nothing" is no measurement: the Agents reported no usage that could be counted. */
function canDecideWorkSpendingLimit(amount: number, bound: UsageCoverageTotalBound): boolean {
  return bound === 'exact' || (bound === 'at_least' && amount > 0);
}

function decideMeasuredWorkSpendingLimit(limit: WorkSpendingLimitV1, measured: ExactUsageMoney,
  amount: number, bound: UsageCoverageTotalBound): WorkSpendingLimitDecisionV1 {
  if (subtractUsageMoney(measured, usageMoneyFromDecimalText(limit.amount)).units < 0n) return { status: 'below_limit', amount, bound };
  return { status: 'reached', amount, bound, response: limit.response };
}

type WorkSpendingLimitMembersV1 = {
  session: Readonly<{ kind: 'session'; sessionId: string }>;
  run: Readonly<{ kind: 'run'; runId: string }>;
};

export type WorkSpendingLimitCheckInputV1<Kind extends keyof WorkSpendingLimitMembersV1 = 'session'> = Readonly<{
  limit: WorkSpendingLimitV1;
  members: readonly WorkSpendingLimitMembersV1[Kind][];
  omitsOtherAccounts: boolean;
}> & {
  session: Readonly<{
    workerSessionDigests?: readonly string[];
    leadSessionIds?: readonly string[];
    requester: Readonly<{ serverId: string; accountId: string }>;
    nowMs?: number;
  }>;
  run: Readonly<{ requester: Readonly<{ accountId: string }>; nowMs: number }>;
}[Kind];

type WorkSpendingLimitRunUsageAmount = Readonly<{ amount: ExactUsageMoney | null; bound: UsageCoverageTotalBound }>;
export type WorkSpendingLimitRunUsageV1 = Readonly<{
  reportedUsd: WorkSpendingLimitRunUsageAmount;
  apiEquivalentUsd: WorkSpendingLimitRunUsageAmount;
  tokens: WorkSpendingLimitRunUsageAmount;
}>;

export const WorkSpendingLimitDateRangeSchema = lazyZodSchema(() => z.strictObject({
  startMs: z.number().check(z.int(), z.nonnegative()),
  endMs: z.number().check(z.int(), z.nonnegative()),
}).check(z.refine(({ startMs, endMs }) => startMs < endMs && Number.isFinite(new Date(endMs).getTime()))));
export type WorkSpendingLimitDateRange = Readonly<z.infer<typeof WorkSpendingLimitDateRangeSchema>>;

export const WorkflowScheduleSpendingAmountV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  amount: z.nullable(SerializedPricedUsageMoneySchema),
  bound: UsageCoverageTotalBoundSchema,
})));
export type WorkflowScheduleSpendingAmountV1 = z.infer<typeof WorkflowScheduleSpendingAmountV1Schema>;

export const WorkflowScheduleSpendingUsageV1Schema = lazyZodSchema(() => z.strictObject({
  runIds: z.array(z.string().check(z.minLength(1))),
  reportedUsd: WorkflowScheduleSpendingAmountV1Schema,
  apiEquivalentUsd: WorkflowScheduleSpendingAmountV1Schema,
  tokens: WorkflowScheduleSpendingAmountV1Schema,
}));
export type WorkflowScheduleSpendingUsageV1 = z.infer<typeof WorkflowScheduleSpendingUsageV1Schema>;

export type ScheduledWorkSpendingLimitCheckInputV1 = Readonly<{
  limit: WorkSpendingLimitV1;
  requester: Readonly<{ serverId: string; accountId: string }>;
  nowMs: number;
  scheduleClaim: Readonly<{
    runId: string;
    readUsage: (dateRange: WorkSpendingLimitDateRange) => Promise<unknown>;
  }>;
}>;

export type UsageActionSpendingLimitCheckInputV1 = WorkSpendingLimitCheckInputV1 | ScheduledWorkSpendingLimitCheckInputV1;
type WorkSessionUsageReader = (request: UsageQueryBatchInput) => Promise<UsageQueryBatchResult | ActionExecuteFailure>;
type WorkRunUsageReader = Readonly<{
  readRuns: (request: Readonly<{ runIds: readonly string[]; dateRange?: WorkSpendingLimitDateRange }>) => Promise<WorkSpendingLimitRunUsageV1>;
}>;

export function resolveWorkSpendingLimitPeriodV1(limit: WorkSpendingLimitV1, nowMs: number): WorkSpendingLimitDateRange | undefined {
  if (limit.period.kind !== 'month') return undefined;
  return resolveMonthlyWorkSpendingLimitPeriodV1(limit.period.timeZoneOffsetMinutes, nowMs);
}

export function resolveMonthlyWorkSpendingLimitPeriodV1(timeZoneOffsetMinutes: number, nowMs: number): WorkSpendingLimitDateRange {
  const month = resolveUsageBucketBounds('month', nowMs, timeZoneOffsetMinutes);
  return { startMs: month.bucketStartMs, endMs: month.bucketEndMs };
}

export function readWorkSpendingLimitMeasuredTotalV1<T>(
  totals: Readonly<{ tokens: T; reportedUsd: T; apiEquivalentUsd: T }>, measure: WorkUsageMeasure,
): T {
  return measure === 'tokens' ? totals.tokens : measure === 'reported' ? totals.reportedUsd : totals.apiEquivalentUsd;
}

export type WorkSpendingLimitCheckResultV1 =
  | WorkSpendingLimitDecisionV1
  | Readonly<{ status: 'limit_not_known_here' }>;

export type WorkSpendingLimitCheckV1 = (input: WorkSpendingLimitCheckInputV1) => Promise<WorkSpendingLimitCheckResultV1>;

export function checkWorkSpendingLimitV1(
  input: WorkSpendingLimitCheckInputV1, readUsage: WorkSessionUsageReader, signal?: AbortSignal,
): Promise<WorkSpendingLimitDecisionV1>;
export function checkWorkSpendingLimitV1(
  input: WorkSpendingLimitCheckInputV1<'run'>, readUsage: WorkRunUsageReader, signal?: AbortSignal,
): Promise<WorkSpendingLimitDecisionV1>;
export async function checkWorkSpendingLimitV1(
  input: WorkSpendingLimitCheckInputV1 | WorkSpendingLimitCheckInputV1<'run'>,
  readUsage: WorkSessionUsageReader | WorkRunUsageReader,
  signal?: AbortSignal,
): Promise<WorkSpendingLimitDecisionV1> {
  const { limit, members, omitsOtherAccounts, nowMs } = input;
  const measure = workSpendingLimitMeasureV1(limit.basis);
  if (typeof readUsage !== 'function') {
    const runIds = members.flatMap(member => member.kind === 'run' ? [member.runId] : []);
    if (runIds.length === 0) return decideWorkSpendingLimitV1(limit, undefined, omitsOtherAccounts);
    const dateRange = resolveWorkSpendingLimitPeriodV1(limit, nowMs ?? Date.now());
    const result = await readUsage.readRuns({ runIds, dateRange });
    signal?.throwIfAborted();
    const total = readWorkSpendingLimitMeasuredTotalV1(result, measure);
    const bound = omitsOtherAccounts && total.bound === 'exact' ? 'at_least' : total.bound;
    if (total.amount === null) return { status: 'unresolved', amount: null, bound };
    const amount = usageMoneyToNumber(total.amount);
    if (!canDecideWorkSpendingLimit(amount, bound)) return { status: 'unresolved', amount, bound };
    return decideMeasuredWorkSpendingLimit(limit, total.amount, amount, bound);
  }
  const sessionIds = new Set(members.flatMap(member => member.kind === 'session' ? [member.sessionId] : []));
  const unmatched = new Set('workerSessionDigests' in input ? input.workerSessionDigests : undefined);
  if (unmatched.size > 0) for (const id of sessionIds) unmatched.delete(digestTodoWorkerSessionIdV1(id));
  // Usage normalizes an empty Session filter to Account-wide scope.
  if (sessionIds.size === 0 && unmatched.size === 0) return decideWorkSpendingLimitV1(limit, undefined, omitsOtherAccounts);
  const { normalizeUsageQuery } = await import('../inputs/usageQuery.js');
  const timeZoneOffsetMinutes = limit.period.kind === 'month' ? limit.period.timeZoneOffsetMinutes : 0;
  const dateRange = resolveWorkSpendingLimitPeriodV1(limit, nowMs ?? Date.now());
  const query = {
    period: dateRange ?? { relative: 'all' },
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

  const matchedAccounting = accounting && matched.length > 0 ? {
    coverage: accounting.coverage,
    totals: {
      eventCount: matched.reduce((sum, row) => sum + row.eventCount, 0),
      tokens: matched.reduce((sum, row) => addUsageMeasuredTokens(sum, row.tokens), createEmptyUsageTokens()),
      cost: aggregateUsageCostPartitions(matched.map(row => row.cost), measure === 'tokens' ? 'reported' : measure),
    },
  } : undefined;
  // Complete ranked Usage already has the totals for the owner Sessions matched above.
  // Read them directly unless a scoped report can narrow incomplete Account coverage.
  if (ranking?.complete && readWorkUsageTotalV1(matchedAccounting, measure).bound === 'exact') {
    return decideWorkSpendingLimitV1(limit, matchedAccounting, omitsOtherAccounts);
  }

  const resolved = new Set(matched.map(row => row.key));
  if (unmatched.size > 0 && !ranking?.complete) for (const id of sessionIds) resolved.add(id);
  // A scoped retry uses the matched Sessions' coverage, excluding unrelated Account gaps.
  if (resolved.size > 0) {
    const scoped = await readScoped(resolved);
    if (scoped?.accounting) return decideWorkSpendingLimitV1(limit, scoped.accounting,
      omitsOtherAccounts || !ranking?.complete);
  }

  return decideWorkSpendingLimitV1(limit, matchedAccounting, omitsOtherAccounts || !ranking?.complete);
}
