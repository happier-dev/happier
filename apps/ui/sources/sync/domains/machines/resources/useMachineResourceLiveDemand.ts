import * as React from 'react';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { createExactWidgetViewportTracker, useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { resolveServerScopedMachineInventoryKeys } from '@/sync/domains/machines/resolveServerScopedMachines';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { readMachineInventoryChange } from '@/sync/store/domains/machines';
import type { StorageState } from '@/sync/store/types';
import { resolveServerScopedMachine, serverScopedMachineSubscription } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { useMachineDaemonReadIdentities } from '../useMachineDaemonReadTarget';
import { machineResourceStore } from './machineResourceStore';
import type { MachineResourceKey, MachineVitalsView } from './machineRpc';
import { readMachineMonitoringMode } from './useMachineMonitoringMode';
import { fireAndForget } from '@/utils/system/fireAndForget';

const NO_MACHINE_RESOURCE_KEYS: readonly MachineResourceKey[] = [];

type Demand = Readonly<{ binding: NonNullable<ReturnType<typeof useMachineDaemonReadIdentities>[number]['accountBinding']>; release(): void }>;
type ReadIdentity = ReturnType<typeof useMachineDaemonReadIdentities>[number];
type Target = { key: string; identity: ReadIdentity; binding: Demand['binding']; indices: number[] };

function areResourceKeysEqual(
    left: readonly MachineResourceKey[],
    right: readonly MachineResourceKey[],
    includeDaemonStateVersion: boolean,
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
        const a = left[index]!;
        const b = right[index]!;
        if (a.machineId !== b.machineId
            || (a.serverId ?? null) !== (b.serverId ?? null)
            || (a.expectedAccountId ?? null) !== (b.expectedAccountId ?? null)
            || (includeDaemonStateVersion && a.daemonStateVersion !== b.daemonStateVersion)) {
            return false;
        }
    }
    return true;
}

/**
 * Mounted visible surfaces own demand; passive row readers never start an RPC. A machine whose monitoring is
 * Off is never demanded: Off is the person's choice, so no surface asks it to read while it holds.
 */
export function useMachineResourceLiveDemand(machineKeys: readonly MachineResourceKey[], options: Readonly<{
    detail: MachineVitalsView;
    enabled?: boolean;
    /** Read once per mounted target instead of subscribing to live samples. */
    acquisition?: 'live' | 'once';
}>): void {
    const rawEnabledKeys = options.enabled === false ? NO_MACHINE_RESOURCE_KEYS : machineKeys;
    const stableEnabledKeysRef = React.useRef<readonly MachineResourceKey[]>(NO_MACHINE_RESOURCE_KEYS);
    const enabledKeys = areResourceKeysEqual(stableEnabledKeysRef.current, rawEnabledKeys, true)
        ? stableEnabledKeysRef.current
        : (stableEnabledKeysRef.current = rawEnabledKeys);
    const stableMonitoringKeysRef = React.useRef<readonly MachineResourceKey[]>(NO_MACHINE_RESOURCE_KEYS);
    const monitoringKeys = areResourceKeysEqual(stableMonitoringKeysRef.current, enabledKeys, false)
        ? stableMonitoringKeysRef.current
        : (stableMonitoringKeysRef.current = enabledKeys);
    const monitoring = useMonitoringTargets(monitoringKeys);
    const identities = useMachineDaemonReadIdentities(monitoringKeys);
    const [versions] = React.useState(() => ({ current: new WeakMap<(typeof identities)[number], number | null | undefined>() }));
    const demandKeys = React.useMemo(() => new WeakMap<ReadIdentity, string>(), [options.detail, options.acquisition]);
    const projection = React.useRef<{ monitoring: typeof monitoring; targets: Map<string, Target> } | null>(null);
    // One demand per Machine. Roster changes keep surviving reads and watches.
    const [demands] = React.useState(() => ({ current: new Map<string, Demand>() }));

    React.useEffect(() => {
        for (const [index, identity] of identities.entries()) {
            const version = enabledKeys[index]?.daemonStateVersion;
            if (!identity.key.expectedAccountId || (versions.current.has(identity) && versions.current.get(identity) === version)) continue;
            versions.current.set(identity, version);
            machineResourceStore.daemonStateChanged(identity.key, version);
        }
    }, [identities, enabledKeys]);

    React.useEffect(() => {
        monitoring.configure(monitoringKeys);
        const previous = projection.current;
        const changed = new Set<Target>();
        const targets = new Map<string, Target>();
        const targetsByIndex = new Map<number, Target>();
        for (const [index, identity] of identities.entries()) {
            if (!identity.enabled || !identity.accountBinding) continue;
            let key = demandKeys.get(identity);
            if (key === undefined) {
                key = JSON.stringify([identity.key, options.detail, options.acquisition ?? 'live']);
                demandKeys.set(identity, key);
            }
            let target = targets.get(key);
            if (!target) {
                target = { key, identity, binding: identity.accountBinding, indices: [] };
                targets.set(key, target);
                const old = previous?.targets.get(key);
                if (previous?.monitoring !== monitoring || old?.identity !== identity || old.indices.length !== 1) changed.add(target);
            } else {
                // Aliases can affect whether this exact demand has any eligible input.
                changed.add(target);
            }
            target.indices.push(index);
            targetsByIndex.set(index, target);
        }
        projection.current = { monitoring, targets };
        const held = demands.current;
        for (const [key, demand] of held) {
            if (targets.get(key)?.binding === demand.binding) continue;
            demand.release();
            held.delete(key);
        }
        if (targets.size === 0) return;
        const reconcile = (target: Target) => {
            const { key, binding } = target;
            const existing = held.get(key);
            if (target.indices.every(monitoring.isOff)) {
                if (existing) {
                    existing.release();
                    held.delete(key);
                }
                return;
            }
            if (existing) return;
            let release: (() => void) | undefined;
            let retired = false;
            const retirement = binding.onRetire(() => {
                retired = true;
                release?.();
                held.delete(key);
            });
            if (retired) return;
            if (options.acquisition === 'once') {
                fireAndForget(machineResourceStore.read({ ...target.identity.key, view: options.detail }));
            } else {
                release = machineResourceStore.demand({ ...target.identity.key, view: options.detail });
            }
            held.set(key, { binding, release: () => { retirement.dispose(); release?.(); } });
        };
        monitoring.read(storage.getState(), index => {
            const target = targetsByIndex.get(index);
            if (target) changed.add(target);
        });
        for (const target of changed) reconcile(target);
        // A mode change borrows this presentation's credential decision and touches only its demand.
        return monitoring.subscribe(state => monitoring.read(state, index => {
            const target = targetsByIndex.get(index);
            if (target) reconcile(target);
        }));
    }, [demandKeys, identities, monitoring, monitoringKeys, options.detail, options.acquisition]);

    React.useEffect(() => () => {
        projection.current = null;
        for (const demand of demands.current.values()) demand.release();
        demands.current.clear();
    }, []);
}

