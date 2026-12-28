import { expandAgentRoutingIdAliases, normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageSourceInventoryScope } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageNativeImportCoverageResult } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { db } from '@/storage/db';
import { sqliteDateTimeMilliseconds, sqlTextSetSubquery, storageSql } from '@/storage/storageSql';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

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
    const sumInteger = (...path: string[]) => dialect === 'postgres'
        ? sql.sql`(${metadata} #>> ${['usageSum', ...path]}::text[])::bigint`
        : dialect === 'mysql'
            ? sql.sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(${metadata}, ${['$', 'usageSum', ...path].join('.')})) AS SIGNED)`
            : sql.sql`CAST(json_extract(${metadata}, ${['$', 'usageSum', ...path].join('.')}) AS INTEGER)`;
    // Compare JSON times and stored DateTimes in epoch milliseconds, including retained SQLite UTC text.
    const dateMs = (value: ReturnType<typeof sql.sql>) => {
        if (dialect === 'postgres') return sql.sql`(EXTRACT(EPOCH FROM ${value}) * 1000)::bigint`;
        if (dialect === 'mysql') return sql.sql`(TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', ${value}) DIV 1000)`;
        return sql.sql`CASE WHEN typeof(${value}) = 'text'
            THEN ${sqliteDateTimeMilliseconds(value)} ELSE ${value} END`;
    };
    const sumRecords = sumInteger('records');
    const observedAtMs = dateMs(observedAt);
    const receivedAtMs = dateMs(sql.sql`CASE WHEN ${sumRecords} IS NULL THEN ${identifier('createdAt')} ELSE ${identifier('updatedAt')} END`);
    const rows = await db.$queryRaw<{
        machineId: string;
        agentId: string;
        recordCount: bigint | number;
        firstObservedAtMs: bigint | number;
        lastObservedAtMs: bigint | number;
        lastReceivedAtMs: bigint | number;
    }[]>(sql.sql`
        SELECT ${machineId}, ${agentId}, SUM(COALESCE(${sumRecords}, 1)) AS ${identifier('recordCount')},
            MIN(COALESCE(${sumInteger('fromMs')}, ${observedAtMs})) AS ${identifier('firstObservedAtMs')},
            MAX(COALESCE(${sumInteger('newest', 'atMs')}, ${observedAtMs})) AS ${identifier('lastObservedAtMs')},
            MAX(${receivedAtMs}) AS ${identifier('lastReceivedAtMs')}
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
        const firstObservedAtMs = Number(row.firstObservedAtMs);
        const lastObservedAtMs = Number(row.lastObservedAtMs);
        const lastReceivedAtMs = Number(row.lastReceivedAtMs);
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
