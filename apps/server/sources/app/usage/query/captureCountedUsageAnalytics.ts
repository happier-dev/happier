import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsContribution, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from '@/storage/inTx';
import { getUsageAnalyticsScopeKeyDimensions } from '@happier-dev/protocol/usage/usageFilterOptions';
import { getUsageAnalyticsRankedDimensions } from '@happier-dev/protocol/usage/usageLeaderProjection';
import {
    compareCountedContributions, countedTimeDemand, prepareCountedUsageSelection, projectCountedWorkRows, type CountedSelection,
    readCountedUsage, readCountedUsageLinked, readCountedUsageSessions,
} from '../counted/readCountedUsage';
import { readCountedUsageContext, readCountedUsageCoverage, readCountedUsageMembership } from '../counted/readCountedUsageSupport';
import { readCountedUsageDetailPages } from '../counted/readCountedUsageDetails';
import type { CapturedUsageModelPriceCatalog } from '../usageModelPriceCatalog';
import type { UsageAnalyticsBatchSnapshot } from './readUsageAnalyticsBatch';
import { getCountedUsagePopulationKey, getCountedUsageSelectionKey } from './readUsageAnalyticsBatch';
import { hasUsageMessageCountDemand, loadUsageMessageCountsBySessionInTx } from './loadUsageMessageStatsForQuery';
import type { UsageResultDimensionRow } from './buildUsageResultProjection';
import type { UsageAnalyticsPopulation } from './projectUsageAnalyticsPopulation';
import { assertUsageReaderOpen } from './projectUsageAnalyticsDemands';
import { resolveUsageCostMode } from './resolveUsageCostMode';

export type CountedUsageCaptureOptions = Readonly<{
    evidenceOnly?: boolean;
    onSummariesCaptured?: (snapshot: UsageAnalyticsBatchSnapshot) => void;
}>;

