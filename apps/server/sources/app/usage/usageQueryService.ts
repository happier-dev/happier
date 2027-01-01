import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { resolveUsageCostBasis } from '@happier-dev/protocol/usage/usageCostFacts';
import { readUsageCoverageTotalBound, type UsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { WorkSpendingLimitRunUsageV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { workflowRunUsageWhere, type WorkflowRunUsageFilters } from './query/usageQueryFilters';
import { SCOPED_USAGE_EVENT_DB_ROW_SELECT, toScopedUsageEventRow } from './query/scopedUsageEventRow';
import { resolveScopedUsageContributions, type ScopedUsageEventRow } from './query/resolveScopedUsageContributions';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { createUsageMoneyAccumulator, readUsageMoney, usageMoneyFromNumber, type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import { createUsageModelCostEstimator, priceUsageObservation } from '@happier-dev/protocol/usage/usageCostProjection';
import { readUsagePricingTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
import { captureUsageModelPriceCatalog, resolveCapturedUsageModelPriceCatalog } from './usageModelPriceCatalog';
import { PAID_AUTOMATIC_WORK_USAGE_SOURCE } from './usageSourceClassifier';
import { getUsageAnalyticsRankedDimensions, projectUsageRankCoverage, type UsageAnalyticsPricingPartitions } from '@happier-dev/protocol/usage/usageLeaderProjection';
import { getUsageAnalyticsQueryRequestKey, hasUsageEngineTimelineDemand, hasUsageTimelineDemand, type UsageAnalyticsContribution, type UsageAnalyticsBreakdowns, type UsageAnalyticsQueryRequest, type UsageAnalyticsQueryResponse, type UsageAnalyticsSeriesBucket } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from "@/storage/inTx";
import {
    buildUsageInsightsSteps,
    groupUsageContributionsByBucket,
    type UsageContributionBucketGroup,
} from "./query/buildUsagePremiumSections";
import { hasCompleteUsageCostEvidence, readUsagePageCostProjectionBasis, repriceUsageAnalyticsCoverage, repriceUsageAnalyticsResponseSteps } from '@happier-dev/protocol/usage/usageCost';
import { projectUsageAnalyticsSummarySteps } from '@happier-dev/protocol/usage/usageSummary';
import { createEmptyUsageCost } from "./usageMetrics";
import { projectUsageCoverageEvidence, type NativeUsageCoverageFacts } from './query/projectUsageCoverageEvidence';
import { buildUsageResultProjectionSteps, projectScopedUsageContribution } from "./query/buildUsageResultProjection";
import { projectUsageContributionTotalsSteps, projectUsageRecordedActivity, type UsageContextRow } from '@happier-dev/protocol/usage/usageActivityProjectionFacts';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import type { UsageAnalyticsPopulation } from './query/projectUsageAnalyticsPopulation';
import type { UsageQueryTiming } from './query/usageQueryTiming';
import { captureUsageAnalyticsBatch, projectUsageAnalyticsBatch } from './query/readUsageAnalyticsBatch';
import { inUsageAnalyticsSlices } from './query/usageAnalyticsSlices';
import { getUsageAnalyticsScopeKeyDimensions, selectUsageScopeKeys } from '@happier-dev/protocol/usage/usageFilterOptions';


function* buildSeriesFromGrouped(
    groupedBuckets: readonly UsageContributionBucketGroup<UsageAnalyticsContribution>[],
    shouldYield: () => boolean,
    contexts?: ReadonlyMap<number, readonly UsageContextRow[]>,
): Generator<void, UsageAnalyticsSeriesBucket[], void> {
    const series: UsageAnalyticsSeriesBucket[] = [];
    for (const { bucketStartMs, bucketEndMs, rows } of groupedBuckets) {
        const { eventCount, tokens, cost, context } = yield* projectUsageContributionTotalsSteps(rows, createEmptyUsageCost(), shouldYield,
            contexts ? contexts.get(bucketStartMs) ?? [] : undefined);
        series.push({
            bucketStartMs,
            bucketEndMs,
            eventCount,
            tokens,
            cost,
            ...(context !== undefined ? { context } : {}),
        });
    }
    return series;
}

/** The automatic-work budget measures settled USD in the same UTC month as Team limits. */
export async function readSettledPaidAutomaticWorkMonthInTx(tx: Tx, input: Readonly<{
    accountId: string;
    now: Date;
}>): Promise<Readonly<{ settledUsd: ExactUsageMoney; resetsAt: Date }>> {
    const { bucketStartMs, bucketEndMs } = resolveUsageBucketBounds('month', input.now.getTime(), 0);
    const resetsAt = new Date(bucketEndMs);
    const costs = await tx.usageEvent.findMany({
        where: {
            accountId: input.accountId,
            source: PAID_AUTOMATIC_WORK_USAGE_SOURCE,
            observedAt: { gte: new Date(bucketStartMs), lt: resetsAt },
            currency: 'USD',
            reportedCostUsd: { not: null },
        },
        select: { reportedCostUsd: true },
    });
    const total = createUsageMoneyAccumulator(usageMoneyFromNumber(0));
    for (const { reportedCostUsd } of costs) {
        if (reportedCostUsd !== null) total.add(usageMoneyFromNumber(reportedCostUsd));
    }
    return { settledUsd: total.value(), resetsAt };
}

/** Workflow membership covers attributed settlement only. Older events and independent Runs can be missing. */
export async function readWorkflowRunUsageInTx(tx: Tx, input: Readonly<{
    accountId: string;
    filters: WorkflowRunUsageFilters;
    dateRange?: Readonly<{ startMs: number; endMs: number }>;
}>): Promise<WorkSpendingLimitRunUsageV1> {
    const range = input.dateRange;
    const runIds = [...new Set(input.filters.workflowRunIds)];
    const rows: ScopedUsageEventRow[] = [];
    for (const ids of portableQueryChunks({ values: runIds, bindingsPerValue: 1, fixedBindings: range ? 5 : 3 })) {
        const batch = await tx.usageEvent.findMany({
            where: {
                accountId: input.accountId,
                ...workflowRunUsageWhere(ids),
                ...(range ? { observedAt: { gte: new Date(range.startMs), lt: new Date(range.endMs) } } : {}),
            },
            select: SCOPED_USAGE_EVENT_DB_ROW_SELECT,
        });
        for (const row of batch) rows.push(toScopedUsageEventRow(row));
    }
    const { totalContributions, coverageReasons } = resolveScopedUsageContributions(rows);
    const reportedUsd = workflowRunUsageAmount();
    const apiEquivalentUsd = workflowRunUsageAmount();
    const tokens = workflowRunUsageAmount();
    if (totalContributions.length > 0) {
        const catalog = resolveCapturedUsageModelPriceCatalog(await captureUsageModelPriceCatalog(tx));
        const estimate = createUsageModelCostEstimator(catalog);
        for (const row of totalContributions) {
            const categories = readUsagePricingTokenCategories(projectScopedUsageContribution(row));
            const { cost } = priceUsageObservation(row.cost, row.modelId, categories, catalog, {},
                'api_equivalent', estimate(row.modelId, categories));
            const reported = resolveUsageCostBasis(row.cost, 'reported');
            const api = resolveUsageCostBasis(cost, 'api_equivalent');
            const totalTokens = resolveUsageMeasuredTokens(row.tokens).total;
            if (reported?.currency === 'USD') reportedUsd.add(readUsageMoney(reported, 'amountUsd', reported.amountUsd));
            if (api?.currency === 'USD') apiEquivalentUsd.add(readUsageMoney(api, 'amountUsd', api.amountUsd));
            if (totalTokens !== null) tokens.add(readUsageMoney(row.tokens, 'total', totalTokens));
        }
    }
    const coverage = { status: 'partial', range: { complete: false }, reasons: coverageReasons } as const;
    const costBound = readUsageCoverageTotalBound(coverage, 'cost');
    return {
        reportedUsd: reportedUsd.read(costBound),
        apiEquivalentUsd: apiEquivalentUsd.read(costBound),
        tokens: tokens.read(readUsageCoverageTotalBound(coverage, 'tokens')),
    };
}

function workflowRunUsageAmount() {
    const total = createUsageMoneyAccumulator(usageMoneyFromNumber(0));
    let measured = false;
    return {
        add(amount: ExactUsageMoney) {
            measured = true;
            total.add(amount);
        },
        read(bound: UsageCoverageTotalBound): WorkSpendingLimitRunUsageV1['tokens'] {
            return measured ? { amount: total.value(), bound } : { amount: null, bound: 'unknown' };
        },
    };
}

export async function queryUsageAnalytics(
    accountId: string,
    request: UsageAnalyticsQueryRequest,
    isReaderClosed?: () => boolean,
    includeContributions = true,
): Promise<UsageAnalyticsQueryResponse> {
    const singles = new Set(includeContributions ? [getUsageAnalyticsQueryRequestKey(request)] : []);
    const captured = await captureUsageAnalyticsBatch(accountId, [request], isReaderClosed, singles);
    return onlyUsageAnalyticsResult(await projectUsageAnalyticsBatch(captured, [request], includeContributions, false, undefined, undefined, isReaderClosed));
}

function onlyUsageAnalyticsResult({ results: [result], priceCatalog }: Awaited<ReturnType<typeof projectUsageAnalyticsBatch>>): UsageAnalyticsQueryResponse {
    if (!result || !('value' in result)) throw new Error('Usage analytics projection failed');
    return { ...result.value, priceCatalog };
}

/** Output projection borrows captured Session counts and native coverage. */
export interface UsageAnalyticsProjectionContext {
    messageCountsBySession: ReadonlyMap<string, number> | undefined;
    nativeCoverage?: NativeUsageCoverageFacts;
}

/** A captured Session count is admitted only for selected private, unfiltered execution membership. */
export function selectUsageMessageCounts(
    request: UsageAnalyticsQueryRequest,
    sessionIds: readonly string[],
    messageCountsBySession: ReadonlyMap<string, number> | undefined,
): { messageCount: number } | undefined {
    if (request.population === 'public_eligible_personal' || request.filters?.execution !== undefined
        || messageCountsBySession === undefined) return undefined;
    return { messageCount: sessionIds.reduce((count, sessionId) =>
        count + (messageCountsBySession.get(sessionId) ?? 0), 0) };
}

interface PreparedUsageAnalyticsProjection {
    value: UsageAnalyticsQueryResponse;
    pricingPartitions?: UsageAnalyticsPricingPartitions;
    select: (request: UsageAnalyticsQueryRequest, captured: UsageAnalyticsProjectionContext) => UsageAnalyticsQueryResponse;
}

/** The scalar API drains the same preparation units without changing its synchronous contract. */
export function prepareUsageAnalyticsProjection(snapshot: UsageAnalyticsProjectionContext, request: UsageAnalyticsQueryRequest,
    priceCatalog: UsageModelPriceCatalog, population: UsageAnalyticsPopulation): PreparedUsageAnalyticsProjection {
    const preparation = prepareUsageAnalyticsProjectionSteps(snapshot, request, priceCatalog, population);
    let next = preparation.next();
    while (!next.done) next = preparation.next();
    return next.value;
}

/** One admitted population/coordinate owns its union. Batch callers can service I/O between real projection units. */
export function* prepareUsageAnalyticsProjectionSteps(snapshot: UsageAnalyticsProjectionContext, request: UsageAnalyticsQueryRequest,
    priceCatalog: UsageModelPriceCatalog, population: UsageAnalyticsPopulation, timing?: UsageQueryTiming, groupPrices = false, retainContributions = true): Generator<void, PreparedUsageAnalyticsProjection, void> {
    const { totalContributions, evidenceRows, costMode } = population;
    const publicPopulation = request.population === 'public_eligible_personal';
    const rankedDimensions = getUsageAnalyticsRankedDimensions(request);
    const grouped = groupPrices && !population.chartContributions && !publicPopulation && rankedDimensions.size === 0 && !hasUsageTimelineDemand(request);
    const scope = new Set(publicPopulation ? [] : getUsageAnalyticsScopeKeyDimensions(request));
    const { contributions: rows, coverage, projectCoverage, tokenCategories, scopeKeys } = yield* inUsageAnalyticsSlices(shouldYield =>
        buildUsageResultProjectionSteps({
            contributions: totalContributions, coverageReasons: population.coverageReasons, evidenceRows,
            coverageEvidence: population.coverageEvidence ?? projectUsageCoverageEvidence(evidenceRows, request.dateRange, snapshot.nativeCoverage, request.filters),
            request, scope, dimensionRows: population.dimensionRows,
        }, shouldYield), timing);
    const totals = yield* inUsageAnalyticsSlices(shouldYield =>
        projectUsageContributionTotalsSteps(rows, createEmptyUsageCost(), shouldYield, population.contextRows), timing);
    yield;
    const sessionIds = population.sessionIds ?? [...new Set(rows.flatMap(row => row.sessionId === null ? [] : [row.sessionId]))];
    // Whole-Session counts cannot prove membership in a selected execution population.
    const messageCounts = selectUsageMessageCounts(request, sessionIds, snapshot.messageCountsBySession);
    const chartRows = population.chartContributions ?? rows;
    const insights = request.includeInsights && messageCounts
        ? yield* inUsageAnalyticsSlices(shouldYield => buildUsageInsightsSteps(
            chartRows, messageCounts, { sessionCount: sessionIds.length, modelChangeCount: population.modelChangeCount ?? 0 },
            request.timeZoneOffsetMinutes, shouldYield))
        : undefined;
    const messageStats = messageCounts
        ? {
            sessionCount: sessionIds.length,
            messageCount: messageCounts.messageCount,
        }
        : undefined;
    yield;
    const breakdowns: UsageAnalyticsBreakdowns | undefined = request.breakdowns?.length ? {} : undefined;
    const includeEngineTimeline = hasUsageEngineTimelineDemand(request);
    const needsTimeBuckets = request.includeSeries || request.includeModelTimeline || includeEngineTimeline;
    // Bucket rows once per projection using fixed-width arithmetic where valid;
    // series, model timeline, and engine timeline all reuse this partition.
    const groupedBuckets = needsTimeBuckets
        ? groupUsageContributionsByBucket(chartRows, request.granularity, request.timeZoneOffsetMinutes)
        : undefined;
    const timelineBuckets = groupedBuckets?.length ? groupedBuckets.map(({ bucketStartMs, bucketEndMs }) => ({
        bucketStartMs, bucketEndMs, leaders: [],
    })) : undefined;
    const modelTimeline = request.includeModelTimeline ? timelineBuckets : undefined;
    const engineTimeline = includeEngineTimeline ? timelineBuckets : undefined;
    const seriesContexts = request.includeSeries && population.contextRows
        ? new Map(groupUsageContributionsByBucket(population.contextRows, request.granularity, request.timeZoneOffsetMinutes)
            .map(bucket => [bucket.bucketStartMs, bucket.rows] as const)) : undefined;
    const series = request.includeSeries && groupedBuckets
        ? yield* inUsageAnalyticsSlices(shouldYield => buildSeriesFromGrouped(groupedBuckets, shouldYield, seriesContexts))
        : undefined;
    if (request.includeSeries) yield;
    const activity = request.includeActivity
        ? projectUsageRecordedActivity(chartRows, request.activityResolution, request.timeZoneOffsetMinutes)
        : undefined;
    if (request.includeActivity) yield;
    const raw: UsageAnalyticsQueryResponse = {
        v: 1,
        totals,
        series,
        breakdowns,
        scopeKeys: scopeKeys.length ? scopeKeys : undefined,
        insights: request.includeInsights ? insights : undefined,
        activity,
        leaders: undefined,
        modelTimeline,
        engineTimeline,
        messageStats,
        // Repricing fills this field; retain its wire order across direct and cached projections.
        costFacts: undefined,
        coverage,
        contributions: grouped ? rows : undefined,
        ...(tokenCategories ? { tokenCategories } : {}),
    };
    // Compact delivery already owns tariff-linear populations. Prepare them
    // before pricing when no consumer requests priced event detail. Ranking
    // preparation still uses the rich owner, which chooses cost-ordered entries.
    const operands = grouped ? yield* inUsageAnalyticsSlices(shouldYield => projectUsageAnalyticsSummarySteps({ ...raw, priceCatalog }, request, undefined, shouldYield)) : raw;
    const priced = yield* inUsageAnalyticsSlices(shouldYield => repriceUsageAnalyticsResponseSteps(operands, priceCatalog, {}, costMode, request,
        shouldYield, undefined, { groupRankedPrices: groupPrices && !grouped && !publicPopulation,
            projectedRows: grouped ? undefined : rows, rankedRows: population.rankedContributions,
            chartRows: population.chartContributions, contextRows: population.contextRows, includeCalendar: request.includeActivity }), timing, 'price');
    // The delivery owner still consumes admitted row identity for Session/turn
    // membership. These unpriced rows cannot reach a requested detail page.
    const value = grouped ? { ...priced, contributions: raw.contributions } : priced;
    const pricingPartitions = readUsagePageCostProjectionBasis(value)?.partitions;
    const coverageFor = (selected: UsageAnalyticsQueryRequest, response: UsageAnalyticsQueryResponse) => {
        const { ranked, truncated } = projectUsageRankCoverage(selected, response, pricingPartitions);
        const admitted = projectCoverage(selected, ranked, truncated);
        return repriceUsageAnalyticsCoverage(admitted, admitted, value.costFacts?.some(fact => fact.kind === 'unpriced') ?? false);
    };
    value.coverage = coverageFor(request, value);
    // Compact delivery must also release the detail held by the private pricing witness.
    // Summaries and requested detail keep these operands until their consumers finish.
    if (!retainContributions) delete value.contributions;
    return { value, pricingPartitions,
        select(selected: UsageAnalyticsQueryRequest, selectedSnapshot: UsageAnalyticsProjectionContext): UsageAnalyticsQueryResponse {
        const hasMessages = selectedSnapshot.messageCountsBySession !== undefined;
        const response: UsageAnalyticsQueryResponse = { ...value,
            series: selected.includeSeries ? value.series : undefined,
            breakdowns: selected.breakdowns?.length ? Object.fromEntries(selected.breakdowns.map(dimension => [dimension, value.breakdowns?.[dimension]?.slice(0, selected.topLimit)])) : undefined,
            scopeKeys: selectUsageScopeKeys(value.scopeKeys, getUsageAnalyticsScopeKeyDimensions(selected)),
            insights: selected.includeInsights && hasMessages ? value.insights : undefined,
            activity: selected.includeActivity && value.activity ? { ...value.activity,
                calendarDays: selected.activityResolution === 'weekdayHour' ? undefined : value.activity.calendarDays,
                weekdayHourBuckets: selected.activityResolution === 'calendar' ? undefined : value.activity.weekdayHourBuckets } : undefined,
            leaders: selected.includeLeaders && value.leaders ? Object.fromEntries(Object.entries(value.leaders).map(([dimension, entries]) => [dimension, entries?.slice(0, selected.topLimit)])) : undefined,
            modelTimeline: selected.includeModelTimeline ? value.modelTimeline?.map(bucket => ({ ...bucket, leaders: bucket.leaders.slice(0, selected.topLimit) })) : undefined,
            engineTimeline: hasUsageEngineTimelineDemand(selected) ? value.engineTimeline?.map(bucket => ({ ...bucket, leaders: bucket.leaders.slice(0, selected.topLimit) })) : undefined,
            messageStats: hasMessages ? value.messageStats : undefined,
        };
        response.coverage = coverageFor(selected, response);
        const complete = hasCompleteUsageCostEvidence(response);
        response.costFacts = value.costFacts?.map(fact => ({ ...fact, complete: fact.kind !== 'unpriced' && complete }));
        return response;
    } };
}
