import * as React from 'react';

import { MachineAddFlowPage } from '@/components/machines/add/MachineAddFlowPage';
import { MachineCreationContinuation, type MachineCreationContinuationDraft } from '@/components/machines/add/MachineCreationContinuation';
import { completeMachineAddWatch } from '@/components/machines/add/machineAddTaskLifetime';
import { useMachineAddFlow } from '@/components/machines/add/useMachineAddFlow';
import { useManagedMachineCreationPreference } from '@/components/settings/machines/managed/useManagedMachineAccountSettings';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

/** The ordinary connection and creation owners return to the retained New app draft. */
export function NewAppMachineSetup(props: Readonly<{
  serverId: string;
  creating: boolean;
  draft: MachineCreationContinuationDraft | null;
  onCreate: () => void;
  onDraftChange: (draft: MachineCreationContinuationDraft) => void;
  onArrived: (machine: Readonly<{ machineId: string; serverId: string }>) => boolean;
  onCancel: () => void;
}>) {
  const accountScope = useServerCredentialAccountScopeBinding(props.serverId);
  const creationPreference = useManagedMachineCreationPreference(accountScope.binding, accountScope.resolution);
  const flow = useMachineAddFlow();
  const { onArrived } = props;
  const useMachine = React.useCallback((machine: Readonly<{ machineId: string; serverId: string }>) => {
    if (onArrived(machine)) completeMachineAddWatch();
  }, [onArrived]);
  return props.creating ? (
    <MachineCreationContinuation serverId={props.serverId} testID="newApp.machineCreation"
      draft={props.draft} onDraftChange={props.onDraftChange} onArrived={onArrived} onCancel={props.onCancel} />
  ) : (
    <MachineAddFlowPage testID="newApp.machineConnection" flow={flow} purpose="machine" creationServerId={props.serverId}
      canCreate={creationPreference.settings === true} onCreate={props.onCreate} onArrived={useMachine} onUseMachine={useMachine} />
  );
}
