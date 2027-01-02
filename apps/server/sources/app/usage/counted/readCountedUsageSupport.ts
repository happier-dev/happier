import { setImmediate } from 'node:timers/promises';
import { createUsageAccountingSessionEvidence } from '@happier-dev/protocol/usage/usageAccountingMembership';
import type { UsageAccountingCoverageReason, UsageAccountingMetadata, UsageAnalyticsContribution, UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { usageContextOrder, type UsageContextOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import type { Tx } from '@/storage/inTx';
import { completeNativeUsageCoverageKeysSql, readPartialNativeUsageSources } from '../nativeUsageSourceCoverage';
import { assertUsageReaderOpen } from '../query/projectUsageAnalyticsDemands';
import { createUsageCoverageEvidence } from '../query/projectUsageCoverageEvidence';
import { USAGE_SUM_QUARTER_MS } from '../usageSum';
import { countedUsageReadPageRows, type CountedSelection } from './readCountedUsage';

export async function readCountedUsageCoverage(tx: Tx, accountId: string, query: UsageAnalyticsQueryRequest,
    selection: CountedSelection, complete: boolean, isReaderClosed?: () => boolean) {
    const { sql, col, field, fromFacts, descriptionJoin, scope, timestamp, exactText, textType, readText, orderTime } = selection;
    const evidenceAt = sql.sql`COALESCE(${field('evidenceAt')}, ${field('observedAt')})`;
    const { startMs, endMs } = query.dateRange ?? {};
    const evidenceCreatedAt = sql.sql`COALESCE(${field('evidenceCreatedAt')}, ${field('createdAt')})`;
    const evidenceOrderId = sql.sql`COALESCE(${field('evidenceOrderId')}, CAST(${field('id')} AS ${textType}))`;
    const ordered = selection.mysql ? sql.sql`CONCAT(${orderTime(evidenceAt)}, ${orderTime(evidenceCreatedAt)}, ${evidenceOrderId})`
        : sql.sql`${orderTime(evidenceAt)} || ${orderTime(evidenceCreatedAt)} || ${evidenceOrderId}`;
    // foldUsageConversation only attaches evidence within the same UTC quarter hour.
    // Bound the indexed observation time but keep the exact evidence cutoff and later losses.
    const start = startMs === undefined ? sql.sql`TRUE` : sql.sql`
        ${field('observedAt')} >= ${timestamp(Math.floor(startMs / USAGE_SUM_QUARTER_MS) * USAGE_SUM_QUARTER_MS)}
        AND ${evidenceAt} >= ${timestamp(startMs)}`;
    const end = endMs === undefined ? sql.sql`TRUE` : sql.sql`${evidenceAt} < ${timestamp(endMs)}`;
    const beforeLoss = endMs === undefined ? sql.sql`TRUE` : sql.sql`(${field('affectedSinceMs')} IS NULL OR ${field('affectedSinceMs')} < ${endMs})`;
    const asOf = endMs === undefined ? field('asOfMs') : sql.sql`CASE WHEN ${field('asOfMs')} <= ${endMs} THEN ${field('asOfMs')} END`;
    const dimensions = ['source', 'machineId', 'path', 'status', 'historyComplete', 'retentionBoundary'] as const;
    const evidenceDimensions = ['status', 'historyComplete', 'retentionBoundary'] as const;
    const groups = dimensions.map(column => {
        const expression = column === 'source' || column === 'machineId' || column === 'path' ? field(column) : col(column);
        return sql.sql`${column === 'historyComplete' || column === 'retentionBoundary' ? expression : exactText(expression)} AS ${col(column)}`;
    });
    type EvidenceRow = Record<Exclude<typeof dimensions[number], 'historyComplete' | 'retentionBoundary'>, string | Uint8Array | null> & {
        historyComplete: boolean | number | null;
        retentionBoundary: boolean | number;
        nativeComplete: boolean | number;
        firstWitness: string | Uint8Array;
        affectedSince: bigint | number | null;
        records: bigint | number | null;
        asOf: bigint | number | null;
    };
    const rows = await tx.$queryRaw<EvidenceRow[]>(sql.sql`
            WITH witnesses AS (
                SELECT ${field('sourceId')} AS ${col('sourceId')},
                    ${sql.join(evidenceDimensions.map(column => sql.sql`${field(column)} AS ${col(column)}`))},
                    SUM(${field('records')}) AS records, MIN(${exactText(ordered)}) AS ${col('firstWitness')},
                    MIN(${field('affectedSinceMs')}) AS ${col('affectedSince')}, MAX(${asOf}) AS ${col('asOf')}
                FROM ${fromFacts} WHERE ${scope} AND ${start}
                    AND ((${field('records')} IS NOT NULL AND ${end} AND ${field('retentionBoundary')} = FALSE)
                        OR (${field('retentionBoundary')} = TRUE AND ${beforeLoss}))
                GROUP BY 1, 2, 3, 4
            )
            SELECT ${sql.join(groups)}, CASE WHEN ${col('completeNativeKey')} IS NULL THEN 0 ELSE 1 END AS ${col('nativeComplete')},
                SUM(records) AS records, MIN(${col('firstWitness')}) AS ${col('firstWitness')},
                MIN(${col('affectedSince')}) AS ${col('affectedSince')}, MAX(${col('asOf')}) AS ${col('asOf')}
            FROM witnesses ${descriptionJoin} = witnesses.${col('sourceId')}
            LEFT JOIN (${completeNativeUsageCoverageKeysSql(accountId)}) AS native_coverage
                ON ${col('completeNativeKey')} = ${field('nativeSourceKey')}
            GROUP BY ${sql.raw([...dimensions, 'nativeComplete'].map((_, index) => String(index + 1)).join(', '))}`);
    const reasonRows = await tx.$queryRaw<{ reasons: string }[]>(sql.sql`
        SELECT DISTINCT CAST(${field('coverageReasons')} AS ${textType}) AS reasons
        FROM ${fromFacts} WHERE ${selection.contributions} AND ${field('coverageReasons')} IS NOT NULL`);
    const evidence = createUsageCoverageEvidence(query.dateRange, { accountId, completeKeys: new Set() }, query.filters);
    const partial = evidence.includesUnreadSources ? await readPartialNativeUsageSources(tx, accountId) : undefined;
    assertUsageReaderOpen(isReaderClosed);
    for (const row of rows) {
        const first = readText(row.firstWitness);
        const observedAt = new Date(Number(first.slice(0, 17)) - 8640000000000000);
        const order = { observedAt, createdAt: new Date(Number(first.slice(17, 34)) - 8640000000000000), id: first.slice(34) };
        const source = row.source === null ? null : readText(row.source);
        const machineId = row.machineId === null ? null : readText(row.machineId);
        if (row.retentionBoundary) {
            evidence.add({ source, machineId, ...order,
                metadata: { retentionAffectedSinceMs: row.affectedSince === null ? null : Number(row.affectedSince) },
                scope: 'retention_boundary' }, true);
            continue;
        }
        const accounting: UsageAccountingMetadata = {
            path: (row.path === null ? 'unknown' : readText(row.path)) as UsageAccountingMetadata['path'],
            status: (row.status === null ? undefined : readText(row.status)) as UsageAccountingMetadata['status'],
            historyComplete: row.historyComplete === null ? undefined : Boolean(row.historyComplete),
            asOfMs: row.asOf === null ? undefined : Number(row.asOf),
        };
        evidence.add({ source, machineId, ...order, nativeHistoryComplete: Boolean(row.nativeComplete),
            recordCount: Number(row.records ?? 0), accountingEvidence: { accounting, subject: null }, metadata: undefined }, true);
    }
    const coverageReasons = new Set<UsageAccountingCoverageReason>();
    for (const row of reasonRows) {
        for (const reason of JSON.parse(row.reasons) as UsageAccountingCoverageReason[] | null ?? []) coverageReasons.add(reason);
    }
    if (!complete) coverageReasons.add('incomplete_history');
    return { coverageReasons: [...coverageReasons].sort(), coverageEvidence: evidence.value(partial) };
}

export async function readCountedUsageMembership(tx: Tx, selection: CountedSelection, includeTurns: boolean, isReaderClosed?: () => boolean) {
    const { sql, col, field, counted, fromFacts, contributions, exactText, readText } = selection;
    const sessionId = sql.sql`${exactText(field('sessionId'))} AS ${col('sessionId')}`;
    const turnId = sql.sql`${exactText(field('turnId'))} AS ${col('turnId')}`;
    const rows = await tx.$queryRaw<{ sessionId: string | Uint8Array; turnId?: string | Uint8Array | null; execution?: 'happier' | 'outside' | 'unknown' | null }[]>(
        sql.sql`SELECT DISTINCT ${sessionId} ${includeTurns ? sql.sql`, ${turnId}, ${field('execution')} AS ${col('execution')}` : sql.empty}
            FROM ${includeTurns ? counted : fromFacts}
            WHERE ${contributions} AND ${field('sessionId')} IS NOT NULL ORDER BY ${col('sessionId')}`);
    assertUsageReaderOpen(isReaderClosed);
    const evidence = createUsageAccountingSessionEvidence();
    for (const row of rows) {
        evidence.add({ sessionId: readText(row.sessionId), turnId: row.turnId == null ? null : readText(row.turnId),
            sourceContext: { path: 'unknown', execution: row.execution ?? 'unknown' } });
    }
    return evidence.value();
}

const contextDimensions = ['agentId', 'modelId', 'sessionId', 'projectKey', 'workspaceId', 'machineId', 'source', 'backendMode'] as const;
export type CountedUsageContextWitness = Pick<UsageAnalyticsContribution, typeof contextDimensions[number] | 'observedAtMs'>
    & { context: NonNullable<UsageAnalyticsContribution['context']> } & UsageContextOrder;

/** Context supplies decorations independently of tokens, cost and event accounting. */
export async function readCountedUsageContext(tx: Tx, selection: CountedSelection,
    isReaderClosed?: () => boolean): Promise<CountedUsageContextWitness[]> {
    const { sql, field, col, counted, contributions, mysql, epoch, timestamp } = selection;
    const contextPresent = sql.sql`${field('contributionId')} IS NOT NULL
        AND ${field('contextCreatedAt')} IS NOT NULL AND ${field('contextOrderId')} IS NOT NULL
        AND (${field('contextUsedTokens')} IS NOT NULL OR ${field('contextWindowTokens')} IS NOT NULL)`;
    type ContextRow = Pick<CountedUsageContextWitness, typeof contextDimensions[number]> & {
        observedMs: number | bigint; lastMs: number | bigint; createdMs: number | bigint; contextId: string;
        usedTokens: number | null; windowTokens: number | null; id: number;
    };
    const observedAt = field('observedAt');
    const factId = field('id');
    const result: CountedUsageContextWitness[] = [];
    let cursor: Pick<ContextRow, 'observedMs' | 'id'> | undefined;
    while (true) {
        assertUsageReaderOpen(isReaderClosed);
        const firstAt = cursor && timestamp(Number(cursor.observedMs));
        const after = cursor === undefined ? sql.empty : sql.sql`AND ${observedAt} >= ${firstAt}
            AND (${observedAt}, ${factId}) > (${firstAt}, ${cursor.id})`;
        const witnesses = await tx.$queryRaw<ContextRow[]>(sql.sql`
            SELECT ${sql.join(contextDimensions.map(name => sql.sql`${field(name)} AS ${col(name)}`))},
                ${epoch(observedAt)} AS ${col('observedMs')}, ${epoch(field('lastAt'))} AS ${col('lastMs')},
                ${epoch(field('contextCreatedAt'))} AS ${col('createdMs')}, ${field('contextOrderId')} AS ${col('contextId')},
                ${field('contextUsedTokens')} AS ${col('usedTokens')}, ${field('contextWindowTokens')} AS ${col('windowTokens')},
                ${factId} AS ${col('id')}
            FROM ${counted} WHERE ${contributions} AND ${mysql ? sql.sql`(${contextPresent}) = 1` : contextPresent} ${after}
            ORDER BY ${observedAt}, ${factId} LIMIT ${countedUsageReadPageRows}`);
        assertUsageReaderOpen(isReaderClosed);
        for (const { observedMs, lastMs, createdMs, contextId, usedTokens, windowTokens, id, ...dimensions } of witnesses) {
            cursor = { observedMs, id };
            result.push({
                ...dimensions, observedAtMs: Number(observedMs), context: { usedTokens, windowTokens },
                [usageContextOrder]: { atMs: Number(lastMs), createdAtMs: Number(createdMs), id: contextId },
            });
        }
        if (witnesses.length < countedUsageReadPageRows) return result;
        // SQLite materializes a statement synchronously. Let HTTP close reach the reader before another page.
        await setImmediate();
    }
}
