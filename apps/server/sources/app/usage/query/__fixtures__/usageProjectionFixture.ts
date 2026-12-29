import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { resolveCapturedUsageModelPriceCatalog, type CapturedUsageModelPriceCatalog } from '../../usageModelPriceCatalog';
import { prepareUsageAnalyticsProjection, type UsageAnalyticsProjectionContext } from '../../usageQueryService';
import type { UsageQueryEvent } from '../loadUsageEventsForQuery';
import type { UsageAnalyticsPopulation, UsageLegacyReport } from '../projectUsageAnalyticsPopulation';
import { resolveUsageLegacyReportRows, toUsageLegacyBridgeFacts } from '../projectUsageAnalyticsPopulation';
import { resolveScopedUsageContributions } from '../resolveScopedUsageContributions';
import { isPublicEligibleUsageRow, toScopedUsageEventRow } from '../scopedUsageEventRow';
import { resolveUsageCostMode } from '../resolveUsageCostMode';
import { createUsageSessionMembership, matchesUsageFilters } from '../usageQueryFilters';
import { usageRetentionBoundaryScope } from '../../usageRetentionBoundary';

export interface UsageAnalyticsSnapshot extends UsageAnalyticsProjectionContext {
    rows: UsageQueryEvent[];
    legacyReports: UsageLegacyReport[];
    priceCatalog: CapturedUsageModelPriceCatalog;
}

/** Pure projection fixtures use the same conversation counter as the stored reader's producer. */
export function projectUsageAnalyticsPopulation(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest) {
    const { startMs, endMs } = request.dateRange ?? {};
    const session = createUsageSessionMembership(request.filters?.sessionIds);
    const eventRows = snapshot.rows.map(row => toScopedUsageEventRow(row));
    const rows = [...eventRows, ...resolveUsageLegacyReportRows(snapshot.legacyReports, toUsageLegacyBridgeFacts(eventRows))];
    const { totalContributions: all } = resolveScopedUsageContributions(rows.filter(row => endMs === undefined || row.observedAt.getTime() < endMs), request.dateRange);
    const admits = (row: typeof rows[number]) => (!session || session(row.sessionId))
        && (request.population !== 'public_eligible_personal' || isPublicEligibleUsageRow(row))
        && matchesUsageFilters(row, request.filters);
    return {
        totalContributions: all.filter(admits),
        evidenceRows: rows.filter(row => admits(row) && (row.scope === usageRetentionBoundaryScope
            || ((startMs === undefined || row.observedAt.getTime() >= startMs)
            && (endMs === undefined || row.observedAt.getTime() < endMs)))),
        costMode: resolveUsageCostMode(request.costMode),
    } satisfies UsageAnalyticsPopulation;
}

export function projectUsageAnalytics(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest,
    catalog: UsageModelPriceCatalog = resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog),
    population: UsageAnalyticsPopulation = projectUsageAnalyticsPopulation(snapshot, request)) {
    return prepareUsageAnalyticsProjection(snapshot, request, catalog, population).value;
}
