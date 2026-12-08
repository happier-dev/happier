import * as React from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { getEffectiveServerSelectionFromRawSettings } from '@/sync/domains/server/selection/serverSelectionResolution';
import {
    listServerProfileScopeIds,
    normalizeServerSelectionSettingsForProfileScopeIds,
} from '@/sync/domains/server/selection/serverSelectionProfileScopeIds';
import { useAllMachines, useMachineListByServerId, useSetting } from '@/sync/domains/state/storage';

/** The first non-revoked machine in the visible server selection, together with its server. */
export function usePrimaryMachineTargetFromActiveSelection(serverId?: string | null): Readonly<{
    machineId: string;
    serverId: string;
}> | null {
    const allMachines = useAllMachines();
    const machineListByServerId = useMachineListByServerId();
    const settingsServerSelectionGroups = useSetting('serverSelectionGroups');
    const settingsServerSelectionActiveTargetKind = useSetting('serverSelectionActiveTargetKind');
    const settingsServerSelectionActiveTargetId = useSetting('serverSelectionActiveTargetId');

    const activeServerSnapshot = useActiveServerSnapshot();

    const serverProfiles = React.useMemo(() => {
        try {
            return listServerProfiles().slice();
        } catch {
            return [];
        }
    }, [activeServerSnapshot.generation]);

    return React.useMemo(() => {
        // Determine which servers are visible based on active selection
        const settings = normalizeServerSelectionSettingsForProfileScopeIds({
            serverSelectionGroups: settingsServerSelectionGroups,
            serverSelectionActiveTargetKind: settingsServerSelectionActiveTargetKind,
            serverSelectionActiveTargetId: settingsServerSelectionActiveTargetId,
        }, serverProfiles);
        const selection = getEffectiveServerSelectionFromRawSettings({
            activeServerId: activeServerSnapshot.serverId,
            availableServerIds: listServerProfileScopeIds(serverProfiles),
            settings,
        });

        const visibleServerIds = serverId ? [serverId] : selection.serverIds.length > 0
            ? selection.serverIds
            : (activeServerSnapshot.serverId ? [activeServerSnapshot.serverId] : []);

        // Get machines from the first visible server
        for (const visibleServerId of visibleServerIds) {
            const machines = machineListByServerId[visibleServerId]
                ?? (visibleServerId === activeServerSnapshot.serverId ? allMachines : []);
            const machine = machines.find((candidate) => !candidate.revokedAt);
            if (machine) return { machineId: machine.id, serverId: visibleServerId };
        }

        return null;
    }, [
        activeServerSnapshot.serverId,
        allMachines,
        machineListByServerId,
        serverId,
        serverProfiles,
        settingsServerSelectionActiveTargetId,
        settingsServerSelectionActiveTargetKind,
        settingsServerSelectionGroups,
    ]);
}

export function usePrimaryMachineFromActiveSelection(): string | null {
    return usePrimaryMachineTargetFromActiveSelection()?.machineId ?? null;
}
