import type { UsageAccountingCoverageReason, UsageAnalyticsCoverage, UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { nativeUsageCoverageKey, type PartialNativeUsageSource } from '../nativeUsageSourceCoverage';
import { createUnreadUsageSourceFilter } from './usageQueryFilters';
import type { ScopedUsageEventRow } from './resolveScopedUsageContributions';
import { readScopedUsageAccountingEvidence } from './scopedUsageEventRow';
import { usageRowRecordCount } from '../usageSum';
import { overlapsUsageRetentionLoss, usageRetentionBoundaryScope } from '../usageRetentionBoundary';

export interface UsageCoverageEvidence {
    sources: UsageAnalyticsCoverage['sources'];
    reasons: UsageAccountingCoverageReason[];
}

type UsageCoverageSource = UsageCoverageEvidence['sources'][number];

function usageCoverageSourceKey(source: string, path: UsageCoverageSource['path'],
    status: UsageCoverageSource['status'], machineId: string | null | undefined): string {
    // Source is free text. Path and status are enums, and the machine is the final field.
    const prefix = `${source.length}:${source}:${path}:${status}`;
    return machineId == null ? prefix : `${prefix}:${machineId}`;
}

type UsageCoverageFacts = Pick<UsageCoverageSource, 'eventCount' | 'asOfMs' | 'historyComplete'>;
type UsageCoverageIdentity = Omit<UsageCoverageSource, keyof UsageCoverageFacts>;

function accumulateCoverageFacts(previous: UsageCoverageFacts | undefined, eventCount: number,
    asOfMs: number | undefined, historyComplete: boolean | undefined): UsageCoverageFacts {
    const facts = previous ?? { eventCount: 0 };
    facts.eventCount += eventCount;
    if (asOfMs !== undefined || facts.asOfMs !== undefined) facts.asOfMs = Math.max(asOfMs ?? 0, facts.asOfMs ?? 0);
    if (historyComplete !== undefined || facts.historyComplete !== undefined) {
        facts.historyComplete = historyComplete === true && (!previous || facts.historyComplete === true);
    }
    return facts;
}

function publishCoverageSource(identity: UsageCoverageIdentity, facts: UsageCoverageFacts): UsageCoverageSource {
    return { ...identity, eventCount: facts.eventCount,
        ...(facts.asOfMs !== undefined ? { asOfMs: facts.asOfMs } : {}),
        ...(facts.historyComplete !== undefined ? { historyComplete: facts.historyComplete } : {}) };
}

export type CoverageWitness = Pick<ScopedUsageEventRow, 'source' | 'machineId' | 'metadata' | 'accountingEvidence'>
    & Partial<Pick<ScopedUsageEventRow, 'scope' | 'observedAt' | 'createdAt' | 'id'>>
    & { nativeSourceKey?: string | null; nativeHistoryComplete?: boolean; recordCount?: number };

/** Current native facts: the sources read to their end, and the allowed ones that are not. */
export type NativeUsageCoverageFacts = Readonly<{ accountId: string; completeKeys: ReadonlySet<string>;
    partial: readonly PartialNativeUsageSource[] }>;

export function projectUsageCoverageEvidence(rows: readonly CoverageWitness[], dateRange?: UsageAnalyticsQueryRequest['dateRange'],
    native?: NativeUsageCoverageFacts, filters?: UsageAnalyticsQueryRequest['filters']): UsageCoverageEvidence {
    const steps = projectUsageCoverageEvidenceSteps(rows, dateRange, native, filters, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

/** After reconciliation, coverage needs producer groups rather than historical row bodies. */
export function* projectUsageCoverageEvidenceSteps(rows: readonly CoverageWitness[], dateRange: UsageAnalyticsQueryRequest['dateRange'],
    native: NativeUsageCoverageFacts | undefined, filters: UsageAnalyticsQueryRequest['filters'],
    shouldYield: () => boolean): Generator<void, UsageCoverageEvidence, void> {
    const evidence = createUsageCoverageEvidence(dateRange, native, filters);
    for (const row of rows) {
        if (shouldYield()) yield;
        evidence.add(row);
    }
    return evidence.value(native?.partial);
}

type OrderedWitness = Readonly<{ observedAtMs: number; createdAtMs: number; id: string } | { index: number }>;

/** Use the first actual observation across bounded capture arms and providers. */
function compareWitnesses(left: OrderedWitness, right: OrderedWitness): number {
    // Unbounded portable reads and legacy reports retain their existing order.
    if ('index' in left) return 'index' in right ? left.index - right.index : 1;
    if ('index' in right) return -1;
    return left.observedAtMs - right.observedAtMs || left.createdAtMs - right.createdAtMs
        || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/** One row at a time, in any order when the rows carry theirs. Only producer groups are kept. */
export function createUsageCoverageEvidence(dateRange: UsageAnalyticsQueryRequest['dateRange'],
    native: Omit<NativeUsageCoverageFacts, 'partial'> | undefined, filters: UsageAnalyticsQueryRequest['filters']) {
    const matchesUnreadSource = createUnreadUsageSourceFilter(filters);
    const completeBySource = new Map<string, boolean>();
    const bounded = dateRange?.startMs !== undefined;
    const boundedEnd = bounded ? dateRange.endMs : undefined;
    let added = 0;
    const orderOf = (row: CoverageWitness, isStoredRow: boolean): OrderedWitness => (bounded || isStoredRow)
        && row.observedAt !== undefined && row.createdAt !== undefined && row.id !== undefined
        ? { observedAtMs: row.observedAt.getTime(), createdAtMs: row.createdAt.getTime(), id: row.id } : { index: added };
    const sources = new Map<string, { identity: UsageCoverageIdentity; facts: UsageCoverageFacts; first: OrderedWitness }>();
    let firstUnknownSource: OrderedWitness | undefined;
    let firstIncompleteHistory: OrderedWitness | undefined;
    const isBefore = (order: OrderedWitness, first: OrderedWitness | undefined) => first === undefined || compareWitnesses(order, first) < 0;

    const add = (row: CoverageWitness, isStoredRow = false): void => {
        const order = orderOf(row, isStoredRow);
        added++;
        if (row.scope === usageRetentionBoundaryScope) {
            if (row.observedAt && overlapsUsageRetentionLoss({ observedAt: row.observedAt, metadata: row.metadata }, dateRange)
                && isBefore(order, firstIncompleteHistory)) firstIncompleteHistory = order;
            return;
        }
        const { accounting, subject } = readScopedUsageAccountingEvidence(row);
        const source = row.source ?? 'unknown';
        const path = accounting?.path ?? 'unknown';
        // Released totals are measured but do not establish a complete history.
        let historyComplete = accounting?.historyComplete;
        let status = path === 'legacy' ? 'partial' : accounting?.status ?? 'unknown';
        if (path === 'native') {
            const key = row.nativeSourceKey ?? (subject && JSON.stringify([subject.machineId, subject.agent.pluginId, subject.agent.localId, subject.sourceRootKey]));
            let complete = row.nativeHistoryComplete ?? (key ? completeBySource.get(key) : undefined);
            if (complete === undefined && key && native) {
                complete = native.completeKeys.has(row.nativeSourceKey ?? (subject && nativeUsageCoverageKey(native.accountId, subject)) ?? '');
                completeBySource.set(key, complete);
            }
            historyComplete = complete === true;
            if (historyComplete) status = 'available';
            else if (status === 'available') status = 'partial';
        }
        const machineId = row.machineId;
        const key = usageCoverageSourceKey(source, path, status, machineId);
        const previous = sources.get(key);
        const asOfMs = accounting?.asOfMs;
        const witnessTime = boundedEnd === undefined || asOfMs === undefined || asOfMs <= boundedEnd ? asOfMs : undefined;
        const facts = accumulateCoverageFacts(previous?.facts, row.recordCount ?? usageRowRecordCount(row), witnessTime, historyComplete);
        if (previous) {
            if (compareWitnesses(order, previous.first) < 0) previous.first = order;
        } else {
            // Legacy is a transport bridge, not evidence of log capture.
            const captureKind = path === 'runtime' ? 'measured' : path === 'native' ? 'from_logs'
                : status === 'unsupported' ? 'not_added' : undefined;
            sources.set(key, { identity: { source, path, status, ...(machineId ? { machineId } : {}),
                ...(captureKind ? { captureKind } : {}) }, facts, first: order });
        }
        if ((path === 'unknown' || status === 'unknown' || source === 'unknown') && isBefore(order, firstUnknownSource)) firstUnknownSource = order;
        if ((historyComplete !== true || status !== 'available') && isBefore(order, firstIncompleteHistory)) firstIncompleteHistory = order;
    };

    return { add, includesUnreadSources: matchesUnreadSource !== undefined,
        value(partial?: readonly PartialNativeUsageSource[]): UsageCoverageEvidence {
        const reasons: UsageAccountingCoverageReason[] = [];
        // A witness that supplies both reasons has always supplied unknown_source first.
        if (firstUnknownSource !== undefined && firstIncompleteHistory !== undefined
            && compareWitnesses(firstIncompleteHistory, firstUnknownSource) < 0) {
            reasons.push('incomplete_history', 'unknown_source');
        } else {
            if (firstUnknownSource !== undefined) reasons.push('unknown_source');
            if (firstIncompleteHistory !== undefined) reasons.push('incomplete_history');
        }
        if (firstIncompleteHistory === undefined && matchesUnreadSource && partial?.some(matchesUnreadSource)) {
            reasons.push('incomplete_history');
        }
        return {
            sources: [...sources.values()].sort((left, right) => compareWitnesses(left.first, right.first)).map(({ identity, facts }) => publishCoverageSource(identity, facts)),
            reasons,
        };
    } };
}
