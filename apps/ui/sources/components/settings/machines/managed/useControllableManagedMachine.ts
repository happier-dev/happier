import * as React from 'react';

import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachine } from '@/sync/domains/state/storage';

import { canPresentManagedMachineControl } from './managedCreationPresentation';
import { useManagedMachineInventory } from './useManagedMachineInventory';

const NO_HOMES: readonly string[] = [];

/**
 * The machine the Home runs behind `machineId`, and `target` when this person may start and stop it. Nothing is read
 * while `machineId` is null; both are null for somebody's own computer.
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
    const target = managed && binding?.isCurrent() && managed.archivedAt === undefined
        && canPresentManagedMachineControl(binding.accountId, managed, controller) ? managed : null;
    return { profileId, binding, managed, target };
}