/**
 * The same demand as a leaf: a page or list that owns demand renders this instead of calling the hook,
 * so the presentation and host-viewed facts the demand follows (a retained tab hiding, the window
 * losing focus) re-render this leaf alone, never the surface's rows, header or dashboard.
 */
type MachineResourceLiveDemandProps = Readonly<{
    machineKeys: readonly MachineResourceKey[];
    detail: MachineVitalsView;
    enabled?: boolean;
    /** A list meter follows the physical scroll host instead of the list's retained mounts. */
    viewportRef?: React.RefObject<unknown>;
    /** A prebuilding list may request readings only within the visible window. */
    visibleViewportOnly?: boolean;
    /** Keep the meter mounted and pass the incumbent measurement callback to its physical layout. */
    children?: (measure: () => void) => React.ReactNode;
}>;

export function MachineResourceLiveDemand(props: MachineResourceLiveDemandProps): React.ReactElement | null {
    if (props.enabled === false && !props.children) return null;
    return props.viewportRef
        ? React.createElement(MeasuredMachineResourceLiveDemand, { ...props, viewportRef: props.viewportRef })
        : React.createElement(PresentedMachineResourceLiveDemand, props);
}

function MeasuredMachineResourceLiveDemand(props: MachineResourceLiveDemandProps & Readonly<{ viewportRef: React.RefObject<unknown> }>) {
    const tracker = useOptionalPluginUiScrollActivityTracker();
    const activeTracker = React.useMemo(() => {
        if (props.enabled === false || !tracker) return null;
        return props.visibleViewportOnly ? createExactWidgetViewportTracker(tracker) : tracker;
    }, [props.enabled, props.visibleViewportOnly, tracker]);
    const { near, measure } = useMeasuredNearViewport(activeTracker, props.viewportRef, true,
        activeTracker ? JSON.stringify(props.machineKeys) : '');
    return React.createElement(React.Fragment, null,
        near && props.enabled !== false ? React.createElement(PresentedMachineResourceLiveDemand, props) : null,
        props.children?.(measure));
}

function PresentedMachineResourceLiveDemand(props: MachineResourceLiveDemandProps): null {
    useMachineResourceLiveDemand(props.machineKeys, { detail: props.detail, ...(props.enabled === undefined ? {} : { enabled: props.enabled }) });
    return null;
}

/** Hold the monitoring mode by mounted Home and Machine. A stable inventory publication
 * carries the exact rows; only a Home whose inventory or settlement moved needs reconciliation.
 */
