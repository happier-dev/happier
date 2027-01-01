import * as React from 'react';

import type { WorkflowRoomWaitMachines } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';

const sameOnlineFlags = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) =>
    left.length === right.length && left.every((summary, index) => summary.presenceOnline === right[index]?.presenceOnline);

/** Names and presence of the computers that waiting steps wait for. */
export function useWorkflowRoomWaitMachines(machineIds: readonly string[], serverId: string | undefined): WorkflowRoomWaitMachines {
    const names = useMachineDisplayNamesById(machineIds, { serverId });
    const presence = useMachinePresenceSummaries(serverId, machineIds, undefined, sameOnlineFlags);
    const offline = machineIds.filter((_, index) => presence[index]?.presenceOnline === false).join('\u0000');
    return React.useMemo(() => ({ names, offlineIds: offline === '' ? [] : offline.split('\u0000') }), [names, offline]);
}
