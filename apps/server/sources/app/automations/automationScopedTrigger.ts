import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

export function isAutomationPlacementCustodyAllowed(params: Readonly<{
    accountId: string;
    scopeSessionId: string | null;
    custodianAccountId: string;
    executionKind: "legacy" | "workflow";
}>): boolean {
    return params.custodianAccountId === params.accountId
        || (params.executionKind === "workflow" && params.scopeSessionId === null);
}

/** Admissions and claims serialize on the scoped trigger's existing row. */
export async function lockScopedAutomationTriggerInTx(tx: Tx, accountId: string, triggerId: string) {
    const locked = await tx.automationTrigger.updateMany({
        where: { id: triggerId, automation: { accountId, scopeSessionId: { not: null } } },
        // Acquire the row's write lock without changing the authored revision.
        data: { revision: { increment: 0 } },
    });
    if (locked.count !== 1) return null;
    return await tx.automationTrigger.findUniqueOrThrow({
        where: { id: triggerId }, select: { revision: true, remainingOccurrences: true },
    });
}

/** Batch-acquires scoped trigger write locks in deterministic ID order and returns locked scoped IDs. */
export async function lockScopedAutomationTriggersInTx(
    tx: Tx,
    accountId: string,
    triggerIds: readonly string[],
): Promise<ReadonlySet<string>> {
    const sortedIds = [...new Set(triggerIds)].sort();
    const lockedIds = new Set<string>();
    if (sortedIds.length === 0) return lockedIds;
    for (const chunk of portableQueryChunks({ values: sortedIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const chunkIds = [...chunk];
        const locked = await tx.automationTrigger.updateMany({
            where: {
                id: chunkIds.length === 1 ? chunkIds[0]! : { in: chunkIds },
                automation: { accountId, scopeSessionId: { not: null } },
            },
            data: { revision: { increment: 0 } },
        });
        if (locked.count === 0) continue;
        if (locked.count === chunkIds.length) {
            for (const id of chunkIds) lockedIds.add(id);
            continue;
        }
        const matched = await tx.automationTrigger.findMany({
            where: {
                id: { in: chunkIds },
                automation: { accountId, scopeSessionId: { not: null } },
            },
            select: { id: true },
        });
        for (const row of matched) lockedIds.add(row.id);
    }
    return lockedIds;
}
