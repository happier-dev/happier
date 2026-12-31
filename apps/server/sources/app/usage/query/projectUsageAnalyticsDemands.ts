import { getUsageAnalyticsScopeKeyDimensions } from '@happier-dev/protocol/usage/usageFilterOptions';
import { hasUsageAccountingCalendarDemand, hasUsageEngineTimelineDemand, type UsageAnalyticsQueryRequest, type UsageAnalyticsQueryResponse, type UsageAnalyticsSummary } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { prepareUsageAnalyticsSummarySteps } from '@happier-dev/protocol/usage/usageSummary';
import { compareUsageMeasurementsDescending, resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { prepareUsageAnalyticsProjectionSteps, type UsageAnalyticsProjectionContext } from '../usageQueryService';
import type { UsageAnalyticsPopulation } from './projectUsageAnalyticsPopulation';
import { setImmediate } from 'node:timers/promises';
import { inUsageAnalyticsSlices } from './usageAnalyticsSlices';
import type { UsageQueryTiming } from './usageQueryTiming';

export function assertUsageReaderOpen(isReaderClosed?: () => boolean): void {
    if (isReaderClosed?.()) throw new Error('Usage reader closed');
}

/** Service native callbacks between the accounting owner's actual projection units. */
export async function completeUsageAnalyticsProjection<T>(projection: Generator<void, T, void>,
    isReaderClosed?: () => boolean): Promise<T> {
    assertUsageReaderOpen(isReaderClosed);
    let next = projection.next();
    while (!next.done) {
        await setImmediate();
        assertUsageReaderOpen(isReaderClosed);
        next = projection.next();
    }
    return next.value;
}

/** Combine output demand only after the caller admits one population and chart coordinate. */
export function unionUsageAnalyticsProjectionDemands(queries: readonly UsageAnalyticsQueryRequest[]): UsageAnalyticsQueryRequest {
    const activity = queries.filter(hasUsageAccountingCalendarDemand);
    const calendar = activity.some(query => query.activityResolution !== 'weekdayHour');
    const hours = activity.some(query => query.activityResolution !== 'calendar');
    return { ...queries[0]!,
        topLimit: Math.max(...queries.map(query => query.topLimit)),
        includeSeries: queries.some(query => query.includeSeries),
        includePriceCatalog: queries.every(query => query.includePriceCatalog === false) ? false : undefined,
        includeInsights: queries.some(query => query.includeInsights),
        includeActivity: activity.length > 0,
        includeLeaders: queries.some(query => query.includeLeaders),
        includeModelTimeline: queries.some(query => query.includeModelTimeline),
        includeEngineTimeline: queries.some(hasUsageEngineTimelineDemand),
        includeMessageStats: queries.some(query => query.includeMessageStats),
        activityResolution: calendar && hours ? 'both' : hours ? 'weekdayHour' : 'calendar',
        breakdowns: [...new Set(queries.flatMap(query => query.breakdowns ?? []))],
        scopeKeyDimensions: [...new Set(queries.flatMap(getUsageAnalyticsScopeKeyDimensions))],
    };
}

/** Output demand is a union over one admitted population and chart coordinate, not another row projection. */
export async function projectUsageAnalyticsDemands(snapshot: UsageAnalyticsProjectionContext, queries: readonly UsageAnalyticsQueryRequest[],
    catalog: UsageModelPriceCatalog, population: UsageAnalyticsPopulation, prepareSummary: boolean, timing?: UsageQueryTiming,
    groupPrices = false, isReaderClosed?: () => boolean, retainContributions = true):
    Promise<(query: UsageAnalyticsQueryRequest, captured: UsageAnalyticsProjectionContext) => Promise<UsageAnalyticsQueryResponse>> {
    const union = unionUsageAnalyticsProjectionDemands(queries);
    const prepared = await completeUsageAnalyticsProjection(prepareUsageAnalyticsProjectionSteps(snapshot, union, catalog, population, timing, groupPrices, retainContributions), isReaderClosed);
    // A requested ranking never changes the money that was read: one row pass serves every requesting widget.
    let summary: UsageAnalyticsSummary | undefined;
    return async (query: UsageAnalyticsQueryRequest, captured: UsageAnalyticsProjectionContext) => {
        const value = prepared.select(query, captured);
        if (!prepareSummary) return value;
        summary ??= (await completeUsageAnalyticsProjection(inUsageAnalyticsSlices(shouldYield => prepareUsageAnalyticsSummarySteps(
            { ...prepared.value, coverage: value.coverage, costFacts: value.costFacts },
            union, prepared.pricingPartitions, shouldYield, population.chartContributions)), isReaderClosed))!;
        const pricing = summary.pricing && Object.fromEntries(Object.entries(summary.pricing).filter(([key]) =>
            !key.startsWith('series:') || query.includeSeries));
        const repriceLocally = query.includePriceCatalog !== false || value.costFacts === undefined;
        const rankedPricing = repriceLocally && summary.rankedPricing ? Object.fromEntries(Object.entries(summary.rankedPricing).filter(([key]) => {
            if (key.startsWith('breakdowns:')) return query.breakdowns?.some(dimension => key === `breakdowns:${dimension}`);
            if (key.startsWith('leaders:')) return query.includeLeaders;
            return key.startsWith('modelTimeline:') ? query.includeModelTimeline : hasUsageEngineTimelineDemand(query);
        }).map(([key, candidates]) => {
            // Private prices can reorder every candidate tied at the displayed
            // token frontier. Retain that whole tie, not just N priced entries.
            const boundary = candidates[Math.min(query.topLimit, candidates.length) - 1];
            const frontier = boundary ? resolveUsageMeasuredTokens(boundary.value.tokens).total : undefined;
            return [key, frontier === undefined ? [] : candidates.filter(candidate =>
                compareUsageMeasurementsDescending(resolveUsageMeasuredTokens(candidate.value.tokens).total, frontier) <= 0)];
        })) : undefined;
        const calendar = hasUsageAccountingCalendarDemand(query) ? summary.accountingCalendar : undefined;
        const accountingCalendar = calendar?.pricing && !repriceLocally
            ? { value: calendar.value } : calendar;
        return { ...value, summary: { ...summary, pricing, rankedPricing, accountingCalendar } };
    };
}
