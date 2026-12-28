import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsQueryRequest, type UsageAccountingCoverageReason } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createUsageSessionMembership, matchesUsageFilters } from './usageQueryFilters';
import type { UsageAnalyticsSnapshot } from '../usageQueryService';
import { isReleasedCodexUsageReportKey, LegacyUsageReportDataSchema, legacyUsageReportAgentId, readLegacyUsageReportKey } from '../legacyUsageReportSchema';
import { normalizeLegacyUsageCost, normalizeLegacyUsageTokens } from '../usageMetrics';
import { prepareScopedUsageReplayBasisSteps, resolveScopedUsageContributionsSteps, selectScopedUsageReplayContextSteps, usageAccountingSubjectKey,
    type ScopedUsageContribution, type ScopedUsageEventRow } from './resolveScopedUsageContributions';
import { isPublicEligibleUsageRow, readKeyedUsageThread, readScopedUsageAccountingEvidence, toScopedUsageEvidenceRow, toScopedUsageEventRow, toScopedUsageEventRowWithEvidence,
    type ScopedUsageEvidenceRow } from './scopedUsageEventRow';
import { resolveUsageCostMode } from './resolveUsageCostMode';
import type { UsageCoverageEvidence } from './projectUsageCoverageEvidence';
import type { UsageResultContribution } from './buildUsageResultProjection';
import type { createUsageAccountingSessionEvidence } from '@happier-dev/protocol/usage/usageAccountingMembership';
import type { OrderedUsageContributions } from './packedUsageContributions';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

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

