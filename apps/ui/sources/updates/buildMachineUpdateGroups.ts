import type { MachinePresetUpdateFacts } from '@/components/machines/setup/useMachinePresetUpdates';
import { isStoreUpdateActionable, readStoreUpdateMachineIds, type StoreUpdateEntry, type StoreUpdatesView } from '@/components/store/updates/storeUpdatesModel';
import type { MachineAgentUpdateFact } from '@/agents/machineAgents/useMachineAgents';
import { buildMachineUpdateFactsRequest } from '@/capabilities/requests';
import { getInstallablesRegistryEntries, type InstallableDepDataLike } from '@/capabilities/installablesRegistry';
import type { MachineCapabilitiesSnapshot } from '@/hooks/server/useMachineCapabilitiesCache';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import type { MachineCliUpdateFact } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { MachineFleetPresence } from '@/sync/domains/machines/reachability/machineReachability';

import { buildAgentCliUpdateItem, buildInstallableUpdateItem, buildProbeFailedItem } from './items/buildMachineUpdateItems';
import type { UpdateItem } from './items/updateItem';
import { readCapabilityResultData } from './machineCapabilitySnapshots';
import { observeMachineUpdateRun, type useMachineUpdateRuns } from './machineUpdateRuns';
import { buildRemoteMachineUpdateFacts, buildRemoteMachineUpdateItem, hasRemoteMachineUpdateItems, remoteCliUpdateItemId, type HomeGuestCliFacts } from './remoteCliUpdateItems';
import { readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';

export type UpdatesGroup = Readonly<{
    id: string;
    kind: 'app' | 'thisComputer' | 'machine';
    /** The machine's display name (case preserved); `null` for this app. */
    machineName: string | null;
    machineId: string | null;
    managedMachineRef?: Machine['managedMachineRef'];
    online: boolean | null;
    /** Connectivity membership is separate from permission to execute an update. */
    fleetPresence?: MachineFleetPresence;
    executionEligible?: boolean;
    lastCliUpdateSignature?: string;
    /** When the machine was last seen (its own `activeAt`); `null` for this app and this computer. */
    lastSeenAt: number | null;
    items: readonly UpdateItem[];
    /** Shared Store items; placement is reported by the installed-item owner. */
    storeItems?: readonly StoreUpdateEntry[];
    appsAndTools?: MachineAppsAndTools;
}>;

export type MachineAppsAndTools = Readonly<{
    summary: Readonly<{ count: number; partial: boolean }>;
    items: readonly UpdateItem[];
    presets: MachinePresetUpdateFacts['updates'];
}>;

type InstallableEntry = ReturnType<typeof getInstallablesRegistryEntries>[number];

/** Helper installables with a latest-version check of their own (pinned runtimes follow the CLI). */
export function readUpdatableInstallables(): readonly InstallableEntry[] {
    return getInstallablesRegistryEntries().filter((entry) => entry.shouldPrefetchLatestVersion({}));
}

type MachineUpdateItemInputs = Readonly<{
    thisMachineId: string | null;
    thisComputerItem: UpdateItem | null;
    runs: ReturnType<typeof useMachineUpdateRuns>;
    machineAgents: ReadonlyMap<string, readonly MachineAgentUpdateFact[]>;
    snapshots: ReadonlyMap<string, MachineCapabilitiesSnapshot | null>;
    /** The Home these machines belong to; absent while its answer has not arrived. */
    home?: HomeGuestCliFacts | null;
    installables?: readonly InstallableEntry[];
}>;

type MachineTools = Pick<MachineUpdateItemInputs, 'runs' | 'machineAgents'> & Readonly<{
    installables: readonly InstallableEntry[];
}>;

function appendMachineTools(
    rows: UpdateItem[], machineId: string, online: boolean | null, snapshot: MachineCapabilitiesSnapshot | null, tools: MachineTools,
): void {
    for (const agent of tools.machineAgents.get(machineId) ?? []) {
        if (agent.state === 'unknown') {
            // The inventory has no known facts for this agent: "Couldn't check", never "up to date".
            rows.push(buildProbeFailedItem({
                machineId,
                subject: { kind: 'agent-cli', agentId: agent.agentId },
                title: agent.title,
                online,
            }));
            continue;
        }
        const row = buildAgentCliUpdateItem({
            machineId,
            agent,
            online,
            task: observeMachineUpdateRun(tools.runs, `${machineId}:agent:${agent.agentId}`),
        });
        if (row) rows.push(row);
    }
    for (const entry of tools.installables) {
        if (isProbeFailed(snapshot, entry.capabilityId)) {
            // Same for a helper: a failed check is listed as "Couldn't check", it never vanishes.
            rows.push(buildProbeFailedItem({
                machineId,
                subject: { kind: 'installable', key: entry.key },
                title: entry.title,
                online,
            }));
            continue;
        }
        const row = buildInstallableUpdateItem({
            machineId,
            installableKey: entry.key,
            title: entry.title,
            online,
            data: readCapabilityResultData(snapshot, entry.capabilityId) as InstallableDepDataLike | null,
            task: observeMachineUpdateRun(tools.runs, `${machineId}:installable:${entry.key}`),
        });
        if (row) rows.push(row);
    }
}

type MachineUpdateGroupInputs = MachineUpdateItemInputs & Readonly<{
    storeUpdates?: StoreUpdatesView;
    storeInventoryPartial?: boolean;
    agentInventoryChecked?: ReadonlySet<string>;
    presetUpdates?: ReadonlyMap<string, MachinePresetUpdateFacts>;
    /** These Machines already belong to the calling surface's enrolled collection. */
    enrolledOnly?: boolean;
    accountScope: ServerAccountScope | null;
    machines: readonly Machine[];
}>;

/** The closed Updates chrome consumes item and coverage facts without presentation groups. */
export function buildMachineUpdateSummaryFacts(params: MachineUpdateItemInputs & Readonly<{
    appItem: UpdateItem;
    machineFacts: readonly MachineCliUpdateFact[];
}>): Readonly<{ items: readonly UpdateItem[]; uncheckedMachineCount: number }> {
    const tools = { runs: params.runs, machineAgents: params.machineAgents,
        installables: params.installables ?? readUpdatableInstallables() };
    const requestedIds = readRequestedProbeIds();
    const { thisMachineId, thisComputerItem, snapshots } = params;
    const items = [params.appItem];
    let uncheckedMachineCount = 0;
    if (thisComputerItem) items.push(thisComputerItem);
    if (thisMachineId) {
        const snapshot = snapshots.get(thisMachineId) ?? null;
        appendMachineTools(items, thisMachineId, true, snapshot, tools);
        if (isUncheckedMachine(true, snapshot, requestedIds)) uncheckedMachineCount += 1;
    }
    for (const machine of params.machineFacts) {
        if (machine.id === thisMachineId || !hasRemoteMachineUpdateItems(machine.metadataPresent, machine.fleetPresence)) continue;
        const snapshot = snapshots.get(machine.id) ?? null;
        const { cliItem, executionOnline } = buildRemoteMachineUpdateItem(machine, params.runs.get(remoteCliUpdateItemId(machine.id)), snapshot, params.home);
        items.push(cliItem);
        appendMachineTools(items, machine.id, executionOnline, snapshot, tools);
        if (isUncheckedMachine(executionOnline, snapshot, requestedIds)) uncheckedMachineCount += 1;
    }
    return { items, uncheckedMachineCount };
}

/** Names, group order, Store placement and check times belong to open Updates detail. */
export function buildMachineUpdateGroups(params: MachineUpdateGroupInputs): Readonly<{
    groups: UpdatesGroup[];
    uncheckedMachineCount: number;
    /** The newest answer to the update-facts request on any machine; `null` when none is cached. */
    checkedAt: number | null;
}> {
    const tools = { runs: params.runs, machineAgents: params.machineAgents,
        installables: params.installables ?? readUpdatableInstallables() };
    const requestedIds = readRequestedProbeIds();
    let uncheckedMachineCount = 0;
    let checkedAt: number | null = null;
    const appendToolsAndCheckTimes = (items: UpdateItem[], machineId: string, executionOnline: boolean | null) => {
        const snapshot = params.snapshots.get(machineId) ?? null;
        appendMachineTools(items, machineId, executionOnline, snapshot, tools);
        if (isUncheckedMachine(executionOnline, snapshot, requestedIds)) uncheckedMachineCount += 1;
        for (const id of requestedIds) {
            const answeredAt = readProbe(snapshot, id)?.checkedAt;
            if (typeof answeredAt === 'number' && answeredAt > (checkedAt ?? 0)) checkedAt = answeredAt;
        }
    };
    const groups: UpdatesGroup[] = [];
    const machineId = params.thisMachineId;
    if (machineId || params.thisComputerItem) {
        const own = params.machines.find((machine) => machine.id === machineId);
        const items = params.thisComputerItem ? [params.thisComputerItem] : [];
        if (machineId) appendToolsAndCheckTimes(items, machineId, true);
        groups.push({
            id: 'thisComputer',
            kind: 'thisComputer',
            // Without a name this group is titled "This computer", so absence stays absent.
            machineName: readDisplayedMachineName(own),
            machineId,
            managedMachineRef: own?.managedMachineRef,
            online: true,
            lastSeenAt: null,
            items,
        });
    }
    const remotes = buildRemoteMachineUpdateFacts(params.machines, machineId, params.runs, params.snapshots, params.accountScope, params.home, params.enrolledOnly);
    for (const remote of remotes) {
        const id = remote.machine.id;
        const activeAt = readMachineActivity(remote.machine).activeAt;
        const items = [remote.cliItem];
        appendToolsAndCheckTimes(items, id, remote.executionOnline);
        groups.push({
            id: `machine:${id}`,
            kind: 'machine',
            machineName: remote.name,
            machineId: id,
            managedMachineRef: remote.machine.managedMachineRef,
            online: remote.online,
            fleetPresence: remote.fleetPresence,
            executionEligible: remote.executionOnline === true,
            lastCliUpdateSignature: remote.lastUpdateSignature,
            lastSeenAt: typeof activeAt === 'number' && activeAt > 0 ? activeAt : null,
            items,
        });
    }
    const byMachine = new Map<string, StoreUpdateEntry[]>();
    for (const section of params.storeUpdates?.sections ?? []) {
        for (const item of section.entries) {
            for (const id of readStoreUpdateMachineIds(item)) {
                const entries = byMachine.get(id);
                if (entries) entries.push(item); else byMachine.set(id, [item]);
            }
        }
    }
    for (let index = 0; index < groups.length; index++) {
        const group = groups[index]!;
        if (!group.machineId) continue;
        const id = group.machineId;
        const storeItems = byMachine.get(id) ?? [];
        if (!params.enrolledOnly) {
            if (params.storeUpdates) groups[index] = { ...group, storeItems };
            continue;
        }
        const pendingStoreCount = storeItems.filter(item =>
            (item.row.kind === 'app' || item.row.kind === 'plugin') && isStoreUpdateActionable(item)).length;
        const nativeItems = group.items.filter(item => item.subject.kind === 'agent-cli' || item.subject.kind === 'installable');
        const items = nativeItems.filter(item => {
            const state = item.lastKnownState ?? item.state;
            return state === 'available' || state === 'required' || state === 'failed' || state === 'running' || state === 'ready';
        });
        const preset = params.presetUpdates?.get(id);
        const presets = preset?.updates ?? [];
        const partial = params.storeInventoryPartial === true || params.storeUpdates?.unreadMachineIds?.has(id) === true
            || !params.agentInventoryChecked?.has(id) || preset?.partial !== false
            || !nativeItems.every(item => {
                const state = item.lastKnownState ?? item.state;
                return state !== 'unknown' && state !== 'checking' && state !== 'offline';
            })
            || !tools.installables.every(entry => readProbe(params.snapshots.get(id) ?? null, entry.capabilityId)?.ok === true);
        groups[index] = {
            ...group,
            ...(params.storeUpdates ? { storeItems } : {}),
            appsAndTools: {
                summary: { count: items.length + pendingStoreCount + presets.length, partial },
                items,
                presets,
            },
        };
    }
    return { groups, uncheckedMachineCount, checkedAt };
}

type SnapshotResults = MachineCapabilitiesSnapshot['response']['results'];

function readProbe(snapshot: MachineCapabilitiesSnapshot | null, capabilityId: string): SnapshotResults[keyof SnapshotResults] | undefined {
    return snapshot?.response.results[capabilityId as keyof SnapshotResults];
}

function isProbeFailed(snapshot: MachineCapabilitiesSnapshot | null, capabilityId: string): boolean {
    const probe = readProbe(snapshot, capabilityId);
    return probe != null && !probe.ok;
}

function readRequestedProbeIds(): readonly string[] {
    return [...new Set((buildMachineUpdateFactsRequest().requests ?? []).map(request => request.id))];
}

/** A missing answer is unchecked. An answered failure is classified by the item owner. */
function isUncheckedMachine(
    executionOnline: boolean | null, snapshot: MachineCapabilitiesSnapshot | null, capabilityIds: readonly string[],
): boolean {
    return executionOnline === true && !capabilityIds.every(id => readProbe(snapshot, id) != null);
}
