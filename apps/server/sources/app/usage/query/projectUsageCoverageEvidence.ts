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

/** Ordered nonempty partitions preserve the complete evidence population's source and reason order. */
export function mergeUsageCoverageEvidence(parts: readonly UsageCoverageEvidence[]): UsageCoverageEvidence {
    const sources = new Map<string, { identity: UsageCoverageIdentity; facts: UsageCoverageFacts }>();
    const reasons = new Set<UsageAccountingCoverageReason>();
    for (const part of parts) {
        if (part.sources.length === 0) continue;
        for (const { eventCount, asOfMs, historyComplete, ...identity } of part.sources) {
            const key = usageCoverageSourceKey(identity.source, identity.path, identity.status, identity.machineId);
            const previous = sources.get(key);
            const facts = accumulateCoverageFacts(previous?.facts, eventCount, asOfMs, historyComplete);
            if (previous) previous.identity = identity;
            else sources.set(key, { identity, facts });
        }
        for (const reason of part.reasons) reasons.add(reason);
    }
    return { sources: [...sources.values()].map(({ identity, facts }) => publishCoverageSource(identity, facts)), reasons: [...reasons] };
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
    const sources = new Map<string, { identity: UsageCoverageIdentity; facts: UsageCoverageFacts; first: number }>();
    let firstUnknownSource: number | undefined;
    let firstIncompleteHistory: number | undefined;

    for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        const { accounting } = readScopedUsageAccountingEvidence(row);
        const source = row.source ?? 'unknown';
        const path = accounting?.path ?? 'unknown';
        // Released totals are measured but do not establish a complete history.
        const status = path === 'legacy' ? 'partial' : accounting?.status ?? 'unknown';
        const machineId = row.machineId;
        const key = usageCoverageSourceKey(source, path, status, machineId);
        const previous = sources.get(key);
        const facts = accumulateCoverageFacts(previous?.facts, row.historicalEventCount ?? 1, accounting?.asOfMs, accounting?.historyComplete);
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
        sources: [...sources.values()].sort((left, right) => compareWitnesses(left.first, right.first)).map(({ identity, facts }) => publishCoverageSource(identity, facts)),
        reasons,
    };
}
