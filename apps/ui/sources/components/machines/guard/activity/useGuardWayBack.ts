import * as React from 'react';
import type { MachineGuardActivityRowV1, MachineGuardActivityWayBackV1 } from '@happier-dev/protocol/machines/guard/activityV1';

import { MachineProcessesStartAgainResultV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { StorageReasonV1Schema } from '@happier-dev/protocol/storage/storageV1';

import { storageReasonLabel } from '@/components/machines/storage/storageReasonPresentation';
import { Modal } from '@/modal';
import { readActionExecutionFailureRecord, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { machineGuardStore } from '@/sync/domains/machines/guard/machineGuardStore';
import { undoMachineGuardActivityViaAction } from '@/sync/domains/machines/guard/machineGuardRpc';
import { useMachineDaemonReadTarget } from '@/sync/domains/machines/useMachineDaemonReadTarget';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { t } from '@/text';

import { isGuardRestoration } from './guardActivityPresentation';

export function reportGuardWayBackFailure(outcome: unknown): void {
    const details = readActionExecutionFailureRecord(outcome)?.details;
    const storageReason = StorageReasonV1Schema.safeParse(
        details && typeof details === 'object' && 'reason' in details ? details.reason : undefined,
    );
    const restart = MachineProcessesStartAgainResultV1Schema.safeParse(details);
    const serviceFailure = restart.success ? restart.data.serviceStart?.response : undefined;
    const message = storageReason.success ? storageReasonLabel(storageReason.data)
        : serviceFailure?.reasonCode ? resolveReasonCopy({
            kind: 'localServiceAction', reasonCode: serviceFailure.reasonCode,
            prerequisite: serviceFailure.prerequisite, establishmentFailure: serviceFailure.establishmentFailure,
        }).body
        : restart.success && restart.data.reasonCode === 'adapter_unavailable'
            ? resolveReasonCopy({ kind: 'browserFrame', reasonCode: restart.data.reasonCode }).body
            : resolveActionExecutionErrorMessage(outcome, t('machineGuard.activity.wayBackFailed'));
    Modal.alert(t('machineGuard.activity.title'), message);
}

/**
 * A receipt's way back. Start again, Reopen and Undo go through the receipt's own Undo on the machine
 * (it re-runs the captured original Action under that Action's approval). Resume opens the person's
 * Session as Resume does everywhere, so it also works on a machine they only use; the machine marks the
 * receipt undone when the Session runs again. Empty now, Raise ceiling and Review processes run their
 * own Action. Either way the next Guard answer says what changed.
 */
export function useGuardWayBack(input: Readonly<{ serverId: string; machineId: string }>): Readonly<{
    pendingId: string | null;
    run: (entry: MachineGuardActivityRowV1, item: MachineGuardActivityWayBackV1) => void;
}> {
    const { key, accountBinding } = useMachineDaemonReadTarget(input);
    const [pendingId, setPendingId] = React.useState<string | null>(null);
    const run = React.useCallback((entry: MachineGuardActivityRowV1, item: MachineGuardActivityWayBackV1) => {
        setPendingId(`${entry.id}:${item.label}`);
        void (async () => {
            const execution = isGuardRestoration(item) && item.label !== 'resume'
                ? undoMachineGuardActivityViaAction({ ...key, entryId: entry.id })
                : import('@/sync/ops/actions/frontDoorRuntimeActionExecutor').then(({ createFrontDoorActionExecute }) =>
                    createFrontDoorActionExecute()(item.actionId, item.input, {
                        surface: 'ui', ...(key.serverId ? { serverId: key.serverId } : {}),
                        ...(key.expectedAccountId ? { expectedAccountId: key.expectedAccountId } : {}),
                    }));
            const outcome = await execution.finally(() => {
                setPendingId(null);
                machineGuardStore.refreshMachine(key);
            });
            if (!outcome.ok && accountBinding?.isCurrent()) {
                reportGuardWayBackFailure(outcome);
            }
        })();
    }, [accountBinding, key]);
    return { pendingId, run };
}
