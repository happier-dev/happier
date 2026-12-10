import * as React from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { areServerProfileIdentifiersEquivalent, listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { loadMachineDisplayWarmCacheEntries } from '@/sync/domains/state/warmCachePersistence';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import {
    createMachineInventorySnapshotReader,
    type MachineInventoryFactsDemand,
    type ServerMachineInventorySnapshotV1,
} from './machineInventorySnapshots';
import { rawInventorySelection, useMachinePresenceSnapshot } from './reachability/useMachinePresenceSummary';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerScopedMachineInventory } from './resolveServerScopedMachines';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';

const EMPTY_MACHINE_INVENTORY_SNAPSHOTS: readonly ServerMachineInventorySnapshotV1[] = Object.freeze([]);
type InventorySelection = Readonly<{
    scope: Pick<ServerAccountScope, 'serverId'>;
    machineId: string | null;
    includeExecutionRows?: boolean;
}>;
export type { MachineInventoryFactsDemand, MachineInventoryFactsSelector } from './machineInventorySnapshots';

/**
 * The one React projection over the all-profile raw inventory and its
 * presentation-only warm fallback. Administration consumers share this hook
 * instead of independently interpreting active/concurrent machine stores.
 * A supplied Home/Machine selection narrows source subscriptions before projection;
 * omitted selection retains the fleet view and its profile-conflict census.
 */
export function useAllProfileMachineInventorySnapshots(enabled = true, selection?: InventorySelection,
    demand?: MachineInventoryFactsDemand): readonly ServerMachineInventorySnapshotV1[] {
    const activeServer = useActiveServerSnapshot();
    const serverProfilesGeneration = useServerProfilesGeneration();
    const profiles = React.useMemo(() => listServerProfiles(), [serverProfilesGeneration]);
    const serverId = selection?.scope.serverId;
    const machineId = selection?.machineId ?? undefined;
    const includeExecutionRows = selection?.includeExecutionRows;
    const bindings = useServerCredentialAccountScopeBindings(enabled
        ? serverId ? [serverId] : profiles.map(profile => profile.serverIdentityId) : []);
    const accountScopesByServerId = React.useMemo(() => new Map([...bindings].flatMap(([serverId, binding]) =>
        binding.isCurrent() ? [[serverId, binding.scope] as const] : [])), [bindings]);
    const store = getStorage();
    const selectedProfiles = React.useMemo(() => enabled ? profiles.filter(profile => !serverId
        || areServerProfileIdentifiersEquivalent(profile.serverIdentityId, serverId)) : [], [enabled, profiles, serverId]);
    const targets = React.useMemo(() => selectedProfiles.map(profile => ({ serverId: profile.id,
        ...(machineId ? { machineIds: [machineId] } : {}) })), [selectedProfiles, machineId]);
    const readInputs = React.useCallback(() => {
        const state = store.getState();
        return { activeServerId: activeServer.serverId, activeMachineRecords: state.machines,
            machineListByServerId: state.machineListByServerId,
            machineRecordsByServerId: state.machineRecordsByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId };
    }, [store, activeServer.serverId]);
    const readMachines = React.useCallback(() => {
        const inputs = readInputs();
        return selectedProfiles.flatMap(profile => resolveServerScopedMachineInventory({
            ...inputs, serverId: profile.serverIdentityId ?? profile.id,
            serverIdAliases: [profile.id, ...(profile.legacyServerIds ?? [])], machineId,
        }).machines ?? []);
    }, [readInputs, selectedProfiles, machineId]);
    const readSnapshot = React.useMemo(() => enabled ? createMachineInventorySnapshotReader(() => ({
        ...readInputs(),
        profiles,
        serverId,
        machineId,
        includeExecutionRows,
        accountScopesByServerId,
        loadWarmEntries: loadMachineDisplayWarmCacheEntries,
    }), demand) : () => EMPTY_MACHINE_INVENTORY_SNAPSHOTS,
    [enabled, readInputs, accountScopesByServerId, profiles, serverId, machineId, includeExecutionRows, demand]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, areSnapshotProjectionsEquivalent,
        undefined, undefined, rawInventorySelection);
}
