import { AGENT_IDS } from '@happier-dev/agents/agent-ids';
import { expandAgentRoutingIdAliases } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { usageEventEvidenceSelect, usageEventSelect, usageReportSelect, type UsageQueryEvent } from './loadUsageEventsForQuery';
import type { ScopedUsageEvidenceDbRow } from './scopedUsageEventRow';
import { legacyUsageReportAgentId, legacyUsageReportCanonicalOrder } from '../legacyUsageReportSchema';
import { nativeUsageCoverageKeySql, nativeUsageCoverageKind, nativeUsageCoverageSourceSql } from '../nativeUsageSourceCoverage';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

export type CapturedUsageAccountingRow = ({ captureKind: 'body' } & UsageQueryEvent)
    | ({ captureKind: 'evidence' } & ScopedUsageEvidenceDbRow)
    | { captureKind: 'report'; id: string; sessionId: string | null; createdAt: Date;
        reportKey: string; reportData: unknown; reportUpdatedAt: Date }
    | { captureKind: 'native_coverage'; id: string };

type PackedUsageAccountingRow = { payload: string; observedAt: Date | null;
    createdAt: Date; reportUpdatedAt: Date | null };

// SQL selects retained bodies by subject, including rows stored under a bundled Agent's old spelling.
const bundledAgentAliases = AGENT_IDS.flatMap(id => expandAgentRoutingIdAliases([id])
    .filter(alias => alias !== id)
    .map(alias => [alias, id] as const));

