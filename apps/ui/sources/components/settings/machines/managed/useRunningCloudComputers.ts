import * as React from 'react';

import { readManagedMachineIncludedHours } from '@/sync/ops/machines/managedMachineReadBasis';
import type { CloudComputerFunding, RunningCloudComputer } from './cloudComputerPresentation';
import { useManagedMachineInventory } from './useManagedMachineInventory';

/** The person's own cloud computers that run now, each with the source whose hours it holds. */
export function useRunningCloudComputers(serverId: string | null, accountId: string | undefined): readonly RunningCloudComputer[] {
    const serverIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const { machinesByServerId } = useManagedMachineInventory(serverIds);
    const machines = serverId ? machinesByServerId[serverId] : undefined;
    return React.useMemo(() => (machines ?? []).flatMap(machine => {
        const hours = readManagedMachineIncludedHours(machine);
        return hours?.kind && machine.custodianAccountId === accountId && machine.observation?.power === 'running'
            ? [{ managedId: machine.id,
                ...(machine.enrolledMachineId ? { enrolledMachineId: machine.enrolledMachineId } : {}),
                ...(hours.teamId ? { teamId: hours.teamId } : {}) }] : [];
    }), [accountId, machines]);
}

/** Whether one of them holds hours of this source. */
export function useCloudComputerHoldsHours(serverId: string | null, accountId: string | undefined, funding: Pick<CloudComputerFunding, 'teamId'> | null): boolean {
    return useRunningCloudComputers(funding ? serverId : null, accountId).some(computer => computer.teamId === funding?.teamId);
}
