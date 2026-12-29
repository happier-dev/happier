import { useMemo } from 'react';

import { useMachineActivity } from '@/hooks/machine/useMachineActivity';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { readManagedMachineIncludedHours } from '@/sync/ops/machines/managedMachineReadBasis';
import { isMachineOnline } from '@/utils/sessions/machineUtils';

import { canPresentManagedMachineControl, isManagedMachineComingUp } from './managedCreationPresentation';
import { useManagedMachineInventory } from './useManagedMachineInventory';
import { useManagedMachineStart, useManagedStartNowMs, type ManagedMachineStart } from './useManagedMachineStart';
import { useManagedMachineStartOffer } from './useManagedMachineStartOffer';

/**
 * The exact managed row behind a workspace address or an enrolled Machine, and the authority to control it.
 */
export function useManagedWorkspaceControlTarget(scope: WorkspaceScopeBase | null, includeArchived = false) {
    const serverId = scope?.serverId ?? '';
    const workspace = scope?.workspace;
    const enrolledRef = useServerScopedMachine(serverId, workspace ? '' : scope?.machineId ?? '', machine => machine?.managedMachineRef);
    const address = workspace ?? enrolledRef;
    const homeId = workspace?.serverId ?? enrolledRef?.homeId;
    const inventory = useManagedMachineInventory(address ? [serverId] : [], address?.managedId);
    const profileId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
    const binding = inventory.bindings.get(profileId);
    const entry = inventory.entries[profileId];
    const machine = inventory.machinesByServerId[serverId]?.[0];
    const controller = useServerScopedMachine(serverId, workspace?.controller.machineId ?? '');
    const currentController = controller?.installationId === workspace?.controller.installationId ? controller ?? null : null;
    const row = address && machine && binding && entry?.status === 'ready' && binding.isCurrent()
        && machine.homeId === homeId && machine.id === address.managedId && (includeArchived || machine.archivedAt === undefined)
        && (workspace ? machine.controller?.machineId === workspace.controller.machineId
            && machine.controller.installationId === workspace.controller.installationId
            : machine.enrolledMachineId === scope?.machineId)
        ? machine : null;
    const target = row && binding && (workspace
        ? currentController && canPresentManagedMachineControl(binding.accountId, row, currentController)
        : canPresentManagedMachineControl(binding.accountId, row, null)) ? row : null;
    return { target, binding, profileId, address, homeId, row };
}

/** The stopped Project uses the same power admission and wake verb as Machines. */
export function useManagedWorkspaceStart(scope: WorkspaceScopeBase): ManagedMachineStart | null {
    return useManagedWorkspaceStartAction(scope).action;
}

function useManagedWorkspaceStartAction(scope: WorkspaceScopeBase) {
    const { serverId, workspace } = scope;
    const { target, binding, profileId, address, homeId, row } = useManagedWorkspaceControlTarget(scope);
    const startTarget = target?.custodianAccountId === binding?.accountId ? target : null;
    const action = useManagedMachineStart({
        serverId, target: startTarget, binding,
        scopeKey: JSON.stringify([profileId, binding?.accountId, homeId, address?.managedId,
            workspace?.controller.machineId, workspace?.controller.installationId, workspace ? null : scope.machineId]),
    });
    return { action, binding, row, startTarget };
}

export function useManagedWorkspacePowerState(scope: WorkspaceScopeBase) {
    const { action, binding, row, startTarget } = useManagedWorkspaceStartAction(scope);
    const power = row?.observation?.power;
    const poweredOff = power === 'stopped' || power === 'suspended';
    const offerTarget = poweredOff ? startTarget : null;
    const { canStart, blockedWake } = useManagedMachineStartOffer(binding ?? null, offerTarget,
        offerTarget ? readManagedMachineIncludedHours(offerTarget) : null);
    const start = canStart ? action : null;
    const startBlock = blockedWake?.kind;
    const reviewApproval = action?.reviewApproval;
    const failure = action?.failure;
    // On, but its Happier has not answered yet: its files can't be read, and nothing is wrong.
    const guest = useServerScopedMachine(scope.serverId, row?.enrolledMachineId ?? '');
    const guestActivity = useMachineActivity(guest);
    const nowMs = useManagedStartNowMs(row);
    const comingUp = !!row && !!guest && !isMachineOnline(guest, nowMs) && isManagedMachineComingUp(row, guestActivity?.activeAt, nowMs);
    const starting = action?.pending === true || comingUp;
    const stopped = poweredOff || starting;
    const denied = poweredOff && !startTarget;
    const startRefusal = row?.startRefusal;
    return useMemo(() => ({ start, starting, stopped, denied, startRefusal, reviewApproval, failure, startBlock }),
        [start, starting, stopped, denied, startRefusal, reviewApproval, failure, startBlock]);
}