const bodyFields = Object.keys(usageEventSelect).filter(key => key !== 'observedAt' && key !== 'createdAt');
const evidenceFields = Object.keys(usageEventEvidenceSelect).filter(key => key !== 'observedAt' && key !== 'createdAt');
const reportFields = Object.keys(usageReportSelect).filter(key => !['createdAt', 'updatedAt'].includes(key));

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
            OR "scope" = ${usageRetentionBoundaryScope})` : prismaRuntime.empty;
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
    const historySource = nativeUsageCoverageSourceSql(prismaRuntime.sql`h."metadata"`);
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
        WHERE p."accountId" = ${accountId} AND p."kind" = ${nativeUsageCoverageKind} AND p."payload" = 'complete'`;
    if (scopedSessionIds) {
        // Every query in this batch is scoped to named Sessions. Read those
        // Sessions directly through the sessionId index, plus only unkeyed
        // native/producer overlap rows that share a subject with them.
        const hasKeyedThread = prismaRuntime.sql`(((${hints}) #>> '{usageAccounting,path}') IN ('native', 'runtime')
            AND ((${hints}) #>> '{usageAccounting,nativeSessionKey}') IS NOT NULL)`;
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
            ), seed_native AS (
                SELECT DISTINCT root, native FROM session_seed
                WHERE root IS NOT NULL AND native IS NOT NULL AND NOT "hasKeyedThread"
            ), seed_producers AS (
                SELECT DISTINCT "machineId", "agentMatchId", producer FROM session_seed
                WHERE producer IS NOT NULL AND NOT "hasKeyedThread"
            ), linked_candidates AS (
                SELECT e."id" FROM "UsageEvent" e JOIN seed_native n
                    ON ((${hints}) #>> '{accountingSubject,sourceRootKey}') = n.root
                    AND ((${hints}) #>> '{accountingSubject,nativeSessionKey}') = n.native
                WHERE ${accountingScope}
                    AND (e."sessionId" IS NULL OR NOT (e."sessionId" = ANY(CAST(${scopedSessionIds} AS text[]))))
                    AND NOT (${hasKeyedThread})
                UNION SELECT e."id" FROM "UsageEvent" e JOIN seed_producers p
                    ON e."machineId" IS NOT DISTINCT FROM p."machineId"
                    AND ${selectedAgentId} IS NOT DISTINCT FROM p."agentMatchId"
                    AND COALESCE('key:' || ((${hints}) #>> '{usageAccounting,nativeSessionKey}'),
                        'id:' || regexp_replace((${hints}) #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g')) = p.producer
                WHERE ${accountingScope}
                    AND (e."sessionId" IS NULL OR NOT (e."sessionId" = ANY(CAST(${scopedSessionIds} AS text[]))))
                    AND NOT (${hasKeyedThread})
            ), captured AS MATERIALIZED (
                SELECT s.payload, s."observedAt", s."createdAt", NULL::timestamp AS "reportUpdatedAt", s."coverageSource" FROM session_seed s
                UNION ALL ${body} FROM linked_candidates c JOIN "UsageEvent" e ON e."id" = c."id"
                UNION ALL (SELECT json_build_array('report', ${selectPackedFields(reportFields, 'r')})::text,
                    NULL::timestamp, r."createdAt", r."updatedAt", NULL::text[]
                FROM retained_reports r ORDER BY ${reportOrder})
            ) ${withNativeCoverage}`);
    }
    const allHistory = queries.some(query => query.dateRange?.startMs === undefined);
    const evidenceKeys = Object.keys(usageEventEvidenceSelect);
    const groupKeys = evidenceKeys.filter(key => !['id', 'observedAt', 'createdAt', 'metadata'].includes(key));
    const groupColumns = prismaRuntime.join(groupKeys.map(key => prismaRuntime.raw(`"${key}"`)));
    const historyDimensions = prismaRuntime.join(groupKeys.filter(key =>
        !['sessionId', 'agentId', 'machineId', 'source'].includes(key)).map(key => prismaRuntime.raw(`"${key}"`)));
    // Only the candidate arm hydrates bodies. For the remaining observations,
    // keep the Session and native subject operands for coverage membership.
    // Legacy bridges and runtime stream slots still need individual evidence.
    const canGroup = prismaRuntime.sql`"source" <> 'legacy_usage_report' AND "scope" <> ${usageRetentionBoundaryScope}
        AND ("metadata" IS NULL OR (jsonb_typeof("metadata") = 'object'
            AND ("metadata" #> '{usageAccounting,runtimeEventOrder}') IS NULL))`;
    const accounting = prismaRuntime.sql`("metadata" -> 'usageAccounting')`;
    const asOf = prismaRuntime.sql`CASE WHEN jsonb_typeof(${accounting} -> 'asOfMs') = 'number'
        THEN (${accounting} ->> 'asOfMs')::numeric END`;
    // These known-valid inference keys have no consumer on the thin coverage arm.
    // Preserve malformed and older evidence for the canonical stored-data reader.
    const compactNativeEvidence = prismaRuntime.sql`${canGroup} AND ${accounting} ->> 'path' = 'native'
        AND (NOT (${accounting} ? 'inferenceId') OR (jsonb_typeof(${accounting} -> 'inferenceId') = 'string'
            AND left(${accounting} ->> 'inferenceId', 1) ~ '^[0-9a-f]$'))
        AND (NOT (${accounting} ? 'responseKey') OR (jsonb_typeof(${accounting} -> 'responseKey') = 'string'
            AND length(${accounting} ->> 'responseKey') = 64 AND translate(${accounting} ->> 'responseKey', '0123456789abcdef', '') = ''))
        AND (NOT (${accounting} ? 'asOfMs') OR (${asOf} BETWEEN 0 AND 9007199254740991 AND trunc(${asOf}) = ${asOf}))`;
    const historicalAccounting = prismaRuntime.sql`CASE WHEN ${compactNativeEvidence}
        THEN ${accounting} - 'inferenceId' - 'responseKey' - 'asOfMs' ELSE ${accounting} END`;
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
        SELECT ${identities}, e."createdAt", ${bodyPayload}, ${bodySource} AS "coverageSource"
        FROM "UsageEvent" e WHERE ${accountingScope} AND (${windows})
    ), history AS MATERIALIZED (
        SELECT ${identities}, "createdAt", ${historyDimensions}, ${endPartition} AS "endPartition",
            CASE WHEN ${canGroup} THEN NULL ELSE "id" END AS "exactId",
            CASE WHEN ${compactNativeEvidence} THEN ${asOf} END AS "coverageAsOf",
            (CASE WHEN ${canGroup} THEN
                CASE WHEN "metadata" ? 'accountingSubject' THEN jsonb_build_object(
                    'accountingSubject', "metadata" -> 'accountingSubject', 'usageAccounting', ${historicalAccounting})
                    WHEN "metadata" ? 'usageAccounting' THEN jsonb_build_object('usageAccounting', ${historicalAccounting}) END
                ELSE "metadata" END)::text COLLATE "C" AS "metadata"
        FROM "UsageEvent" WHERE ${accountingScope} AND NOT (${windows})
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
        SELECT h."id" FROM history h JOIN sessions s ON h."sessionId" = s."sessionId"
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
            ${groupColumns},
            CASE WHEN max(h."coverageAsOf") IS NOT NULL
                THEN jsonb_set(h."metadata"::jsonb, '{usageAccounting,asOfMs}', to_jsonb(max(h."coverageAsOf")))
                ELSE h."metadata"::jsonb END AS "metadata",
            count(*) AS "historicalEventCount"
        FROM history h LEFT JOIN candidates c ON c."id" = h."id"
        WHERE c."id" IS NULL
        GROUP BY ${groupColumns}, h."metadata", h."endPartition", h."exactId"
    )`;
    const windowBodies = allHistory ? prismaRuntime.sql`${body} FROM "UsageEvent" e WHERE ${accountingScope}`
        : prismaRuntime.sql`SELECT w.payload, w."observedAt", w."createdAt", NULL::timestamp AS "reportUpdatedAt", w."coverageSource" FROM window_rows w`;
    // Window rows already qualify by date. Rejoin only the distinct historical
    // IDs selected by the replay closure and keep the two body populations disjoint.
    const historicalBodies = allHistory ? prismaRuntime.empty : prismaRuntime.sql`
        UNION ALL ${body} FROM candidates c JOIN "UsageEvent" e ON e."id" = c."id"`;
    // Keep the candidate arm's first coverage witnesses ahead of historical
    // evidence. Only the history arm needs a deterministic group order.
    const evidence = allHistory ? prismaRuntime.empty : prismaRuntime.sql`
        UNION ALL (SELECT json_build_array('evidence', ${selectPackedFields(evidenceFields, 'h')}, h."historicalEventCount")::text,
            h."observedAt", h."createdAt", NULL::timestamp, ${historySource}
        FROM historical_coverage h ORDER BY h."observedAt", h."id")`;
    // Keep one text cell for accounting values and native columns for dates.
    // Each arm packs its own fields, so evidence never serializes body placeholders.
    return tx.$queryRaw<PackedUsageAccountingRow[]>(prismaRuntime.sql`
        WITH retained_reports AS MATERIALIZED (
            SELECT ${reportSelect}
            FROM "UsageReport" WHERE "accountId" = ${accountId} ${reportEnd}
        ) ${candidates}, captured AS MATERIALIZED (
            ${windowBodies}
            ${historicalBodies} ${evidence}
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
    const evidence = layout(['captureKind', ...evidenceFields]);
    const report = layout(['captureKind', ...reportFields.map(key => key === 'key' ? 'reportKey' : key === 'data' ? 'reportData' : key)]);
    return (row: PackedUsageAccountingRow) => {
        const values: unknown[] = JSON.parse(row.payload);
        const kind = values[0];
        if (kind === 'native_coverage' && typeof values[1] === 'string') {
            return { captureKind: kind, id: values[1] } satisfies CapturedUsageAccountingRow;
        }
        const { fields, template } = kind === 'body' ? body : kind === 'evidence' ? evidence : report;
        // The layout is constant for each role. Clone its shape and populate the
        // admitted cells instead of rebuilding an object from entries per row.
        const captured = { ...template };
        for (let index = 0; index < fields.length; index++) captured[fields[index]!] = values[index];
        captured.createdAt = row.createdAt;
        if (kind === 'report') captured.reportUpdatedAt = row.reportUpdatedAt;
        else captured.observedAt = row.observedAt;
        const historicalEventCount = values[fields.length];
        if (kind === 'evidence' && typeof historicalEventCount === 'number' && historicalEventCount > 1) {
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
