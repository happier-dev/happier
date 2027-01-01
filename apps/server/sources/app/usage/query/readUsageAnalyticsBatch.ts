import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsContribution, type UsageAnalyticsQueryBatchRequest, type UsageAnalyticsQueryBatchResponse, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { prepareUsageAnalyticsSummarySteps } from '@happier-dev/protocol/usage/usageSummary';
import { createUsageModelCostEstimator, priceUsageObservation } from '@happier-dev/protocol/usage/usageCostProjection';
import { readUsagePricingTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
import { prepareUsageAnalyticsBatchResultDelivery, type UsageContributionPageSource } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { setImmediate } from 'node:timers/promises';
import { log } from '@/utils/logging/log';
import { readWebLatencyRequestId } from '@/utils/webLatencyTrace';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { countedTimeDemand } from '../counted/readCountedUsage';
import { readUsageCountState } from '../counted/usageCount';
import { prepareUsageAnalyticsProjectionSteps, type UsageAnalyticsProjectionContext } from '../usageQueryService';
import { captureUsageModelPriceCatalog, resolveCapturedUsageModelPriceCatalog, type CapturedUsageModelPriceCatalog } from '../usageModelPriceCatalog';
import { captureCountedUsageAnalytics, type CountedUsageCaptureOptions } from './captureCountedUsageAnalytics';
import type { UsageAnalyticsPopulation } from './projectUsageAnalyticsPopulation';
import { assertUsageReaderOpen, completeUsageAnalyticsProjection, projectUsageAnalyticsDemands } from './projectUsageAnalyticsDemands';
import { inUsageAnalyticsSlices } from './usageAnalyticsSlices';
import type { UsageQueryTiming } from './usageQueryTiming';

export interface UsageAnalyticsBatchSnapshot {
    snapshots: Map<string, UsageAnalyticsProjectionContext>;
    populations: Map<string, UsageAnalyticsPopulation>;
    priceCatalog: CapturedUsageModelPriceCatalog;
    workRequests?: ReadonlySet<string>;
}

function logUsageBatchProjectionFallback(error: unknown, stage: 'projection' | 'summary'): void {
    // Exceptions can interpolate Account data. Only emit known constant messages.
    try {
        const errorName = error instanceof RangeError ? 'RangeError'
            : error instanceof TypeError ? 'TypeError' : error instanceof Error ? 'Error' : 'UnknownError';
        const message = error instanceof Error ? error.message : undefined;
        const errorMessage = message === 'Invalid time value' || message === 'Invalid usage calendar date'
            ? message : 'Usage projection failed';
        const requestId = readWebLatencyRequestId();
        log({ level: 'warn', module: 'usage-query', event: 'usage-batch-projection-fallback',
            stage, errorName, errorMessage, ...(requestId ? { requestId } : {}) },
        'Shared Usage batch projection fell back to individual queries');
    } catch { /* Logging must preserve the scalar fallback. */ }
}

/** Selection and its entity reads are shared across chart resolutions and offsets. */
export function getCountedUsageSelectionKey(query: UsageAnalyticsQueryRequest): string {
    return JSON.stringify([query.dateRange, query.population ?? 'all_personal_history', query.filters, query.costMode ?? 'auto']);
}

export function getCountedUsagePopulationKey(query: UsageAnalyticsQueryRequest): string {
    const demand = countedTimeDemand(query);
    // Compact evidence still summarizes execution buckets without ordinary series.
    const grid = demand.width === undefined ? countedTimeDemand(query, true) : undefined;
    return JSON.stringify([getCountedUsageSelectionKey(query), demand, grid]);
}

function buildUsageAnalyticsProjectionKey(
    query: UsageAnalyticsQueryRequest,
    populationKey: string,
    requestKey: string,
): string {
    return JSON.stringify([populationKey, query.granularity, query.timeZoneOffsetMinutes,
        // Public population facts also consume the requested activity fields.
        query.population === 'public_eligible_personal' ? requestKey : undefined]);
}

export function getUsageAnalyticsProjectionKey(query: UsageAnalyticsQueryRequest): string {
    return buildUsageAnalyticsProjectionKey(
        query,
        getCountedUsagePopulationKey(query),
        query.population === 'public_eligible_personal' ? getUsageAnalyticsQueryRequestKey(query) : "",
    );
}

type UsageBatchQueryKeys = Readonly<{
    requestKey: string;
    populationKey: string;
    projectionKey: string;
}>;

/** Per-invocation key table so canonical JSON serialization runs once per query object per batch call. */
function indexUsageBatchQueryKeys(queries: readonly UsageAnalyticsQueryRequest[]): Map<UsageAnalyticsQueryRequest, UsageBatchQueryKeys> {
    const keysByQuery = new Map<UsageAnalyticsQueryRequest, UsageBatchQueryKeys>();
    for (const query of queries) {
        if (keysByQuery.has(query)) continue;
        const requestKey = getUsageAnalyticsQueryRequestKey(query);
        const populationKey = getCountedUsagePopulationKey(query);
        const projectionKey = buildUsageAnalyticsProjectionKey(query, populationKey, requestKey);
        keysByQuery.set(query, { requestKey, populationKey, projectionKey });
    }
    return keysByQuery;
}

export async function captureUsageAnalyticsBatch(accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    isReaderClosed?: () => boolean, singles?: ReadonlySet<string>, sessions?: ReadonlySet<string>, work?: ReadonlySet<string>,
    options?: CountedUsageCaptureOptions & { timeoutMs?: number; signal?: AbortSignal }): Promise<UsageAnalyticsBatchSnapshot> {
    const onSummariesCaptured = options?.onSummariesCaptured;
    let summariesCaptured = false;
    return inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(tx, accountId, queries, isReaderClosed, singles, sessions, work,
        onSummariesCaptured ? { ...options, onSummariesCaptured(snapshot) {
            summariesCaptured = true;
            onSummariesCaptured(snapshot);
        } } : options), {
        timeoutMs: options?.timeoutMs,
        signal: options?.signal,
        canReplay: onSummariesCaptured ? () => !summariesCaptured : undefined,
    });
}

