import type { UsageAccountingCoverageReason, UsageAnalyticsCoverage, UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { nativeUsageCoverageKey, type PartialNativeUsageSource } from '../nativeUsageSourceCoverage';
import { canHoldUnreadUsage } from './usageQueryFilters';
import type { CapturedUsageAccountingRow } from './loadUsageAccountingRowsForQuery';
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

type CoverageWitness = Pick<ScopedUsageEventRow, 'source' | 'machineId' | 'metadata' | 'accountingEvidence'>
    & Partial<Pick<ScopedUsageEventRow, 'scope' | 'observedAt' | 'createdAt' | 'id'>>
    & Partial<Pick<Extract<CapturedUsageAccountingRow, { captureKind: 'body' }>, 'captureKind'>>;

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
    const completeBySource = new Map<string, boolean>();
    const bounded = dateRange?.startMs !== undefined;
    const boundedEnd = bounded ? dateRange.endMs : undefined;
    const hasOrder = (row: CoverageWitness): row is CoverageWitness & Pick<ScopedUsageEventRow, 'observedAt' | 'createdAt' | 'id'> =>
        (bounded || row.captureKind !== undefined) && row.observedAt !== undefined && row.createdAt !== undefined && row.id !== undefined;
    const compareWitnesses = (leftIndex: number, rightIndex: number): number => {
        const left = rows[leftIndex]!;
        const right = rows[rightIndex]!;
        // Use the first actual observation across bounded capture arms and providers.
        // Unbounded portable reads and legacy reports retain their existing order.
        if (!hasOrder(left)) return hasOrder(right) ? 1 : leftIndex - rightIndex;
        if (!hasOrder(right)) return -1;
        const observed = left.observedAt.getTime() - right.observedAt.getTime();
        if (observed !== 0) return observed;
        const created = left.createdAt.getTime() - right.createdAt.getTime();
        if (created !== 0) return created;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    };
    const sources = new Map<string, { identity: UsageCoverageIdentity; facts: UsageCoverageFacts; first: number }>();
    let firstUnknownSource: number | undefined;
    let firstIncompleteHistory: number | undefined;

    for (let index = 0; index < rows.length; index++) {
        if (shouldYield()) yield;
        const row = rows[index]!;
        if (row.scope === usageRetentionBoundaryScope) {
            if (row.observedAt && overlapsUsageRetentionLoss({ observedAt: row.observedAt, metadata: row.metadata }, dateRange)
                && (firstIncompleteHistory === undefined || compareWitnesses(index, firstIncompleteHistory) < 0)) {
                firstIncompleteHistory = index;
            }
            continue;
        }
        const { accounting, subject } = readScopedUsageAccountingEvidence(row);
        const source = row.source ?? 'unknown';
        const path = accounting?.path ?? 'unknown';
        // Released totals are measured but do not establish a complete history.
        let historyComplete = accounting?.historyComplete;
        let status = path === 'legacy' ? 'partial' : accounting?.status ?? 'unknown';
        if (path === 'native') {
            const key = subject && JSON.stringify([subject.machineId, subject.agent.pluginId, subject.agent.localId, subject.sourceRootKey]);
            let complete = key ? completeBySource.get(key) : undefined;
            if (complete === undefined && key && native && subject) {
                complete = native.completeKeys.has(nativeUsageCoverageKey(native.accountId, subject));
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
        const facts = accumulateCoverageFacts(previous?.facts, usageRowRecordCount(row), witnessTime, historyComplete);
        if (previous) {
            if (compareWitnesses(index, previous.first) < 0) previous.first = index;
        } else {
            // Legacy is a transport bridge, not evidence of log capture.
            const captureKind = path === 'runtime' ? 'measured' : path === 'native' ? 'from_logs'
                : status === 'unsupported' ? 'not_added' : undefined;
            sources.set(key, { identity: { source, path, status, ...(machineId ? { machineId } : {}),
                ...(captureKind ? { captureKind } : {}) }, facts, first: index });
        }
        if ((path === 'unknown' || status === 'unknown' || source === 'unknown')
            && (firstUnknownSource === undefined || compareWitnesses(index, firstUnknownSource) < 0)) {
            firstUnknownSource = index;
        }
        if ((historyComplete !== true || status !== 'available')
            && (firstIncompleteHistory === undefined || compareWitnesses(index, firstIncompleteHistory) < 0)) {
            firstIncompleteHistory = index;
        }
    }

    const reasons: UsageAccountingCoverageReason[] = [];
    // A witness that supplies both reasons has always supplied unknown_source first.
    if (firstUnknownSource !== undefined && firstIncompleteHistory !== undefined
        && compareWitnesses(firstIncompleteHistory, firstUnknownSource) < 0) {
        reasons.push('incomplete_history', 'unknown_source');
    } else {
        if (firstUnknownSource !== undefined) reasons.push('unknown_source');
        if (firstIncompleteHistory !== undefined) reasons.push('incomplete_history');
    }
    if (firstIncompleteHistory === undefined && native?.partial.some(source => canHoldUnreadUsage(filters, source))) {
        reasons.push('incomplete_history');
    }
    return {
        sources: [...sources.values()].sort((left, right) => compareWitnesses(left.first, right.first)).map(({ identity, facts }) => publishCoverageSource(identity, facts)),
        reasons,
    };
}
