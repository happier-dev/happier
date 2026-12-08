import * as React from 'react';
import { ManagedOneOffMachineFlow } from '@/components/settings/machines/managed/ManagedOneOffMachineFlow';
import type { ManagedMachineConfigurationRequest } from '@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers';

import { useManagedMachineCreationPreference } from '@/components/settings/machines/managed/useManagedMachineAccountSettings';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { completeMachineAddWatch } from './machineAddTaskLifetime';
import {
  MachineAddFlowSheet,
  type MachineAddSheetPurpose,
} from './MachineAddFlowSheet';
import { useMachineAddFlow } from './useMachineAddFlow';

export type MachineAddSheetProps = CustomModalInjectedProps &
  Readonly<{
    purpose: MachineAddSheetPurpose;
    serverId?: string;
    onUseMachine: (
      machine: Readonly<{ machineId: string; serverId: string }>,
    ) => void;
    createConfiguration?: ManagedMachineConfigurationRequest;
  }>;

/** The Connect a machine sheet's content: the one Add a machine flow, in its sheet presentation. */
export function MachineAddSheetContent(props: MachineAddSheetProps) {
  const flow = useMachineAddFlow({
    serverId: props.serverId,
    initialCreating: false,
    startedFrom: props.purpose === 'session' ? 'picker' : 'machines',
  });
  // One read of the Account's opt-out decides whether Create one is offered.
  const accountScope = useServerCredentialAccountScopeBinding(flow.serverId);
  const { settings: creationEnabled } = useManagedMachineCreationPreference(
    accountScope.binding,
    accountScope.resolution,
  );
  const { onClose, onUseMachine, createConfiguration, setChrome } = props;
  const [creating, setCreating] = React.useState(false);
  const useMachine = React.useCallback(
    (machine: Readonly<{ machineId: string; serverId: string }>) => {
      completeMachineAddWatch();
      onClose();
      onUseMachine(machine);
    },
    [onClose, onUseMachine],
  );
  const create = React.useCallback(() => {
    setChrome?.(null);
    setCreating(true);
  }, [setChrome]);
  const backToWays = React.useCallback(() => {
    setChrome?.(null);
    setCreating(false);
  }, [setChrome]);
  if (!setChrome) return null;
  if (creating && createConfiguration) return <ManagedOneOffMachineFlow
    {...createConfiguration} setChrome={setChrome} onClose={onClose} onBack={backToWays}
  />;
  return (
    <MachineAddFlowSheet
      testID="machine-add-sheet"
      flow={flow}
      purpose={props.purpose}
      canCreate={creationEnabled === true}
      setChrome={props.setChrome}
      onClose={onClose}
      onUseMachine={useMachine}
      onCreate={createConfiguration ? create : undefined}
    />
  );
}