export function toUsageLegacyReportRow(report: UsageAnalyticsSnapshot['legacyReports'][number]): ScopedUsageEventRow | undefined {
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

export function resolveUsageLegacyReportRows(reports: UsageAnalyticsSnapshot['legacyReports'],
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

function resolveRetainedLegacyUsageRows(reports: UsageAnalyticsSnapshot['legacyReports'],
    bridgedRows: readonly Pick<ScopedUsageEventRow, 'source' | 'sessionId' | 'metadata'>[]): ScopedUsageEventRow[] {
    return resolveUsageLegacyReportRows(reports, toUsageLegacyBridgeFacts(bridgedRows));
}

export function normalizeUsageAnalyticsRows(snapshot: Pick<UsageAnalyticsSnapshot,
    'rows' | 'legacyReports' | 'evidenceRows' | 'normalizedEvidenceById'>): ScopedUsageEventRow[] {
    const steps = normalizeUsageAnalyticsRowsSteps(snapshot, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

function* normalizeUsageAnalyticsRowsSteps(snapshot: Pick<UsageAnalyticsSnapshot,
    'rows' | 'legacyReports' | 'evidenceRows' | 'normalizedEvidenceById'>, shouldYield: () => boolean) {
    const rows: ScopedUsageEventRow[] = [];
    for (const row of snapshot.rows) {
        const evidence = snapshot.normalizedEvidenceById?.get(row.id);
        rows.push(evidence ? toScopedUsageEventRowWithEvidence(row, evidence) : toScopedUsageEventRow(row));
        if (shouldYield()) yield;
    }
    for (const row of resolveRetainedLegacyUsageRows(snapshot.legacyReports, snapshot.evidenceRows ?? snapshot.rows)) {
        rows.push({ ...row, accountingEvidence: readScopedUsageAccountingEvidence(row) });
        if (shouldYield()) yield;
    }
    return rows;
}

/** Bridge admission is shared by full folds and thin historical coverage. */
export function normalizeUsageAnalyticsEvidenceRows<Row extends Pick<ScopedUsageEventRow, 'source' | 'sessionId' | 'metadata'>>(
    rows: readonly Row[], reports: UsageAnalyticsSnapshot['legacyReports']): (Row | ScopedUsageEvidenceRow)[] {
    return [...rows, ...resolveRetainedLegacyUsageRows(reports, rows)
        .map(row => ({ ...row, accountingEvidence: readScopedUsageAccountingEvidence(row) }))];
}

function historicalUsageRows(snapshot: UsageAnalyticsSnapshot) {
    return snapshot.rawEvidenceRows ?? snapshot.evidenceRows ?? snapshot.rows;
}

interface PreparedUsageAnalyticsHistory {
    legacyReports: UsageAnalyticsSnapshot['legacyReports'];
    evidenceRows: ScopedUsageEvidenceRow[];
    normalizedEvidenceById: ReadonlyMap<string, ScopedUsageEvidenceRow>;
    basis: Parameters<typeof selectScopedUsageReplayContextSteps>[0];
}

function* prepareUsageAnalyticsHistorySteps(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest,
    shouldYield: () => boolean): Generator<void, PreparedUsageAnalyticsHistory, void> {
    const end = request.dateRange?.endMs;
    const sessionMembership = createUsageSessionMembership(request.filters?.sessionIds);
    const historicalRows = historicalUsageRows(snapshot);
    const legacyReports = snapshot.legacyReports.filter(report => (end === undefined || report.updatedAt.getTime() < end)
        && (sessionMembership?.(report.sessionId) ?? true));
    const normalized: ScopedUsageEvidenceRow[] = [];
    const laterBoundaries: ScopedUsageEvidenceRow[] = [];
    const normalizedEvidenceById = new Map<string, ScopedUsageEvidenceRow>();
    for (const row of historicalRows) {
        const beforeEnd = end === undefined || row.observedAt.getTime() < end;
        if (!beforeEnd && row.scope !== usageRetentionBoundaryScope) continue;
        const evidence = snapshot.normalizedEvidenceById?.get(row.id)
            ?? (row.accountingEvidence ? { ...row, accountingEvidence: row.accountingEvidence } : toScopedUsageEvidenceRow(row));
        // An opaque key correlates accounting rows without conferring Session membership.
        if ((sessionMembership?.(evidence.sessionId) ?? true) || !readKeyedUsageThread(evidence)) {
            if (beforeEnd) {
                normalized.push(evidence);
                normalizedEvidenceById.set(evidence.id, evidence);
            } else {
                laterBoundaries.push(evidence);
            }
        }
        if (shouldYield()) yield;
    }
    const evidenceRows = normalizeUsageAnalyticsEvidenceRows(normalized, legacyReports);
    const basis = yield* prepareScopedUsageReplayBasisSteps(evidenceRows, shouldYield);
    return { legacyReports, evidenceRows: laterBoundaries.length ? [...evidenceRows, ...laterBoundaries] : evidenceRows,
        normalizedEvidenceById, basis };
}

export type UsageAnalyticsReplayPreparation = typeof prepareUsageAnalyticsHistorySteps;

/** Ordered evidence is shared only among compatible historical scopes of one capture. */
export function createUsageAnalyticsReplayPreparation(): UsageAnalyticsReplayPreparation {
    type CapturedHistory = {
        legacyReports: UsageAnalyticsSnapshot['legacyReports'];
        normalizedEvidenceById?: UsageAnalyticsSnapshot['normalizedEvidenceById'];
        prepared: PreparedUsageAnalyticsHistory;
    };
    const histories = new WeakMap<ReturnType<typeof historicalUsageRows>, Map<string, CapturedHistory[]>>();
    return function* (snapshot, request, shouldYield) {
        const rows = historicalUsageRows(snapshot);
        // Start and ordinary filters select subjects after ordering. Session
        // membership is part of the historical scope that enters the fold.
        const scope = JSON.stringify([request.dateRange?.endMs,
            request.filters?.sessionIds?.length ? request.filters.sessionIds : undefined]);
        const scopes = histories.get(rows) ?? new Map<string, CapturedHistory[]>();
        const entries = scopes.get(scope) ?? [];
        const existing = entries.find(entry => entry.legacyReports === snapshot.legacyReports
            && entry.normalizedEvidenceById === snapshot.normalizedEvidenceById);
        if (existing) return existing.prepared;
        const prepared = yield* prepareUsageAnalyticsHistorySteps(snapshot, request, shouldYield);
        entries.push({ legacyReports: snapshot.legacyReports, normalizedEvidenceById: snapshot.normalizedEvidenceById, prepared });
        scopes.set(scope, entries);
        histories.set(rows, scopes);
        return prepared;
    };
}

/** Read results stay opaque until commit; hydrate only complete demanded subjects here. */
export function prepareUsageAnalyticsSnapshot(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest,
    prepareHistory?: UsageAnalyticsReplayPreparation): UsageAnalyticsSnapshot {
    const steps = prepareUsageAnalyticsSnapshotSteps(snapshot, request, () => false, prepareHistory);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

export function* prepareUsageAnalyticsSnapshotSteps(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest,
    shouldYield: () => boolean, prepareHistory: UsageAnalyticsReplayPreparation = prepareUsageAnalyticsHistorySteps):
    Generator<void, UsageAnalyticsSnapshot, void> {
    const preparedQueryKey = getUsageAnalyticsQueryRequestKey(request);
    if (snapshot.replayContext && snapshot.preparedQueryKey === preparedQueryKey) return snapshot;
    const history = yield* prepareHistory(snapshot, request, shouldYield);
    const replayContext = yield* selectScopedUsageReplayContextSteps(history.basis, request.dateRange?.startMs, request.filters, shouldYield);
    return { ...snapshot, rows: snapshot.rows.filter(row => replayContext.selectedEventIds.has(row.id)),
        legacyReports: history.legacyReports, evidenceRows: history.evidenceRows, rawEvidenceRows: undefined,
        normalizedEvidenceById: history.normalizedEvidenceById, replayContext, preparedQueryKey };
}

type ScopedUsageAnalyticsPopulation = UsageAnalyticsPopulation & { totalContributions: ScopedUsageContribution[] };

/** Normalize, reconcile and select the committed population, independently of output demand. */
export function projectUsageAnalyticsPopulation(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest): ScopedUsageAnalyticsPopulation {
    const steps = projectUsageAnalyticsPopulationSteps(snapshot, request, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

/** Preserve the synchronous projection while allowing batch readers to service I/O between subjects. */
export function* projectUsageAnalyticsPopulationSteps(snapshot: UsageAnalyticsSnapshot, request: UsageAnalyticsQueryRequest,
    shouldYield: () => boolean = () => true, prepareHistory?: UsageAnalyticsReplayPreparation):
    Generator<void, ScopedUsageAnalyticsPopulation, void> {
    const prepared = yield* prepareUsageAnalyticsSnapshotSteps(snapshot, request, shouldYield, prepareHistory);
    const scopedRows = yield* normalizeUsageAnalyticsRowsSteps(prepared, shouldYield);
    const sessionMembership = createUsageSessionMembership(request.filters?.sessionIds);
    const resolved = yield* resolveScopedUsageContributionsSteps(scopedRows, request.dateRange, prepared.replayContext, shouldYield, sessionMembership);
    // Baselines remain until reconciliation; earlier filtering manufactures residuals.
    const publicPopulation = request.population === 'public_eligible_personal';
    const population = publicPopulation ? resolved.totalContributions.filter(isPublicEligibleUsageRow) : resolved.totalContributions;
    const costMode = resolveUsageCostMode(request.costMode);
    const filters = request.filters;
    const totalContributions = filters ? population.filter(row => matchesUsageFilters(row, filters)) : population;
    let evidenceRows: readonly (ScopedUsageEvidenceRow | ScopedUsageEventRow)[] = prepared.evidenceRows ?? scopedRows;
    if (sessionMembership) evidenceRows = evidenceRows.filter(row => sessionMembership(row.sessionId));
    const start = request.dateRange?.startMs;
    if (start !== undefined) {
        // A shared capture can carry a wider peer window. Its rows witness
        // this request only when in the period or selected for its replay.
        evidenceRows = evidenceRows.filter(row => row.observedAt.getTime() >= start
            || prepared.replayContext?.selectedEventIds.has(row.id)
            || row.source === 'legacy_usage_report');
    }
    if (publicPopulation || filters?.execution !== undefined) {
        const selectedEventIds = new Set(totalContributions.flatMap(row => row.contributingEventIds));
        evidenceRows = evidenceRows.filter(row => (!publicPopulation || isPublicEligibleUsageRow(row))
            && (selectedEventIds.has(row.id)
                || (row.scope === usageRetentionBoundaryScope && matchesUsageFilters(row, filters))
                // A reconciled keyed source witnesses its own window even with zero usage.
                || (resolved.reconciledEvidenceIds?.has(row.id)
                    && (start === undefined || row.observedAt.getTime() >= start)
                    && matchesUsageFilters(row, filters))));
    } else if (filters) {
        // Replay admission already established every captured event's identity.
        // Only newly derived report contributions lack an admitted event key.
        const subjectFor = (row: Parameters<typeof usageAccountingSubjectKey>[0]) =>
            prepared.replayContext?.subjects.get(row.id) ?? usageAccountingSubjectKey(row);
        const selectedSubjects = new Set(totalContributions.map(subjectFor));
        evidenceRows = evidenceRows.filter(row => selectedSubjects.has(subjectFor(row))
            || matchesUsageFilters(row, filters));
    }
    return { totalContributions, evidenceRows, costMode };
}

export interface UsageAnalyticsPopulation {
    detail?: OrderedUsageContributions;
    sessionEvidence?: ReturnType<ReturnType<typeof createUsageAccountingSessionEvidence>['value']>;
    totalContributions: Iterable<UsageResultContribution> & { readonly length: number };
    coverageReasons?: readonly UsageAccountingCoverageReason[];
    evidenceRows: readonly (ScopedUsageEvidenceRow | ScopedUsageEventRow)[];
    costMode: ReturnType<typeof resolveUsageCostMode>;
    coverageEvidence?: UsageCoverageEvidence;
    /** The model of each single contribution, when the contributions are added up. */
    modelOrder?: Iterable<{ modelId: string | null }>;
}
