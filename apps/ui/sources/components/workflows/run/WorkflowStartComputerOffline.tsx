import * as React from 'react';

import { isMachineStartedOnSend } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { OutcomeRow } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';

const selectStartsOnSend = (machine: Machine | null) => isMachineStartedOnSend(machine);

/** Before the press: the computer this start needs is offline, and what that means. */
export function WorkflowStartComputerOffline(props: Readonly<{
  serverId: string; machineId: string; testID: string;
  /** `run`: the start goes straight to that computer, so it is refused while offline. `copy`: Copy once reads its folder from there. */
  use: 'run' | 'copy';
}>) {
  const { reachability } = useMachinePresenceSummary(props.serverId, props.machineId);
  const startsOnSend = useServerScopedMachine(props.serverId, props.machineId, selectStartsOnSend);
  const name = useServerScopedMachineLabel(props.serverId, props.machineId);
  return reachability !== 'unreachable' || startsOnSend || !name ? null
    : <OutcomeRow testID={props.testID} glyph="cloud-slash" link={null}
      text={t(props.use === 'copy' ? 'workflows.start.copySourceOffline' : 'workflows.start.computerOffline', { machine: name })} />;
}
