import type { UsageAnalyticsQueryRequest as Query } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import type { UsageAnalyticsSnapshot } from '../../usageQueryService';
import type { UsageAnalyticsPopulation } from '../projectUsageAnalyticsPopulation';
import { foldScopedUsageContributions as foldFrozenHead } from './headScopedUsageContributionFold';
import { orderRuntimeObservations, usageAccountingSubjectKey } from '../resolveScopedUsageContributions';
import { foldScopedUsageContributions } from '../scopedUsageContributionFold';
import { isPublicEligibleUsageRow, toScopedUsageEventRow } from '../scopedUsageEventRow';
import { canMatchUsageFilters, createUsageSessionMembership, matchesUsageFilters } from '../usageQueryFilters';
import { projectUsageAnalyticsDemands } from '../projectUsageAnalyticsDemands';
import { resolveUsageCostMode } from '../resolveUsageCostMode';

type Row = UsageAnalyticsSnapshot['rows'][number];

/**
 * The frozen fold counted a total that repeats its messages as one more event. That is the one intended difference:
 * the marks come from the current fold, whose exact counts the cumulative overlap spec owns. All other bytes stay frozen.
 */
export function foldHead(...args: Parameters<typeof foldFrozenHead>): ReturnType<typeof foldFrozenHead> {
    const repeats = new Set(foldScopedUsageContributions(...args).totalContributions.flatMap(row => row.repeatsCountedUsage ? [row.id] : []));
    const frozen = foldFrozenHead(...args);
    const mark = (rows: typeof frozen.totalContributions) => rows.map(row => {
        if (!repeats.has(row.id)) return row;
        const { coverageReasons, ...facts } = row;
        return { ...facts, repeatsCountedUsage: true as const, coverageReasons };
    });
    return { ...frozen, totalContributions: mark(frozen.totalContributions), bucketAttributions: mark(frozen.bucketAttributions) };
}

export function bySubject(rows: readonly ReturnType<typeof toScopedUsageEventRow>[]) {
    const groups = new Map<string, (typeof rows)[number][]>();
    for (const row of rows) {
        const key = usageAccountingSubjectKey(row);
        const current = groups.get(key);
        if (current) current.push(row);
        else groups.set(key, [row]);
    }
    return groups;
}

/** Reference fold with current range coverage. These fixtures have no released reports. */
export function headPopulation(rows: readonly Row[], query: Query): UsageAnalyticsPopulation {
    const { startMs = -Infinity, endMs = Infinity } = query.dateRange ?? {};
    const history = rows.filter(row => row.observedAt.getTime() < endMs).map(toScopedUsageEventRow);
    const ranks = new Map(orderRuntimeObservations(history).map((row, index) => [row.id, index]));
    const publicPopulation = query.population === 'public_eligible_personal';
    const groups = [...bySubject(history).values()];
    const selected = groups.filter(group => group.some(row => row.observedAt.getTime() >= startMs
        && canMatchUsageFilters(row, query.filters)));
    const contributions = selected.flatMap(group => foldHead(group, ranks).totalContributions)
        .filter(row => row.observedAt.getTime() >= startMs)
        .sort((left, right) => ranks.get(left.id)! - ranks.get(right.id)! || left.id.localeCompare(right.id));
    const totalContributions = contributions.filter(row => (!publicPopulation || isPublicEligibleUsageRow(row))
        && matchesUsageFilters(row, query.filters));
    const replayIds = startMs === -Infinity ? undefined : new Set(selected.flatMap(group => group.map(row => row.id)));
    let evidenceRows = replayIds === undefined ? history
        : history.filter(row => row.observedAt.getTime() >= startMs || replayIds.has(row.id));
    // c17cc539d79 keeps replay baselines in the fold and limits coverage to the requested Sessions.
    const sessionMembership = createUsageSessionMembership(query.filters?.sessionIds);
    if (sessionMembership) evidenceRows = evidenceRows.filter(row => sessionMembership(row.sessionId));
    if (publicPopulation || query.filters?.execution !== undefined) {
        const ids = new Set(totalContributions.flatMap(row => row.contributingEventIds));
        evidenceRows = evidenceRows.filter(row => ids.has(row.id) && (!publicPopulation || isPublicEligibleUsageRow(row)));
    } else {
        const subjects = new Set(totalContributions.map(usageAccountingSubjectKey));
        evidenceRows = evidenceRows.filter(row => subjects.has(usageAccountingSubjectKey(row)) || matchesUsageFilters(row, query.filters));
    }
    return { totalContributions, evidenceRows, costMode: resolveUsageCostMode(query.costMode) };
}

export async function headBatchRow(snapshot: UsageAnalyticsSnapshot, catalog: UsageModelPriceCatalog, request: Query, compact: boolean) {
    const project = await projectUsageAnalyticsDemands(snapshot, [request], catalog, headPopulation(snapshot.rows, request), compact);
    const { priceCatalog: _catalog, contributions, ...facts } = await project(request, snapshot);
    return { query: request, value: compact ? facts : { ...facts, contributions } };
}
