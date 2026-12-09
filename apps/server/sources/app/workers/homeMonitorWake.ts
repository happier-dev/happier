import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { BUNDLED_HOME_MONITOR_DAEMON_SUBJECT, configuredHomeMonitorWhere } from './homeMonitorStorage';
import { publishHomeWorkerWake, subscribeHomeWorkerWake } from './homeWorkerWake';

export function publishHomeMonitorWake(): void {
    publishHomeWorkerWake('monitor');
}

export function subscribeHomeMonitorWake(wake: () => void, redisEnabled: boolean): () => void {
    return subscribeHomeWorkerWake('monitor', wake, redisEnabled);
}

/** Paid entitlement and Machine enrollment changes reactivate the existing enabled definitions. */
export async function resumeParkedHomeMonitorsInTx(tx: Tx, accountIds: readonly string[], machineIds?: readonly string[]): Promise<void> {
    const uniqueAccountIds = [...new Set(accountIds)];
    if (uniqueAccountIds.length === 0) return;
    const uniqueMachineIds = machineIds ? [...new Set(machineIds)] : undefined;
    if (uniqueMachineIds !== undefined && uniqueMachineIds.length === 0) return;
    const scheduledAt = new Date();
    let updatedCount = 0;
    if (uniqueMachineIds === undefined) {
        for (const accountChunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 10 })) {
            const updated = await tx.automationTrigger.updateMany({
                where: { ...configuredHomeMonitorWhere, scheduledAt: null,
                    automation: { accountId: { in: [...accountChunk] }, deletedAt: null } },
                data: { scheduledAt },
            });
            updatedCount += updated.count;
        }
    } else {
        const machineReserve = Math.min(uniqueMachineIds.length, 450);
        for (const accountChunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 12 + machineReserve })) {
            for (const machineChunk of portableQueryChunks({ values: uniqueMachineIds, bindingsPerValue: 1, fixedBindings: 12 + accountChunk.length })) {
                const updated = await tx.automationTrigger.updateMany({
                    where: { ...configuredHomeMonitorWhere, scheduledAt: null,
                        automation: { accountId: { in: [...accountChunk] }, deletedAt: null },
                        subjectKind: BUNDLED_HOME_MONITOR_DAEMON_SUBJECT,
                        subjectKey: { in: [...machineChunk] } },
                    data: { scheduledAt },
                });
                updatedCount += updated.count;
            }
        }
    }
    if (updatedCount > 0) afterTx(tx, publishHomeMonitorWake);
}
