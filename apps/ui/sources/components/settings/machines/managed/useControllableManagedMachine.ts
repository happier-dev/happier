import * as React from 'react';

import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachine } from '@/sync/domains/state/storage';

import { canPresentManagedMachineControl, canStartManagedMachine } from './managedCreationPresentation';
import { useManagedMachineInventory } from './useManagedMachineInventory';

const NO_HOMES: readonly string[] = [];

/**
 * The machine the Home runs behind `machineId`, `target` when this person may start and stop it, and `startTarget` when
 * they may start it. Nothing is read while `machineId` is null; all are null for somebody's own computer.
 */
export function useControllableManagedMachine(serverId: string | null, machineId: string | null) {
    const read = serverId !== null && machineId !== null;
    const inventory = useManagedMachineInventory(React.useMemo(() => read ? [serverId] : NO_HOMES, [read, serverId]),
        undefined, undefined, false, read ? machineId : undefined);
    const profileId = serverId ? resolveServerProfileScopeIdForIdentifier(serverId) || serverId : '';
    const binding = inventory.bindings.get(profileId);
    const managed = read && inventory.entries[profileId]?.status === 'ready'
        ? inventory.machinesByServerId[serverId]?.find(machine => machine.enrolledMachineId === machineId) ?? null : null;
    const controller = useServerScopedMachine(serverId, managed?.controller?.machineId ?? '');
    const current = managed && binding?.isCurrent() && managed.archivedAt === undefined ? managed : null;
    return { profileId, binding, managed,
        target: current && canPresentManagedMachineControl(binding?.accountId, current, controller) ? current : null,
        startTarget: current && canStartManagedMachine(binding?.accountId, current, controller) ? current : null };
}
