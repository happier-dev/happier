import * as React from 'react';
import { LocalServiceMachineSummaryV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHomeMachineReachability, type HomeMachineAvailability, type HomeMachineOutage } from '@/sync/domains/machines/reachability/useHomeMachineReachability';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveMachineDaemonReadServerId } from '@/sync/domains/machines/useMachineDaemonReadTarget';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { storage } from '@/sync/domains/state/storageStore';
import { subscribeMachineField } from '@/sync/store/machineFieldSubscription';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { getLocalServiceInventoryState, subscribeLocalServiceInventoryStore } from '@/sync/domains/local/services/inventory/sharedStore';
import { selectLocalServiceInventoryPresentationRows } from '@/sync/domains/local/services/inventory/store';
import { getLocalServiceLauncherState, subscribeLocalServiceLauncherStore,
    type LocalServiceLauncherStoreKeyInput } from '@/sync/domains/local/services/launch/sharedStore';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch/store';
import { buildLocalServiceRows, selectLocalServiceRunningCount, type ServiceRowStatus } from '@/sync/domains/local/services/serviceRow';
import { readLocalServiceDiagnostics } from '@/sync/domains/local/services/presentation';
import { resolveLocalServicesGlanceRows, type LocalServicesGlanceRow } from './glanceModels';

export type AppLocalServicesDegradedFact = Readonly<{ kind: 'machineOutage'; machineId: string; outage: HomeMachineOutage }>
    | Readonly<{ kind: 'unavailable'; machineId: string; machineName: string; reasonCode: string }>;
export type AppLocalServicesGlanceState = Readonly<{
    kind: 'loading' | 'ready';
    scope: 'app';
    rows: readonly (LocalServicesGlanceRow & Readonly<{ machineId: string; machineName: string; status: ServiceRowStatus }>)[];
    runningCount: number;
    degraded: readonly AppLocalServicesDegradedFact[];
    /** Machines whose services were read: with none, an empty list is not known to be empty. */
    listedMachineCount: number;
    machineAvailability?: HomeMachineAvailability;
}>;

type MachineFeed = Readonly<{ machineId: string;
    inventory: ReturnType<typeof getLocalServiceInventoryState>;
    launcher: ReturnType<typeof getLocalServiceLauncherState> | null }>;

