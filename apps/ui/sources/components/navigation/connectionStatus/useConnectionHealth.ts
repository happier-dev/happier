import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import {
    captureServerProfileScopeResolver,
    listServerProfiles,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { getEffectiveServerSelectionFromRawSettings } from '@/sync/domains/server/selection/serverSelectionResolution';
import {
    listServerProfileScopeIds,
    normalizeServerSelectionSettingsForProfileScopeIds,
} from '@/sync/domains/server/selection/serverSelectionProfileScopeIds';
import { selectVisibleMachineInventory } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { readUnappliedHomeEndpoint } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { selectSyncErrorForServer } from '@/sync/runtime/connectivity/syncErrorScope';
import {
    getStorage,
    useMachineListStatusForServer,
    useEndpointConnectivity,
    useSocketStatus,
    useStorage,
    useSyncError,
} from '@/sync/domains/state/storage';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    subscribeAppliedActiveServer,
    subscribeAppliedActiveServerRuntimeAvailability,
} from '@/sync/runtime/orchestration/connectionManager';
import { useHomeViewSelectionSettings } from '@/hooks/server/useHomeViewSelectionSettings';
import { createMachineFleetPresenceCounts, resolveMachineFleetPresence, type MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { useMachinePresenceSnapshot, type PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerScopedMachineInventory, resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    useServerCredentialAccountScopeBinding,
    useServerCredentialAccountScopeBindings,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { resolveConnectionHealthPresentation } from './connectionHealthPresentation';
import { resolveConnectionHealth } from './resolveConnectionHealth';

function isMachineReadyForConnectionHealth(machine: Readonly<{ daemonState?: unknown }>): boolean {
    const daemonState = machine.daemonState;
    if (!daemonState || typeof daemonState !== 'object') {
        return true;
    }
    const status = (daemonState as { status?: unknown }).status;
    if (typeof status !== 'string') {
        return true;
    }
    return status === 'running';
}

type ConnectionHealthMachineGroupSummary = Readonly<{
    machineCount: number | null;
    onlineCount: number | null;
    unknownCount?: number;
    readyCount?: number;
    status: 'idle' | 'loading' | 'signedOut' | 'error';
}>;

type SelectedHomesConnectionMachineFacts = Readonly<{
    machineGroups: readonly ConnectionHealthMachineGroupSummary[];
    primaryMachineLabel: string | null;
}>;

function areSelectedHomesConnectionMachineFactsEqual(
    left: SelectedHomesConnectionMachineFacts,
    right: SelectedHomesConnectionMachineFacts,
): boolean {
    if (left.primaryMachineLabel !== right.primaryMachineLabel) return false;
    if (left.machineGroups.length !== right.machineGroups.length) return false;
    return left.machineGroups.every((group, index) => {
        const other = right.machineGroups[index]!;
        return group.status === other.status
            && group.machineCount === other.machineCount
            && group.onlineCount === other.onlineCount
            && group.unknownCount === other.unknownCount
            && group.readyCount === other.readyCount;
    });
}

const inventorySelection = { fromInventory: (machine: Machine) => machine };

type ConnectionInventory = Readonly<{
    accountScope: MachineReachabilityScope | null;
    machines: readonly Machine[];
    status: ConnectionHealthMachineGroupSummary['status'];
}>;

function createConnectionMachineFactsReader(readInventories: () => readonly ConnectionInventory[], includeUnavailable: boolean) {
    const groups = new Map<number, {
        scope: MachineReachabilityScope | null;
        status: ConnectionHealthMachineGroupSummary['status'];
        counted: boolean;
        counts: ReturnType<typeof createMachineFleetPresenceCounts<string>>;
        ready: Set<string>;
    }>();
    const rowGroups = new Map<Machine, Set<number>>();
    const members = new Map<string, Map<number, Machine>>();
    return (nowMs: number, changed?: ReadonlySet<Machine>, _inputs?: readonly unknown[],
        replacement?: PresenceInventoryReplacement<Machine>): SelectedHomesConnectionMachineFacts => {
        const resolveScopeId = captureServerProfileScopeResolver();
        const update = (machine: Machine, groupIndex: number) => {
            const group = groups.get(groupIndex)!;
            const presence = resolveMachineFleetPresence(group.scope, machine, nowMs, resolveScopeId);
            group.counts.update(machine.id, presence);
            if (presence.member && presence.online && isMachineReadyForConnectionHealth(machine)
                && isMachineSelectableForFleet(group.scope, machine, nowMs, resolveScopeId, presence.reachability)) group.ready.add(machine.id);
            else group.ready.delete(machine.id);

            let locations = members.get(machine.id);
            if (presence.member) {
                if (!locations) members.set(machine.id, locations = new Map());
                locations.set(groupIndex, machine);
            } else if (locations?.delete(groupIndex) && locations.size === 0) members.delete(machine.id);
        };
        if (changed) {
            for (const machine of changed) {
                const previous = replacement?.previousByRow.get(machine) ?? machine;
                const indices = rowGroups.get(previous);
                if (!indices) continue;
                if (previous !== machine) {
                    rowGroups.delete(previous);
                    rowGroups.set(machine, indices);
                }
                for (const index of indices) update(machine, index);
            }
        } else {
            groups.clear();
            rowGroups.clear();
            members.clear();
            for (const [index, inventory] of readInventories().entries()) {
                const { accountScope, machines, status } = inventory;
                const counted = includeUnavailable || (status !== 'loading' && status !== 'signedOut');
                groups.set(index, { scope: accountScope, status, counted, counts: createMachineFleetPresenceCounts<string>(), ready: new Set() });
                if (!counted) continue;
                for (const machine of machines) {
                    let indices = rowGroups.get(machine);
                    if (!indices) rowGroups.set(machine, indices = new Set());
                    indices.add(index);
                    update(machine, index);
                }
            }
        }
        const machineGroups = [...groups.values()].map(({ status, counted, counts, ready }) => {
            if (!counted) return { status, machineCount: null, onlineCount: null };
            const { online, offline, unknown } = counts.read();
            return { status, machineCount: online + offline + unknown, onlineCount: online, unknownCount: unknown, readyCount: ready.size };
        });
        let primary: Machine | undefined;
        if (members.size === 1) {
            const locations = members.values().next().value;
            // Inventory order determines the representative when Homes hold the same id.
            let last = -1;
            for (const [index, machine] of locations ?? []) if (index > last) { last = index; primary = machine; }
        }
        return { machineGroups, primaryMachineLabel: readPrimaryMachineLabel(primary) };
    };
}

function useSelectedHomesConnectionMachineFacts(
    activeServerId: string,
    visibleMachineServerIds: readonly string[],
): SelectedHomesConnectionMachineFacts {
    const bindings = useServerCredentialAccountScopeBindings(visibleMachineServerIds);
    const readGroupInventories = React.useCallback(() => {
        const state = getStorage().getState();
        const resolveScopeId = captureServerProfileScopeResolver();
        let activeMachinesCache: Machine[] | undefined;
        return visibleMachineServerIds.map((serverId) => {
            const binding = bindings.get(resolveServerProfileScopeIdForIdentifier(serverId, resolveScopeId));
            const inventory = resolveServerScopedMachineInventory({
                serverId,
                activeServerId,
                get activeMachines() {
                    activeMachinesCache ??= Object.values(state.machines);
                    return activeMachinesCache;
                },
                machineListByServerId: state.machineListByServerId,
                machineListStatusByServerId: state.machineListStatusByServerId,
            }, resolveScopeId);
            const status = inventory.status ?? 'loading';
            const machines = selectVisibleMachineInventory(inventory.machines ?? []);
            return {
                serverId,
                accountScope: binding?.isCurrent() ? binding.scope : null,
                machines,
                status,
            };
        });
    }, [activeServerId, bindings, visibleMachineServerIds]);
    const readMachines = React.useCallback((): readonly Machine[] => (
        readGroupInventories().flatMap((group) => group.machines)
    ), [readGroupInventories]);
    const readSnapshot = React.useMemo(() => createConnectionMachineFactsReader(readGroupInventories, false), [readGroupInventories]);
    const targets = React.useMemo(
        () => visibleMachineServerIds.map((serverId) => ({ serverId })),
        [visibleMachineServerIds],
    );
    return useMachinePresenceSnapshot(
        readMachines,
        readSnapshot,
        targets,
        areSelectedHomesConnectionMachineFactsEqual, undefined, undefined, inventorySelection,
    );
}

export function useConnectionHealth() {
    const { theme } = useUnistyles();
    const socketStatus = useSocketStatus();
    const endpointConnectivity = useEndpointConnectivity();
    const syncError = useSyncError();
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

    const visibleMachineServerIds = React.useMemo(() => {
        const selection = getEffectiveServerSelectionFromRawSettings({
            activeServerId: activeServerSnapshot.serverId,
            availableServerIds: listServerProfileScopeIds(serverProfiles),
            settings: normalizeServerSelectionSettingsForProfileScopeIds({
                serverSelectionGroups,
                serverSelectionActiveTargetKind,
                serverSelectionActiveTargetId,
            }, serverProfiles),
        });
        return selection.serverIds.length > 0
            ? selection.serverIds
            : (activeServerSnapshot.serverId ? [activeServerSnapshot.serverId] : []);
    }, [
        activeServerSnapshot.serverId,
        serverProfiles,
        serverSelectionActiveTargetId,
        serverSelectionActiveTargetKind,
        serverSelectionGroups,
    ]);

    const machineFacts = useSelectedHomesConnectionMachineFacts(activeServerSnapshot.serverId, visibleMachineServerIds);
    const activeSyncError = React.useMemo(() => {
        return selectSyncErrorForServer(syncError, activeServerSnapshot.serverId);
    }, [activeServerSnapshot.serverId, syncError]);

    const health = React.useMemo(() => {
        return resolveConnectionHealth({
            socketStatus: socketStatus.status,
            endpointStatus: endpointConnectivity.status,
            endpointReason: endpointConnectivity.reason,
            hasSyncError: Boolean(activeSyncError),
            syncErrorKind: activeSyncError?.kind,
            machineGroups: machineFacts.machineGroups,
        });
    }, [
        machineFacts.machineGroups,
        activeSyncError,
        endpointConnectivity.reason,
        endpointConnectivity.status,
        socketStatus.status,
    ]);

    const presentation = React.useMemo(() => {
        return resolveConnectionHealthPresentation(health, {
            connected: theme.colors.status.connected,
            connecting: theme.colors.status.connecting,
            actionRequired: theme.colors.status.actionRequired,
            disconnected: theme.colors.status.disconnected,
            error: theme.colors.status.error,
            default: theme.colors.status.default,
        });
    }, [health, theme.colors.status]);

    return {
        ...health,
        ...presentation,
        primaryMachineLabel: machineFacts.primaryMachineLabel,
        endpointStatus: endpointConnectivity.status,
    };
}

type AppliedHomeMachineFacts = Readonly<{
    machineCount: number;
    onlineCount: number;
    unknownCount: number;
    readyCount: number;
    primaryMachineLabel: string | null;
}>;

function areAppliedHomeMachineFactsEqual(left: AppliedHomeMachineFacts, right: AppliedHomeMachineFacts): boolean {
    return left.machineCount === right.machineCount && left.onlineCount === right.onlineCount
        && left.unknownCount === right.unknownCount && left.readyCount === right.readyCount
        && left.primaryMachineLabel === right.primaryMachineLabel;
}

function readPrimaryMachineLabel(machine: Machine | undefined): string | null {
    const metadata = machine?.metadata && typeof machine.metadata === 'object'
        ? machine.metadata as { displayName?: unknown; host?: unknown }
        : null;
    const displayName = typeof metadata?.displayName === 'string' ? metadata.displayName.trim() : '';
    if (displayName) return displayName;
    const host = typeof metadata?.host === 'string' ? metadata.host.trim() : '';
    return host || machine?.id || null;
}

/**
 * What the always-mounted health chrome shows of the applied Home's Machines: counts and one name.
 * A daemon heartbeat rewrites the Machine row (activity time, daemon state) without changing any of
 * them, so the facts are projected once per source change and republished only when one differs.
 */
function useAppliedHomeMachineFacts(serverId: string, accountScope: ServerAccountScope | null): AppliedHomeMachineFacts {
    const readMachines = React.useCallback((): readonly Machine[] => {
        const state = getStorage().getState();
        const machines = resolveServerScopedMachines<Machine>({
            serverId,
            activeServerId: serverId,
            get activeMachines() { return Object.values(state.machines); },
            machineListByServerId: state.machineListByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId,
        }, captureServerProfileScopeResolver());
        return machines ?? [];
    }, [serverId]);
    const readSnapshot = React.useMemo(() => {
        // The applied Home's list status is presented separately by its transport owner.
        const read = createConnectionMachineFactsReader(() => [{ machines: readMachines(), accountScope, status: 'idle' }], true);
        return (nowMs: number, changed?: ReadonlySet<Machine>, inputs?: readonly unknown[],
            replacement?: PresenceInventoryReplacement<Machine>): AppliedHomeMachineFacts => {
            const { machineGroups: [group], primaryMachineLabel } = read(nowMs, changed, inputs, replacement);
            return {
                machineCount: group?.machineCount ?? 0, onlineCount: group?.onlineCount ?? 0,
                unknownCount: group?.unknownCount ?? 0, readyCount: group?.readyCount ?? 0, primaryMachineLabel,
            };
        };
    }, [accountScope, readMachines]);
    const targets = React.useMemo(() => [{ serverId }], [serverId]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, areAppliedHomeMachineFactsEqual,
        undefined, undefined, inventorySelection);
}

/**
 * Active-Home-only health for always-mounted shell chrome. Unlike the
 * selection-wide hook above, this does not derive health from staged focus or
 * Home-view selection settings; it reads the applied Home's scoped projection.
 */
export function useActiveHomeConnectionHealth() {
    const { theme } = useUnistyles();
    const socketStatus = useSocketStatus();
    const endpointConnectivity = useEndpointConnectivity();
    const syncError = useSyncError();
    const subscribeAppliedServer = React.useCallback(
        (listener: () => void) => subscribeAppliedActiveServer(() => listener()),
        [],
    );
    const appliedServerSnapshot = React.useSyncExternalStore(
        subscribeAppliedServer,
        getAppliedActiveServerSnapshot,
        getAppliedActiveServerSnapshot,
    );
    const appliedServerId = appliedServerSnapshot.serverId;
    const { binding } = useServerCredentialAccountScopeBinding(appliedServerId);
    const accountScope = binding?.isCurrent() ? binding.scope : null;
    const machineFacts = useAppliedHomeMachineFacts(appliedServerId, accountScope);
    const machineListStatus = useMachineListStatusForServer(appliedServerId);
    const subscribeAppliedRuntime = React.useCallback(
        (listener: () => void) => subscribeAppliedActiveServerRuntimeAvailability(() => listener()),
        [],
    );
    const appliedServerRuntimeAvailable = React.useSyncExternalStore(
        subscribeAppliedRuntime,
        isAppliedActiveServerRuntimeAvailable,
        isAppliedActiveServerRuntimeAvailable,
    );
    const isAppliedHomeTransitioning = !appliedServerRuntimeAvailable;
    const unappliedReason = useStorage(() => isAppliedHomeTransitioning ? readUnappliedHomeEndpoint(appliedServerSnapshot).reason : null,
        { homeAdmission: true });
    const unappliedStatus = unappliedReason === null ? 'connecting' : 'offline';
    const activeSyncError = React.useMemo(() => (
        selectSyncErrorForServer(syncError, appliedServerId)
    ), [appliedServerId, syncError]);

    const health = React.useMemo(() => resolveConnectionHealth({
        // Socket and endpoint status are singleton transport projections. The
        // connection manager's runtime-availability fact is the authority for
        // whether they can be attributed to the applied Home.
        socketStatus: isAppliedHomeTransitioning ? 'connecting' : socketStatus.status,
        endpointStatus: isAppliedHomeTransitioning ? unappliedStatus : endpointConnectivity.status,
        endpointReason: isAppliedHomeTransitioning ? unappliedReason : endpointConnectivity.reason,
        hasSyncError: Boolean(activeSyncError),
        syncErrorKind: activeSyncError?.kind,
        machineGroups: [{
            ...(machineListStatus === 'loading' || machineListStatus === 'signedOut'
                ? {
                    machineCount: null,
                    onlineCount: null,
                }
                : {
                    machineCount: machineFacts.machineCount,
                    onlineCount: machineFacts.onlineCount,
                    unknownCount: machineFacts.unknownCount,
                    readyCount: machineFacts.readyCount,
                }),
            status: machineListStatus,
        }],
    }), [
        activeSyncError,
        endpointConnectivity.reason,
        endpointConnectivity.status,
        isAppliedHomeTransitioning,
        unappliedReason,
        unappliedStatus,
        machineListStatus,
        machineFacts,
        socketStatus.status,
    ]);
    const presentation = React.useMemo(() => resolveConnectionHealthPresentation(health, {
        connected: theme.colors.status.connected,
        connecting: theme.colors.status.connecting,
        actionRequired: theme.colors.status.actionRequired,
        disconnected: theme.colors.status.disconnected,
        error: theme.colors.status.error,
        default: theme.colors.status.default,
    }), [health, theme.colors.status]);

    return {
        ...health,
        ...presentation,
        primaryMachineLabel: machineFacts.primaryMachineLabel,
        endpointStatus: isAppliedHomeTransitioning ? unappliedStatus : endpointConnectivity.status,
        nextRetryAt: isAppliedHomeTransitioning ? null : endpointConnectivity.nextRetryAt,
    };
}
