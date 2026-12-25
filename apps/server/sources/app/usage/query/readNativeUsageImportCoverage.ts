import { expandAgentRoutingIdAliases, normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageSourceInventoryScope } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageNativeImportCoverageResult } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { db } from '@/storage/db';
import { sqlTextSetSubquery, storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

type StoredDate = Parameters<typeof storedDateTimestamp>[0];

/** Project retained native observations in one Account-scoped aggregate. */
export async function readNativeUsageImportCoverage(
    accountId: string,
    scope: UsageSourceInventoryScope,
): Promise<UsageNativeImportCoverageResult> {
    const { sql, identifier, dialect } = storageSql();
    const machineId = identifier('machineId');
    const agentId = identifier('agentId');
    const observedAt = identifier('observedAt');
    const metadata = identifier('metadata');
    const filter = (column: ReturnType<typeof identifier>, values: readonly string[]) => values.length
        ? sql.sql`AND ${column} IN (${sqlTextSetSubquery(dialect, values, 'utf8mb4_unicode_ci')})`
        : sql.empty;
    const nativeCapture = dialect === 'postgres'
        ? sql.sql`${metadata} -> 'captureOrigin' = '"native"'::jsonb`
        : dialect === 'mysql'
            ? sql.sql`JSON_EXTRACT(${metadata}, '$."captureOrigin"') = CAST('"native"' AS JSON)`
            : sql.sql`${metadata} -> '$."captureOrigin"' = '"native"'`;
    // A sum of old history stands for all of its records.
    const records = dialect === 'postgres' ? sql.sql`COALESCE((${metadata} #>> '{usageSum,records}')::int, 1)`
        : dialect === 'mysql' ? sql.sql`COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(${metadata}, '$.usageSum.records')) AS SIGNED), 1)`
            : sql.sql`COALESCE(json_extract(${metadata}, '$.usageSum.records'), 1)`;
    // SQLite DateTime aggregates can return integer milliseconds or retained UTC text.
    // Normalize after MIN/MAX so the raw driver sees one type without changing SQLite's fold.
    const timestamp = (aggregate: ReturnType<typeof sql.sql>) => dialect === 'sqlite'
        ? sql.sql`CASE WHEN typeof(${aggregate}) = 'text'
            THEN CAST(round(unixepoch(${aggregate}, 'subsec') * 1000) AS INTEGER) ELSE ${aggregate} END`
        : aggregate;
    const rows = await db.$queryRaw<{
        machineId: string;
        agentId: string;
        recordCount: bigint | number;
        firstObservedAt: StoredDate;
        lastObservedAt: StoredDate;
        lastReceivedAt: StoredDate;
    }[]>(sql.sql`
        SELECT ${machineId}, ${agentId}, SUM(${records}) AS ${identifier('recordCount')},
            ${timestamp(sql.sql`MIN(${observedAt})`)} AS ${identifier('firstObservedAt')},
            ${timestamp(sql.sql`MAX(${observedAt})`)} AS ${identifier('lastObservedAt')},
            ${timestamp(sql.sql`MAX(${identifier('createdAt')})`)} AS ${identifier('lastReceivedAt')}
        FROM ${identifier('UsageEvent')}
        WHERE ${identifier('accountId')} = ${accountId}
            AND ${identifier('scope')} <> ${usageRetentionBoundaryScope}
            AND ${machineId} IS NOT NULL AND ${nativeCapture}
            ${filter(identifier('source'), [...new Set(scope.sources)])}
            ${filter(agentId, expandAgentRoutingIdAliases(scope.agents))}
            ${filter(machineId, [...new Set(scope.machines)])}
        GROUP BY ${machineId}, ${agentId}
        ORDER BY ${machineId}, ${agentId}
    `);

    const imports = new Map<string, UsageNativeImportCoverageResult['imports'][number]>();
    for (const row of rows) {
        const agentId = normalizeBundledAgentRoutingId(row.agentId);
        const key = JSON.stringify([row.machineId, agentId]);
        const previous = imports.get(key);
        const firstObservedAtMs = storedDateTimestamp(row.firstObservedAt);
        const lastObservedAtMs = storedDateTimestamp(row.lastObservedAt);
        const lastReceivedAtMs = storedDateTimestamp(row.lastReceivedAt);
        imports.set(key, {
            machineId: row.machineId,
            agentId,
            recordCount: (previous?.recordCount ?? 0) + Number(row.recordCount),
            firstObservedAtMs: Math.min(previous?.firstObservedAtMs ?? firstObservedAtMs, firstObservedAtMs),
            lastObservedAtMs: Math.max(previous?.lastObservedAtMs ?? lastObservedAtMs, lastObservedAtMs),
            lastReceivedAtMs: Math.max(previous?.lastReceivedAtMs ?? lastReceivedAtMs, lastReceivedAtMs),
        });
    }
    return { imports: [...imports.values()] };
}
