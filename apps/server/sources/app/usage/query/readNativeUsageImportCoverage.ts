import { expandAgentRoutingIdAliases, normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageSourceInventoryScope } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageNativeImportCoverageResult } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { db } from '@/storage/db';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

/** Project retained native observations in one Account-scoped aggregate. */
export async function readNativeUsageImportCoverage(
    accountId: string,
    scope: UsageSourceInventoryScope,
): Promise<UsageNativeImportCoverageResult> {
    const machines = scope.machines.length ? [...new Set(scope.machines)] : null;
    const agents = scope.agents.length ? [...new Set(expandAgentRoutingIdAliases(scope.agents))] : null;
    const sources = scope.sources.length ? [...new Set(scope.sources)] : null;
    const baseBindings = 8;
    // Each remaining filter needs at least one bind in every query.
    const minimumAgentBindings = Number(agents !== null);
    const minimumMachineBindings = Number(machines !== null);
    const sourceChunks = sources
        ? portableQueryChunks({ values: sources, bindingsPerValue: 1,
            fixedBindings: baseBindings + minimumAgentBindings + minimumMachineBindings })
        : [null];
    const imports = new Map<string, UsageNativeImportCoverageResult['imports'][number]>();
    let chunkCount = 0;

    for (const sourceChunk of sourceChunks) {
        const sourceBindings = sourceChunk ? sourceChunk.length : 0;
        const agentChunks = agents
            ? portableQueryChunks({ values: agents, bindingsPerValue: 1,
                fixedBindings: baseBindings + sourceBindings + minimumMachineBindings })
            : [null];
        for (const agentChunk of agentChunks) {
            const agentBindings = agentChunk ? agentChunk.length : 0;
            const machineChunks = machines
                ? portableQueryChunks({ values: machines, bindingsPerValue: 1,
                    fixedBindings: baseBindings + sourceBindings + agentBindings })
                : [null];
            for (const machineChunk of machineChunks) {
                chunkCount += 1;
                const groups = await db.usageEvent.groupBy({
                    by: ['machineId', 'agentId'],
                    where: {
                        accountId,
                        scope: { not: usageRetentionBoundaryScope },
                        machineId: machineChunk ? { in: [...machineChunk] } : { not: null },
                        ...(agentChunk ? { agentId: { in: [...agentChunk] } } : {}),
                        ...(sourceChunk ? { source: { in: [...sourceChunk] } } : {}),
                        metadata: jsonPathEquals(['captureOrigin'], 'native'),
                    },
                    _count: { _all: true },
                    _min: { observedAt: true },
                    _max: { observedAt: true, createdAt: true },
                    orderBy: [{ machineId: 'asc' }, { agentId: 'asc' }],
                });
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
            }
        }
    }

    const values = [...imports.values()];
    if (chunkCount > 1) {
        values.sort((left, right) =>
            (left.machineId < right.machineId ? -1 : left.machineId > right.machineId ? 1 : 0)
            || (left.agentId < right.agentId ? -1 : left.agentId > right.agentId ? 1 : 0),
        );
    }
    return { imports: values };
}
