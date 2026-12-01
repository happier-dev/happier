import { AGENT_IDS } from '@happier-dev/agents/agent-ids';
import { expandAgentRoutingIdAliases } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { usageEventEvidenceSelect, usageEventSelect, usageReportSelect, type UsageQueryEvent } from './loadUsageEventsForQuery';
import type { ScopedUsageEvidenceDbRow } from './scopedUsageEventRow';
import { legacyUsageReportAgentId, legacyUsageReportCanonicalOrder } from '../legacyUsageReportSchema';

export type CapturedUsageAccountingRow = ({ captureKind: 'body' } & UsageQueryEvent)
    | ({ captureKind: 'evidence' } & ScopedUsageEvidenceDbRow)
    | { captureKind: 'report'; id: string; sessionId: string | null; createdAt: Date;
        reportKey: string; reportData: unknown; reportUpdatedAt: Date };

type PackedUsageAccountingRow = { payload: string; observedAt: Date | null;
    createdAt: Date; reportUpdatedAt: Date | null };

// SQL selects retained bodies by subject, including rows stored under a bundled Agent's old spelling.
const bundledAgentAliases = AGENT_IDS.flatMap(id => expandAgentRoutingIdAliases([id])
    .filter(alias => alias !== id)
    .map(alias => [alias, id] as const));

const payloadKeys = ['captureKind', ...Object.keys(usageEventSelect)
    .filter(key => key !== 'observedAt' && key !== 'createdAt'), 'reportKey', 'reportData'];

/**
 * One statement owns the coherent mutable event/report view. SQL only selects
 * conservative body candidates; canonical metadata admission and replay happen
 * after capture. Native timestamps remain native columns, not JSON strings.
 */