export async function captureUsageAnalyticsBatchInTx(tx: Tx, accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    isReaderClosed?: () => boolean, singles?: ReadonlySet<string>, sessions?: ReadonlySet<string>, work?: ReadonlySet<string>,
    options?: CountedUsageCaptureOptions): Promise<UsageAnalyticsBatchSnapshot> {
    const state = await readUsageCountState(accountId, tx);
    const catalog = await captureUsageModelPriceCatalog(tx);
    return captureCountedUsageAnalytics(tx, accountId, queries, catalog, state.complete, isReaderClosed, singles, sessions, work, options);
}

function priceCountedDetails(rows: readonly UsageAnalyticsContribution[],
    costMode: UsageAnalyticsPopulation['costMode'], priceCatalog: ReturnType<typeof resolveCapturedUsageModelPriceCatalog>) {
    const estimate = createUsageModelCostEstimator(priceCatalog);
    return rows.map(row => {
        const categories = readUsagePricingTokenCategories(row);
        const { cost } = priceUsageObservation(row.cost, row.modelId, categories, priceCatalog, {},
            costMode, estimate(row.modelId, categories));
        return { ...row, cost };
    });
}

export async function projectUsageAnalyticsBatch(snapshot: UsageAnalyticsBatchSnapshot,
    queries: readonly UsageAnalyticsQueryRequest[], includeContributions: boolean, prepareSummary = false,
    timing?: UsageQueryTiming,
    deliveryDemand?: Pick<UsageAnalyticsQueryBatchRequest, 'contributionQueries' | 'sessionQueries'>,
    isReaderClosed?: () => boolean, onProgress?: (batch: UsageAnalyticsQueryBatchResponse) => void,
    pageSources?: Map<string, UsageContributionPageSource>): Promise<UsageAnalyticsQueryBatchResponse> {
    const startedAt = performance.now();
    const keysByQuery = indexUsageBatchQueryKeys(queries);
    const requestKeyOf = (query: UsageAnalyticsQueryRequest) =>
        keysByQuery.get(query)?.requestKey ?? getUsageAnalyticsQueryRequestKey(query);
    const priceCatalog = resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog);
    const contributionQueries = deliveryDemand?.contributionQueries;
    const pricedDetail = contributionQueries && new Set(contributionQueries.map(requestKeyOf));
    const projectCompactResult = deliveryDemand && prepareUsageAnalyticsBatchResultDelivery(deliveryDemand);
    const sessions = new Set(deliveryDemand?.sessionQueries?.map(requestKeyOf));
    const canGroupPrices = (group: readonly UsageAnalyticsQueryRequest[]) => prepareSummary && pricedDetail !== undefined
        && (pageSources !== undefined || !group.some(query => pricedDetail.has(requestKeyOf(query))));
    const demands = new Map<string, UsageAnalyticsQueryRequest[]>();
    for (const query of queries) {
        const { projectionKey } = keysByQuery.get(query)!;
        const group = demands.get(projectionKey) ?? [];
        group.push(query);
        demands.set(projectionKey, group);
    }
    const projections = new Map<string, Awaited<ReturnType<typeof projectUsageAnalyticsDemands>>>();
    const batch: UsageAnalyticsQueryBatchResponse = { v: 1,
        ...(queries.some(query => query.includePriceCatalog === true) ? { priceCatalog } : {}), results: [] };
    let reportedFallback = false;
    const reportFallback = (error: unknown, stage: 'projection' | 'summary') => {
        if (reportedFallback) return;
        reportedFallback = true;
        logUsageBatchProjectionFallback(error, stage);
    };
    const updateProjectTiming = () => {
        if (timing) timing.durations.project = performance.now() - startedAt - timing.durations.fold - timing.durations.price;
    };
    for (const query of queries) {
        try {
            assertUsageReaderOpen(isReaderClosed);
            const { requestKey, populationKey: key, projectionKey: coordinate } = keysByQuery.get(query)!;
            const captured = snapshot.snapshots.get(requestKey)!;
            const admitted = snapshot.populations.get(key)!;
            const scalar = async (demand: UsageAnalyticsQueryRequest, owned: UsageAnalyticsProjectionContext) => {
                const { value, pricingPartitions } = await completeUsageAnalyticsProjection(prepareUsageAnalyticsProjectionSteps(owned, demand, priceCatalog, admitted, timing, canGroupPrices([demand]), includeContributions || prepareSummary), isReaderClosed);
                if (!prepareSummary) return value;
                const summary = await completeUsageAnalyticsProjection(inUsageAnalyticsSlices(shouldYield => prepareUsageAnalyticsSummarySteps(value, demand, pricingPartitions, shouldYield, admitted.chartContributions)), isReaderClosed);
                return { ...value, summary };
            };
            let project = projections.get(coordinate);
            if (!project) {
                const group = demands.get(coordinate)!;
                const shared = group.map(demand => snapshot.snapshots.get(requestKeyOf(demand))!)
                    .find(candidate => candidate.messageCountsBySession !== undefined) ?? captured;
                try {
                    const union = await projectUsageAnalyticsDemands(shared, group, priceCatalog, admitted, prepareSummary, timing, canGroupPrices(group), isReaderClosed, includeContributions || prepareSummary);
                    project = async (demand, owned) => {
                        try {
                            return await union(demand, owned);
                        } catch (error) {
                            assertUsageReaderOpen(isReaderClosed);
                            reportFallback(error, 'summary');
                            // Summary calendars are prepared lazily. Isolate
                            // their failures at the same per-demand boundary.
                            projections.set(coordinate, scalar);
                            return scalar(demand, owned);
                        }
                    };
                } catch (error) {
                    assertUsageReaderOpen(isReaderClosed);
                    reportFallback(error, 'projection');
                    // Preserve the existing per-slice error contract when an
                    // optional section cannot project captured data. The same
                    // scalar owner isolates it; no reads or DB admission repeat.
                    project = scalar;
                }
                projections.set(coordinate, project);
                await setImmediate();
                assertUsageReaderOpen(isReaderClosed);
            }
            const value = await project(query, captured);
            const { priceCatalog: _catalog, contributions: groups, ...facts } = value;
            const { costMode } = admitted;
            const countedDetails = snapshot.workRequests?.has(requestKey) ? admitted.workContributions : admitted.countedDetails;
            if (pageSources && countedDetails && pricedDetail?.has(requestKey)) {
                pageSources.set(requestKey, { get length() { return countedDetails.length; }, slice(start, end) {
                    return priceCountedDetails(countedDetails.slice(start, end), costMode, priceCatalog);
                } });
            }
            const detailed = countedDetails && (!pageSources || !projectCompactResult)
                ? priceCountedDetails(countedDetails, costMode, priceCatalog) : undefined;
            const result = { query, value: includeContributions && detailed ? { ...facts, contributions: detailed } : facts };
            batch.results.push(projectCompactResult && contributionQueries !== undefined
                ? projectCompactResult({ query, value: { ...facts, contributions: groups } }, undefined,
                    sessions.has(requestKey) ? admitted.sessionEvidence : undefined)
                : result);
        } catch {
            assertUsageReaderOpen(isReaderClosed);
            // A projection failure belongs to this slice; the shared database
            // acquisition has already succeeded and readable siblings survive.
            batch.results.push({ query, error: 'usage_query_failed' });
        }
        updateProjectTiming();
        onProgress?.(batch);
        await setImmediate();
    }
    updateProjectTiming();
    return batch;
}
