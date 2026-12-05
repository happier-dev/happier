import * as React from 'react';

import { useActiveSelectionMachineGroups } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
import {
    useAccountInventoryDemand,
    useActiveMachineFacts,
    useMachineListByServerId,
    useMachineListStatusByServerId,
} from '@/sync/domains/state/storage';
import { useHomeViewSelectionSettings } from '@/hooks/server/useHomeViewSelectionSettings';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useManagedMachineInventory } from './managed/useManagedMachineInventory';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export type MachinesSettingsViewModel = {
    activeServerId: string;
    allMachines: ReturnType<typeof useActiveMachineFacts>;
    hasMachines: boolean;
    isLoadingMachines: boolean;
    managedFirstAnswerPending: boolean;
    machineRows: { id: string; title: string; subtitle: string | undefined; serverId: string }[];
    showMachinesGroupedByServer: boolean;
    visibleMachineGroups: ReturnType<typeof useActiveSelectionMachineGroups>['visibleMachineGroups'];
    managedByServerId: ReturnType<typeof useManagedMachineInventory>['machinesByServerId'];
    managedInventory: ReturnType<typeof useManagedMachineInventory>;
    visibleServerIds: readonly string[];
};

export function useMachinesSettingsGroups() {
    const presented = useLayoutPresentationActive();
    // A Machines surface draws the roster: a launch to it reads the roster with it.
    useAccountInventoryDemand(presented);
    // Machine facts only: live resources are read per machine by their own owners (row summaries, attention,
    // the index's host facts), so a resource publication does not rebuild every Machines surface.
    const allMachines = useActiveMachineFacts(true, presented);
    const machineListByServerId = useMachineListByServerId(presented);
    const machineListStatusByServerId = useMachineListStatusByServerId(presented);
    const {
        serverSelectionGroups,
        serverSelectionActiveTargetKind,
        serverSelectionActiveTargetId,
    } = useHomeViewSelectionSettings();

    const activeServerSnapshot = getActiveServerSnapshot();
    const serverProfiles = React.useMemo(() => {
        try {
            return listServerProfiles().slice();
        } catch {
            return [];
        }
    }, [activeServerSnapshot.generation]);

    const activeSelectionMachineGroups = useActiveSelectionMachineGroups({
        activeServerSnapshot,
        allMachines,
        serverProfiles,
        machineListByServerId,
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

    const machineRows = React.useMemo(() => {
        return visibleMachineGroups.flatMap((group) =>
            group.machines.map((machine) => ({
                id: machine.id,
                title: getMachineDisplayName(machine) ?? machine.id,
                subtitle: machine.metadata?.host,
                serverId: group.serverId,
            })),
        );
    }, [visibleMachineGroups]);

    return {
        activeServerId,
        allMachines,
        hasMachines: inventory.hasAnyVisibleMachines || Object.values(managedByServerId).some(rows => rows.length > 0),
        isLoadingMachines,
        managedFirstAnswerPending,
        machineRows,
        showMachinesGroupedByServer,
        visibleMachineGroups,
        managedByServerId,
        managedInventory,
        visibleServerIds,
    };
}