export async function readPackedUsageAccountingRows(tx: Tx, accountId: string,
    queries: readonly UsageAnalyticsQueryRequest[]): Promise<PackedUsageAccountingRow[]> {
    const endMs = queries.reduce((latest, query) => Math.max(latest, query.dateRange?.endMs ?? Infinity), -Infinity);
    const end = Number.isFinite(endMs)
        ? prismaRuntime.sql`AND "observedAt" < CAST(${new Date(endMs).toISOString()} AS timestamp)` : prismaRuntime.empty;
    const reportEnd = Number.isFinite(endMs)
        ? prismaRuntime.sql`AND "updatedAt" < CAST(${new Date(endMs).toISOString()} AS timestamp)` : prismaRuntime.empty;
    const windows = prismaRuntime.join(queries.map(query => {
        const start = query.dateRange?.startMs === undefined ? prismaRuntime.sql`TRUE`
            : prismaRuntime.sql`"observedAt" >= CAST(${new Date(query.dateRange.startMs).toISOString()} AS timestamp)`;
        return query.dateRange?.endMs === undefined ? prismaRuntime.sql`(${start})`
            : prismaRuntime.sql`(${start} AND "observedAt" < CAST(${new Date(query.dateRange.endMs).toISOString()} AS timestamp))`;
    }), ' OR ');
    const reportWindows = prismaRuntime.join(queries.map(query => {
        const start = query.dateRange?.startMs === undefined ? prismaRuntime.sql`TRUE`
            : prismaRuntime.sql`"updatedAt" >= CAST(${new Date(query.dateRange.startMs).toISOString()} AS timestamp)`;
        return query.dateRange?.endMs === undefined ? prismaRuntime.sql`(${start})`
            : prismaRuntime.sql`(${start} AND "updatedAt" < CAST(${new Date(query.dateRange.endMs).toISOString()} AS timestamp))`;
    }), ' OR ');
    const sources = prismaRuntime.join([...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES]);
    const hints = prismaRuntime.sql`CASE WHEN jsonb_typeof("metadata") = 'object' THEN "metadata"
        WHEN jsonb_typeof("metadata") = 'string' AND pg_input_is_valid("metadata" #>> '{}', 'jsonb')
        THEN CAST("metadata" #>> '{}' AS jsonb) END`;
    const aliasCases = bundledAgentAliases.map(([alias, id]) => prismaRuntime.sql`WHEN ${alias}::text THEN ${id}::text`);
    const selectedAgentId = prismaRuntime.sql`CASE "agentId" ${prismaRuntime.join(aliasCases, ' ')} ELSE "agentId" END`;
    const identities = prismaRuntime.sql`"id", "sessionId", "agentId", ${selectedAgentId} AS "agentMatchId",
        "machineId", "source", "observedAt",
        (${hints}) #>> '{accountingSubject,sourceRootKey}' AS root,
        (${hints}) #>> '{accountingSubject,nativeSessionKey}' AS native,
        COALESCE('key:' || ((${hints}) #>> '{usageAccounting,nativeSessionKey}'),
            'id:' || regexp_replace((${hints}) #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g')) AS producer`;
    const allHistory = queries.some(query => query.dateRange?.startMs === undefined);
    const evidenceKeys = Object.keys(usageEventEvidenceSelect);
    const groupKeys = evidenceKeys.filter(key => !['id', 'observedAt', 'createdAt', 'metadata'].includes(key));
    const groupColumns = prismaRuntime.join(groupKeys.map(key => prismaRuntime.raw(`"${key}"`)));
    const historyDimensions = prismaRuntime.join(groupKeys.filter(key =>
        !['sessionId', 'agentId', 'machineId', 'source'].includes(key)).map(key => prismaRuntime.raw(`"${key}"`)));
    // Only the candidate arm hydrates bodies. For the remaining observations,
    // keep the Session and native subject operands for coverage membership.
    // Legacy bridges and runtime stream slots still need individual evidence.
    const canGroup = prismaRuntime.sql`"source" <> 'legacy_usage_report'
        AND ("metadata" IS NULL OR (jsonb_typeof("metadata") = 'object'
            AND ("metadata" #> '{usageAccounting,runtimeEventOrder}') IS NULL))`;
    // An out-of-window row can still precede one query's end and follow another's.
    // Bucket only rows that have the same membership at every requested end.
    const ends = [...new Set(queries.flatMap(query => query.dateRange?.endMs === undefined
        ? [] : [query.dateRange.endMs]))].sort((left, right) => left - right);
    const endPartition = ends.length
        ? prismaRuntime.sql`CASE ${prismaRuntime.join(ends.map((value, index) =>
            prismaRuntime.sql`WHEN "observedAt" < CAST(${new Date(value).toISOString()} AS timestamp) THEN ${index}::int`), ' ')}
            ELSE ${ends.length}::int END`
        : prismaRuntime.sql`0::int`;
    // Window and history scans share account, end and source predicates. With
    // non-null observedAt, the time complement excludes the same unique rows
    // without joining and materializing the captured identities again.
    const candidates = allHistory ? prismaRuntime.empty : prismaRuntime.sql`, window_rows AS MATERIALIZED (
        SELECT ${identities}
        FROM "UsageEvent" WHERE "accountId" = ${accountId} ${end}
            AND "source" NOT IN (${sources}) AND (${windows})
    ), history AS MATERIALIZED (
        SELECT ${identities}, "createdAt", ${historyDimensions}, ${endPartition} AS "endPartition",
            CASE WHEN ${canGroup} THEN NULL ELSE "id" END AS "exactId",
            CASE WHEN ${canGroup} THEN
                CASE WHEN "metadata" ? 'accountingSubject' THEN jsonb_build_object(
                    'accountingSubject', "metadata" -> 'accountingSubject', 'usageAccounting', "metadata" -> 'usageAccounting')
                    WHEN "metadata" ? 'usageAccounting' THEN jsonb_build_object('usageAccounting', "metadata" -> 'usageAccounting') END
                ELSE "metadata" END AS "metadata"
        FROM "UsageEvent" WHERE "accountId" = ${accountId} ${end}
            AND "source" NOT IN (${sources})
            AND NOT (${windows})
    ), sessions AS (
        SELECT DISTINCT "sessionId", "agentMatchId" FROM window_rows WHERE "sessionId" IS NOT NULL
        UNION SELECT "sessionId", ${legacyUsageReportAgentId}::text AS "agentMatchId" FROM retained_reports
            WHERE "sessionId" IS NOT NULL AND (${reportWindows})
    ), legacy_sessions AS (
        SELECT "sessionId", MAX(cutoff) AS cutoff FROM (
            SELECT "sessionId", "observedAt" AS cutoff FROM window_rows
            WHERE "sessionId" IS NOT NULL AND "source" = 'legacy_usage_report'
            UNION ALL SELECT "sessionId", "updatedAt" AS cutoff FROM retained_reports
            WHERE "sessionId" IS NOT NULL AND (${reportWindows})
        ) legacy_boundaries GROUP BY "sessionId"
    ), native_subjects AS (
        SELECT DISTINCT root, native FROM window_rows
    ), producers AS (
        SELECT DISTINCT "machineId", "agentMatchId", producer FROM window_rows
    ), candidates AS (
        SELECT "id" FROM window_rows
        UNION SELECT h."id" FROM history h JOIN sessions s ON h."sessionId" = s."sessionId"
            AND h."agentMatchId" IS NOT DISTINCT FROM s."agentMatchId"
        UNION SELECT h."id" FROM history h JOIN legacy_sessions l
            ON h."sessionId" = l."sessionId" AND h."observedAt" <= l.cutoff
        UNION SELECT h."id" FROM history h JOIN native_subjects n
            ON h.root = n.root AND h.native = n.native
        UNION SELECT h."id" FROM history h JOIN producers p
            ON h."machineId" IS NOT DISTINCT FROM p."machineId" AND h."agentMatchId" IS NOT DISTINCT FROM p."agentMatchId"
            AND h.producer = p.producer
    ), historical_coverage AS (
        SELECT min(h."id") AS "id", min(h."observedAt") AS "observedAt", min(h."createdAt") AS "createdAt",
            ${groupColumns}, h."metadata", count(*) AS "historicalEventCount"
        FROM history h LEFT JOIN candidates c ON c."id" = h."id"
        WHERE c."id" IS NULL
        GROUP BY ${groupColumns}, h."metadata", h."endPartition", h."exactId"
    )`;
    const bodyColumns = prismaRuntime.join(Object.keys(usageEventSelect).map(key => prismaRuntime.raw(`e."${key}"`)));
    const evidenceColumns = prismaRuntime.join(Object.keys(usageEventSelect).map(key =>
        evidenceKeys.includes(key) ? prismaRuntime.raw(`h."${key}"`) : prismaRuntime.sql`NULL`));
    const bodies = allHistory ? prismaRuntime.sql`
        FROM "UsageEvent" e WHERE e."accountId" = ${accountId} ${end} AND e."source" NOT IN (${sources})`
        : prismaRuntime.sql`FROM candidates c JOIN "UsageEvent" e ON e."id" = c."id"`;
    // Keep the candidate arm's first coverage witnesses ahead of historical
    // evidence. Only the history arm needs a deterministic group order.
    const evidence = allHistory ? prismaRuntime.empty : prismaRuntime.sql`
        UNION ALL (SELECT 'evidence', ${evidenceColumns}, NULL, NULL, NULL, h."historicalEventCount"
        FROM historical_coverage h ORDER BY h."observedAt", h."id")`;
    const reportColumns = prismaRuntime.join(Object.keys(usageEventSelect).map(key =>
        Object.hasOwn(usageReportSelect, key) ? prismaRuntime.raw(`r."${key}"`) : prismaRuntime.sql`NULL`));
    const reportSelect = prismaRuntime.join(Object.keys(usageReportSelect).map(key => prismaRuntime.raw(`"${key}"`)));
    const reportOrder = prismaRuntime.join(legacyUsageReportCanonicalOrder.flatMap(order => Object.entries(order)
        .map(([key, direction]) => prismaRuntime.raw(`r."${key}" ${direction}`))));
    const capture = prismaRuntime.sql`
        WITH retained_reports AS MATERIALIZED (
            SELECT ${reportSelect}
            FROM "UsageReport" WHERE "accountId" = ${accountId} ${reportEnd}
        ) ${candidates}
        SELECT 'body' AS "captureKind", ${bodyColumns},
            NULL::text AS "reportKey", NULL::jsonb AS "reportData", NULL::timestamp AS "reportUpdatedAt",
            NULL::bigint AS "historicalEventCount"
        ${bodies} ${evidence}
        UNION ALL (SELECT 'report' AS "captureKind", ${reportColumns},
            r."key" AS "reportKey", r."data" AS "reportData", r."updatedAt" AS "reportUpdatedAt", NULL
        FROM retained_reports r ORDER BY ${reportOrder})`;
    // Prisma materializes a native result cell for every selected column. Keep
    // accounting values in one text cell, with field order derived from the
    // select owner, while dates retain the database driver's native decoding.
    // Nest JSONB metadata directly so only historical strings need another parse.
    return tx.$queryRaw<PackedUsageAccountingRow[]>(prismaRuntime.sql`
        SELECT jsonb_build_array(${prismaRuntime.join(payloadKeys.map(key => prismaRuntime.raw(`c."${key}"`)))}, c."historicalEventCount")::text AS payload,
            c."observedAt", c."createdAt", c."reportUpdatedAt"
        FROM (${capture}) c`);
}