export async function captureCountedUsageAnalytics(tx: Tx, accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    priceCatalog: CapturedUsageModelPriceCatalog, complete: boolean, isReaderClosed?: () => boolean,
    singles?: ReadonlySet<string>, sessions?: ReadonlySet<string>, work?: ReadonlySet<string>,
    options?: CountedUsageCaptureOptions): Promise<UsageAnalyticsBatchSnapshot> {
    const grouped = new Map<string, UsageAnalyticsQueryRequest[]>();
    const snapshots: UsageAnalyticsBatchSnapshot['snapshots'] = new Map();
    const populations = new Map<string, UsageAnalyticsPopulation>();
    const details: { selection: CountedSelection; rows: UsageAnalyticsContribution[] }[] = [];
    for (const query of queries) {
        const key = getCountedUsageSelectionKey(query);
        const group = grouped.get(key) ?? [];
        group.push(query);
        grouped.set(key, group);
    }
    for (const group of grouped.values()) {
        assertUsageReaderOpen(isReaderClosed);
        const first = group[0]!;
        const requestKeys = group.map(getUsageAnalyticsQueryRequestKey);
        const publicTurns = first.population === 'public_eligible_personal';
        const needsTurns = publicTurns || requestKeys.some(key => sessions?.has(key));
        const needsDetails = requestKeys.some(key => singles?.has(key));
        const needsWork = requestKeys.some(key => work?.has(key));
        const needsMessages = group.some(hasUsageMessageCountDemand);
        const needsModelChanges = group.some(query => query.includeInsights) && needsMessages;
        const needsSessionRank = !publicTurns && group.some(query => getUsageAnalyticsRankedDimensions(query).has('session'));
        const needsSessionScope = !publicTurns && group.some(query => getUsageAnalyticsScopeKeyDimensions(query).includes('session'));
        const needsContext = group.some(query => query.includeSeries || query.breakdowns?.length)
            || needsDetails;
        const selection = await prepareCountedUsageSelection(tx, accountId, first);
        const executionBuckets = options?.evidenceOnly === true && needsDetails;
        const timeDemands = new Map(group.map(query => [getCountedUsagePopulationKey(query), countedTimeDemand(query, executionBuckets)]));
        const resolutions = new Map<number, ReturnType<typeof countedTimeDemand>>();
        for (const demand of timeDemands.values()) {
            if (demand.width === undefined) continue;
            const current = resolutions.get(demand.offsetMs);
            if (!current || demand.width < current.width!) resolutions.set(demand.offsetMs, demand);
        }
        const widths = resolutions.size > 0 ? [...resolutions.values()] : [undefined];
        // The snapshot's reads share one transaction connection.
        const summaries: Awaited<ReturnType<typeof readCountedUsage>>[] = [];
        for (const time of widths) {
            summaries.push(await readCountedUsage(tx, selection, {
                time, description: publicTurns || time === widths[0], hasSession: needsWork || needsSessionRank || needsSessionScope,
                work: needsWork, modelChanges: needsModelChanges,
            }, isReaderClosed));
        }
        const sessionRows = needsWork || needsSessionRank ? await readCountedUsageSessions(tx, selection, needsWork, isReaderClosed) : [];
        const linked = await readCountedUsageLinked(tx, selection, isReaderClosed);
        const coverage = await readCountedUsageCoverage(tx, accountId, first, selection, complete, isReaderClosed);
        const membership = needsMessages || needsTurns || needsSessionScope && !needsSessionRank && !needsWork
            ? await readCountedUsageMembership(tx, selection, needsTurns, isReaderClosed) : undefined;
        const contextRows = needsContext ? await readCountedUsageContext(tx, selection, isReaderClosed) : undefined;
        assertUsageReaderOpen(isReaderClosed);
        const linkedContributions = linked.map(line => line.contribution);
        const descriptions = summaries[0]!.descriptions;
        const totalContributions = [...descriptions.map(line => line.contribution), ...linkedContributions].sort(compareCountedContributions);
        const sessionAmounts = needsSessionRank ? [...descriptions.filter(line => !line.hasSession), ...sessionRows, ...linked]
            .map(line => line.contribution).sort(compareCountedContributions) : undefined;
        const rankedContributions = sessionAmounts ? new Map([['session' as const, sessionAmounts]]) : undefined;
        const sessionIds = membership?.sessionIds ?? [];
        const sessionScope = needsSessionScope && !sessionAmounts
            ? (needsWork ? sessionRows.map(line => line.contribution) : sessionIds.map((sessionId): UsageResultDimensionRow =>
                ({ sessionId, agentId: null, modelId: null, projectKey: null, workspaceId: null, backendMode: null, source: null })))
            : undefined;
        const unknownSession = descriptions.find(line => !line.hasSession)?.contribution;
        if (sessionScope && unknownSession) sessionScope.push(unknownSession);
        if (sessionScope) sessionScope.push(...linkedContributions);
        const scopeRows = sessionAmounts ?? sessionScope;
        const dimensionRows = scopeRows ? new Map([['session' as const, scopeRows]]) : undefined;
        const messageCounts = needsMessages
            ? await loadUsageMessageCountsBySessionInTx(tx, accountId, first, sessionIds) : undefined;
        const countedDetails: UsageAnalyticsContribution[] | undefined = needsDetails ? [] : undefined;
        if (countedDetails) details.push({ selection, rows: countedDetails });
        const workContributions = needsWork
            ? projectCountedWorkRows([...descriptions.filter(line => !line.hasSession), ...sessionRows, ...linked]) : undefined;
        const modelChangeCount = needsModelChanges
            ? [...descriptions, ...linked].reduce((count, row) => count + row.modelChanges, 0) : undefined;
        const shared = { ...coverage, rankedContributions, dimensionRows, sessionIds, modelChangeCount, countedDetails,
            workContributions, contextRows, sessionEvidence: needsTurns ? membership : undefined, evidenceRows: [],
            costMode: resolveUsageCostMode(first.costMode) };
        const charts = new Map(widths.flatMap((time, index) => {
            if (!time) return [];
            const summary = summaries[index]!;
            return [[time.offsetMs, (publicTurns ? [...summary.descriptions.map(line => line.contribution), ...linkedContributions]
                : [...summary.chart, ...linkedContributions]).sort(compareCountedContributions)] as const];
        }));
        for (const [key, demand] of timeDemands) {
            const chart = charts.get(demand.offsetMs);
            populations.set(key, { ...shared,
                totalContributions: publicTurns ? chart ?? totalContributions : totalContributions,
                chartContributions: !publicTurns && demand.width !== undefined ? chart : undefined,
            });
        }
        for (const query of group) {
            snapshots.set(getUsageAnalyticsQueryRequestKey(query), {
                messageCountsBySession: hasUsageMessageCountDemand(query) ? messageCounts : undefined,
            });
        }
    }
    const snapshot = { priceCatalog, snapshots, populations, workRequests: work };
    options?.onSummariesCaptured?.(snapshot);
    for (const { selection, rows } of details) {
        for await (const page of readCountedUsageDetailPages(tx, selection, isReaderClosed, options?.evidenceOnly)) {
            rows.push(...page);
        }
    }
    return snapshot;
}
