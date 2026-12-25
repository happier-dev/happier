import type { ScopedUsageEventRow } from './resolveScopedUsageContributions';
import { readScopedUsageAccountingEvidence } from './scopedUsageEventRow';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';
import { readUsageSum, usageSumReplyKey, usageSumReplyKeys, USAGE_SUM_QUARTER_MS } from '../usageSum';

type SourceQuarter = { rows: ScopedUsageEventRow[]; records: number; replies: string[] };

function nativeSourceOf(row: ScopedUsageEventRow): string | undefined {
    const { accounting, subject } = readScopedUsageAccountingEvidence(row);
    return accounting?.path === 'native' && row.scope !== usageRetentionBoundaryScope ? subject?.sourceRootKey : undefined;
}

/**
 * Two sources can hold the same conversation: two homes of one Agent can share its folder. Each source keeps its own
 * sums, so that deleting one leaves the other whole. The replies in a sum cannot be taken out one by one, so a quarter
 * with sums counts the source that knows most of it, and another source only when all of its replies are others.
 */
export function withoutRepeatedUsageSums(rows: readonly ScopedUsageEventRow[]): readonly ScopedUsageEventRow[] {
    const nativeSources = new Set(rows.map(nativeSourceOf));
    nativeSources.delete(undefined);
    if (nativeSources.size < 2) return rows;
    const quarters = new Map<number, { hasSum: boolean; sources: Map<string, SourceQuarter> }>();
    for (const row of rows) {
        const source = nativeSourceOf(row);
        if (source === undefined) continue;
        const sum = readUsageSum(row.metadata);
        const start = Math.floor((sum?.fromMs ?? row.observedAt.getTime()) / USAGE_SUM_QUARTER_MS);
        const quarter = quarters.get(start) ?? { hasSum: false, sources: new Map<string, SourceQuarter>() };
        quarters.set(start, quarter);
        quarter.hasSum ||= sum !== null;
        const share = quarter.sources.get(source) ?? { rows: [], records: 0, replies: [] };
        quarter.sources.set(source, share);
        share.rows.push(row);
        share.records += sum?.records ?? 1;
        const reply = readScopedUsageAccountingEvidence(row).accounting?.inferenceId;
        share.replies.push(...sum ? usageSumReplyKeys(sum) : reply ? [usageSumReplyKey(reply)] : []);
    }
    const repeated = new Set<ScopedUsageEventRow>();
    for (const quarter of quarters.values()) {
        if (!quarter.hasSum || quarter.sources.size < 2) continue;
        const [most, ...others] = [...quarter.sources].sort(([left, a], [right, b]) => b.records - a.records || (left < right ? -1 : 1))
            .map(([, share]) => share);
        const counted = new Set(most!.replies);
        for (const { rows: otherRows, replies } of others) {
            if (counted.size && replies.length && !replies.some(reply => counted.has(reply))) for (const reply of replies) counted.add(reply);
            else for (const row of otherRows) repeated.add(row);
        }
    }
    return repeated.size ? rows.filter(row => !repeated.has(row)) : rows;
}
