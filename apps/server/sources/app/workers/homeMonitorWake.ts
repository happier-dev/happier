import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { configuredHomeMonitorWhere } from './homeMonitorStorage';
import { publishHomeWorkerWake, subscribeHomeWorkerWake } from './homeWorkerWake';

export function publishHomeMonitorWake(cancelRepairMachineId?: string): void {
    publishHomeWorkerWake('monitor', cancelRepairMachineId);
}

export function subscribeHomeMonitorWake(wake: (cancelRepairMachineId?: string) => void, redisEnabled: boolean): () => void {
    return subscribeHomeWorkerWake('monitor', wake, redisEnabled);
}

/** Paid entitlement changes reactivate the existing enabled definitions. */
export async function resumeParkedHomeMonitorsInTx(tx: Tx, accountIds: readonly string[]): Promise<void> {
    const uniqueAccountIds = [...new Set(accountIds)];
    if (uniqueAccountIds.length === 0) return;
    const scheduledAt = new Date();
    let updatedCount = 0;
    for (const accountChunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 10 })) {
        const updated = await tx.automationTrigger.updateMany({
            where: { ...configuredHomeMonitorWhere, scheduledAt: null,
                automation: { accountId: { in: [...accountChunk] }, deletedAt: null } },
            data: { scheduledAt },
        });
        updatedCount += updated.count;
    }
    if (updatedCount > 0) afterTx(tx, publishHomeMonitorWake);
}