function createMonitoringSelector(activeServerId: string) {
    const resolveScopeId = captureServerProfileScopeResolver();
    type Entry = { indices: number[]; metadata: unknown; off: boolean };
    type Group = { targetId: string; entries: Map<string, Entry>; inputs?: readonly unknown[] };
    let homes = new Map<string, Group>();
    let byIndex: Entry[] = [];
    let configuredKeys: readonly MachineResourceKey[] | undefined;
    let subscription = serverScopedMachineSubscription([]);
    let previousRecords: StorageState['machineRecordsByServerId'] | undefined;
    let previousStatuses: StorageState['machineListStatusByServerId'] | undefined;
    let previousLists: StorageState['machineListByServerId'] | undefined;
    let previousActive: StorageState['machines'] | undefined;
    const pending = new Map<Group, Set<string>>();
    function configure(machineKeys: readonly MachineResourceKey[]) {
        if (machineKeys === configuredKeys) return;
        configuredKeys = machineKeys;
        const nextHomes = new Map<string, Group>();
        const nextByIndex: Entry[] = [];
        pending.clear();
        for (const [index, key] of machineKeys.entries()) {
            const targetId = key.serverId?.trim() || activeServerId;
            const homeId = resolveScopeId(targetId);
            let group = nextHomes.get(homeId);
            const previous = homes.get(homeId);
            if (!group) nextHomes.set(homeId, group = { targetId, entries: new Map(), inputs: previous?.inputs });
            const id = key.machineId.trim();
            let entry = group.entries.get(id);
            if (!entry) {
                const held = previous?.entries.get(id);
                entry = { indices: [], metadata: held?.metadata, off: held?.off ?? false };
                group.entries.set(id, entry);
                if (!held) {
                    let ids = pending.get(group);
                    if (!ids) pending.set(group, ids = new Set());
                    ids.add(id);
                }
            }
            entry.indices.push(index);
            nextByIndex[index] = entry;
        }
        homes = nextHomes;
        byIndex = nextByIndex;
        subscription = serverScopedMachineSubscription(machineKeys.map(key => key.machineId));
    }
    function read(state: StorageState, onChange?: (index: number) => void): void {
        const { machineRecordsByServerId: records, machineListByServerId: lists, machineListStatusByServerId: statuses, machines } = state;
        if (pending.size === 0 && records === previousRecords && lists === previousLists
            && statuses === previousStatuses && machines === previousActive) return;
        const change = previousRecords && statuses === previousStatuses
            ? readMachineInventoryChange(records, previousRecords) : undefined;
        previousRecords = records;
        previousStatuses = statuses;
        previousLists = lists;
        previousActive = machines;
        for (const [homeId, group] of homes) {
            const keys = resolveServerScopedMachineInventoryKeys({ serverId: group.targetId, machineListByServerId: lists }, resolveScopeId);
            const inputs: unknown[] = keys.flatMap(key => [lists[key], records[key], statuses[key]]);
            if (areServerProfileIdentifiersEquivalent(group.targetId, activeServerId, resolveScopeId)) inputs.push(machines);
            const before = group.inputs;
            const stable = before && inputs.length === before.length && inputs.every((entry, index) => entry === before[index]);
            group.inputs = inputs;
            const visit = (id: string) => {
                const entry = group.entries.get(id);
                if (!entry) return;
                const metadata = resolveServerScopedMachine(state, group.targetId, id)?.metadata ?? null;
                if (entry.metadata === metadata) return;
                entry.metadata = metadata;
                const off = readMachineMonitoringMode(metadata) === 'off';
                if (entry.off === off) return;
                entry.off = off;
                for (const index of entry.indices) onChange?.(index);
            };
            const added = pending.get(group);
            if (stable) {
                added?.forEach(visit);
            } else if (before && change && homeId === resolveScopeId(change.serverId)) {
                change.machineIds.forEach(visit);
                added?.forEach(id => { if (!change.machineIds.has(id)) visit(id); });
            } else {
                group.entries.forEach((_entry, id) => visit(id));
            }
        }
        pending.clear();
    }
    return {
        configure,
        read,
        isOff: (index: number) => byIndex[index]?.off ?? false,
        subscribe: (listener: (state: StorageState) => void) => storage.subscribe(listener, subscription),
    };
}

function useMonitoringTargets(machineKeys: readonly MachineResourceKey[]) {
    const active = useActiveServerSnapshot(machineKeys.length > 0);
    const profiles = useServerProfilesGeneration(machineKeys.length > 0);
    return React.useMemo(() => {
        void profiles;
        return createMonitoringSelector(active.serverId);
    }, [active.serverId, profiles]);
}
