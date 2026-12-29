import type { UsageAnalyticsSummary, UsageAnalyticsTokens, UsageAnalyticsSourceContext } from './usageAnalyticsContracts.js';
import { addUsageMeasurements, resolveUsageMeasuredTokens } from './usageAggregation.js';
import type { UsageBucketBounds } from './usageCalendar.js';
import { addCompleteUsageInputTokenCategories, hasZeroUsageTokens, type UsageInputTokenCategories } from './usageTokenCategories.js';

interface ExecutionContribution {
    tokens: Pick<UsageAnalyticsTokens, 'total'> & Partial<UsageAnalyticsTokens>;
    sourceContext?: Pick<UsageAnalyticsSourceContext, 'execution'>;
    tokenCategories?: UsageInputTokenCategories;
}

type ExecutionSourceGroup = UsageAnalyticsSummary['execution']['groups'][number];
type Execution = ExecutionSourceGroup['execution'];
type ExecutionBucket = NonNullable<ExecutionSourceGroup['buckets']>[number] & { tokenCategories: UsageInputTokenCategories };
type ExecutionChart = Readonly<{
    rows: readonly (ExecutionContribution & { observedAtMs: number })[];
    bucketAt: (observedAtMs: number) => UsageBucketBounds;
}>;
type ExecutionSummaryOptions = Readonly<{ includeContributions: false; chart?: ExecutionChart }>;
const zeroInput: UsageInputTokenCategories = { input: 0, cacheRead: 0, cacheWrite: 0 };

function groupExecutionBuckets({ rows, bucketAt }: ExecutionChart) {
    const groups = new Map<Execution, Map<number, ExecutionBucket>>();
    for (const row of rows) {
        const execution = row.sourceContext?.execution ?? 'unknown';
        let buckets = groups.get(execution);
        if (!buckets) groups.set(execution, buckets = new Map());
        const { bucketStartMs, bucketEndMs } = bucketAt(row.observedAtMs);
        const start = Math.max(0, bucketStartMs);
        const amount = resolveUsageMeasuredTokens(row.tokens).total;
        const current = buckets.get(start);
        const tokenCategories = addCompleteUsageInputTokenCategories(current?.tokenCategories ?? zeroInput, row.tokenCategories);
        if (current) {
            current.tokens = addUsageMeasurements(current.tokens, amount);
            current.tokenCategories = tokenCategories;
        } else {
            buckets.set(start, { bucketStartMs: start, bucketEndMs, tokens: amount, tokenCategories });
        }
    }
    return groups;
}

/** Recombine execution groups without changing the query's grid or filling unobserved buckets. */
export function combineUsageExecutionInputBuckets(groups: readonly ExecutionSourceGroup[]) {
    const buckets = new Map<number, { bucketStartMs: number; bucketEndMs: number; tokenCategories: UsageInputTokenCategories }>();
    for (const group of groups) {
        for (const { bucketStartMs, bucketEndMs, tokenCategories } of group.buckets ?? []) {
            const current = buckets.get(bucketStartMs);
            const categories = addCompleteUsageInputTokenCategories(current?.tokenCategories ?? zeroInput, tokenCategories);
            if (current) current.tokenCategories = categories;
            else buckets.set(bucketStartMs, { bucketStartMs, bucketEndMs, tokenCategories: categories });
        }
    }
    return [...buckets.values()].sort((a, b) => a.bucketStartMs - b.bucketStartMs);
}

interface UsageExecutionSourceFacts {
    /** Coverage of execution attribution for these supplied reconciled contributions, not history completeness. */
    coverage: 'complete' | 'partial' | 'unknown';
    totalTokens: number | null;
    tokensFromParts?: true;
    tokenCategories?: UsageInputTokenCategories;
    hasUnmeasuredTokens?: true;
    groups: ExecutionSourceGroup[];
}

export interface UsageExecutionSourceSummary<T extends ExecutionContribution> extends UsageExecutionSourceFacts {
    groups: Array<ExecutionSourceGroup & { contributions: T[] }>;
}

/** Capture location, source names and Session linkage cannot substitute for witnessed execution. */
export function summarizeUsageExecutionSources<T extends ExecutionContribution>(
    contributions: readonly T[] | undefined,
): UsageExecutionSourceSummary<T>;
export function summarizeUsageExecutionSources<T extends ExecutionContribution>(
    contributions: readonly T[] | undefined,
    options: ExecutionSummaryOptions,
): UsageExecutionSourceFacts;
export function summarizeUsageExecutionSources<T extends ExecutionContribution>(
    contributions: readonly T[] | undefined,
    options?: ExecutionSummaryOptions,
): UsageExecutionSourceFacts {
    if (!contributions) return { coverage: 'unknown', totalTokens: null, groups: [] };
    const groups = new Map<UsageAnalyticsSourceContext['execution'], {
        tokens: number | null; tokensFromParts?: true; contributions?: T[];
    }>();
    let totalTokens: number | null = contributions.length === 0 ? 0 : null;
    let tokensFromParts = false;
    let tokenCategories = zeroInput;
    let hasUnmeasuredTokens = false;
    for (const row of contributions) {
        const execution = row.sourceContext?.execution ?? 'unknown';
        let group = groups.get(execution);
        if (!group) {
            group = { tokens: null, ...(options?.includeContributions === false ? {} : { contributions: [] }) };
            groups.set(execution, group);
        }
        const measured = resolveUsageMeasuredTokens(row.tokens);
        group.tokens = addUsageMeasurements(group.tokens, measured.total);
        if (measured.fromParts) group.tokensFromParts = true;
        group.contributions?.push(row);
        totalTokens = addUsageMeasurements(totalTokens, measured.total);
        tokensFromParts ||= measured.fromParts;
        if (options) {
            tokenCategories = addCompleteUsageInputTokenCategories(tokenCategories, row.tokenCategories);
            // A sum of known parts can display zero while other parts are unmeasured.
            hasUnmeasuredTokens ||= measured.total === null
                || (measured.total === 0 && measured.fromParts && !hasZeroUsageTokens(row.tokens));
        }
    }
    const bucketsByExecution = options?.chart && groupExecutionBuckets(options.chart);
    return {
        coverage: groups.has('unknown') ? groups.size === 1 ? 'unknown' : 'partial' : 'complete',
        totalTokens,
        ...(tokensFromParts ? { tokensFromParts: true } : {}),
        ...(options ? { tokenCategories } : {}),
        ...(hasUnmeasuredTokens ? { hasUnmeasuredTokens: true } : {}),
        groups: (['happier', 'outside', 'unknown'] as const).flatMap(execution => {
            const group = groups.get(execution);
            return group ? [{
                execution, ...group,
                share: totalTokens !== null && totalTokens > 0 && group.tokens !== null ? group.tokens / totalTokens : null,
                ...(bucketsByExecution ? {
                    buckets: [...bucketsByExecution.get(execution)?.values() ?? []].sort((a, b) => a.bucketStartMs - b.bucketStartMs),
                } : {}),
            }] : [];
        }),
    };
}
