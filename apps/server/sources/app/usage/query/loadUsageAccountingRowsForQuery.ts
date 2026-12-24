import { AGENT_IDS } from '@happier-dev/agents/agent-ids';
import { expandAgentRoutingIdAliases } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { usageEventSelect, usageReportSelect, type UsageQueryEvent } from './loadUsageEventsForQuery';
import { legacyUsageReportAgentId, legacyUsageReportCanonicalOrder } from '../legacyUsageReportSchema';
import { decodePartialNativeUsageSource, nativeUsageCoverageKeySql, nativeUsageCoverageKind, nativeUsageCoverageSourceSql,
    partialNativeUsagePayloadsSql, type PartialNativeUsageSource } from '../nativeUsageSourceCoverage';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

export type CapturedUsageAccountingRow = ({ captureKind: 'body' } & UsageQueryEvent)
    | { captureKind: 'report'; id: string; sessionId: string | null; createdAt: Date;
        reportKey: string; reportData: unknown; reportUpdatedAt: Date }
    | { captureKind: 'native_coverage'; id: string }
    | { captureKind: 'native_partial'; id?: undefined; source: PartialNativeUsageSource };

type PackedUsageAccountingRow = { payload: string; observedAt: Date | null;
    createdAt: Date; reportUpdatedAt: Date | null };

// SQL selects retained bodies by subject, including rows stored under a bundled Agent's old spelling.
const bundledAgentAliases = AGENT_IDS.flatMap(id => expandAgentRoutingIdAliases([id])
    .filter(alias => alias !== id)
    .map(alias => [alias, id] as const));

const bodyFields = Object.keys(usageEventSelect).filter(key => key !== 'observedAt' && key !== 'createdAt');
const reportFields = Object.keys(usageReportSelect).filter(key => !['createdAt', 'updatedAt'].includes(key));

if (usageRetentionBoundaryScope !== 'retention_boundary') {
    throw new Error(`UsageEvent_account_retention_boundary_idx requires 'retention_boundary', got ${usageRetentionBoundaryScope}`);
}
// Emit a literal scope predicate so PostgreSQL always matches UsageEvent_account_retention_boundary_idx,
// including under generic plans.
const retentionBoundaryScopeLiteral = prismaRuntime.raw("'retention_boundary'");

function selectPackedFields(fields: readonly string[], alias: string) {
    return prismaRuntime.join(fields.map(key => prismaRuntime.raw(`${alias}."${key}"`)));
}

/**
 * One statement owns the coherent mutable event/report view. SQL only selects
 * conservative body candidates; canonical metadata admission and replay happen
 * after capture. Native timestamps remain native columns, not JSON strings.
 */
