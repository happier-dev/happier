import type { DatabaseFindingV1, DatabaseStatsObservationV1, DatabaseStatsReadV1, DatabaseStatsStatementV1 } from '@happier-dev/plugin-sdk/database';

import { WORKBENCH_DISPLAY_PAGE_ROWS } from '../ui/surface/pageSize.js';

type StatementRead = Extract<DatabaseStatsReadV1, { group: 'statements' }>;

/** Selecting a statement starts at the first page of that exact key. */
export function selectDatabaseStatement(request: StatementRead, statementKey: string): StatementRead {
    return { ...request, selection: { ...request.selection,
        page: { ...request.selection.page, offset: 0 }, statementKey } };
}

export const STATEMENTS_BY_TOTAL_TIME: StatementRead = {
    kind: 'stats.read',
    group: 'statements',
    selection: { page: { rows: WORKBENCH_DISPLAY_PAGE_ROWS, offset: 0 }, order: 'totalTime' },
};

export function statementByKey(statementKey: string): StatementRead {
    return selectDatabaseStatement(STATEMENTS_BY_TOTAL_TIME, statementKey);
}

/** Mean time per call from cumulative counters; none before the first call. */
export function databaseMeanTimeMs(calls: bigint, totalTimeMs: number): number | null {
    return calls === 0n ? null : totalTimeMs / Number(calls);
}

/** Selected-statement metrics use the native cumulative counters. They say
 * nothing about database-wide/OS cache use, interval continuity or index advice. */
export function projectDatabaseStatementMetrics(statement: DatabaseStatsStatementV1): Readonly<{
    meanTimeMs: number | null;
    rowsPerCall: number | null;
    bufferHitRatio: number | null;
}> {
    const calls = BigInt(statement.calls);
    const blocks = statement.blocksHit === undefined || statement.blocksRead === undefined
        ? null : BigInt(statement.blocksHit) + BigInt(statement.blocksRead);
    return {
        meanTimeMs: databaseMeanTimeMs(calls, statement.totalTimeMs),
        rowsPerCall: calls === 0n ? null : Number(statement.rows) / Number(calls),
        bufferHitRatio: blocks === null || blocks === 0n ? null : Number(statement.blocksHit) / Number(blocks),
    };
}

export function databaseStatementSummary({ calls, totalTimeMs, rows }: DatabaseStatsStatementV1) {
    return { records: 1, calls, totalTimeMs, rows };
}

export type DatabaseFindingReason = NonNullable<DatabaseFindingV1['reason']>;
type StatsRow<Group> = Extract<DatabaseStatsObservationV1, { status: 'available'; group: Group }>['data'];

/** No read has used it since statistics started, and it enforces nothing. */
export function isDatabaseIndexUnused(index: StatsRow<'indexes'>[number]): boolean {
    return index.scans === '0' && !index.unique && !index.primary && !index.constraint;
}

/** Above this a person waiting for one call notices it. */
const NOTICEABLE_MS = 100;
/**
 * The approved high-total example: 100,000 calls at 50 ms each. Totals only grow, so over months healthy statements
 * pass it too; such a statement must also take a good part of the time in its list.
 */
const HIGH_TOTAL_MS = 5_000_000;
const HIGH_TOTAL_SHARE = 0.25;
/** PostgreSQL's own size from which it counts a full scan as big (min_parallel_table_scan_size, 8 MB). */
const BIG_SCAN_BYTES = 8n * 1024n * 1024n;

/** A repeated statement: one slow call, such as a person's own query, is not worth changing. */
export function readStatementFindingReason({ calls, totalTimeMs }: StatsRow<'statements'>[number], listTimeMs?: number): DatabaseFindingReason | undefined {
    const count = BigInt(calls);
    if (count > 1n && (databaseMeanTimeMs(count, totalTimeMs) ?? 0) >= NOTICEABLE_MS) return 'slow';
    if (listTimeMs !== undefined && totalTimeMs >= HIGH_TOTAL_MS && totalTimeMs >= listTimeMs * HIGH_TOTAL_SHARE) {
        return 'high_total_time';
    }
    return undefined;
}

export function readTableFindingReason(table: StatsRow<'tables'>[number]): DatabaseFindingReason | undefined {
    const { deadRows, liveRows, sequentialScans, indexScans, size } = table;
    // Flag a high dead-row count from the reported statistics.
    if (deadRows !== undefined && liveRows !== undefined && BigInt(deadRows) > 50n + BigInt(liveRows) / 5n) return 'dead_rows';
    if (size !== undefined && BigInt(size.bytes) >= BIG_SCAN_BYTES && sequentialScans !== undefined && indexScans !== undefined
        && BigInt(sequentialScans) > BigInt(indexScans)) return 'full_scans';
    return undefined;
}