function createPackedUsageAccountingRowDecoder() {
    const entries: Array<[string, unknown]> = payloadKeys.map(key => [key, undefined]);
    return (row: PackedUsageAccountingRow) => {
        const values: unknown[] = JSON.parse(row.payload);
        for (let index = 0; index < entries.length; index++) entries[index]![1] = values[index];
        // The statement above owns the shape; fromEntries retains shared object
        // shapes rather than dictionary storage from many dynamic assignments.
        const captured = Object.fromEntries<unknown>(entries);
        captured.observedAt = row.observedAt;
        captured.createdAt = row.createdAt;
        captured.reportUpdatedAt = row.reportUpdatedAt;
        const historicalEventCount = values[entries.length];
        if (typeof historicalEventCount === 'number' && historicalEventCount > 1) {
            captured.historicalEventCount = historicalEventCount;
        }
        return captured as unknown as CapturedUsageAccountingRow;
    };
}

/** Composing callers still own the enclosing transaction. */
export async function loadUsageAccountingRowsForQuery(tx: Tx, accountId: string,
    queries: readonly UsageAnalyticsQueryRequest[]): Promise<CapturedUsageAccountingRow[]> {
    return (await readPackedUsageAccountingRows(tx, accountId, queries)).map(createPackedUsageAccountingRowDecoder());
}

export function* decodePackedUsageAccountingRows(rows: readonly PackedUsageAccountingRow[], sliceMs: number):
    Generator<void, CapturedUsageAccountingRow[], void> {
    const decode = createPackedUsageAccountingRowDecoder();
    const captured: CapturedUsageAccountingRow[] = [];
    let startedAt = performance.now();
    for (const row of rows) {
        captured.push(decode(row));
        if (performance.now() - startedAt >= sliceMs) {
            yield;
            startedAt = performance.now();
        }
    }
    return captured;
}
