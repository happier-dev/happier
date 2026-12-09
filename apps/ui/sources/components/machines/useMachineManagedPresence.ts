import * as React from 'react';

import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { projectMachineManagedPresence } from '@/utils/sessions/machinePresenceLine';

/** The selected Machine borrows the picker's admitted lifecycle, then observes only that enrolled target. */
export function useMachineManagedPresence(
    serverId: string | null,
    machine: Parameters<typeof projectMachineManagedPresence>[0] | null,
) {
    const machineId = machine?.id;
    const confirmedUnmanaged = machine?.managedMachineRef === null && !machine.managedInputRuntime;
    const enrolledMachineId = confirmedUnmanaged ? undefined : machineId;
    const homes = React.useMemo(() => serverId && enrolledMachineId ? [serverId] : [], [serverId, enrolledMachineId]);
    const inventory = useManagedMachineInventory(homes, undefined, undefined, false, enrolledMachineId);
    const managed = serverId && enrolledMachineId ? inventory.machinesByEnrolledMachineIdByServerId[serverId]?.[enrolledMachineId] : undefined;
    const name = useServerScopedMachineLabel(serverId, machine?.managedInputRuntime?.state === 'starting' ? machineId : null);
    return React.useMemo(() => machine ? projectMachineManagedPresence(machine, managed, name) : null, [machine, managed, name]);
}
