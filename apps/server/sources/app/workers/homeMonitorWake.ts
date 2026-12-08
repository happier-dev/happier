import { afterTx, type Tx } from '@/storage/inTx';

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
    if (accountIds.length === 0) return;
    const updated = await tx.automationTrigger.updateMany({
        where: { ...configuredHomeMonitorWhere, scheduledAt: null,
            automation: { accountId: { in: [...accountIds] }, deletedAt: null },
            subjectKind: machineIds ? BUNDLED_HOME_MONITOR_DAEMON_SUBJECT : undefined,
            subjectKey: machineIds ? { in: [...machineIds] } : undefined },
        data: { scheduledAt: new Date() },
    });
    if (updated.count > 0) afterTx(tx, publishHomeMonitorWake);
}
