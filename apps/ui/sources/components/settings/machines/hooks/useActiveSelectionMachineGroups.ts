import * as React from 'react';

import type { ActiveServerSnapshot, ServerProfile } from '@/sync/domains/server/serverProfiles';
import { resolveServerProfileScopeId, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resolveServerScopedMachineInventory } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getEffectiveServerSelectionFromRawSettings } from '@/sync/domains/server/selection/serverSelectionResolution';
import {
    listServerProfileScopeIds,
    normalizeServerSelectionSettingsForProfileScopeIds,
} from '@/sync/domains/server/selection/serverSelectionProfileScopeIds';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import type { MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';

const EMPTY_MACHINES: readonly Machine[] = [];

type MachineListStatus = 'idle' | 'loading' | 'signedOut' | 'error';

export type ActiveSelectionMachineGroup = Readonly<{
    serverId: string;
    accountScope?: MachineReachabilityScope | null;
    serverName: string;
    machines: ReadonlyArray<Machine>;
    status: MachineListStatus;
}>;

export function useActiveSelectionMachineGroups(params: Readonly<{
    activeServerSnapshot: ActiveServerSnapshot;
    visibleActiveMachines: ReadonlyArray<Machine>;
    serverProfiles: ReadonlyArray<ServerProfile>;
    visibleMachineListByServerId: Readonly<Record<string, Machine[] | null>>;
    machineListStatusByServerId: Readonly<Record<string, MachineListStatus>>;
    settings: Readonly<{
        serverSelectionGroups: unknown;
        serverSelectionActiveTargetKind: unknown;
        serverSelectionActiveTargetId: unknown;
    }>;
}>): Readonly<{
    showMachinesGroupedByServer: boolean;
    hasAnyVisibleMachines: boolean;
    visibleMachineGroups: ReadonlyArray<ActiveSelectionMachineGroup>;
}> {
    const visibleMachineServerIds = React.useMemo(() => {
        const selection = getEffectiveServerSelectionFromRawSettings({
            activeServerId: params.activeServerSnapshot.serverId,
            availableServerIds: listServerProfileScopeIds(params.serverProfiles),
            settings: normalizeServerSelectionSettingsForProfileScopeIds(params.settings, params.serverProfiles),
        });

        return selection.serverIds.length > 0
            ? selection.serverIds
            : (params.activeServerSnapshot.serverId ? [params.activeServerSnapshot.serverId] : []);
    }, [
        params.activeServerSnapshot.serverId,
        params.serverProfiles,
        params.settings.serverSelectionActiveTargetId,
        params.settings.serverSelectionActiveTargetKind,
        params.settings.serverSelectionGroups,
    ]);

    const showMachinesGroupedByServer = visibleMachineServerIds.length > 1;
    const credentials = useServerCredentialAccountScopeStates(visibleMachineServerIds);

    const visibleMachineGroups = React.useMemo(() => {
        const serverNameById = new Map<string, string>();
        for (const server of params.serverProfiles) {
            // Every group uses the Home label owner, including unnamed Homes.
            const label = resolveHomeDisplayLabel(server, server.id, params.activeServerSnapshot.serverId);
            serverNameById.set(server.id, label);
            serverNameById.set(resolveServerProfileScopeId(server), label);
        }
        return visibleMachineServerIds.map((serverId) => {
            const credential = credentials.get(resolveServerProfileScopeIdForIdentifier(serverId));
            const binding = credential?.binding;
            const inventory = resolveServerScopedMachineInventory({
                serverId,
                activeServerId: params.activeServerSnapshot.serverId,
                activeMachines: params.visibleActiveMachines,
                machineListByServerId: params.visibleMachineListByServerId,
                machineListStatusByServerId: params.machineListStatusByServerId,
            });
            const status = credential?.resolution.kind === 'signed_out' ? 'signedOut' : inventory.status ?? 'loading';
            return {
                serverId,
                accountScope: binding?.isCurrent() ? binding.scope : null,
                serverName: serverNameById.get(serverId) ?? resolveHomeDisplayLabel(null, serverId, params.activeServerSnapshot.serverId),
                machines: inventory.machines ?? EMPTY_MACHINES,
                status,
            };
        });
    }, [
        params.activeServerSnapshot.serverId,
        params.visibleActiveMachines,
        params.visibleMachineListByServerId,
        params.machineListStatusByServerId,
        params.serverProfiles,
        visibleMachineServerIds,
        credentials,
    ]);

    const hasAnyVisibleMachines = visibleMachineGroups.some((group) => group.machines.length > 0);

    return {
        showMachinesGroupedByServer,
        hasAnyVisibleMachines,
        visibleMachineGroups,
    };
}
