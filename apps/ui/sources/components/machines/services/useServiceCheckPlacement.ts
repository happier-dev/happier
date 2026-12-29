import * as React from 'react';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';

import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { isOwnedCheckMachine, useOwnedCheckMachine } from '@/sync/domains/machines/reachability/useOwnedCheckMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';

function readServiceControlRole(machine: Machine | null) {
    if (!machine || !canManageMachine(machine)) return null;
    return isOwnedCheckMachine(machine) ? 'owner' : 'sharedManager';
}

export type ServiceCheckPlacement =
    | { kind: 'open'; monitoringMachineId?: string }
    | { kind: 'refused'; reason: string }
    | { kind: 'unavailable' };

/** Standalone Service checks need an Account-owned watcher and a remotely checkable address when shared. */
export function useServiceCheckPlacement(serverId: string, machineId: string, active: boolean) {
    const role = useServerScopedMachine(serverId, machineId, readServiceControlRole);
    const { machineId: ownedWatcherId, inventoryStatus, pending } = useOwnedCheckMachine(serverId, active && role === 'sharedManager');
    const place = React.useCallback((baseUrl: string | null | undefined, pinOwner = false): ServiceCheckPlacement => {
        if (!role) return { kind: 'unavailable' };
        const address = baseUrl && URL.canParse(baseUrl) ? new URL(baseUrl) : null;
        const loopback = address && isLoopbackHostname(address.hostname);
        if (role === 'owner') {
            return pinOwner || loopback ? { kind: 'open', monitoringMachineId: machineId } : { kind: 'open' };
        }
        if (loopback) return { kind: 'refused', reason: t('errors.custodianOnly') };
        if (!address || !address.hostname || (address.protocol !== 'http:' && address.protocol !== 'https:')) {
            return { kind: 'refused', reason: t('projects.deployments.monitoring.addCheckServiceAddressRequired') };
        }
        if (ownedWatcherId) return { kind: 'open' };
        if (inventoryStatus === 'idle' && !pending) {
            return { kind: 'refused', reason: t('projects.deployments.monitoring.addCheckCollectorOwnership') };
        }
        return { kind: 'unavailable' };
    }, [role, machineId, ownedWatcherId, inventoryStatus, pending]);
    return { canManage: role !== null, place };
}
