import type { z } from 'zod/mini';
import type { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { DeploymentBackupRunInputV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { DeploymentBackupHistoryResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import { createBackupSettlementNotices, readEnvironmentAlertDeliveryForHost,
    type BackupNoticeEnvironment, type BackupNoticeHost } from '../deploymentSettlementNotices';

export type BackupFreshnessHost = BackupNoticeHost & Readonly<{
    readEnvironment(input: Readonly<{ environmentId: string; context: { signal: AbortSignal } }>): Promise<
        BackupNoticeEnvironment & Readonly<{
            backupTarget?: DeploymentBackupRunInputV1;
        }>>;
    onBackupTargetsObserved?: (hasBackupTargets: boolean) => void;
    readBackupHistory(target: DeploymentBackupRunInputV1): Promise<DeploymentBackupHistoryResultV1 | undefined>;
}>;

/** Automation owns due/start/held classification; history owns successful captures.
 * Consume those facts only on its existing wakes. C1 owns publication/deduplication. */
export async function publishBackupFreshnessNotices(host: BackupFreshnessHost,
    observation: z.infer<typeof WorkflowTriggerListResultV1Schema>,
    delivery?: Awaited<ReturnType<typeof readEnvironmentAlertDeliveryForHost>>): Promise<void> {
    const signal = host.signal ?? new AbortController().signal;
    const targets = (observation.backupEnvironments ?? []).filter(target => target.serverId === host.serverId);
    host.onBackupTargetsObserved?.(targets.length > 0);
    const missed = observation.sets.filter(set => set.enabled && set.health === 'available')
        .flatMap(set => (set.missedSchedules ?? []).map(occurrence => ({ automationId: set.automationId, ...occurrence })))
        .sort((left, right) => right.dueAt - left.dueAt);
    if (!missed.length || signal.aborted) return;
    const publish = createBackupSettlementNotices(host);
    // Open two same-Home Environment paths at a time and preserve publication order.
    const environmentsPerBatch = 2;
    let firstReadFailure: PromiseRejectedResult | undefined;
    for (let offset = 0; offset < targets.length && !signal.aborted; offset += environmentsPerBatch) {
        const reads = await Promise.allSettled(targets.slice(offset, offset + environmentsPerBatch).map(async target => {
            const environment = await host.readEnvironment({ environmentId: target.environmentId, context: { signal } });
            if (signal.aborted || environment.environment.controllerMachineId !== host.machineId) return null;
            const [history, alertDelivery] = await Promise.all([
                environment.backupTarget && host.readBackupHistory(environment.backupTarget),
                delivery ?? readEnvironmentAlertDeliveryForHost(host, target.environmentId, signal),
            ]);
            return { environment, history, alertDelivery };
        }));
        for (const read of reads) {
            if (read.status === 'rejected') {
                firstReadFailure ??= read;
                continue;
            }
            if (!read.value || signal.aborted) continue;
            const { environment, history, alertDelivery } = read.value;
            const occurrence = missed[0]!;
            const successfulBackup = history?.lastSuccessfulBackup;
            const recovered = successfulBackup !== undefined && successfulBackup.completedAt >= occurrence.dueAt;
            const retryTarget = environment.backupTarget;
            await publish({ environment, targetLinkId: retryTarget?.targetLinkId ?? environment.environment.runtimeTargetLinkId,
                check: 'run', operationId: recovered ? successfulBackup.operationId
                    : `${occurrence.automationId}:${occurrence.triggerId}:${occurrence.dueAt}`,
                configRevision: recovered ? successfulBackup.configRevision : retryTarget?.configRevision,
                retryTarget, ...(recovered ? {} : { missedSchedule: occurrence }), outcome: recovered ? 'succeeded' : 'failed',
                ...(recovered ? { missingServices: successfulBackup.missingServices } : {}),
                delivery: alertDelivery });
        }
    }
    if (firstReadFailure) throw firstReadFailure.reason;
}
