import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServer, useMachineListStatusForServer } from '@/sync/store/hooks';

import { useMachinePresenceSummaries, type MachinePresenceSummary } from './useMachinePresenceSummary';

const NO_MACHINES: readonly string[] = [];
const sameReachability = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) =>
    left.length === right.length && left.every((machine, index) => machine.reachability === right[index]?.reachability);

export function isOwnedCheckMachine(machine: Pick<Machine, 'isShared'>): boolean {
    return machine.isShared !== true;
}

/** Placement uses the Home's launch inventory and pushed presence. The composer admits the actual watcher. */
export function useOwnedCheckMachine(serverId: string, enabled: boolean, lifetime?: ServerAccountScopeLifetime | null) {
    const inventoryStatus = useMachineListStatusForServer(enabled ? serverId : '');
    const inventory = useMachineListForServer(serverId, enabled, true, 'launch');
    const ids = React.useMemo(() => enabled && inventory ? inventory.filter(isOwnedCheckMachine).map(machine => machine.id) : NO_MACHINES,
        [enabled, inventory]);
    const presence = useMachinePresenceSummaries(serverId, ids, lifetime, sameReachability);
    const machineId = ids[presence.findIndex(machine => machine.reachability === 'reachable')];
    const pending = inventory === null || presence.some(machine => machine.reachability === 'unknown');
    return { machineId, pending, inventoryStatus };
}
