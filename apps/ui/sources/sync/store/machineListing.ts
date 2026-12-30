import * as React from 'react';

import { subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveServerScopedMachineInventory } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';

/**
 * What the Home's computer list says about one computer: `unread` until this start has read the whole list,
 * `unnamed` when there is no addressed computer.
 */
export type MachineListing = 'listed' | 'missing' | 'unread' | 'unnamed';

export function readMachineListing(target: Readonly<{ serverId: string; machineId: string }>): MachineListing {
    if (!target.serverId || !target.machineId) return 'unnamed';
    const state = getStorage().getState();
    const inventory = resolveServerScopedMachineInventory<Machine>({
        ...target,
        // The active display fallback is no evidence of this Home's own list.
        activeServerId: '',
        activeMachines: [],
        machineListByServerId: state.machineListByServerId,
        machineRecordsByServerId: state.machineRecordsByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId,
    });
    if (inventory.status !== 'idle') return 'unread';
    return inventory.machines?.length ? 'listed' : 'missing';
}

/** The listing for a rendered reader. It follows that one computer only, and nothing while there is no target. */
export function useMachineListing(serverId: string | undefined, machineId: string | undefined): MachineListing {
    const subscribe = React.useCallback((listener: () => void) => subscribeServerScopedMachineTargets(
        () => getStorage().getState(), machineId ? [{ serverId, machineId }] : [], listener,
    ), [machineId, serverId]);
    const read = () => readMachineListing({ serverId: serverId ?? '', machineId: machineId ?? '' });
    return React.useSyncExternalStore(subscribe, read, read);
}

/** The Home's settled list no longer names the addressed computer. */
export function useMachineMissing(serverId: string | null, machineId: string | null): boolean {
    return useMachineListing(serverId ?? undefined, machineId ?? undefined) === 'missing';
}
