import * as React from 'react';
import type { CliUpdateFacts } from '@happier-dev/protocol/machines/cliUpdateFacts';

import { getStorage } from '@/sync/domains/state/storage';
import { subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveServerScopedMachines, resolveServerScopedMachineInventory, resolveServerScopedMachineInventoryKeys, selectMachineInventoryRowsById } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver, subscribeServerProfiles, type ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { selectVisibleMachineInventory } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import {
    createMachineFleetPresenceCounts,
    readMachineRequestReachabilityObservation,
    resolveMachineReachability,
    resolveMachineFleetPresence,
    type MachineFleetPresence,
    subscribeMachineRequestReachability,
} from '@/sync/domains/machines/reachability/machineReachability';
import { getMachineDisplayName, isMachineOnline, readMachineStatusNextRefreshAtMs, type MachinePresenceCounts } from '@/utils/sessions/machineUtils';
import { reconcileStableRows } from '@/hooks/session/reconcileStableRows';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import { readMachineActivity, subscribeMachineActivity } from '@/sync/domains/machines/machineActivity';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { readMachineInventoryReplacement } from '@/sync/store/domains/machines';
import { machineInventoryPresentation } from '@/sync/store/machineInventoryPresentation';

/**
 * What a pane header says about the machine a tab runs on ("~/happier on MacBook Pro", "MacBook Pro is
 * offline"): its name, its home folder for `~` paths, and whether it is reachable. Primitives only, so
 * a heartbeat that does not flip presence re-renders nothing.
 *
 * `reachability` is the existing session reachability vocabulary: `unknown` when the machine record
 * is not visible from here (a shared Session), which callers must not present as offline.
 */
export type MachinePresenceSummary = Readonly<{
    /** Selected recipient-safe lifecycle and heartbeat facts; UI presentation never reclassifies native power. */
    nativeState?: import('@happier-dev/protocol/machines/managed/managedMachineV1').ManagedMachineInputRuntimeV1['state'];
    nativeReady?: boolean | null;
    /** The Home's word on what accepted input does to this computer while it sleeps; null when it says none. */
    asleepWake?: import('@happier-dev/protocol/machines/managed/managedMachineV1').ManagedAsleepWakeV1 | null;
    presenceOnline?: boolean | null;
    name: string | null;
    /** The name as a sentence uses it ("Reading it from {machine}"): "this machine" while its details load or are locked. */
    sentenceName?: string | null;
    homeDir: string | null;
    reachability: SessionMachineReachability;
    /** Distinguishes a retained unobserved row from a shared Session's invisible Machine. */
    machineIsKnown?: boolean;
    /** The offline machine's last heartbeat ("last seen 09:12"); null for live or unknown presence. */
    lastSeenAt?: number | null;
}>;

const EMPTY_MACHINE_PRESENCE_SUMMARY: MachinePresenceSummary = Object.freeze({
    name: null,
    sentenceName: null,
    homeDir: null,
    reachability: 'unknown',
    lastSeenAt: null,
    machineIsKnown: false,
    nativeState: null,
    nativeReady: null,
    asleepWake: null,
    presenceOnline: null,
});

function projectMachinePresenceSummaryRow(
    store: ReturnType<typeof getStorage>,
    targetServerId: string | null,
    scope: ReturnType<typeof useMachinePresenceScope>,
    machine: Machine | null,
    previous: MachinePresenceSummary | undefined,
    nowMs: number,
    resolveScopeId: ProfileScopeResolver,
): MachinePresenceSummary {
    const inventory = machine && targetServerId
        ? machineInventoryPresentation(store).home(store.getState(), targetServerId, 'name') : null;
    const name = machine ? getMachineDisplayName(machine, inventory ?? []).trim() || null : null;
    const sentenceName = machine ? getMachineSentenceName(machine, name ?? undefined) : null;
    const homeDir = machine?.metadata?.homeDir?.trim() || null;
    const reachability = machine ? resolveMachineReachability(scope, machine, nowMs, resolveScopeId) : 'unknown';
    const machineIsKnown = Boolean(machine);
    const activeAt = machine ? readMachineActivity(machine).activeAt : null;
    const nativeState = machine?.managedInputRuntime?.state ?? null;
    const nativeReady = machine?.managedInputRuntime?.nativeReady ?? null;
    const asleepWake = machine?.managedInputRuntime?.asleepWake ?? null;
    const presenceOnline = machine ? isMachineOnline(machine, nowMs) : null;
    const lastSeenAt = reachability === 'unreachable' && machine && presenceOnline === false
        && typeof activeAt === 'number' && activeAt > 0
        ? activeAt : null;
    return previous && previous.name === name && previous.sentenceName === sentenceName && previous.homeDir === homeDir
        && previous.reachability === reachability && previous.lastSeenAt === lastSeenAt && previous.machineIsKnown === machineIsKnown
        && previous.nativeState === nativeState && previous.nativeReady === nativeReady && previous.asleepWake === asleepWake && previous.presenceOnline === presenceOnline
        ? previous : { name, sentenceName, homeDir, reachability, lastSeenAt, machineIsKnown, nativeState, nativeReady, asleepWake, presenceOnline };
}

export function createMachinePresenceSummarySource(
    store: ReturnType<typeof getStorage>,
    targetServerId: string | null,
    machineId: string,
    scope: ReturnType<typeof useMachinePresenceScope>,
) {
    let inventory: readonly Machine[] | null | undefined;
    let selected: readonly (Machine | null)[] = [null];
    const ids = [machineId] as const;
    const readMachines = (resolveScopeId: ProfileScopeResolver = captureServerProfileScopeResolver()) => {
        const state = store.getState();
        const activeServerId = getActiveServerSnapshot().serverId;
        const serverId = targetServerId || activeServerId;
        if (!serverId) return [state.machines[machineId] ?? null];
        const machines = resolveServerScopedMachines({
            serverId, activeServerId,
            get activeMachines() { return Object.values(state.machines); },
            machineListByServerId: state.machineListByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId,
        }, resolveScopeId);
        if (machines !== inventory) {
            inventory = machines;
            selected = selectMachineInventoryRowsById(machines, ids);
        }
        return selected;
    };
    const project = createOrderedPresenceProjection(
        readMachines,
        [] as readonly MachinePresenceSummary[],
        (machine, previous, nowMs, resolveScopeId): MachinePresenceSummary =>
            projectMachinePresenceSummaryRow(store, targetServerId, scope, machine, previous, nowMs, resolveScopeId),
    );
    const readSnapshot = (...args: Parameters<typeof project>): MachinePresenceSummary => project(...args)[0] ?? EMPTY_MACHINE_PRESENCE_SUMMARY;
    return createMachinePresenceSnapshotSource(
        readMachines,
        readSnapshot,
        [{ serverId: targetServerId, machineIds: ids }],
        undefined,
        undefined,
        undefined,
        undefined,
        rawInventorySelection,
    );
}

