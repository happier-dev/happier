import type { UsageAccountingCoverageReason, UsageAnalyticsCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { CapturedUsageAccountingRow } from './loadUsageAccountingRowsForQuery';
import type { ScopedUsageEventRow } from './resolveScopedUsageContributions';
import { readScopedUsageAccountingEvidence, type ScopedUsageEvidenceRow } from './scopedUsageEventRow';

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

function mergeCoverageSource(source: UsageAnalyticsCoverage['sources'][number],
    previous?: UsageAnalyticsCoverage['sources'][number]): UsageAnalyticsCoverage['sources'][number] {
    const { eventCount, asOfMs, historyComplete, ...identity } = source;
    return { ...identity, eventCount: (previous?.eventCount ?? 0) + eventCount,
        ...(asOfMs !== undefined || previous?.asOfMs !== undefined ? { asOfMs: Math.max(asOfMs ?? 0, previous?.asOfMs ?? 0) } : {}),
        ...(historyComplete !== undefined || previous?.historyComplete !== undefined
            ? { historyComplete: historyComplete === true && (!previous || previous.historyComplete === true) } : {}) };
}

/** Ordered nonempty partitions preserve the complete evidence population's source and reason order. */
export function mergeUsageCoverageEvidence(parts: readonly UsageCoverageEvidence[]): UsageCoverageEvidence {
    const sources = new Map<string, UsageAnalyticsCoverage['sources'][number]>();
    const reasons = new Set<UsageAccountingCoverageReason>();
    for (const part of parts) {
        if (part.sources.length === 0) continue;
        for (const source of part.sources) {
            const key = usageCoverageSourceKey(source.source, source.path, source.status, source.machineId);
            sources.set(key, mergeCoverageSource(source, sources.get(key)));
        }
        for (const reason of part.reasons) reasons.add(reason);
    }
    return { sources: [...sources.values()], reasons: [...reasons] };
}

type CoverageWitness = Pick<ScopedUsageEventRow, 'source' | 'machineId' | 'metadata' | 'accountingEvidence'>
    & Pick<ScopedUsageEvidenceRow, 'historicalEventCount'>
    & ({ captureKind?: undefined } | Pick<Exclude<CapturedUsageAccountingRow, { captureKind: 'report' }>,
        'captureKind' | 'observedAt' | 'createdAt' | 'id'>);

/** After reconciliation, coverage needs producer groups rather than historical row bodies. */
export function projectUsageCoverageEvidence(rows: readonly CoverageWitness[]): UsageCoverageEvidence {
    const compareWitnesses = (leftIndex: number, rightIndex: number): number => {
        const left = rows[leftIndex]!;
        const right = rows[rightIndex]!;
        // Portable reads and appended legacy reports already supply evidence in their own order.
        if (left.captureKind === undefined) return right.captureKind === undefined ? leftIndex - rightIndex : 1;
        if (right.captureKind === undefined) return -1;
        if (left.captureKind !== right.captureKind) return left.captureKind === 'body' ? -1 : 1;
        const observed = left.observedAt.getTime() - right.observedAt.getTime();
        if (observed !== 0) return observed;
        // The grouped history dates are independent minima. Keep its existing date/ID order.
        if (left.captureKind === 'body') {
            const created = left.createdAt.getTime() - right.createdAt.getTime();
            if (created !== 0) return created;
        }
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    };
    const sources = new Map<string, { source: UsageCoverageSource; first: number }>();
    let firstUnknownSource: number | undefined;
    let firstIncompleteHistory: number | undefined;

    for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        const { accounting } = readScopedUsageAccountingEvidence(row);
        const source = row.source ?? 'unknown';
        const path = accounting?.path ?? 'unknown';
        // Released totals are measured but do not establish a complete history.
        const status = path === 'legacy' ? 'partial' : accounting?.status ?? 'unknown';
        const key = usageCoverageSourceKey(source, path, status, row.machineId);
        const previous = sources.get(key);
        const asOfMs = accounting?.asOfMs;
        // Legacy is a transport bridge, not evidence of log capture.
        const captureKind = path === 'runtime' ? 'measured' : path === 'native' ? 'from_logs'
            : status === 'unsupported' ? 'not_added' : undefined;
        const merged = mergeCoverageSource({
            source, path, status,
            ...(row.machineId ? { machineId: row.machineId } : {}),
            ...(captureKind ? { captureKind } : {}),
            eventCount: row.historicalEventCount ?? 1,
            ...(asOfMs !== undefined ? { asOfMs } : {}),
            ...(accounting?.historyComplete !== undefined ? { historyComplete: accounting.historyComplete } : {}),
        }, previous?.source);
        if (previous) {
            previous.source = merged;
            if (compareWitnesses(index, previous.first) < 0) previous.first = index;
        } else sources.set(key, { source: merged, first: index });
        if ((path === 'unknown' || status === 'unknown' || source === 'unknown')
            && (firstUnknownSource === undefined || compareWitnesses(index, firstUnknownSource) < 0)) {
            firstUnknownSource = index;
        }
        if ((accounting?.historyComplete !== true || status !== 'available')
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
    return {
        sources: [...sources.values()].sort((left, right) => compareWitnesses(left.first, right.first)).map(group => group.source),
        reasons,
    };
}
