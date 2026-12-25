import { isOwnComputerDefaultCandidate, resolvePreferredMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';

/**
 * The computer that lists the models of a person's picked accounts. Somebody else's may hold none of those
 * accounts, so one of the person's own answers when one is online.
 */
export function resolvePickedAccountModelsMachineId(serverId: string | null, machineId: string, accountScope?: ServerAccountScope): string {
    const state = storage.getState();
    const scope = accountScope ?? state.profileScope;
    if (resolveServerScopedMachine(state, serverId, machineId)?.isShared !== true) return machineId;
    const activeServerId = getActiveServerSnapshot().serverId;
    const machines = resolveServerScopedMachines({ serverId: serverId || activeServerId, activeServerId,
        get activeMachines() { return Object.values(state.machines); },
        machineListByServerId: state.machineListByServerId, machineListStatusByServerId: state.machineListStatusByServerId }) ?? [];
    return resolvePreferredMachineId({ scope, machines: machines.filter(isOwnComputerDefaultCandidate), recentMachinePaths: [], onlineOnly: true }) ?? machineId;
}