type SharedSummarySource = Readonly<{ source: ReturnType<typeof createMachinePresenceSummarySource> }> & { mounted: number };
/**
 * Single-Machine presence summary is a pure function of `(Home, Machine, Account scope)`.
 * Table rows, cells, demand hooks and panels on the same Machine share one attachment and one
 * derivation per tick; an entry lives only while at least one consumer is mounted.
 */
const sharedSummarySources = new Map<string, SharedSummarySource>();

export function useMachinePresenceSummary(
    serverId: string | null | undefined,
    machineId: string | null | undefined,
    suppliedLifetime?: ServerAccountScopeLifetime | null,
    /** A caller reading only some facts: an equal summary keeps its identity and wakes nothing. */
    areEqual?: (left: MachinePresenceSummary, right: MachinePresenceSummary) => boolean,
): MachinePresenceSummary {
    const store = getStorage();
    const trimmedMachineId = machineId?.trim() ?? '';
    const hasMachine = trimmedMachineId.length > 0;
    const targetServerId = serverId?.trim() || getActiveServerSnapshot().serverId;
    const scope = useMachinePresenceScope(hasMachine ? targetServerId : null, hasMachine ? suppliedLifetime : null);
    const key = hasMachine
        ? `${targetServerId ?? ''}\u0000${trimmedMachineId}\u0000${scope ? serverAccountScopeKeySuffix(scope) : ''}`
        : '';
    const entry = React.useMemo(() => {
        if (!hasMachine) return null;
        const existing = sharedSummarySources.get(key);
        if (existing) return existing;
        const created: SharedSummarySource = {
            source: createMachinePresenceSummarySource(store, targetServerId, trimmedMachineId, scope),
            mounted: 0,
        };
        sharedSummarySources.set(key, created);
        return created;
        // `scope` and `targetServerId`/`trimmedMachineId` are identified by `key`; equal scopes share one derivation.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasMachine, key, store]);
    React.useEffect(() => {
        if (!entry) return;
        entry.mounted += 1;
        if (!sharedSummarySources.has(key)) sharedSummarySources.set(key, entry);
        return () => {
            entry.mounted -= 1;
            if (entry.mounted === 0 && sharedSummarySources.get(key) === entry) sharedSummarySources.delete(key);
        };
    }, [entry, key]);
    const held = React.useRef<{ key: string; value: MachinePresenceSummary } | null>(null);
    const subscribe = entry ? entry.source.subscribe : subscribeToNoMembership;
    const getSnapshot = React.useCallback(() => {
        if (!entry) return EMPTY_MACHINE_PRESENCE_SUMMARY;
        const next = entry.source.getSnapshot();
        if (!areEqual) return next;
        const previous = held.current;
        if (previous && previous.key === key && (previous.value === next || areEqual(previous.value, next))) {
            return previous.value;
        }
        held.current = { key, value: next };
        return next;
    }, [areEqual, entry, key]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** All-machines daemon reads share the same pushed presence lifecycle. */
export function useMachinePresenceSummaries(
    serverId: string | null | undefined,
    machineIds: readonly string[],
    suppliedLifetime?: ServerAccountScopeLifetime | null,
    areEqual?: (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) => boolean,
): readonly MachinePresenceSummary[] {
    const store = getStorage();
    const targetServerId = serverId?.trim() || getActiveServerSnapshot().serverId;
    const idsKey = JSON.stringify(machineIds);
    const ids = React.useMemo(() => (JSON.parse(idsKey) as string[]).map(id => id.trim()), [idsKey]);
    // Blank slots keep their position in the returned summaries without demanding a Home credential or inventory.
    const hasMachine = ids.some(Boolean);
    const scope = useMachinePresenceScope(hasMachine ? targetServerId : null, hasMachine ? suppliedLifetime : null);
    const cached = React.useRef<readonly MachinePresenceSummary[]>([]);
    const readMachines = React.useMemo(() => {
        let inventory: readonly Machine[] | null | undefined;
        let selected: readonly (Machine | null)[] = [];
        return (resolveScopeId: ProfileScopeResolver = captureServerProfileScopeResolver()) => {
            if (!hasMachine) return ids.map(() => null);
            const state = store.getState();
            const activeServerId = getActiveServerSnapshot().serverId;
            const serverId = targetServerId || activeServerId;
            if (!serverId) return ids.map(id => id ? state.machines[id] ?? null : null);
            const machines = resolveServerScopedMachines({
                serverId, activeServerId,
                get activeMachines() { return Object.values(state.machines); },
                machineListByServerId: state.machineListByServerId,
                machineListStatusByServerId: state.machineListStatusByServerId,
            }, resolveScopeId);
            // Subscription reconciliation and the summary consume the same selected rows.
            if (machines !== inventory) {
                inventory = machines;
                selected = selectMachineInventoryRowsById(machines, ids);
            }
            return selected;
        };
    }, [store, targetServerId, ids, hasMachine]);
    const readSnapshot = React.useMemo(() => createOrderedPresenceProjection(
        readMachines, cached.current, (machine, previous, nowMs, resolveScopeId): MachinePresenceSummary =>
            projectMachinePresenceSummaryRow(store, targetServerId, scope, machine, previous, nowMs, resolveScopeId),
    ), [readMachines, scope, store, targetServerId]);
    const publish = React.useCallback((...args: Parameters<typeof readSnapshot>) =>
        cached.current = readSnapshot(...args), [readSnapshot]);
    const targets = React.useMemo(() => [{ serverId: targetServerId, machineIds: ids }], [targetServerId, ids]);
    return useMachinePresenceSnapshot(readMachines, publish, targets, areEqual, undefined, undefined, rawInventorySelection);
}

type PresenceMachine = Parameters<typeof isMachineOnline>[0];
type ChangedActivityRows<Row extends PresenceMachine = PresenceMachine> = ReadonlySet<Row>;

export type PresenceInventoryReplacement<Row> = Readonly<{
    serverId: string;
    previousByRow: ReadonlyMap<Row, Row>;
}>;

type PresenceRowSelection<Row> = Readonly<{
    fromInventory?: (machine: Machine) => Row;
    selectAttachedRows?: (serverId: string, machineIds: Iterable<string>) => Iterable<Row>;
}>;

export const rawInventorySelection: PresenceRowSelection<Machine> = { fromInventory: machine => machine };

/**
 * Ordered caller output, indexed once per membership. Duplicate caller slots
 * share a Machine input but keep their output positions.
 */
export function createOrderedPresenceProjection<T>(
    readMachines: (resolveScopeId: ProfileScopeResolver) => readonly (Machine | null)[],
    initial: readonly T[],
    project: (machine: Machine | null, previous: T | undefined, nowMs: number, resolveScopeId: ProfileScopeResolver,
        changed: ChangedActivityRows<Machine> | undefined, index: number) => T,
) {
    let output = initial;
    const slots = new Map<Machine, number[]>();
    return (nowMs: number, changed?: ChangedActivityRows<Machine>, _inputs?: readonly unknown[],
        replacement?: PresenceInventoryReplacement<Machine>) => {
        const resolve = captureServerProfileScopeResolver();
        if (changed) {
            let next: T[] | undefined;
            for (const machine of changed) {
                const previous = replacement?.previousByRow.get(machine) ?? machine;
                const indices = slots.get(previous);
                if (!indices) continue;
                if (previous !== machine) {
                    slots.delete(previous);
                    slots.set(machine, indices);
                }
                for (const index of indices) {
                    const value = project(machine, output[index], nowMs, resolve, changed, index);
                    if (value === output[index]) continue;
                    next ??= output.slice();
                    next[index] = value;
                }
            }
            if (next) output = next;
        } else {
            slots.clear();
            const next = readMachines(resolve).map((machine, index) => {
                if (machine) {
                    const indices = slots.get(machine);
                    if (indices) indices.push(index);
                    else slots.set(machine, [index]);
                }
                return project(machine, output[index], nowMs, resolve, undefined, index);
            });
            if (next.length !== output.length || next.some((value, index) => value !== output[index])) output = next;
        }
        return output;
    };
}

/** Share ordered projection and raw-row replacement with consumers of per-Machine facts. */
export function useOrderedMachinePresence<T>(
    readMachines: (resolveScopeId?: ProfileScopeResolver) => readonly (Machine | null)[],
    targets: readonly MachinePresenceTarget[],
    projectRow: Parameters<typeof createOrderedPresenceProjection<T>>[2],
): readonly T[] {
    const held = React.useRef<readonly T[]>([]);
    const readSnapshot = React.useMemo(() => createOrderedPresenceProjection(readMachines, held.current, projectRow),
        [readMachines, projectRow]);
    const read = React.useCallback((...args: Parameters<typeof readSnapshot>) =>
        held.current = readSnapshot(...args), [readSnapshot]);
    return useMachinePresenceSnapshot(readMachines, read, targets, undefined, undefined, undefined, rawInventorySelection);
}

type ReadPresenceSnapshot<Row, Inputs, Value> = (nowMs: number, changedActivity?: ReadonlySet<Row>,
    demandedInputs?: Inputs, replacement?: PresenceInventoryReplacement<Row>) => Value;

type ReadDemandedPresenceInputs<Row, Inputs> = (nowMs: number, changedActivity: ReadonlySet<Row> | undefined,
    previous: Inputs | undefined, replacement?: PresenceInventoryReplacement<Row>) => Inputs;

function createFleetPresenceRowReader(scope: ReturnType<typeof useMachinePresenceScope>) {
    type Row = Parameters<typeof resolveMachineFleetPresence>[1] & Parameters<typeof isMachineSelectableForFleet>[1];
    const rows = new WeakMap<Row, Readonly<{
        activity: ReturnType<typeof readMachineActivity>;
        requestFailed: boolean;
        scopeId: string;
        deadline: number | null;
        presence: MachineFleetPresence;
        executionEligible: boolean;
    }>>();
    return (machine: Row, nowMs: number, resolveScopeId: ProfileScopeResolver, changedActivity?: ChangedActivityRows) => {
        const previous = rows.get(machine);
        const beforeExpiry = previous && (previous.deadline === null || nowMs < previous.deadline);
        if (beforeExpiry && changedActivity && !changedActivity.has(machine)) return previous;
        const activity = readMachineActivity(machine);
        const scopeId = resolveScopeId(scope?.serverId);
        const requestFailed = readMachineRequestReachabilityObservation(scope, machine.id, undefined, resolveScopeId)?.outcome === 'failed';
        if (beforeExpiry && previous.activity === activity && previous.scopeId === scopeId
            && previous.requestFailed === requestFailed) return previous;
        const presence = resolveMachineFleetPresence(scope, machine, nowMs, resolveScopeId);
        const next = {
            activity,
            requestFailed,
            scopeId,
            deadline: readMachineStatusNextRefreshAtMs(machine, nowMs),
            presence,
            executionEligible: isMachineSelectableForFleet(scope, machine, nowMs, resolveScopeId, presence.reachability),
        };
        rows.set(machine, next);
        return next;
    };
}

/** The active map is only enumerated on a new inventory, even when many clocks advance. */
function createVisiblePresenceInventoryReader(store: ReturnType<typeof getStorage>, targetServerId: string | null) {
    let records: ReturnType<typeof store.getState>['machines'] | undefined;
    let activeRows: readonly Machine[] = [];
    return (resolveScopeId: ProfileScopeResolver = captureServerProfileScopeResolver()) => {
        const state = store.getState();
        const readActive = () => {
            if (records !== state.machines) {
                records = state.machines;
                activeRows = Object.values(state.machines);
            }
            return activeRows;
        };
        const machines = targetServerId ? resolveServerScopedMachines({
            serverId: targetServerId,
            activeServerId: getActiveServerSnapshot().serverId,
            get activeMachines() { return readActive(); },
            machineListByServerId: state.machineListByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId,
        }, resolveScopeId) ?? [] : readActive();
        return selectVisibleMachineInventory(machines);
    };
}

export type MachineCliUpdateFact = Readonly<{
    id: string;
    metadataPresent: boolean;
    platform: string | null;
    happyCliVersion: string | null;
    cliUpdate: CliUpdateFacts | null;
    /** What a computer that Happier made says about its installed Happier; `null` for every other computer. */
    guestCli: Readonly<{ arch: string | null; happyLibDir: string | null }> | null;
    online: boolean | null;
    fleetPresence: MachineFleetPresence;
    executionEligible: boolean;
}>;

export type MachineCliUpdateFactsSnapshot = Readonly<{
    machineIds: readonly string[];
    facts: readonly MachineCliUpdateFact[];
}>;

/** Only the machine-published CLI facts, independent of unrelated metadata or presentation. */
function projectCliUpdateFacts(facts: CliUpdateFacts | null, previous: CliUpdateFacts | null): CliUpdateFacts | null {
    if (!facts) return null;
    const lastUpdate = facts.lastUpdate;
    const previousLastUpdate = previous?.lastUpdate;
    const sameLastUpdate = lastUpdate === null ? previousLastUpdate === null
        : previousLastUpdate != null && lastUpdate.outcome === previousLastUpdate.outcome
            && lastUpdate.targetVersion === previousLastUpdate.targetVersion
            && lastUpdate.at === previousLastUpdate.at && lastUpdate.message === previousLastUpdate.message;
    if (previous && facts.currentVersion === previous.currentVersion && facts.latestVersion === previous.latestVersion
        && facts.channel === previous.channel && facts.installSource === previous.installSource
        && facts.updateCommand === previous.updateCommand && facts.canUpdateRemotely === previous.canUpdateRemotely
        && sameLastUpdate) return previous;
    return {
        currentVersion: facts.currentVersion,
        latestVersion: facts.latestVersion,
        channel: facts.channel,
        installSource: facts.installSource,
        updateCommand: facts.updateCommand,
        canUpdateRemotely: facts.canUpdateRemotely,
        lastUpdate: lastUpdate?.outcome === 'failed' ? {
            outcome: lastUpdate.outcome, targetVersion: lastUpdate.targetVersion,
            at: lastUpdate.at, message: lastUpdate.message,
        } : lastUpdate ? {
            outcome: lastUpdate.outcome, targetVersion: lastUpdate.targetVersion,
            at: lastUpdate.at, message: lastUpdate.message,
        } : null,
    };
}

/** CLI consumers observe their facts, not Machine names, heartbeat timestamps or whole rows. */
export function useMachineCliUpdateFacts(
    serverId: string | null | undefined,
    suppliedLifetime?: ServerAccountScopeLifetime | null,
): MachineCliUpdateFactsSnapshot {
    const store = getStorage();
    const targetServerId = serverId?.trim() || getActiveServerSnapshot().serverId;
    const scope = useMachinePresenceScope(targetServerId, suppliedLifetime);
    const cached = React.useRef<MachineCliUpdateFactsSnapshot>({ machineIds: [], facts: [] });
    const readMachines = React.useMemo(() => createVisiblePresenceInventoryReader(store, targetServerId), [store, targetServerId]);
    const readSnapshot = React.useMemo(() => {
        const readConnection = createFleetPresenceRowReader(scope);
        const projected = new WeakMap<Machine, Readonly<{ connection: ReturnType<typeof readConnection>; fact: MachineCliUpdateFact }>>();
        const project = createOrderedPresenceProjection(
            resolveScopeId => [...readMachines(resolveScopeId)].sort((left, right) => left.id.localeCompare(right.id)),
            cached.current.facts,
            (row, oldFact, nowMs, resolveScopeId, changedActivity): MachineCliUpdateFact => {
                // readMachines supplies only Machine rows for this projection.
                const machine = row!;
                const connection = readConnection(machine, nowMs, resolveScopeId, changedActivity);
                const retained = projected.get(machine);
                if (retained?.connection === connection) return retained.fact;
                const before = retained?.fact ?? (oldFact?.id === machine.id ? oldFact : undefined);
                const metadata = machine.metadata;
                const metadataPresent = Boolean(metadata);
                const platform = metadata?.platform ?? null;
                const happyCliVersion = metadata?.happyCliVersion || null;
                const cliUpdate = projectCliUpdateFacts(metadata?.cliUpdate ?? null, before?.cliUpdate ?? null);
                const arch = metadata?.arch ?? null, happyLibDir = metadata?.happyLibDir ?? null;
                const guestCli = !machine.managedMachineRef ? null
                    : before?.guestCli?.arch === arch && before.guestCli.happyLibDir === happyLibDir ? before.guestCli : { arch, happyLibDir };
                const presence = connection.presence;
                const fleetPresence = before?.fleetPresence.member === presence.member && before.fleetPresence.online === presence.online
                    && before.fleetPresence.reachability === presence.reachability ? before.fleetPresence : presence;
                const online = fleetPresence.online;
                const { executionEligible } = connection;
                const fact = before && before.metadataPresent === metadataPresent && before.platform === platform
                    && before.happyCliVersion === happyCliVersion && before.cliUpdate === cliUpdate && before.guestCli === guestCli && before.online === online
                    && before.fleetPresence === fleetPresence && before.executionEligible === executionEligible
                    ? before : { id: machine.id, metadataPresent, platform, happyCliVersion, cliUpdate, guestCli, online, fleetPresence, executionEligible };
                projected.set(machine, { connection, fact });
                return fact;
            },
        );
        return (...args: Parameters<typeof project>): MachineCliUpdateFactsSnapshot => {
            const previous = cached.current;
            const facts = project(...args);
            const [, changed] = args;
            if (facts !== previous.facts) {
                const idsChanged = !changed && (facts.length !== previous.machineIds.length
                    || facts.some((fact, index) => fact.id !== previous.machineIds[index]));
                cached.current = { machineIds: idsChanged ? facts.map(fact => fact.id) : previous.machineIds, facts };
            }
            return cached.current;
        };
    }, [readMachines, scope]);
    const targets = React.useMemo(() => [{ serverId: targetServerId }], [targetServerId]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, undefined, undefined, undefined, rawInventorySelection);
}

export type MachinePresenceMembership = Readonly<{
    onlineMachineIds: readonly string[];
    selectableMachineIds: readonly string[];
    /** Fleet members whose presence is unanswered (or whose Account scope is unbound): neither online nor offline. */
    unknownMachineIds: readonly string[];
    counts: MachinePresenceCounts;
}>;

function useMachinePresenceScope(
    targetServerId: string | null,
    suppliedLifetime?: ServerAccountScopeLifetime | null,
) {
    const { binding } = useServerCredentialAccountScopeBinding(suppliedLifetime === undefined ? targetServerId : null);
    const subscribeSuppliedLifetime = React.useCallback((notify: () => void) => {
        const retirement = suppliedLifetime?.onRetire(notify);
        return () => retirement?.dispose();
    }, [suppliedLifetime]);
    const readSuppliedCurrentness = React.useCallback(() => suppliedLifetime?.isCurrent() === true, [suppliedLifetime]);
    const suppliedCurrent = React.useSyncExternalStore(subscribeSuppliedLifetime, readSuppliedCurrentness, readSuppliedCurrentness);
    // A composition owner can supply its already admitted exact Account. An
    // explicit absent, retired or different-Home owner never borrows another one.
    return suppliedLifetime === undefined
        ? binding?.isCurrent() ? binding.scope : null
        : suppliedCurrent && suppliedLifetime
            && areServerProfileIdentifiersEquivalent(suppliedLifetime.scope.serverId, targetServerId)
            ? suppliedLifetime.scope : null;
}

const EMPTY_MEMBERSHIP: MachinePresenceMembership = { onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: [], counts: { online: 0, offline: 0, unknown: 0 } };
const subscribeToNoMembership = () => () => {};

function updateMembership(ids: Set<string>, id: string, member: boolean): boolean {
    if (!member) return ids.delete(id);
    if (ids.has(id)) return false;
    ids.add(id);
    return true;
}

function createMachinePresenceMembershipSource(store: ReturnType<typeof getStorage>, targetServerId: string | null,
    scope: ReturnType<typeof useMachinePresenceScope>) {
    let cached = EMPTY_MEMBERSHIP;
    const readMachines = createVisiblePresenceInventoryReader(store, targetServerId);
    const readConnection = createFleetPresenceRowReader(scope);
    // Membership holds one Home, so a replacement updates the same tally key.
    const tally = createMachineFleetPresenceCounts<string>();
    let online = new Set<string>();
    let selectable = new Set<string>();
    let unknown = new Set<string>();
    const readSnapshot = (nowMs: number, changedActivity?: ChangedActivityRows<Machine>) => {
        const resolveScopeId = captureServerProfileScopeResolver();
        const nextOnline = changedActivity ? online : new Set<string>();
        const nextSelectable = changedActivity ? selectable : new Set<string>();
        const nextUnknown = changedActivity ? unknown : new Set<string>();
        if (!changedActivity) tally.reset();
        let onlineChanged = false;
        let selectableChanged = false;
        let unknownChanged = false;
        for (const machine of changedActivity ?? readMachines(resolveScopeId)) {
            const { presence, executionEligible } = readConnection(machine, nowMs, resolveScopeId, changedActivity);
            tally.update(machine.id, presence);
            onlineChanged = updateMembership(nextOnline, machine.id, presence.online === true) || onlineChanged;
            selectableChanged = updateMembership(nextSelectable, machine.id, executionEligible) || selectableChanged;
            unknownChanged = updateMembership(nextUnknown, machine.id, presence.member && presence.online === null) || unknownChanged;
        }
        if (!changedActivity) {
            onlineChanged = nextOnline.size !== online.size || cached.onlineMachineIds.some(id => !nextOnline.has(id));
            selectableChanged = nextSelectable.size !== selectable.size || cached.selectableMachineIds.some(id => !nextSelectable.has(id));
            unknownChanged = nextUnknown.size !== unknown.size || cached.unknownMachineIds.some(id => !nextUnknown.has(id));
            online = nextOnline;
            selectable = nextSelectable;
            unknown = nextUnknown;
        }
        const counts = retainShallow(cached.counts, tally.read());
        if (onlineChanged || selectableChanged || unknownChanged || counts !== cached.counts) {
            cached = {
                onlineMachineIds: onlineChanged ? [...online].sort((left, right) => left.localeCompare(right)) : cached.onlineMachineIds,
                selectableMachineIds: selectableChanged ? [...selectable].sort((left, right) => left.localeCompare(right)) : cached.selectableMachineIds,
                unknownMachineIds: unknownChanged ? [...unknown].sort((left, right) => left.localeCompare(right)) : cached.unknownMachineIds,
                counts,
            };
        }
        return cached;
    };
    return createMachinePresenceSnapshotSource(readMachines, readSnapshot, [{ serverId: targetServerId }],
        undefined, undefined, undefined, undefined, rawInventorySelection);
}

type SharedMembershipSource = Readonly<{ source: ReturnType<typeof createMachinePresenceMembershipSource> }> & { mounted: number };
/**
 * Membership is a pure function of the Home inventory and its exact Account scope, and app-shell owners
 * (rail, runtimes, plugin projection, drafts) mount it together. One derivation per Home/Account scope
 * serves every mounted consumer; an entry lives while one is mounted.
 */
const sharedMembershipSources = new Map<string, SharedMembershipSource>();

const readEmptyMembership = () => EMPTY_MEMBERSHIP;
const EMPTY_MEMBERSHIP_SOURCE = Object.freeze({
    subscribe: subscribeToNoMembership,
    getSnapshot: readEmptyMembership,
});

function useMachinePresenceMembershipSource(
    serverId: string | null,
    suppliedLifetime?: ServerAccountScopeLifetime | null,
    enabled = true,
) {
    const store = getStorage();
    const targetServerId = enabled ? (serverId?.trim() || getActiveServerSnapshot().serverId) : null;
    const scope = useMachinePresenceScope(targetServerId, enabled ? suppliedLifetime : null);
    const key = enabled ? `${targetServerId ?? ''}\u0000${scope ? serverAccountScopeKeySuffix(scope) : ''}` : '';
    const entry = React.useMemo(() => {
        if (!enabled) return null;
        const existing = sharedMembershipSources.get(key);
        if (existing) return existing;
        const created: SharedMembershipSource = { source: createMachinePresenceMembershipSource(store, targetServerId, scope), mounted: 0 };
        sharedMembershipSources.set(key, created);
        return created;
        // `scope` is identified by `key`; an equal scope shares one derivation.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, key, store]);
    React.useEffect(() => {
        if (!entry) return;
        entry.mounted += 1;
        if (!sharedMembershipSources.has(key)) sharedMembershipSources.set(key, entry);
        return () => {
            entry.mounted -= 1;
            if (entry.mounted === 0 && sharedMembershipSources.get(key) === entry) sharedMembershipSources.delete(key);
        };
    }, [entry, key]);
    return entry ? entry.source : EMPTY_MEMBERSHIP_SOURCE;
}

/** App-wide consumers need membership, not heartbeat timestamps or machine presentation. */
export function useMachinePresenceMembership(
    serverId: string | null,
    suppliedLifetime?: ServerAccountScopeLifetime | null,
    enabled = true,
): MachinePresenceMembership {
    const source = useMachinePresenceMembershipSource(serverId, suppliedLifetime, enabled);
    return React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
}

/** Readers that only act on selectable Machines are independent of fleet counts. */
export function useSelectableMachineIds(serverId: string, lifetime: ServerAccountScopeLifetime | null): readonly string[] {
    const source = useMachinePresenceMembershipSource(serverId, lifetime);
    const readIds = React.useCallback(() => lifetime ? source.getSnapshot().selectableMachineIds : EMPTY_MEMBERSHIP.selectableMachineIds, [lifetime, source]);
    return React.useSyncExternalStore(lifetime ? source.subscribe : subscribeToNoMembership, readIds, readIds);
}

export type MachinePresenceTarget = Readonly<{
    serverId: string | null | undefined;
    /** Omit for the Home's fleet; an empty list observes no Machine rows. */
    machineIds?: readonly string[];
}>;

type PresenceState = ReturnType<ReturnType<typeof getStorage>['getState']>;

/** Reuse the inventory owner's Home equivalence, settlement and active fallback rules. */
function createPresenceInputReader(targets: readonly MachinePresenceTarget[], activeServerId: string) {
    type Machine = PresenceState['machines'][string];
    const selections: Array<Readonly<{ inventory: readonly Machine[] | null; rows: readonly (Machine | null)[] }> | undefined> = [];
    let activeMap: PresenceState['machines'] | undefined;
    let activeRows: Machine[] = [];
    let rawInputs: readonly unknown[] | undefined;
    let inputs: readonly unknown[] = [];
    let skippedProjection = 0;
    const readRaw = (state: PresenceState) => [state.machines, state.machineListByServerId, state.machineRecordsByServerId,
        state.machineListStatusByServerId, state.machinePresenceByServerId, state.machinePresenceById];
    const acceptReplacement = (state: PresenceState, affectsTargets: boolean) => {
        rawInputs = readRaw(state);
        // The next broad projection must compare to the last exact publication,
        // even if its raw rows happen to match the older full projection.
        if (affectsTargets) skippedProjection++;
    };
    const read = (state: PresenceState) => {
        const nextRawInputs = readRaw(state);
        if (rawInputs && samePresenceInputs(rawInputs, nextRawInputs)) return inputs;
        rawInputs = nextRawInputs;
        const resolveScopeId = captureServerProfileScopeResolver();
        const nextInputs: unknown[] = [skippedProjection];
        for (const [targetIndex, target] of targets.entries()) {
            if (target.machineIds?.length === 0) continue;
            const serverId = target.serverId?.trim() || activeServerId;
            const machineId = target.machineIds?.length === 1 ? target.machineIds[0] : undefined;
            const keys = resolveServerScopedMachineInventoryKeys({ serverId, machineListByServerId: state.machineListByServerId }, resolveScopeId);
            let usedActiveRows = false;
            const inventory = resolveServerScopedMachineInventory({ serverId, activeServerId, machineId,
                get activeMachines() {
                    usedActiveRows = true;
                    if (activeMap !== state.machines) {
                        activeMap = state.machines;
                        activeRows = Object.values(state.machines);
                    }
                    return activeRows;
                },
                activeMachineRecords: state.machines,
                machineListByServerId: state.machineListByServerId,
                machineRecordsByServerId: state.machineRecordsByServerId,
                machineListStatusByServerId: state.machineListStatusByServerId,
            }, resolveScopeId);
            const presenceKey = keys.find(key => state.machinePresenceByServerId[key] !== undefined);
            const presence = presenceKey ? state.machinePresenceByServerId[presenceKey]
                : areServerProfileIdentifiersEquivalent(serverId, activeServerId, resolveScopeId) ? state.machinePresenceById : undefined;
            nextInputs.push(inventory.status);
            if (machineId) {
                nextInputs.push(inventory.machines?.[0] ?? null, presence?.[machineId]);
            } else if (target.machineIds) {
                let selected = selections[targetIndex];
                if (!selected || selected.inventory !== inventory.machines) {
                    selected = { inventory: inventory.machines, rows: selectMachineInventoryRowsById(inventory.machines, target.machineIds) };
                    selections[targetIndex] = selected;
                }
                for (const [index, id] of target.machineIds.entries()) nextInputs.push(selected.rows[index], presence?.[id]);
            } else {
                nextInputs.push(usedActiveRows && inventory.machines === activeRows ? state.machines : inventory.machines, presence);
            }
        }
        inputs = nextInputs;
        return inputs;
    };
    const homeInputsChanged = (state: PresenceState, previous: PresenceState) => {
        const resolveScopeId = captureServerProfileScopeResolver();
        return targets.some(target => {
            if (target.machineIds?.length === 0) return false;
            const serverId = target.serverId?.trim() || activeServerId;
            if (areServerProfileIdentifiersEquivalent(serverId, activeServerId, resolveScopeId)
                && (state.machines !== previous.machines || state.machinePresenceById !== previous.machinePresenceById)) return true;
            const keysFor = (snapshot: PresenceState) =>
                resolveServerScopedMachineInventoryKeys({ serverId, machineListByServerId: snapshot.machineListByServerId }, resolveScopeId);
            const keys = keysFor(state);
            return !samePresenceInputs(keys, keysFor(previous)) || keys.some(key =>
                state.machineListByServerId[key] !== previous.machineListByServerId[key]
                || state.machineRecordsByServerId[key] !== previous.machineRecordsByServerId[key]
                || state.machineListStatusByServerId[key] !== previous.machineListStatusByServerId[key]
                || state.machinePresenceByServerId[key] !== previous.machinePresenceByServerId[key]);
        });
    };
    return { read, acceptReplacement, homeInputsChanged };
}

function samePresenceInputs(left: readonly unknown[], right: readonly unknown[]): boolean {
    return left === right || (left.length === right.length && left.every((value, index) => value === right[index]));
}

function buildMachinePresenceSubscriptionPaths(
    state: PresenceState,
    targets: readonly MachinePresenceTarget[],
    activeServerId: string,
): readonly (readonly PropertyKey[])[] {
    const resolveScopeId = captureServerProfileScopeResolver();
    const paths: PropertyKey[][] = [];
    const seen = new Set<string>();
    const addPath = (path: PropertyKey[]) => {
        const key = path.join('\0');
        if (seen.has(key)) return;
        seen.add(key);
        paths.push(path);
    };
    for (const target of targets) {
        if (target.machineIds?.length === 0) continue;
        const targetServerId = target.serverId?.trim() || activeServerId;
        const observesActiveFallback = !targetServerId
            || (activeServerId.length > 0 && areServerProfileIdentifiersEquivalent(targetServerId, activeServerId, resolveScopeId));
        const homeKeys = new Set<string>();
        if (targetServerId) {
            for (const key of resolveSessionListHomeSubscriptionKeys(targetServerId, resolveScopeId)) {
                if (key) homeKeys.add(key);
            }
            for (const key of resolveServerScopedMachineInventoryKeys({
                serverId: targetServerId,
                machineListByServerId: state.machineListByServerId,
            }, resolveScopeId)) {
                if (key) homeKeys.add(key);
            }
        }
        if (target.machineIds) {
            for (const machineId of target.machineIds) {
                if (observesActiveFallback) {
                    addPath(['state', 'machines', machineId]);
                    addPath(['state', 'machinePresenceById', machineId]);
                }
                for (const homeKey of homeKeys) {
                    addPath(['state', 'machineRecordsByServerId', homeKey, machineId]);
                    addPath(['state', 'machinePresenceByServerId', homeKey, machineId]);
                }
            }
            for (const homeKey of homeKeys) {
                addPath(['state', 'machineListStatusByServerId', homeKey]);
            }
        } else {
            if (observesActiveFallback) {
                addPath(['state', 'machines']);
                addPath(['state', 'machinePresenceById']);
            }
            for (const homeKey of homeKeys) {
                addPath(['state', 'machineListByServerId', homeKey]);
                addPath(['state', 'machineRecordsByServerId', homeKey]);
                addPath(['state', 'machineListStatusByServerId', homeKey]);
                addPath(['state', 'machinePresenceByServerId', homeKey]);
            }
        }
    }
    return paths;
}

/** One pushed presence source for React and imperative mounted Resource owners. */
export function createMachinePresenceSnapshotSource<T, Row extends PresenceMachine, Inputs extends readonly unknown[]>(
    readMachines: () => readonly (Row | null)[],
    readSnapshot: ReadPresenceSnapshot<Row, Inputs, T>,
    targets: readonly MachinePresenceTarget[],
    areEqual?: (left: T, right: T) => boolean,
    readDemandedInputs?: ReadDemandedPresenceInputs<Row, Inputs>,
    previous?: Readonly<{ value: T }> | null,
    subscribeToMembership?: (listener: () => void) => () => void,
    rowSelection?: PresenceRowSelection<Row>,
) {
    const store = getStorage();
    let published = previous;
    const observedTargets = targets.map(target => ({ ...target,
        machineIds: target.machineIds?.map(id => id.trim()).filter(Boolean),
    }));
    const requestedIds = observedTargets.map(target => target.machineIds ? new Set(target.machineIds) : undefined);
    // This is the incumbent snapshot's finite, mounted-owner input state, not
    // an inventory index: an unchanged Home never walks its selected rows again.
    let activeServerId = getActiveServerSnapshot().serverId;
    let readInputs = createPresenceInputReader(observedTargets, activeServerId);
    let revision = 0;
    let cached: Readonly<{ inputs: readonly unknown[]; revision: number; value: T; demandedInputs?: Inputs }> | undefined;
    let pendingActivity: Set<Row> | undefined;
    const invalidate = (changedActivity?: ChangedActivityRows<Row>) => {
        if (!changedActivity) pendingActivity = undefined;
        else if (cached?.revision === revision) pendingActivity = new Set(changedActivity);
        else if (pendingActivity) for (const row of changedActivity) pendingActivity.add(row);
        revision += 1;
    };
    let inventoryReplacement: PresenceInventoryReplacement<Row> | undefined;
    const getSnapshot = () => {
        const inputs = readInputs.read(store.getState());
        const sameInputs = cached && samePresenceInputs(cached.inputs, inputs);
        if (sameInputs && cached?.revision === revision) return cached.value;
        const changedActivity = sameInputs ? pendingActivity : undefined;
        pendingActivity = undefined;
        // Sample wall time only at an observed input/request transition.
        const nowMs = Date.now();
        const demandedInputs = readDemandedInputs?.(nowMs, changedActivity, cached?.demandedInputs, sameInputs ? inventoryReplacement : undefined);
        const nextValue = cached && demandedInputs && cached.demandedInputs && samePresenceInputs(cached.demandedInputs, demandedInputs)
            ? cached.value : readSnapshot(nowMs, changedActivity, demandedInputs, sameInputs ? inventoryReplacement : undefined);
        const previous = cached ?? published;
        const value = previous && areEqual?.(previous.value, nextValue) ? previous.value : nextValue;
        cached = { inputs, revision, value, demandedInputs };
        published = { value };
        return value;
    };
    // Every subscriber of one source shares one attachment: a source change refreshes
    // deadlines, activity and the snapshot once, then notifies each subscriber.
    const listeners = new Set<() => void>();
    let detach: (() => void) | null = null;
    const notify = () => { for (const listener of [...listeners]) listener(); };
    const subscribe = (listener: () => void) => {
        // Empty slots still return their summary, without attaching to any presence source.
        if (!subscribeToMembership && !observedTargets.some(target => target.machineIds?.length !== 0)) return () => {};
        listeners.add(listener);
        if (detach) {
            // Like a fresh attachment, re-sample what may have moved since this subscriber's render read.
            invalidate();
            listener();
            return () => release(listener);
        }
        detach = attach(notify);
        return () => release(listener);
    };
    const release = (listener: () => void) => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        const stop = detach;
        detach = null;
        stop?.();
    };
    const attach = (listener: () => void) => {
        const token = {};
        let inputs = readInputs.read(store.getState());
        const subscriptions = new Map<Row, () => void>();
        const changed = new Set<Row>();
        const deadlines = new Map<Row, number>();
        let wakeAt: number | null = null;
        const refresh = (exact = false, clockWoke = false) => {
            if (changed.size || clockWoke) {
                const nowMs = Date.now();
                let nextWake = clockWoke ? null : wakeAt;
                for (const machine of changed) {
                    const deadline = subscriptions.has(machine) ? readMachineStatusNextRefreshAtMs(machine, nowMs) : null;
                    if (deadline === null) deadlines.delete(machine);
                    else {
                        deadlines.set(machine, deadline);
                        if (nextWake === null || deadline < nextWake) nextWake = deadline;
                    }
                }
                // A renewal can keep its earlier one-shot wake. Reconcile all
                // held deadlines at that wake, and publish only rows that expired.
                if (clockWoke) {
                    for (const [machine, deadline] of deadlines) {
                        if (deadline <= nowMs) {
                            deadlines.delete(machine);
                            changed.add(machine);
                        } else if (nextWake === null || deadline < nextWake) nextWake = deadline;
                    }
                }
                if (deadlines.size === 0) nextWake = null;
                if (clockWoke || nextWake !== wakeAt) {
                    wakeAt = nextWake;
                    if (wakeAt === null) sessionListRuntimeClock.clearWake(token);
                    else sessionListRuntimeClock.requestWake(token, wakeAt);
                }
                if (clockWoke && changed.size === 0) return;
            }
            invalidate(exact ? changed : undefined);
            changed.clear();
            if (inventoryReplacement) getSnapshot();
            listener();
        };
        const onActivity = () => {
            // A structural publication in the same arrival may already have
            // consumed these clocks. The batch still wakes each source once.
            if (changed.size === 0) return;
            refresh(true);
        };
        const reconcileActivity = () => {
            const current = new Set(readMachines().filter((machine): machine is Row => machine !== null));
            for (const [machine, stop] of subscriptions) {
                if (current.has(machine)) continue;
                stop();
                subscriptions.delete(machine);
                changed.add(machine);
            }
            for (const machine of current) {
                if (subscriptions.has(machine)) continue;
                subscriptions.set(machine, subscribeMachineActivity(machine, onActivity, () => { changed.add(machine); }));
                changed.add(machine);
            }
            refresh();
        };
        const readInventoryRow = rowSelection?.fromInventory;
        const selectAttachedRows = rowSelection?.selectAttachedRows;
        const onStoreChange = (state: PresenceState, previousState: PresenceState) => {
            const receipt = (readInventoryRow || selectAttachedRows) && readMachineInventoryReplacement(state.machineRecordsByServerId, previousState.machineRecordsByServerId);
            if (receipt) {
                const { serverId, machineIds } = receipt;
                const resolveScopeId = captureServerProfileScopeResolver();
                const affectsTargets = observedTargets.some((target, index) => target.machineIds?.length !== 0
                    && areServerProfileIdentifiersEquivalent(target.serverId?.trim() || activeServerId, serverId, resolveScopeId)
                    && (!requestedIds[index] || receipt.rows.some(({ current }) => requestedIds[index]!.has(current.id))));
                readInputs.acceptReplacement(state, affectsTargets);
                if (!affectsTargets) return;
                if (!readInventoryRow) {
                    // Presentation rows can hold the older content object while retaining the admitted
                    // activity. A real presentation change arrives through the owner's new row input.
                    for (const row of selectAttachedRows?.(serverId, machineIds) ?? []) {
                        if (subscriptions.has(row)) changed.add(row);
                    }
                    if (changed.size > 0) refresh(true);
                    return;
                }
                const previousByRow = new Map<Row, Row>();
                for (const id of machineIds) {
                    const previousRow = readInventoryRow(previousState.machineRecordsByServerId[serverId]![id]!);
                    const stop = subscriptions.get(previousRow);
                    if (!stop) continue;
                    const row = readInventoryRow(state.machineRecordsByServerId[serverId]![id]!);
                    stop();
                    subscriptions.delete(previousRow);
                    deadlines.delete(previousRow);
                    changed.delete(previousRow);
                    subscriptions.set(row, subscribeMachineActivity(row, onActivity, () => { changed.add(row); }));
                    changed.add(row);
                    previousByRow.set(row, previousRow);
                }
                if (previousByRow.size === 0) return;
                inventoryReplacement = { serverId, previousByRow };
                try { refresh(true); } finally { inventoryReplacement = undefined; }
                return;
            }
            // A skipped local projection must be reconciled at the next local
            // structural transition. A join on a different Home cannot do that work.
            if (rowSelection && !readInputs.homeInputsChanged(state, previousState)) {
                readInputs.acceptReplacement(state, false);
                return;
            }
            const next = readInputs.read(state);
            if (samePresenceInputs(inputs, next)) return;
            inputs = next;
            reconcileActivity();
        };
        const bindStore = () => subscribeStoragePaths(
            buildMachinePresenceSubscriptionPaths(store.getState(), observedTargets, activeServerId),
            event => { if (event.kind === 'state') onStoreChange(event.state, event.previous); },
        );
        let stopStore = bindStore();
        const stopRequests = subscribeMachineRequestReachability(change => {
            if (change && !observedTargets.some((target, index) => target.machineIds?.length !== 0
                && areServerProfileIdentifiersEquivalent(target.serverId?.trim() || activeServerId, change.scope.serverId)
                && (!requestedIds[index] || !change.machineIds || change.machineIds.some(id => requestedIds[index]!.has(id))))) return;
            if (!change?.machineIds) { refresh(); return; }
            if (selectAttachedRows) {
                for (const machine of selectAttachedRows(change.scope.serverId, change.machineIds)) changed.add(machine);
            } else if (readInventoryRow) {
                const state = store.getState();
                for (const id of change.machineIds) {
                    const machine = resolveServerScopedMachine(state, change.scope.serverId, id);
                    if (!machine) continue;
                    const row = readInventoryRow(machine);
                    if (subscriptions.has(row)) changed.add(row);
                }
            } else if (readDemandedInputs) {
                for (const machine of subscriptions.keys()) {
                    if (!('id' in machine) || typeof machine.id !== 'string') { refresh(); return; }
                    if (change.machineIds.includes(machine.id)) changed.add(machine);
                }
            } else { refresh(); return; }
            if (changed.size > 0) refresh(true);
        });
        const stopClock = sessionListRuntimeClock.subscribeWake(token, () => refresh(true, true));
        const rebind = () => {
            activeServerId = getActiveServerSnapshot().serverId;
            stopStore();
            stopStore = bindStore();
            readInputs = createPresenceInputReader(observedTargets, activeServerId);
            inputs = readInputs.read(store.getState());
            reconcileActivity();
        };
        const stopHome = subscribeActiveServer(rebind);
        const stopProfiles = subscribeServerProfiles(rebind);
        const stopMembership = subscribeToMembership?.(reconcileActivity);
        // A request or activity may move after React's render read but before
        // subscription (or while unsubscribed). Re-sample once after attaching.
        reconcileActivity();
        return () => {
            stopMembership?.();
            stopStore();
            stopRequests();
            changed.clear();
            for (const stop of subscriptions.values()) stop();
            stopClock();
            stopHome();
            stopProfiles();
        };
    };
    return { getSnapshot, subscribe };
}

/**
 * Project presence into mounted roster rows. Attachment and structural changes establish the index;
 * a push or deadline changes only the rows that use those Machine facts.
 */
export function useMachinePresenceRows<Row, RowMachine extends PresenceMachine & Readonly<{ id?: string }>>(
    rows: readonly Row[],
    readMachine: (row: Row) => RowMachine | null | undefined,
    readServerId: (row: Row) => string,
    readKey: (row: Row) => string,
    projectRow: (row: Row, nowMs: number, resolveScopeId: ProfileScopeResolver) => Row,
): readonly Row[] {
    const rowIndices = React.useMemo(() => {
        const byMachine = new Map<RowMachine, number[]>();
        for (const [index, row] of rows.entries()) {
            const machine = readMachine(row);
            if (!machine) continue;
            const indices = byMachine.get(machine);
            if (indices) indices.push(index);
            else byMachine.set(machine, [index]);
        }
        return byMachine;
    }, [rows, readMachine]);
    const readMachines = React.useMemo(() => {
        const machines = [...rowIndices.keys()];
        return () => machines;
    }, [rowIndices]);
    const previous = React.useRef<readonly Row[]>(rows);
    const readSnapshot = React.useMemo(() => {
        let current = previous.current;
        return (nowMs: number, changedActivity?: ReadonlySet<RowMachine>) => {
            const resolveScopeId = captureServerProfileScopeResolver();
            if (changedActivity) {
                let next: Row[] | undefined;
                for (const machine of changedActivity) {
                    for (const index of rowIndices.get(machine) ?? []) {
                        const before = current[index]!;
                        const row = projectRow(before, nowMs, resolveScopeId);
                        if (row === before) continue;
                        next ??= current.slice();
                        next[index] = row;
                    }
                }
                if (next) current = next;
            } else {
                current = reconcileStableRows(current, rows.map(row => projectRow(row, nowMs, resolveScopeId)), readKey);
            }
            previous.current = current;
            return current;
        };
    }, [rowIndices, rows, projectRow, readKey]);

    const { targets, rowSelection } = React.useMemo(() => {
        const rowsByHome = new Map<string, Map<string, Set<RowMachine>>>();
        for (const row of rows) {
            const machine = readMachine(row);
            if (!machine?.id) continue;
            const serverId = readServerId(row);
            let byId = rowsByHome.get(serverId);
            if (!byId) rowsByHome.set(serverId, byId = new Map());
            const matching = byId.get(machine.id);
            if (matching) matching.add(machine);
            else byId.set(machine.id, new Set([machine]));
        }
        const targets = [...rowsByHome].map(([serverId, byId]) => ({ serverId, machineIds: [...byId.keys()] }));
        const rowSelection: PresenceRowSelection<RowMachine> = { *selectAttachedRows(serverId, machineIds) {
            const resolveScopeId = captureServerProfileScopeResolver();
            for (const [homeId, byId] of rowsByHome) {
                if (!areServerProfileIdentifiersEquivalent(homeId, serverId, resolveScopeId)) continue;
                for (const id of machineIds) yield* byId.get(id) ?? [];
            }
        } };
        return { targets, rowSelection };
    }, [rows, readMachine, readServerId]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, undefined, undefined, undefined, rowSelection);
}

/** React reads one immutable projection until one of its subscribed sources moves. */
export function useMachinePresenceSnapshot<T, Row extends PresenceMachine, Inputs extends readonly unknown[]>(
    readMachines: () => readonly (Row | null)[],
    readSnapshot: ReadPresenceSnapshot<Row, Inputs, T>,
    targets: readonly MachinePresenceTarget[],
    areEqual?: (left: T, right: T) => boolean,
    /** Select demanded source facts before running a more expensive projection. */
    readDemandedInputs?: ReadDemandedPresenceInputs<Row, Inputs>,
    subscribeToMembership?: (listener: () => void) => () => void,
    rowSelection?: PresenceRowSelection<Row>,
): T {
    const store = getStorage();
    const published = React.useRef<Readonly<{ value: T }> | null>(null);
    const source = React.useMemo(() => createMachinePresenceSnapshotSource(readMachines, readSnapshot, targets,
        areEqual, readDemandedInputs, published.current, subscribeToMembership, rowSelection),
    [store, readMachines, readSnapshot, targets, areEqual, readDemandedInputs, subscribeToMembership, rowSelection]);
    const getSnapshot = React.useCallback(() => {
        const value = source.getSnapshot();
        published.current = { value };
        return value;
    }, [source]);
    return React.useSyncExternalStore(source.subscribe, getSnapshot, getSnapshot);
}