export async function readPackedUsageAccountingRows(tx: Tx, accountId: string,
    queries: readonly UsageAnalyticsQueryRequest[]): Promise<PackedUsageAccountingRow[]> {
    const endMs = queries.reduce((latest, query) => Math.max(latest, query.dateRange?.endMs ?? Infinity), -Infinity);
    const end = Number.isFinite(endMs)
        ? prismaRuntime.sql`AND ("observedAt" < CAST(${new Date(endMs).toISOString()} AS timestamp)
            OR "scope" = ${retentionBoundaryScopeLiteral})` : prismaRuntime.empty;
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
    const accountingScope = prismaRuntime.sql`"accountId" = ${accountId} ${end} AND "source" NOT IN (${sources})`;
    const hints = prismaRuntime.sql`CASE WHEN jsonb_typeof("metadata") = 'object' THEN "metadata"
        WHEN jsonb_typeof("metadata") = 'string' AND pg_input_is_valid("metadata" #>> '{}', 'jsonb')
        THEN CAST("metadata" #>> '{}' AS jsonb) END`;
    // Match UsageEvent_account_native_subject_idx, UsageEvent_account_producer_key_idx, and
    // UsageEvent_account_string_metadata_idx directly so historical lookups stay indexed.
    const objectMetadata = prismaRuntime.sql`jsonb_typeof(e."metadata") = 'object'`;
    const objectRoot = prismaRuntime.sql`(e."metadata" #>> '{accountingSubject,sourceRootKey}')`;
    const objectNative = prismaRuntime.sql`(e."metadata" #>> '{accountingSubject,nativeSessionKey}')`;
    const objectNativeSubjectPredicate = prismaRuntime.sql`${objectMetadata}
        AND ${objectRoot} IS NOT NULL AND ${objectNative} IS NOT NULL`;
    const objectProducerKey = prismaRuntime.sql`COALESCE('key:' || (e."metadata" #>> '{usageAccounting,nativeSessionKey}'),
        'id:' || regexp_replace(e."metadata" #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g'))`;
    const objectProducerPredicate = prismaRuntime.sql`${objectMetadata}
        AND ((e."metadata" #>> '{usageAccounting,nativeSessionKey}') IS NOT NULL
            OR (e."metadata" #>> '{usageAccounting,nativeSessionId}') IS NOT NULL)`;
    const stringMetadata = prismaRuntime.sql`jsonb_typeof(e."metadata") = 'string'`;
    const stringHints = prismaRuntime.sql`CASE WHEN pg_input_is_valid(e."metadata" #>> '{}', 'jsonb')
        THEN CAST(e."metadata" #>> '{}' AS jsonb) END`;
    const aliasCases = bundledAgentAliases.map(([alias, id]) => prismaRuntime.sql`WHEN ${alias}::text THEN ${id}::text`);
    const selectedAgentId = prismaRuntime.sql`CASE "agentId" ${prismaRuntime.join(aliasCases, ' ')} ELSE "agentId" END`;
    const identities = prismaRuntime.sql`"id", "sessionId", "agentId", ${selectedAgentId} AS "agentMatchId",
        "machineId", "source", "observedAt",
        (${hints}) #>> '{accountingSubject,sourceRootKey}' AS root,
        (${hints}) #>> '{accountingSubject,nativeSessionKey}' AS native,
        COALESCE('key:' || ((${hints}) #>> '{usageAccounting,nativeSessionKey}'),
            'id:' || regexp_replace((${hints}) #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g')) AS producer`;
    const reportSelect = prismaRuntime.join(Object.keys(usageReportSelect).map(key => prismaRuntime.raw(`"${key}"`)));
    const reportOrder = prismaRuntime.join(legacyUsageReportCanonicalOrder.flatMap(order => Object.entries(order)
        .map(([key, direction]) => prismaRuntime.raw(`r."${key}" ${direction}`))));
    const bodyPayload = prismaRuntime.sql`json_build_array('body', ${selectPackedFields(bodyFields, 'e')})::text AS payload`;
    const bodySource = nativeUsageCoverageSourceSql(hints);
    const body = prismaRuntime.sql`SELECT ${bodyPayload}, e."observedAt", e."createdAt",
        NULL::timestamp AS "reportUpdatedAt", ${bodySource} AS "coverageSource"`;
    const scopedSessionIds = queries.length > 0 && queries.every(query => (query.filters?.sessionIds?.length ?? 0) > 0)
        ? [...new Set(queries.flatMap(query => query.filters!.sessionIds!))] : undefined;
    // Current facts are limited to the captured candidates and independent of
    // Activity dates. Reuse the capture to keep rows and facts in one snapshot.
    const withNativeCoverage = prismaRuntime.sql`SELECT payload, "observedAt", "createdAt", "reportUpdatedAt" FROM captured
        UNION ALL
        SELECT json_build_array('native_coverage', p."recordKey")::text,
            NULL::timestamp, NULL::timestamp, NULL::timestamp
        FROM (
            SELECT DISTINCT "coverageSource" FROM captured
            WHERE "coverageSource" IS NOT NULL AND array_position("coverageSource", NULL) IS NULL
        ) represented
        JOIN "UsageAccountingProjection" p
            ON p."recordKey" = ${nativeUsageCoverageKeySql(accountId, prismaRuntime.sql`represented."coverageSource"`)}
        WHERE p."accountId" = ${accountId} AND p."kind" = ${nativeUsageCoverageKind} AND p."payload" = 'complete'
        UNION ALL
        SELECT json_build_array('native_partial', partial."payload")::text,
            NULL::timestamp, NULL::timestamp, NULL::timestamp
        FROM (${partialNativeUsagePayloadsSql(accountId)}) partial`;
    if (scopedSessionIds) {
        // Every query in this batch is scoped to named Sessions. Read those
        // Sessions directly through the sessionId index, plus only unkeyed
        // native/producer overlap rows that share a subject with them.
        const hasKeyedThread = prismaRuntime.sql`(((${hints}) #>> '{usageAccounting,path}') IN ('native', 'runtime')
            AND ((${hints}) #>> '{usageAccounting,nativeSessionKey}') IS NOT NULL)`;
        const objectHasKeyedThread = prismaRuntime.sql`(((e."metadata") #>> '{usageAccounting,path}') IN ('native', 'runtime')
            AND ((e."metadata") #>> '{usageAccounting,nativeSessionKey}') IS NOT NULL)`;
        const stringHasKeyedThread = prismaRuntime.sql`(((${stringHints}) #>> '{usageAccounting,path}') IN ('native', 'runtime')
            AND ((${stringHints}) #>> '{usageAccounting,nativeSessionKey}') IS NOT NULL)`;
        return tx.$queryRaw<PackedUsageAccountingRow[]>(prismaRuntime.sql`
            WITH retained_reports AS MATERIALIZED (
                SELECT ${reportSelect}
                FROM "UsageReport" WHERE "accountId" = ${accountId} ${reportEnd}
                    AND "sessionId" = ANY(CAST(${scopedSessionIds} AS text[]))
            ), session_seed AS MATERIALIZED (
                SELECT ${bodyPayload},
                    e."observedAt", e."createdAt", e."machineId", ${selectedAgentId} AS "agentMatchId",
                    (${hints}) #>> '{accountingSubject,sourceRootKey}' AS root,
                    (${hints}) #>> '{accountingSubject,nativeSessionKey}' AS native,
                    COALESCE('key:' || ((${hints}) #>> '{usageAccounting,nativeSessionKey}'),
                        'id:' || regexp_replace((${hints}) #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g')) AS producer,
                    ${hasKeyedThread} AS "hasKeyedThread", ${bodySource} AS "coverageSource"
                FROM "UsageEvent" e
                WHERE ${accountingScope} AND e."sessionId" = ANY(CAST(${scopedSessionIds} AS text[]))
            ), seed_native AS MATERIALIZED (
                SELECT DISTINCT root, native FROM session_seed
                WHERE root IS NOT NULL AND native IS NOT NULL AND NOT "hasKeyedThread"
            ), seed_producers AS MATERIALIZED (
                SELECT DISTINCT "machineId", "agentMatchId", producer FROM session_seed
                WHERE producer IS NOT NULL AND NOT "hasKeyedThread"
            ), legacy_string_linked_candidates AS MATERIALIZED (
                SELECT e."id", e."machineId", ${selectedAgentId} AS "agentMatchId",
                    (${stringHints}) #>> '{accountingSubject,sourceRootKey}' AS root,
                    (${stringHints}) #>> '{accountingSubject,nativeSessionKey}' AS native,
                    COALESCE('key:' || ((${stringHints}) #>> '{usageAccounting,nativeSessionKey}'),
                        'id:' || regexp_replace((${stringHints}) #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g')) AS producer
                FROM "UsageEvent" e
                WHERE (EXISTS (SELECT 1 FROM seed_native) OR EXISTS (SELECT 1 FROM seed_producers))
                    AND ${accountingScope}
                    AND ${stringMetadata}
                    AND (e."sessionId" IS NULL OR NOT (e."sessionId" = ANY(CAST(${scopedSessionIds} AS text[]))))
                    AND NOT (${stringHasKeyedThread})
            ), linked_candidates AS (
                SELECT e."id" FROM "UsageEvent" e JOIN seed_native n
                    ON ${objectRoot} = n.root AND ${objectNative} = n.native
                WHERE ${accountingScope}
                    AND ${objectNativeSubjectPredicate}
                    AND ${objectNative} = ANY(ARRAY(SELECT DISTINCT native FROM seed_native))
                    AND (e."sessionId" IS NULL OR NOT (e."sessionId" = ANY(CAST(${scopedSessionIds} AS text[]))))
                    AND NOT (${objectHasKeyedThread})
                UNION SELECT e."id" FROM "UsageEvent" e JOIN seed_producers p
                    ON e."machineId" IS NOT DISTINCT FROM p."machineId"
                    AND ${selectedAgentId} IS NOT DISTINCT FROM p."agentMatchId"
                    AND ${objectProducerKey} = p.producer
                WHERE ${accountingScope}
                    AND ${objectProducerPredicate}
                    AND ${objectProducerKey} = ANY(ARRAY(SELECT DISTINCT producer FROM seed_producers))
                    AND (e."sessionId" IS NULL OR NOT (e."sessionId" = ANY(CAST(${scopedSessionIds} AS text[]))))
                    AND NOT (${objectHasKeyedThread})
                UNION SELECT h."id" FROM legacy_string_linked_candidates h JOIN seed_native n
                    ON h.root = n.root AND h.native = n.native
                UNION SELECT h."id" FROM legacy_string_linked_candidates h JOIN seed_producers p
                    ON h."machineId" IS NOT DISTINCT FROM p."machineId"
                    AND h."agentMatchId" IS NOT DISTINCT FROM p."agentMatchId"
                    AND h.producer = p.producer
            ), captured AS MATERIALIZED (
                SELECT s.payload, s."observedAt", s."createdAt", NULL::timestamp AS "reportUpdatedAt", s."coverageSource" FROM session_seed s
                UNION ALL ${body} FROM linked_candidates c JOIN "UsageEvent" e ON e."id" = c."id"
                UNION ALL (SELECT json_build_array('report', ${selectPackedFields(reportFields, 'r')})::text,
                    NULL::timestamp, r."createdAt", r."updatedAt", NULL::text[]
                FROM retained_reports r ORDER BY ${reportOrder})
            ) ${withNativeCoverage}`);
    }
    const allHistory = queries.some(query => query.dateRange?.startMs === undefined);
    const earliestStartMs = Math.min(...queries.map(query => query.dateRange?.startMs ?? -Infinity));
    const beforeEnd = Number.isFinite(endMs)
        ? prismaRuntime.sql`AND "observedAt" < CAST(${new Date(endMs).toISOString()} AS timestamp)` : prismaRuntime.empty;
    const ordinaryScope = prismaRuntime.sql`"accountId" = ${accountId} ${beforeEnd} AND "source" NOT IN (${sources})`;
    const priorScope = prismaRuntime.sql`${ordinaryScope} AND NOT (${windows})`;
    // Indexed window, Session, legacy and retention reads. Only a selected
    // JSON-derived identity needs the retained-history compatibility lookup.
    const candidates = allHistory ? prismaRuntime.empty : prismaRuntime.sql`, window_rows AS MATERIALIZED (
        SELECT ${identities}, e."createdAt", ${bodyPayload}, ${bodySource} AS "coverageSource"
        FROM "UsageEvent" e WHERE ${ordinaryScope} AND (${windows})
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
    ), native_subjects AS MATERIALIZED (
        SELECT DISTINCT root, native FROM window_rows WHERE root IS NOT NULL AND native IS NOT NULL
    ), producers AS MATERIALIZED (
        SELECT DISTINCT "machineId", "agentMatchId", producer FROM window_rows WHERE producer IS NOT NULL
    ), legacy_string_candidates AS MATERIALIZED (
        SELECT e."id", e."machineId", ${selectedAgentId} AS "agentMatchId",
            (${stringHints}) #>> '{accountingSubject,sourceRootKey}' AS root,
            (${stringHints}) #>> '{accountingSubject,nativeSessionKey}' AS native,
            COALESCE('key:' || ((${stringHints}) #>> '{usageAccounting,nativeSessionKey}'),
                'id:' || regexp_replace((${stringHints}) #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g')) AS producer
        FROM "UsageEvent" e
        WHERE (EXISTS (SELECT 1 FROM native_subjects) OR EXISTS (SELECT 1 FROM producers))
            AND ${priorScope} AND ${stringMetadata}
    ), candidates AS MATERIALIZED (
        SELECT e."id" FROM "UsageEvent" e JOIN sessions s ON e."sessionId" = s."sessionId"
            AND ${selectedAgentId} IS NOT DISTINCT FROM s."agentMatchId"
        WHERE ${priorScope}
        UNION SELECT e."id" FROM "UsageEvent" e JOIN legacy_sessions l
            ON e."sessionId" = l."sessionId" AND e."observedAt" <= l.cutoff
        WHERE ${priorScope}
        UNION SELECT e."id" FROM "UsageEvent" e JOIN native_subjects n
            ON ${objectRoot} = n.root AND ${objectNative} = n.native
        WHERE ${priorScope} AND ${objectNativeSubjectPredicate}
            AND ${objectNative} = ANY(ARRAY(SELECT DISTINCT native FROM native_subjects))
        UNION SELECT e."id" FROM "UsageEvent" e JOIN producers p
            ON ${objectProducerKey} = p.producer AND (left(p.producer, 4) = 'key:'
                OR (e."machineId" IS NOT DISTINCT FROM p."machineId" AND ${selectedAgentId} IS NOT DISTINCT FROM p."agentMatchId"))
        WHERE ${priorScope} AND ${objectProducerPredicate}
            AND ${objectProducerKey} = ANY(ARRAY(SELECT DISTINCT producer FROM producers))
        UNION SELECT h."id" FROM legacy_string_candidates h JOIN native_subjects n
            ON h.root = n.root AND h.native = n.native
        UNION SELECT h."id" FROM legacy_string_candidates h JOIN producers p
            ON h.producer = p.producer AND (left(p.producer, 4) = 'key:'
                OR (h."machineId" IS NOT DISTINCT FROM p."machineId" AND h."agentMatchId" IS NOT DISTINCT FROM p."agentMatchId"))
        UNION SELECT "id" FROM "UsageEvent" WHERE ${priorScope} AND "source" = 'legacy_usage_report'
        UNION SELECT "id" FROM "UsageEvent" WHERE "accountId" = ${accountId} AND "source" NOT IN (${sources})
            AND "scope" = ${retentionBoundaryScopeLiteral}
            AND "observedAt" >= CAST(${new Date(Number.isFinite(earliestStartMs) ? earliestStartMs : 0).toISOString()} AS timestamp)
            AND NOT (${windows})
    ), order_instants AS (
        SELECT DISTINCT e."observedAt" AS instant FROM candidates c JOIN "UsageEvent" e ON e."id" = c."id"
        WHERE ${priorScope}
            AND (${hints}) #>> '{usageAccounting,path}' = 'runtime'
            AND (${hints}) #> '{usageAccounting,runtimeEventOrder}' IS NOT NULL
    ), replay_rows AS (
        SELECT "id" FROM candidates
        UNION SELECT e."id" FROM order_instants i JOIN "UsageEvent" e ON i.instant = e."observedAt"
        WHERE ${priorScope}
    )`;
    const windowBodies = allHistory ? prismaRuntime.sql`${body} FROM "UsageEvent" e WHERE ${accountingScope}`
        : prismaRuntime.sql`SELECT w.payload, w."observedAt", w."createdAt", NULL::timestamp AS "reportUpdatedAt", w."coverageSource" FROM window_rows w`;
    const historicalBodies = allHistory ? prismaRuntime.empty : prismaRuntime.sql`
        UNION ALL ${body} FROM replay_rows c JOIN "UsageEvent" e ON e."id" = c."id"`;
    return tx.$queryRaw<PackedUsageAccountingRow[]>(prismaRuntime.sql`
        WITH retained_reports AS MATERIALIZED (
            SELECT ${reportSelect}
            FROM "UsageReport" WHERE "accountId" = ${accountId} ${reportEnd}
        ) ${candidates}, captured AS MATERIALIZED (
            ${windowBodies}
            ${historicalBodies}
            UNION ALL (SELECT json_build_array('report', ${selectPackedFields(reportFields, 'r')})::text,
                NULL::timestamp, r."createdAt", r."updatedAt", NULL::text[]
            FROM retained_reports r ORDER BY ${reportOrder})
        ) ${withNativeCoverage}`);
}

