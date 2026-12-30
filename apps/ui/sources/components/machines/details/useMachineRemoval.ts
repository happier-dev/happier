import * as React from 'react';
import { hasProviderMachineStateV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { composeProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { MACHINE_PAGE_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/machineConnection';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { machinesIndexHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { Modal } from '@/modal';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useProviderCatalog } from '@/sync/store/useProviderCatalog';
import { sync } from '@/sync/sync';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type MachineRemoval = Readonly<{
  /** Remove is offered only to the Machine owner. */
  offered: boolean;
  disabled: boolean;
  loading: boolean;
  /** What removing does, that it already happened, or that its provider cleanup is still pending. */
  consequence: string;
  remove: () => void;
}>;

/**
 * Remove machine, through the `machines.remove` Action (its approval is the confirmation). A removed machine's pages
 * close onto the Machines index of the door they were opened through. Shared by the Details page and Settings → This
 * machine, so both offer the one removal with the one consequence.
 */
export function useMachineRemoval(
  props: Readonly<{
    machine: Machine;
    serverId: string;
    /** The removal is one step of another flow (a limit's sheet), so no Machine page closes. */
    stay?: true;
  }>,
): MachineRemoval {
  const router = useRouter();
  const door = useMachinesDoor();
  const { machine, serverId, stay } = props;
  const machineId = machine.id;
  const execution = useMountedActionExecution(serverId);
  const expectedSettingsScope = useAccountSettingsScope();
  const providerCatalog = useProviderCatalog(expectedSettingsScope, {
    enabled: Boolean(machine.revokedAt),
  });
  const [removing, setRemoving] = React.useState(false);
  const [cleanupPending, setCleanupPending] = React.useState(false);
  const hasDurableProviderCleanup = React.useMemo(() => {
    if (!machine.revokedAt) return false;
    if (providerCatalog?.status !== 'ready' || !providerCatalog.data)
      return true;
    return hasProviderMachineStateV1(
      composeProviderSettingsV1(providerCatalog.data, {}),
      machineId,
    );
  }, [
    machine.revokedAt,
    machineId,
    providerCatalog?.status,
    providerCatalog?.data,
  ]);
  const providerCleanupPending = cleanupPending || hasDurableProviderCleanup;

  const remove = React.useCallback(() => {
    if (removing) return;
    if (machine.revokedAt && !providerCleanupPending) return;
    fireAndForget(
      (async () => {
        setRemoving(true);
        try {
          const result = await execution.execute('machines.remove', {
            serverId,
            machineId,
          });
          if (
            !result.ok &&
            (result.errorCode === 'cancelled' ||
              isActionApprovalDeclinedErrorCode(result.errorCode))
          )
            return;
          const output = result.ok
            ? MACHINE_PAGE_ACTION_OUTPUT_SCHEMAS['machines.remove'].parse(
                result.result,
              )
            : null;
          const removed =
            output &&
            ('ok' in output ? output.ok : output.status === 'revoked');
          if (!removed) {
            const pending =
              output &&
              ('ok' in output
                ? 'machineRevoked' in output && output.machineRevoked
                : output.status === 'revoked_cleanup_pending');
            if (pending) {
              setCleanupPending(true);
              fireAndForget(sync.refreshMachines({ serverId, machineId }), {
                tag: 'useMachineRemoval.refreshAfterRemove',
              });
              await Modal.alert(
                t('common.error'),
                t('settingsProviders.errors.machineCleanupPendingDescription'),
              );
            } else {
              await Modal.alert(
                t('common.error'),
                resolveActionExecutionFailureMessage(
                  result,
                  t('errors.operationFailed'),
                ) ?? t('errors.operationFailed'),
              );
            }
            return;
          }
          setCleanupPending(false);
          fireAndForget(sync.refreshMachines({ serverId, machineId }), {
            tag: 'useMachineRemoval.refreshAfterRemove',
          });
          // The machine is gone: its pages close onto the Machines index of the same door.
          if (!stay) router.replace(machinesIndexHref(door) as never);
        } finally {
          setRemoving(false);
        }
      })(),
      { tag: 'useMachineRemoval.remove' },
    );
  }, [
    door,
    stay,
    removing,
    machine.revokedAt,
    machineId,
    serverId,
    providerCleanupPending,
    router,
    execution,
  ]);

  const consequence = providerCleanupPending
    ? t('settingsProviders.errors.machineCleanupPendingDescription')
    : machine.revokedAt
      ? t('machine.actions.removeMachineAlreadyRemoved')
      : t('machine.actions.removeMachineConfirmBody');

  return {
    offered: machine.isShared === false && canManageMachine(machine),
    disabled:
      removing || (Boolean(machine.revokedAt) && !providerCleanupPending),
    loading: removing,
    consequence,
    remove,
  };
}
