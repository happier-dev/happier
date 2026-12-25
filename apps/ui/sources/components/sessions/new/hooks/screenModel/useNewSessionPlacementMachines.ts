import * as React from 'react';

import { storage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveNewSessionTargetMachines } from '@/components/sessions/new/modules/newSessionPlacementSources';

/** Read the target Home at placement intent; visible facts have their own exact/scoped subscribers. */
export function useNewSessionPlacementMachines(params: Readonly<{
    serverId: string | null;
    activeServerId: string;
    acceptsMachine?: (machine: Machine) => boolean;
}>) {
    return React.useCallback(() => {
        const state = storage.getState();
        return resolveNewSessionTargetMachines({
            targetServerId: params.serverId,
            activeServerId: params.activeServerId,
            activeMachines: resolveVisibleMachinesForActiveServerFromState(state, { serverId: params.activeServerId }),
            machineListByServerId: state.machineListByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId,
        }).filter(machine => isMachineVisibleForSelection(machine) && (params.acceptsMachine?.(machine) ?? true));
    }, [params.acceptsMachine, params.activeServerId, params.serverId]);
}