function createPackedUsageAccountingRowDecoder() {
    const layout = (fields: readonly string[]) => ({
        fields,
        template: Object.fromEntries<unknown>(fields.map(key => [key, undefined])),
    });
    const body = layout(['captureKind', ...bodyFields]);
    const report = layout(['captureKind', ...reportFields.map(key => key === 'key' ? 'reportKey' : key === 'data' ? 'reportData' : key)]);
    return (row: PackedUsageAccountingRow) => {
        const values: unknown[] = JSON.parse(row.payload);
        const kind = values[0];
        if (kind === 'native_coverage' && typeof values[1] === 'string') {
            return { captureKind: kind, id: values[1] } satisfies CapturedUsageAccountingRow;
        }
        if (kind === 'native_partial' && typeof values[1] === 'string') {
            return { captureKind: kind, source: decodePartialNativeUsageSource(values[1]) } satisfies CapturedUsageAccountingRow;
        }
        const { fields, template } = kind === 'body' ? body : report;
        // The layout is constant for each role. Clone its shape and populate the
        // admitted cells instead of rebuilding an object from entries per row.
        const captured = { ...template };
        for (let index = 0; index < fields.length; index++) captured[fields[index]!] = values[index];
        captured.createdAt = row.createdAt;
        if (kind === 'report') captured.reportUpdatedAt = row.reportUpdatedAt;
        else captured.observedAt = row.observedAt;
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
