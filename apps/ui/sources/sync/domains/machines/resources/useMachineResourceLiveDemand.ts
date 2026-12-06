import * as React from 'react';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { resolveServerScopedMachineInventoryKeys } from '@/sync/domains/machines/resolveServerScopedMachines';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { readMachineInventoryReplacement } from '@/sync/store/domains/machines';
import type { StorageState } from '@/sync/store/types';
import { resolveServerScopedMachine, serverScopedMachineSubscription } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useMachineDaemonReadIdentities } from '../useMachineDaemonReadTarget';
import { machineResourceStore } from './machineResourceStore';
import type { MachineResourceKey, MachineVitalsView } from './machineRpc';
import { readMachineMonitoringMode } from './useMachineMonitoringMode';

const NO_MACHINE_RESOURCE_KEYS: readonly MachineResourceKey[] = [];

type Demand = Readonly<{ binding: NonNullable<ReturnType<typeof useMachineDaemonReadIdentities>[number]['accountBinding']>; release(): void }>;

/**
 * Mounted visible surfaces own demand; passive row readers never start an RPC. A machine whose monitoring is
 * Off is never demanded: Off is the person's choice, so no surface asks it to read while it holds.
 */
export function useMachineResourceLiveDemand(machineKeys: readonly MachineResourceKey[], options: Readonly<{ detail: MachineVitalsView; enabled?: boolean }>): void {
    const enabledKeys = options.enabled === false ? NO_MACHINE_RESOURCE_KEYS : machineKeys;
    const off = useMachinesMonitoringOff(enabledKeys);
    const identityInputs = React.useMemo(() =>
        enabledKeys.map((input, index) => ({ ...input, enabled: !off[index] })), [enabledKeys, off]);
    const identities = useMachineDaemonReadIdentities(identityInputs);
    const versionsKey = React.useMemo(() => JSON.stringify(identities.map((target, index) => ({ ...target.key,
        daemonStateVersion: enabledKeys[index]?.daemonStateVersion }))), [identities, enabledKeys]);
    // One demand per machine. A machine that comes or goes changes only its own demand, so its neighbours
    // keep their held read and watch instead of releasing and re-reading with the whole fleet.
    const demands = React.useRef(new Map<string, Demand>());

    React.useEffect(() => {
        for (const input of JSON.parse(versionsKey) as MachineResourceKey[]) {
            if (input.expectedAccountId) machineResourceStore.daemonStateChanged(input, input.daemonStateVersion);
        }
    }, [versionsKey]);

    React.useEffect(() => {
        const wanted = new Map(identities.filter(target => target.enabled).map(target => [JSON.stringify([target.key, options.detail]), target] as const));
        for (const [key, demand] of demands.current) {
            if (wanted.get(key)?.accountBinding === demand.binding) continue;
            demand.release();
            demands.current.delete(key);
        }
        for (const [key, target] of wanted) {
            if (demands.current.has(key)) continue;
            const binding = target.accountBinding!;
            const release = machineResourceStore.demand({ ...target.key, view: options.detail });
            const retirement = binding.onRetire(release);
            demands.current.set(key, { binding, release: () => { retirement.dispose(); release(); } });
        }
    }, [identities, options.detail]);

    React.useEffect(() => () => {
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
    const activeTracker = props.enabled === false ? null : tracker;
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
function createMonitoringSelector(machineKeys: readonly MachineResourceKey[], activeServerId: string) {
    const resolveScopeId = captureServerProfileScopeResolver();
    type Group = { targetId: string; indices: Map<string, number[]>; inputs?: readonly unknown[] };
    const homes = new Map<string, Group>();
    for (const [index, key] of machineKeys.entries()) {
        const targetId = key.serverId?.trim() || activeServerId;
        const homeId = resolveScopeId(targetId);
        let group = homes.get(homeId);
        if (!group) homes.set(homeId, group = { targetId, indices: new Map() });
        const machineId = key.machineId.trim();
        const indices = group.indices.get(machineId);
        if (indices) indices.push(index);
        else group.indices.set(machineId, [index]);
    }
    const metadata: unknown[] = [];
    let off: readonly boolean[] = machineKeys.map(() => false);
    let previousRecords: StorageState['machineRecordsByServerId'] | undefined;
    let previousLists: StorageState['machineListByServerId'] | undefined;
    let previousStatuses: StorageState['machineListStatusByServerId'] | undefined;
    let previousActive: StorageState['machines'] | undefined;
    return (state: StorageState): readonly boolean[] => {
        if (homes.size === 0) return off;
        const { machineRecordsByServerId: records, machineListByServerId: lists, machineListStatusByServerId: statuses, machines } = state;
        if (records === previousRecords && lists === previousLists && statuses === previousStatuses && machines === previousActive) return off;
        const receipt = previousRecords && statuses === previousStatuses
            ? readMachineInventoryReplacement(records, previousRecords) : undefined;
        previousRecords = records;
        previousLists = lists;
        previousStatuses = statuses;
        previousActive = machines;
        let next: boolean[] | undefined;
        for (const group of homes.values()) {
            const keys = resolveServerScopedMachineInventoryKeys({ serverId: group.targetId, machineListByServerId: lists }, resolveScopeId);
            const inputs: unknown[] = keys.flatMap(key => [lists[key], records[key], statuses[key]]);
            if (areServerProfileIdentifiersEquivalent(group.targetId, activeServerId, resolveScopeId)) inputs.push(machines);
            const before = group.inputs;
            if (before && inputs.length === before.length && inputs.every((entry, index) => entry === before[index])) continue;
            group.inputs = inputs;
            const changedIds = receipt && before && areServerProfileIdentifiersEquivalent(group.targetId, receipt.serverId, resolveScopeId)
                ? receipt.machineIds : group.indices.keys();
            for (const id of changedIds) {
                const indices = group.indices.get(id);
                if (!indices) continue;
                const value = resolveServerScopedMachine(state, group.targetId, id)?.metadata ?? null;
                if (metadata[indices[0]!] === value) continue;
                const isOff = readMachineMonitoringMode(value) === 'off';
                for (const index of indices) {
                    metadata[index] = value;
                    if (off[index] === isOff) continue;
                    next ??= off.slice();
                    next[index] = isOff;
                }
            }
        }
        if (next) off = next;
        return off;
    };
}

function useMachinesMonitoringOff(machineKeys: readonly MachineResourceKey[]): readonly boolean[] {
    const active = useActiveServerSnapshot(machineKeys.length > 0);
    const profiles = useServerProfilesGeneration(machineKeys.length > 0);
    const subscription = React.useMemo(() => machineKeys.length > 0
        ? serverScopedMachineSubscription(machineKeys.map(key => key.machineId)) : {}, [machineKeys]);
    const select = React.useMemo(() => createMonitoringSelector(machineKeys, active.serverId),
        [machineKeys, active.serverId, profiles]);
    return useStorage(select, subscription);
}
