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
import { selectSyncErrorForServer } from '@/sync/runtime/connectivity/syncErrorScope';
import {
    getStorage,
    useMachineListStatusForServer,
    useEndpointConnectivity,
    useSocketStatus,
    useSyncError,
} from '@/sync/domains/state/storage';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    subscribeAppliedActiveServer,
    subscribeAppliedActiveServerRuntimeAvailability,
} from '@/sync/runtime/orchestration/connectionManager';
import { useHomeViewSelectionSettings } from '@/hooks/server/useHomeViewSelectionSettings';
import { partitionMachineFleetPresence, resolveMachineFleetPresence, type MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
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

function resolveObservedMachinePresence(machines: readonly Machine[], scope: MachineReachabilityScope | null | undefined, nowMs: number) {
    return partitionMachineFleetPresence(machines, machine => resolveMachineFleetPresence(scope, machine, nowMs));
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
    const readSnapshot = React.useCallback((nowMs: number): SelectedHomesConnectionMachineFacts => {
        const groups = readGroupInventories();
        const byId = new Map<string, Machine>();
        const machineGroups: ConnectionHealthMachineGroupSummary[] = groups.map((group) => {
            if (group.status === 'loading' || group.status === 'signedOut') {
                return {
                    machineCount: null,
                    onlineCount: null,
                    status: group.status,
                };
            }
            const presence = resolveObservedMachinePresence(group.machines, group.accountScope, nowMs);
            const current = [...presence.online, ...presence.offline, ...presence.unknown];
            for (const machine of current) {
                byId.set(machine.id, machine);
            }
            return {
                machineCount: current.length,
                onlineCount: presence.online.length,
                unknownCount: presence.unknown.length,
                readyCount: presence.online.filter((machine) => (
                    isMachineSelectableForFleet(group.accountScope, machine, nowMs)
                    && isMachineReadyForConnectionHealth(machine)
                )).length,
                status: group.status,
            };
        });
        const primaryMachineLabel = byId.size === 1 ? readPrimaryMachineLabel([...byId.values()][0]) : null;
        return { machineGroups, primaryMachineLabel };
    }, [readGroupInventories]);
    const targets = React.useMemo(
        () => visibleMachineServerIds.map((serverId) => ({ serverId })),
        [visibleMachineServerIds],
    );
    return useMachinePresenceSnapshot(
        readMachines,
        readSnapshot,
        targets,
        areSelectedHomesConnectionMachineFactsEqual,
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
    const published = React.useRef<AppliedHomeMachineFacts | null>(null);
    const readSnapshot = React.useCallback((nowMs: number): AppliedHomeMachineFacts => {
        const presence = resolveObservedMachinePresence(readMachines(), accountScope, nowMs);
        const current = [...presence.online, ...presence.offline, ...presence.unknown];
        const next: AppliedHomeMachineFacts = {
            machineCount: current.length,
            onlineCount: presence.online.length,
            unknownCount: presence.unknown.length,
            readyCount: presence.online.filter(machine => isMachineSelectableForFleet(accountScope, machine, nowMs)
                && isMachineReadyForConnectionHealth(machine)).length,
            primaryMachineLabel: current.length === 1 ? readPrimaryMachineLabel(current[0]) : null,
        };
        if (published.current === null || !areAppliedHomeMachineFactsEqual(published.current, next)) published.current = next;
        return published.current;
    }, [accountScope, readMachines]);
    const targets = React.useMemo(() => [{ serverId }], [serverId]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets);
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
    const activeSyncError = React.useMemo(() => (
        selectSyncErrorForServer(syncError, appliedServerId)
    ), [appliedServerId, syncError]);

    const health = React.useMemo(() => resolveConnectionHealth({
        // Socket and endpoint status are singleton transport projections. The
        // connection manager's runtime-availability fact is the authority for
        // whether they can be attributed to the applied Home.
        socketStatus: isAppliedHomeTransitioning ? 'connecting' : socketStatus.status,
        endpointStatus: isAppliedHomeTransitioning ? 'connecting' : endpointConnectivity.status,
        endpointReason: isAppliedHomeTransitioning ? null : endpointConnectivity.reason,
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
        endpointStatus: isAppliedHomeTransitioning ? 'connecting' : endpointConnectivity.status,
        nextRetryAt: isAppliedHomeTransitioning ? null : endpointConnectivity.nextRetryAt,
    };
}
