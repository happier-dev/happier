import * as React from 'react';

import { isMachineStartedOnSend } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { OutcomeRow } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';

const selectStartsOnSend = (machine: Machine | null) => isMachineStartedOnSend(machine);

/** While the computer Copy once reads its folder from is offline: what the person can do about it. */
export function WorkflowCopySourceOffline(props: Readonly<{ serverId: string; machineId: string; testID: string }>) {
  const { reachability } = useMachinePresenceSummary(props.serverId, props.machineId);
  const startsOnSend = useServerScopedMachine(props.serverId, props.machineId, selectStartsOnSend);
  const name = useServerScopedMachineLabel(props.serverId, props.machineId);
  return reachability !== 'unreachable' || startsOnSend || !name ? null
    : <OutcomeRow testID={props.testID} glyph="cloud-slash" link={null} text={t('workflows.start.copySourceOffline', { machine: name })} />;
}
