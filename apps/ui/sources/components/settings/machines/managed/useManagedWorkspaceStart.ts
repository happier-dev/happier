import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

import { canPresentManagedMachineControl } from './managedCreationPresentation';
import { useManagedMachineInventory } from './useManagedMachineInventory';
import { useManagedMachineStart, type ManagedMachineStart } from './useManagedMachineStart';

/**
 * The managed resource an attached workspace's page controls (Start, Forget): the exact row behind its address, read
 * through its current controller by someone who may control it. Null while any of that is unknown or differs.
 */
export function useManagedWorkspaceControlTarget(scope: WorkspaceScopeBase) {
    const { serverId, workspace } = scope;
    const inventory = useManagedMachineInventory(workspace ? [serverId] : [], workspace?.managedId);
    const profileId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
    const binding = inventory.bindings.get(profileId);
    const machine = inventory.machinesByServerId[serverId]?.[0];
    const controller = useServerScopedMachine(serverId, workspace?.controller.machineId ?? '');
    const currentController = controller?.installationId === workspace?.controller.installationId ? controller ?? null : null;
    const target = workspace && machine && binding && inventory.entries[profileId]?.status === 'ready'
        && currentController && machine.homeId === workspace.serverId && machine.id === workspace.managedId
        && machine.controller?.machineId === workspace.controller.machineId
        && machine.controller.installationId === workspace.controller.installationId
        && machine.archivedAt === undefined
        && binding.isCurrent() && canPresentManagedMachineControl(binding.accountId, machine, currentController)
        ? machine : null;
    return { target, binding, profileId };
}

/** The stopped Project uses the same power admission and wake verb as Machines. */
export function useManagedWorkspaceStart(scope: WorkspaceScopeBase): ManagedMachineStart | null {
    const { serverId, workspace } = scope;
    const { target, binding, profileId } = useManagedWorkspaceControlTarget(scope);
    return useManagedMachineStart({
        serverId, target, binding,
        scopeKey: JSON.stringify([profileId, binding?.accountId, workspace?.serverId, workspace?.managedId,
            workspace?.controller.machineId, workspace?.controller.installationId]),
    });
}