/** Visible Home demand borrows the Services owners' exact Machine subscriptions and retained states. */
export function useAppLocalServicesGlance(inputServerId: string, showsServices = true): AppLocalServicesGlanceState {
    const serverId = resolveMachineDaemonReadServerId(inputServerId);
    const presented = useLayoutPresentationActive();
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const { machines, availability } = useHomeMachineReachability({ serverId });
    const onlineIds = machines.filter(machine => machine.presence.reachability === 'reachable').map(machine => machine.id);
    const onlineIdsKey = onlineIds.join('\u0000');
    const onlineIdsRef = React.useRef(onlineIds);
    onlineIdsRef.current = onlineIds;
    const keys = React.useMemo<readonly LocalServiceLauncherStoreKeyInput[]>(() => binding
        ? onlineIdsRef.current.map(machineId => ({ machineId, serverId, scope: 'machine',
            accountId: binding.accountId, credentialKey: binding.credentialKey })) : [], [binding, onlineIdsKey, serverId]);
    const needsLauncher = React.useCallback((key: LocalServiceLauncherStoreKeyInput, inventory: MachineFeed['inventory']) => {
        if (!showsServices) return false;
        if (inventory.summary?.state === 'ready' && inventory.summary.runningCount > 0) return true;
        // The pushed Machine summary also counts workers with no native inventory row.
        const machine = resolveServerScopedMachine(storage.getState(), key.serverId, key.machineId);
        const summary = LocalServiceMachineSummaryV1Schema.safeParse(machine?.daemonState?.localServices);
        return summary.success && summary.data.state === 'ready' && summary.data.runningCount > 0;
    }, [showsServices]);
    const project = React.useCallback((feeds: readonly MachineFeed[]): AppLocalServicesGlanceState => {
        const rows: AppLocalServicesGlanceState['rows'][number][] = [];
        const degraded: AppLocalServicesDegradedFact[] = [];
        let pending = availability.kind === 'loading';
        let runningCount = 0;
        let listedMachineCount = 0;
        const feedsByMachine = new Map(feeds.map(feed => [feed.machineId, feed]));
        for (const { id: machineId, presence, outage } of machines) {
            const machineName = presence.name ?? machineId;
            if (outage) {
                degraded.push({ kind: 'machineOutage', machineId, outage });
                continue;
            }
            const feed = feedsByMachine.get(machineId);
            if (!feed) {
                if (presence.reachability === 'unknown' || resolution.kind === 'resolving' || resolution.kind === 'bound' && !binding) pending = true;
                else degraded.push({ kind: 'unavailable', machineId, machineName, reasonCode: 'unavailable' });
                continue;
            }
            const services = buildLocalServiceRows({ inventoryRows: selectLocalServiceInventoryPresentationRows(feed.inventory),
                launchTargets: feed.launcher ? selectLocalServiceLaunchTargets(feed.launcher) : [], sessionId: null, scope: 'machine' });
            const projected = resolveLocalServicesGlanceRows(services, 'machine');
            for (let rowIndex = 0; rowIndex < projected.length; rowIndex++) {
                const row = projected[rowIndex]!;
                rows.push({ ...row, id: JSON.stringify([machineId, row.id]), machineId, machineName,
                    status: services[rowIndex]!.status });
            }
            runningCount += selectLocalServiceRunningCount(services);
            const inventoryRefused = feed.inventory.refreshState === 'error' || feed.inventory.refreshState === 'unavailable';
            const launcherRefused = feed.launcher?.refreshStatus === 'error';
            if (inventoryRefused) {
                const diagnostics = readLocalServiceDiagnostics(feed.inventory.diagnostics);
                const reason = diagnostics.find(item => item.severity === 'error') ?? diagnostics[0];
                degraded.push({ kind: 'unavailable', machineId, machineName, reasonCode: reason?.code ?? 'unavailable' });
            } else if (launcherRefused) {
                degraded.push({ kind: 'unavailable', machineId, machineName, reasonCode: feed.launcher.refreshError ?? 'unavailable' });
            } else if (feed.inventory.generatedAt !== null) {
                listedMachineCount += 1;
            }
            if ((!inventoryRefused && feed.inventory.generatedAt === null)
                || (!launcherRefused && feed.launcher?.updatedAt === null)) pending = true;
        }
        return { kind: pending && rows.length === 0 ? 'loading' : 'ready', scope: 'app', rows, runningCount, degraded, listedMachineCount,
            machineAvailability: availability };
    }, [availability, binding, machines, resolution.kind]);
    // Retain the view before React observes it; inventory cursors and unrelated listeners
    // remain available in the canonical stores without scheduling an equal Home view.
    const snapshot = React.useRef<Readonly<{
        feeds: readonly MachineFeed[];
        project: typeof project;
        state: AppLocalServicesGlanceState;
    }> | null>(null);
    const getSnapshot = React.useCallback(() => {
        const feeds = binding?.isCurrent() ? keys.map(key => {
            const inventory = getLocalServiceInventoryState(key);
            return { machineId: key.machineId, inventory, launcher: needsLauncher(key, inventory) ? getLocalServiceLauncherState(key) : null };
        }) : [];
        const previous = snapshot.current;
        if (previous?.project === project && feeds.length === previous.feeds.length && feeds.every((feed, index) => {
            const old = previous.feeds[index];
            return old && feed.machineId === old.machineId && feed.inventory === old.inventory && feed.launcher === old.launcher;
        })) return previous.state;
        const state = retainDeep(previous?.state, project(feeds));
        snapshot.current = { feeds, project, state };
        return state;
    }, [binding, keys, needsLauncher, project]);
    const subscribe = React.useCallback((notify: () => void) => {
        if (!presented || !binding?.isCurrent()) return () => {};
        const releases = keys.map(key => {
            let releaseLauncher: (() => void) | undefined;
            const changed = () => {
                const inventory = getLocalServiceInventoryState(key);
                if (needsLauncher(key, inventory)) {
                    if (!releaseLauncher) releaseLauncher = subscribeLocalServiceLauncherStore(key, notify);
                } else if (releaseLauncher) {
                    releaseLauncher();
                    releaseLauncher = undefined;
                }
                notify();
            };
            const releaseInventory = subscribeLocalServiceInventoryStore(key, changed);
            const releaseMachine = showsServices ? subscribeMachineField(storage, {
                serverId, machineId: key.machineId, section: 'daemonState', field: 'localServices',
            }, () => {
                if (binding.isCurrent() && Boolean(releaseLauncher) !== needsLauncher(key, getLocalServiceInventoryState(key))) changed();
            }) : undefined;
            changed();
            return () => { releaseInventory(); releaseMachine?.(); releaseLauncher?.(); };
        });
        const release = () => { for (const dispose of releases) dispose(); };
        const retirement = binding.onRetire(() => { release(); notify(); });
        return () => { retirement.dispose(); release(); };
    }, [binding, keys, needsLauncher, presented, serverId, showsServices]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
