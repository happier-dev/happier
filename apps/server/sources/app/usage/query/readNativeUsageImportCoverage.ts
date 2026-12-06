import { expandAgentRoutingIdAliases, normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageSourceInventoryScope } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageNativeImportCoverageResult } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { db } from '@/storage/db';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

/** Project retained native observations in one Account-scoped aggregate. */
export async function readNativeUsageImportCoverage(
    accountId: string,
    scope: UsageSourceInventoryScope,
): Promise<UsageNativeImportCoverageResult> {
    const groups = await db.usageEvent.groupBy({
        by: ['machineId', 'agentId'],
        where: {
            accountId,
            scope: { not: usageRetentionBoundaryScope },
            machineId: scope.machines.length ? { in: scope.machines } : { not: null },
            ...(scope.agents.length ? { agentId: { in: expandAgentRoutingIdAliases(scope.agents) } } : {}),
            ...(scope.sources.length ? { source: { in: scope.sources } } : {}),
            metadata: jsonPathEquals(['captureOrigin'], 'native'),
        },
        _count: { _all: true },
        _min: { observedAt: true },
        _max: { observedAt: true, createdAt: true },
        orderBy: [{ machineId: 'asc' }, { agentId: 'asc' }],
    });
    const imports = new Map<string, UsageNativeImportCoverageResult['imports'][number]>();
    for (const row of groups) {
        if (row.machineId === null || !row._min.observedAt || !row._max.observedAt || !row._max.createdAt) continue;
        const agentId = normalizeBundledAgentRoutingId(row.agentId);
        const key = JSON.stringify([row.machineId, agentId]);
        const previous = imports.get(key);
        const firstObservedAtMs = row._min.observedAt.getTime();
        const lastObservedAtMs = row._max.observedAt.getTime();
        const lastReceivedAtMs = row._max.createdAt.getTime();
        imports.set(key, {
            machineId: row.machineId,
            agentId,
            recordCount: (previous?.recordCount ?? 0) + row._count._all,
            firstObservedAtMs: Math.min(previous?.firstObservedAtMs ?? firstObservedAtMs, firstObservedAtMs),
            lastObservedAtMs: Math.max(previous?.lastObservedAtMs ?? lastObservedAtMs, lastObservedAtMs),
            lastReceivedAtMs: Math.max(previous?.lastReceivedAtMs ?? lastReceivedAtMs, lastReceivedAtMs),
        });
    }
    return { imports: [...imports.values()] };
}
