import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { canonicalUsageModelPriceId } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { resolveUsageContributionDimensionKey } from '@happier-dev/protocol/usage/usageCost';
import { resolveUsageContributionSourceContext, type ScopedUsageContribution } from './resolveScopedUsageContributions';
import { isScopedUsageTurnDelta } from './scopedUsageEventRow';
import type { PartialNativeUsageSource } from '../nativeUsageSourceCoverage';

export type UsageFilterRow = Pick<ScopedUsageContribution,
    'sessionId' | 'agentId' | 'modelId' | 'projectKey' | 'workspaceId' | 'machineId'
    | 'backendMode' | 'source' | 'metadata' | 'accountingEvidence'>;

export type UsageFilterIndexColumn = 'sessionId' | 'agentId' | 'modelKey' | 'projectKey'
    | 'workspaceId' | 'machineId' | 'backendMode' | 'source' | 'execution';

export type UsageSessionMembership = (sessionId: string | null) => boolean;

/** A replay subject can cross Sessions without extending the requested membership. */
export function createUsageSessionMembership(sessionIds: readonly string[] | undefined): UsageSessionMembership | undefined {
    if (!sessionIds?.length) return undefined;
    const ids = new Set(sessionIds);
    return sessionId => sessionId !== null && ids.has(sessionId);
}

/** Resolve only the canonical operands required by the query's filters. */
export function usageFilterIndexValue(row: UsageFilterRow, field: UsageFilterIndexColumn): string {
    switch (field) {
        case 'sessionId': return row.sessionId ?? 'unknown';
        case 'agentId': return row.agentId ?? 'unknown';
        case 'modelKey': return resolveUsageContributionDimensionKey(row, 'model') ?? 'unknown';
        case 'projectKey': return row.projectKey ?? 'unknown';
        case 'workspaceId': return row.workspaceId ?? 'unknown';
        case 'machineId': return row.machineId ?? 'unknown';
        case 'backendMode': return row.backendMode ?? 'unknown';
        case 'source': return row.source ?? 'unknown';
        case 'execution': return resolveUsageContributionSourceContext(row).execution;
    }
}

export function matchesUsageFilters(row: UsageFilterRow, filters: UsageAnalyticsQueryRequest['filters']): boolean {
    if (!filters) return true;
    const matches = (values: readonly string[] | undefined, field: UsageFilterIndexColumn) =>
        !values?.length || values.includes(usageFilterIndexValue(row, field));
    return matches(filters.sessionIds, 'sessionId')
        && (!filters.agentIds?.length || filters.agentIds.some(id =>
            normalizeBundledAgentRoutingId(id) === usageFilterIndexValue(row, 'agentId')))
        && (!filters.modelIds?.length || filters.modelIds.some(id =>
            (canonicalUsageModelPriceId(id) ?? 'unknown') === usageFilterIndexValue(row, 'modelKey')))
        && matches(filters.projectKeys, 'projectKey')
        && matches(filters.workspaceIds, 'workspaceId')
        && matches(filters.machineIds, 'machineId')
        && matches(filters.backendModes, 'backendMode')
        && matches(filters.sources, 'source')
        && (filters.execution === undefined || usageFilterIndexValue(row, 'execution') === filters.execution);
}

/**
 * Only the Machine and Agent of unread usage are known. It can still belong to any Project, model or workspace.
 * A query for named Sessions or accounting ids makes no claim about it.
 */
export function createUnreadUsageSourceFilter(filters: UsageAnalyticsQueryRequest['filters']):
    ((source: PartialNativeUsageSource) => boolean) | undefined {
    const { machineIds, agentIds, sessionIds, sources } = filters ?? {};
    if (sessionIds?.length || sources?.length) return undefined;
    return source => (!machineIds?.length || machineIds.includes(source.machineId))
        && (!agentIds?.length || agentIds.some(id => normalizeBundledAgentRoutingId(id) === source.agentId));
}

/** Counter reconciliation may emit an unattributed residual from this observation. */
export function canMatchUsageFilters(row: UsageFilterRow & Pick<ScopedUsageContribution, 'scope' | 'isCumulative'>,
    filters: UsageAnalyticsQueryRequest['filters']): boolean {
    return matchesUsageFilters(row, filters)
        || (!isScopedUsageTurnDelta(row) && matchesUsageFilters({ ...row, modelId: null }, filters));
}


/** Workflow membership applies to settled event rows, before contribution projection. */
export type WorkflowRunUsageFilters = Readonly<{ workflowRunIds: readonly string[] }>;

export function workflowRunUsageWhere(workflowRunIds: readonly string[]) {
    return { workflowRunId: { in: [...workflowRunIds] }, scope: 'turn_delta' as const, isCumulative: false };
}
