import type { UsageAccountingCoverageReason, UsageAnalyticsBreakdownDimension, UsageAnalyticsContribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { createUsageAccountingSessionEvidence } from '@happier-dev/protocol/usage/usageAccountingMembership';
import { isReleasedCodexUsageReportKey, LegacyUsageReportDataSchema, legacyUsageReportAgentId, readLegacyUsageReportKey } from '../legacyUsageReportSchema';
import { normalizeLegacyUsageCost, normalizeLegacyUsageTokens } from '../usageMetrics';
import type { ScopedUsageEventRow } from './resolveScopedUsageContributions';
import type { ScopedUsageEvidenceRow } from './scopedUsageEventRow';
import type { resolveUsageCostMode } from './resolveUsageCostMode';
import type { UsageCoverageEvidence } from './projectUsageCoverageEvidence';
import type { UsageLeaderDimension } from '@happier-dev/protocol/usage/usageLeaderProjection';
import type { CountedUsageContextWitness } from '../counted/readCountedUsageSupport';
import type { UsageResultContribution, UsageResultDimensionRow } from './buildUsageResultProjection';

export interface UsageLegacyReport {
    id: string;
    sessionId: string | null;
    key: string;
    data: unknown;
    createdAt: Date;
    updatedAt: Date;
}

export interface UsageLegacyBridgeFact {
    sessionId: string | null;
    key: string | null;
}

/** Retain bridge identity without retaining or reconstructing source metadata. */
export function toUsageLegacyBridgeFacts(rows: readonly Pick<ScopedUsageEventRow,
    'source' | 'sessionId' | 'metadata'>[]): UsageLegacyBridgeFact[] {
    return rows.filter(row => row.source === 'legacy_usage_report')
        .map(row => ({ sessionId: row.sessionId, key: readLegacyUsageReportKey(row.metadata) }));
}

/** Canonical report fallback consumes complete admitted bridge identities. */
export function legacyReportBridgeKey(sessionId: string | null, key: string | null): string {
    return `${sessionId === null ? "0" : `1:${sessionId}`}\u0000${key === null ? "0" : `1:${key}`}`;
}

export function toUsageLegacyReportRow(report: UsageLegacyReport): ScopedUsageEventRow | undefined {
    const parsed = LegacyUsageReportDataSchema.safeParse(report.data);
    if (!parsed.success) return undefined;
    const releasedCodexReport = isReleasedCodexUsageReportKey(report.key);
    const cost = normalizeLegacyUsageCost(parsed.data.cost);
    return { id: `legacy-report:${report.id}`, sessionId: report.sessionId,
        observedAt: report.updatedAt, createdAt: report.createdAt,
        agentId: legacyUsageReportAgentId, backendMode: null, modelId: null, projectKey: null, workspaceId: null,
        machineId: null, source: 'legacy_usage_report', scope: 'turn_delta', isCumulative: false,
        turnId: null, contextUsedTokens: null, contextWindowTokens: null,
        tokens: normalizeLegacyUsageTokens(parsed.data.tokens),
        cost: releasedCodexReport && parsed.data.cost.total === 0 ? { ...cost, reportedUsd: null, costSource: 'none' } : cost,
        ...(releasedCodexReport ? { releasedCodexReport: true } : {}),
        accountingEvidence: { subject: null, accounting: { path: 'legacy', status: 'unknown', historyComplete: false, asOfMs: report.updatedAt.getTime() } },
        metadata: { usageAccounting: { path: 'legacy', status: 'unknown', historyComplete: false, asOfMs: report.updatedAt.getTime() } } };
}

export function resolveUsageLegacyReportRows(reports: readonly UsageLegacyReport[],
    bridges: readonly UsageLegacyBridgeFact[]): ScopedUsageEventRow[] {
    const bridged = new Set(bridges.map(row => legacyReportBridgeKey(row.sessionId, row.key)));
    const retainedKeys = new Set<string>();
    return reports.flatMap((report): ScopedUsageEventRow[] => {
        const key = legacyReportBridgeKey(report.sessionId, report.key);
        if (retainedKeys.has(key)) return [];
        retainedKeys.add(key);
        if (bridged.has(key)) return [];
        const row = toUsageLegacyReportRow(report);
        return row ? [row] : [];
    });
}

export interface UsageAnalyticsPopulation {
    sessionEvidence?: ReturnType<ReturnType<typeof createUsageAccountingSessionEvidence>['value']>;
    totalContributions: Iterable<UsageResultContribution> & { readonly length: number };
    chartContributions?: readonly UsageAnalyticsContribution[];
    contextRows?: readonly CountedUsageContextWitness[];
    workContributions?: readonly UsageAnalyticsContribution[];
    rankedContributions?: ReadonlyMap<UsageLeaderDimension, readonly UsageAnalyticsContribution[]>;
    dimensionRows?: ReadonlyMap<UsageAnalyticsBreakdownDimension, readonly UsageResultDimensionRow[]>;
    coverageReasons?: readonly UsageAccountingCoverageReason[];
    evidenceRows: readonly (ScopedUsageEvidenceRow | ScopedUsageEventRow)[];
    costMode: ReturnType<typeof resolveUsageCostMode>;
    coverageEvidence?: UsageCoverageEvidence;
    modelChangeCount?: number;
    sessionIds?: readonly string[];
    countedDetails?: readonly UsageAnalyticsContribution[];
}
