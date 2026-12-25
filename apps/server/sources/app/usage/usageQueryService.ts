import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { createUsageMoneyAccumulator, usageMoneyFromNumber, type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import { PAID_AUTOMATIC_WORK_USAGE_SOURCE } from './usageSourceClassifier';
import { getUsageAnalyticsRankedDimensions, type UsageAnalyticsPricingPartitions } from '@happier-dev/protocol/usage/usageLeaderProjection';
import { getUsageAnalyticsQueryRequestKey, hasUsageEngineTimelineDemand, hasUsageTimelineDemand, type UsageAnalyticsBreakdowns, type UsageAnalyticsQueryRequest, type UsageAnalyticsQueryResponse, type UsageAnalyticsSeriesBucket, type UsageAnalyticsTotals, type UsageObservationContext } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from "@/storage/inTx";
import {
    buildUsageActivity,
    buildUsageInsights,
    groupUsageContributionsByBucket,
    type UsageContributionBucketGroup,
} from "./query/buildUsagePremiumSections";
import { resolveUsageContributionDimensionKey } from '@happier-dev/protocol/usage/usageCostFacts';
import { hasCompleteUsageCostEvidence, readUsagePageCostProjectionBasis, repriceUsageAnalyticsCoverage, repriceUsageAnalyticsResponseSteps } from '@happier-dev/protocol/usage/usageCost';
import { projectUsageAnalyticsSummarySteps } from '@happier-dev/protocol/usage/usageSummary';
import { resolveCapturedUsageModelPriceCatalog, type CapturedUsageModelPriceCatalog } from './usageModelPriceCatalog';
import { usageContributionEventCount, type ScopedUsageContribution, type ScopedUsageReplayContext } from "./query/resolveScopedUsageContributions";
import { createEmptyUsageCost, createEmptyUsageTokens } from "./usageMetrics";
import type { UsageQueryEvent } from "./query/loadUsageEventsForQuery";
import { projectUsageCoverageEvidence } from './query/projectUsageCoverageEvidence';
import { buildUsageResultProjectionSteps, projectUsageResultDimensions } from "./query/buildUsageResultProjection";
import { addUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { compareUsageContributionOrder, readUsageContextOrder, usageContextOrder, type UsageContributionOrder, type UsageContextOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { projectUsageContributionTotals } from '@happier-dev/protocol/usage/usageActivityProjectionFacts';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { projectUsageAnalyticsPopulation, type UsageAnalyticsPopulation } from './query/projectUsageAnalyticsPopulation';
import type { UsageQueryTiming } from './query/usageQueryTiming';
import type { ScopedUsageEvidenceRow } from './query/scopedUsageEventRow';
import { captureUsageAnalyticsBatch, captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './query/readUsageAnalyticsBatch';
import { inUsageAnalyticsSlices } from './query/usageAnalyticsSlices';
import { getUsageAnalyticsScopeKeyDimensions, selectUsageScopeKeys } from '@happier-dev/protocol/usage/usageFilterOptions';


function readContributionContext(row: ScopedUsageContribution): UsageObservationContext | undefined {
    if (row.contextUsedTokens == null && row.contextWindowTokens == null) return undefined;
    return {
        usedTokens: row.contextUsedTokens,
        windowTokens: row.contextWindowTokens,
    };
}

function toUsageTotals(rows: ScopedUsageContribution[]): UsageAnalyticsTotals {
    return projectUsageContributionTotals(rows.map(row => ({ tokens: row.tokens,
        eventCount: usageContributionEventCount(row), context: readContributionContext(row), observedAtMs: row.observedAt.getTime(),
        [usageContextOrder]: (row as UsageContextOrder)[usageContextOrder] })), createEmptyUsageCost());
}

function buildSeriesFromGrouped(
    groupedBuckets: readonly UsageContributionBucketGroup<ScopedUsageContribution>[],
): UsageAnalyticsSeriesBucket[] {
    return groupedBuckets.map(({ bucketStartMs, bucketEndMs, rows }) => {
        let eventCount = 0;
        let tokens = createEmptyUsageTokens();
        let context: UsageObservationContext | undefined;
        let contextOrder: UsageContributionOrder | undefined;
        for (const row of rows) {
            eventCount += usageContributionEventCount(row);
            tokens = addUsageMeasuredTokens(tokens, row.tokens);
            const reading = readContributionContext(row);
            if (!reading) continue;
            const order = readUsageContextOrder(row, row.observedAt.getTime());
            if (!contextOrder || compareUsageContributionOrder(order, contextOrder) >= 0) {
                context = reading;
                contextOrder = order;
            }
        }
        return {
            bucketStartMs,
            bucketEndMs,
            eventCount,
            tokens,
            cost: createEmptyUsageCost(),
            ...(context !== undefined ? { context } : {}),
        };
    });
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

/** All standalone reads share the batch owner's accounting and supporting snapshots. */
export async function captureUsageAnalytics(accountId: string, request: UsageAnalyticsQueryRequest,
    isReaderClosed?: () => boolean): Promise<UsageAnalyticsSnapshot> {
    const captured = await captureUsageAnalyticsBatch(accountId, [request], isReaderClosed);
    return captured.snapshots.get(getUsageAnalyticsQueryRequestKey(request))!;
}

export interface UsageAnalyticsSnapshot {
    rows: Array<Omit<UsageQueryEvent, 'agentId'> & Pick<ScopedUsageEvidenceRow, 'agentId'>>;
    nativeCoverage?: import('./query/projectUsageCoverageEvidence').NativeUsageCoverageFacts;
    /** PostgreSQL capture leaves historical metadata opaque until the read completes. */
    rawEvidenceRows?: readonly import('./query/scopedUsageEventRow').ScopedUsageEvidenceDbRow[];
    evidenceRows?: readonly ScopedUsageEvidenceRow[];
    normalizedEvidenceById?: ReadonlyMap<string, ScopedUsageEvidenceRow>;
    replayContext?: ScopedUsageReplayContext;
    /** The canonical replay owner has already prepared this exact captured request. */
    preparedQueryKey?: string;
    legacyReports: Array<{ id: string; sessionId: string | null; key: string; data: unknown; createdAt: Date; updatedAt: Date }>;
    priceCatalog: CapturedUsageModelPriceCatalog;
    messageCountsBySession: ReadonlyMap<string, number> | undefined;
}

/** Output projection borrows captured Session counts and any source facts Coverage still needs. */
export type UsageAnalyticsProjectionContext = Pick<UsageAnalyticsSnapshot, 'messageCountsBySession' | 'nativeCoverage'>;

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

/** Composing readers retain the caller's snapshot; standalone entry points use captureUsageAnalytics. */
export async function captureUsageAnalyticsInTx(
    tx: Tx,
    accountId: string,
    request: UsageAnalyticsQueryRequest,
    isReaderClosed?: () => boolean,
): Promise<UsageAnalyticsSnapshot> {
    const captured = await captureUsageAnalyticsBatchInTx(tx, accountId, [request], isReaderClosed);
    return captured.snapshots.get(getUsageAnalyticsQueryRequestKey(request))!;
}

/** Live scalar requests use the batch owner's cooperative fold, pricing and projection. */
export async function projectUsageAnalyticsAsync(snapshot: UsageAnalyticsSnapshot,
    request: UsageAnalyticsQueryRequest, isReaderClosed?: () => boolean): Promise<UsageAnalyticsQueryResponse> {
    const batch = await projectUsageAnalyticsBatch({
        snapshots: new Map([[getUsageAnalyticsQueryRequestKey(request), snapshot]]),
        priceCatalog: snapshot.priceCatalog,
    }, [request], true, false, undefined, undefined, isReaderClosed);
    return onlyUsageAnalyticsResult(batch);
}

/** Pure synchronous consumers drain the same projection steps without retaining a pooled connection. */
export function projectUsageAnalytics(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest,
    priceCatalog: UsageModelPriceCatalog = resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog),
    population: UsageAnalyticsPopulation = projectUsageAnalyticsPopulation(snapshot, request)): UsageAnalyticsQueryResponse {
    return prepareUsageAnalyticsProjection(snapshot, request, priceCatalog, population).value;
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
    const grouped = groupPrices && !publicPopulation && rankedDimensions.size === 0 && !hasUsageTimelineDemand(request);
    const totals = toUsageTotals(totalContributions);
    yield;
    const sessionIds = Array.from(
        new Set(
            totalContributions.flatMap((row) => (row.sessionId ? [row.sessionId] : [])),
        ),
    );
    // Whole-Session counts cannot prove membership in a selected execution population.
    const messageCounts = selectUsageMessageCounts(request, sessionIds, snapshot.messageCountsBySession);
    const insights = request.includeInsights && messageCounts
        ? buildUsageInsights(totalContributions, messageCounts, request.timeZoneOffsetMinutes, population.modelOrder)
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
    // series, model timeline, engine timeline, and cardinality checks all reuse this partition.
    const groupedBuckets = needsTimeBuckets
        ? groupUsageContributionsByBucket(totalContributions, request.granularity, request.timeZoneOffsetMinutes)
        : undefined;
    const timelineBuckets = groupedBuckets?.length ? groupedBuckets.map(({ bucketStartMs, bucketEndMs }) => ({
        bucketStartMs, bucketEndMs, leaders: [],
    })) : undefined;
    const modelTimeline = request.includeModelTimeline ? timelineBuckets : undefined;
    const engineTimeline = includeEngineTimeline ? timelineBuckets : undefined;
    const timelineCardinalities = new Map<number, { models?: Set<string>; engines?: Set<string> }>();
    if (hasUsageTimelineDemand(request) && groupedBuckets) {
        for (const bucket of groupedBuckets) {
            const models = request.includeModelTimeline ? new Set<string>() : undefined;
            const engines = includeEngineTimeline ? new Set<string>() : undefined;
            for (const row of bucket.rows) {
                models?.add(resolveUsageContributionDimensionKey(row, 'model') ?? 'unknown');
                engines?.add(resolveUsageContributionDimensionKey(row, 'engine') ?? 'unknown');
            }
            timelineCardinalities.set(bucket.bucketStartMs, { models, engines });
        }
        yield;
    }
    // A timeline can only truncate coverage for a ranking the slice requested.
    const timelineTruncatedFor = (selected: UsageAnalyticsQueryRequest) => {
        const engines = hasUsageEngineTimelineDemand(selected);
        return [...timelineCardinalities.values()].some(counts =>
            selected.includeModelTimeline && (counts.models?.size ?? 0) > selected.topLimit
            || engines && (counts.engines?.size ?? 0) > selected.topLimit);
    };
    const scopeDemand = new Set(publicPopulation ? [] : getUsageAnalyticsScopeKeyDimensions(request));
    const countedDimensions = new Set([...rankedDimensions, ...scopeDemand]);
    if (request.includeModelTimeline) countedDimensions.add('model');
    const { dimensionCounts, scopeKeys, missingDimensions } = yield* inUsageAnalyticsSlices(shouldYield =>
        projectUsageResultDimensions(totalContributions, request, countedDimensions, scopeDemand, shouldYield));
    const rankedFor = (selected: UsageAnalyticsQueryRequest,
        pricedModels: UsageAnalyticsQueryResponse['modelTimeline'] = modelTimeline) => {
        const dimensions = getUsageAnalyticsRankedDimensions(selected);
        const ranked = [...dimensions].map((dimension) => {
            const totalEntries = dimensionCounts.get(dimension)!;
            const returnedEntries = Math.min(totalEntries, selected.topLimit);
            return { dimension, totalEntries, returnedEntries, complete: totalEntries === returnedEntries };
        });
        if (selected.includeModelTimeline && pricedModels && !dimensions.has('model')) {
            ranked.push({ dimension: 'model',
                totalEntries: dimensionCounts.get('model')!,
                returnedEntries: new Set(pricedModels.flatMap((bucket) => bucket.leaders.slice(0, selected.topLimit).map((leader) => leader.key))).size,
                complete: [...timelineCardinalities.values()].every((counts) => (counts.models?.size ?? 0) <= selected.topLimit),
            });
        }
        return ranked;
    };
    const { projectCoverage, ...projection } = yield* inUsageAnalyticsSlices(shouldYield => buildUsageResultProjectionSteps({
        contributions: totalContributions, evidenceRows, coverageEvidence: population.coverageEvidence ?? projectUsageCoverageEvidence(evidenceRows, request.dateRange, snapshot.nativeCoverage, request.filters), missingDimensions,
        coverageReasons: totalContributions.flatMap((row) => row.coverageReasons ?? []),
        timelineTruncated: timelineTruncatedFor(request), request, ranked: rankedFor(request),
    }, shouldYield));
    yield;
    const series = request.includeSeries && groupedBuckets
        ? buildSeriesFromGrouped(groupedBuckets)
        : undefined;
    if (request.includeSeries) yield;
    const activity = request.includeActivity
        ? buildUsageActivity(totalContributions, request.activityResolution, request.timeZoneOffsetMinutes)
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
        ...projection,
    };
    // Compact delivery already owns tariff-linear populations. Prepare them
    // before pricing when no consumer requests priced event detail. Ranking
    // preparation still uses the rich owner, which chooses cost-ordered entries.
    const operands = grouped ? yield* inUsageAnalyticsSlices(shouldYield => projectUsageAnalyticsSummarySteps({ ...raw, priceCatalog }, request, undefined, shouldYield)) : raw;
    const priced = yield* inUsageAnalyticsSlices(shouldYield => repriceUsageAnalyticsResponseSteps(operands, priceCatalog, {}, costMode, request,
        shouldYield, undefined, groupPrices && !grouped && !publicPopulation), timing, 'price');
    // The delivery owner still consumes admitted row identity for Session/turn
    // membership. These unpriced rows cannot reach a requested detail page.
    const value = grouped ? { ...priced, contributions: raw.contributions } : priced;
    if (value.coverage && modelTimeline && !rankedDimensions.has('model')) {
        // The coverage reason is known before pricing; the displayed frontier belongs to pricing.
        value.coverage.ranked = rankedFor(request, value.modelTimeline);
    }
    const pricingPartitions = readUsagePageCostProjectionBasis(value)?.partitions;
    // Compact delivery must also release the detail held by the private pricing witness.
    // Summaries and requested detail keep these operands until their consumers finish.
    if (!retainContributions) delete value.contributions;
    return { value, pricingPartitions,
        select(selected: UsageAnalyticsQueryRequest, selectedSnapshot: UsageAnalyticsProjectionContext): UsageAnalyticsQueryResponse {
        const selectedCoverage = projectCoverage(selected, rankedFor(selected, value.modelTimeline), timelineTruncatedFor(selected));
        const coverage = repriceUsageAnalyticsCoverage(selectedCoverage, selectedCoverage,
            value.costFacts?.some(fact => fact.kind === 'unpriced') ?? false);
        const complete = hasCompleteUsageCostEvidence({ ...value, coverage });
        const hasMessages = selectedSnapshot.messageCountsBySession !== undefined;
        return { ...value,
            coverage,
            costFacts: value.costFacts?.map(fact => ({ ...fact, complete: fact.kind !== 'unpriced' && complete })),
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
    } };
}
