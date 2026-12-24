import * as React from 'react';

import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Modal } from '@/modal';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';

import { MachineAdminPowerSection } from './MachineAdminPowerSection';

type MachineAdminAccessDialogProps = Readonly<{ serverId: string; machineId: string; machineName: string }>;

/**
 * Security's own Administrator power section over the review that needs it, so whatever the person was filling in
 * stays where it is. `onClosed` runs once they are back.
 */
export function openMachineAdminAccess(input: MachineAdminAccessDialogProps & Readonly<{ onClosed: () => void }>): void {
  const { onClosed, ...props } = input;
  Modal.show({
    component: MachineAdminAccessDialog,
    props,
    onRequestClose: onClosed,
    chrome: {
      kind: 'card',
      title: input.machineName,
      testID: 'machine-admin-access.modal',
      phonePresentation: 'sheet',
      dimensions: { size: 'md', maxHeightRatio: 0.84 },
    },
  });
}

function MachineAdminAccessDialog(props: MachineAdminAccessDialogProps) {
  const machine = useServerScopedMachine(props.serverId, props.machineId);
  const openApproval = React.useCallback(
    (artifactId: string) => { showApprovalReview({ artifactId, serverId: props.serverId, onDismissed: () => {} }); },
    [props.serverId],
  );
  if (!machine) return null;
  return (
    <ItemList presentation="grouped" keyboardShouldPersistTaps="handled">
      <MachineAdminPowerSection
        serverId={props.serverId}
        machineId={props.machineId}
        machineName={props.machineName}
        online={isMachineOnline(machine)}
        metadataVersion={machine.metadataVersion}
        metadataReadable={machine.metadata != null}
        canManage={canManageMachine(machine)}
        shared={machine.isShared === true}
        onOpenApproval={openApproval}
      />
    </ItemList>
  );
}
