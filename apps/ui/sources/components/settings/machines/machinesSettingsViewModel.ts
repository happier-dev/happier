import * as React from 'react';

import { useActiveSelectionMachineGroups } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
import {
    useAccountInventoryDemand,
    useActiveMachineFacts,
    useMachineListByServerId,
    useMachineListStatusByServerId,
} from '@/sync/domains/state/storage';
import { useHomeViewSelectionSettings } from '@/hooks/server/useHomeViewSelectionSettings';
import { useManagedMachineInventory } from './managed/useManagedMachineInventory';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export type MachinesSettingsViewModel = {
    activeServerId: string;
    allMachines: ReturnType<typeof useActiveMachineFacts>;
    hasMachines: boolean;
    isLoadingMachines: boolean;
    managedFirstAnswerPending: boolean;
    showMachinesGroupedByServer: boolean;
    visibleMachineGroups: ReturnType<typeof useActiveSelectionMachineGroups>['visibleMachineGroups'];
    managedByServerId: ReturnType<typeof useManagedMachineInventory>['machinesByServerId'];
    managedInventory: ReturnType<typeof useManagedMachineInventory>;
    visibleServerIds: readonly string[];
};

export function useMachinesSettingsGroups(readInventory = true) {
    const presented = useLayoutPresentationActive();
    const inventoryActive = presented && readInventory;
    // A Machines surface draws the roster: a launch to it reads the roster with it.
    useAccountInventoryDemand(['machines'], inventoryActive);
    // Machine facts only: live resources are read per machine by their own owners (row summaries, attention,
    // the index's host facts), so a resource publication does not rebuild every Machines surface.
    const allMachines = useActiveMachineFacts(true, inventoryActive);
    const machineListByServerId = useMachineListByServerId(inventoryActive);
    const machineListStatusByServerId = useMachineListStatusByServerId(inventoryActive);
    const {
        serverSelectionGroups,
        serverSelectionActiveTargetKind,
        serverSelectionActiveTargetId,
    } = useHomeViewSelectionSettings();

    const activeServerSnapshot = useActiveServerSnapshot();
    const serverProfiles = React.useMemo(() => {
        try {
            return listServerProfiles().slice();
        } catch {
            return [];
        }
    }, [activeServerSnapshot.generation]);

    const activeSelectionMachineGroups = useActiveSelectionMachineGroups({
        activeServerSnapshot,
        visibleActiveMachines: allMachines,
        serverProfiles,
        visibleMachineListByServerId: machineListByServerId,
        machineListStatusByServerId,
        settings: {
            serverSelectionGroups,
            serverSelectionActiveTargetKind,
            serverSelectionActiveTargetId,
        },
    });

    return {
        ...activeSelectionMachineGroups,
        activeServerId: activeServerSnapshot.serverId,
        activeMachineListStatus: machineListStatusByServerId[activeServerSnapshot.serverId] ?? 'loading',
        allMachines,
    };
}

export function useMachinesSettingsInventory() {
    const groups = useMachinesSettingsGroups();
    const { visibleMachineGroups } = groups;
    const visibleServerIds = React.useMemo(() => visibleMachineGroups.map(group => group.serverId), [visibleMachineGroups]);
    const managedInventory = useManagedMachineInventory(visibleServerIds, undefined, undefined, true);
    return { ...groups, visibleServerIds, managedInventory, managedByServerId: managedInventory.machinesByServerId };
}

export function useMachinesSettingsViewModel(): MachinesSettingsViewModel {
    const inventory = useMachinesSettingsInventory();
    const { activeServerId, activeMachineListStatus, allMachines, visibleMachineGroups,
        showMachinesGroupedByServer, managedInventory, managedByServerId, visibleServerIds } = inventory;
    const isLoadingMachines = allMachines.length === 0 && (activeMachineListStatus === 'loading' || managedInventory.loading);

    const managedFirstAnswerPending = managedInventory.firstAnswerPending;

    return {
        activeServerId,
        allMachines,
        hasMachines: inventory.hasAnyVisibleMachines || Object.values(managedByServerId).some(rows => rows.length > 0),
        isLoadingMachines,
        managedFirstAnswerPending,
        showMachinesGroupedByServer,
        visibleMachineGroups,
        managedByServerId,
        managedInventory,
        visibleServerIds,
    };
}
