import { compareCodeUnits } from '@/utils/strings/compareCodeUnits';
import {
    readWarmMachineDisplays,
} from '@/sync/domains/state/machineDisplayWarmCacheAdapters';
import type { MachineDisplayCacheEntryV1 } from '@/sync/domains/state/warmCachePersistence';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isPersistentMachine } from '@happier-dev/protocol/machines/machineKind';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver, getServerProfileById, type ProfileScopeResolver, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { isLiveMachineInventoryRow, readMachineInventoryRowReadiness, resolveScopedMachineInventoryForContent, resolveServerScopedMachineInventory, type MachineInventoryState } from './resolveServerScopedMachines';
import { isFleetMemberCurrent, resolveFleetMachineAvailability } from './administration/fleetUnion';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createOrderedPresenceProjection, type PresenceInventoryReplacement } from './reachability/useMachinePresenceSummary';

import {
    buildMachineDisplayRenderableFromMachine,
    type MachineDisplayRenderable,
} from './machineDisplayRenderable';

export type MachineInventoryStatus = 'idle' | 'loading' | 'signedOut' | 'error';
export type MachineInventoryReadStatus = MachineInventoryStatus | 'missingHome';

export type ServerMachineInventorySnapshotV1 =
    | Readonly<{
        kind: 'resolved';
        /** Credential-proven Account of this Home; absence retains presentation only. */
        accountId: string | null;
        profileId: string;
        serverIdentityId: string;
        serverName: string;
        /** `live` rows come from the live machine store (list read or refresh in flight); `stale` rows are warm-cache or follow a failed read. */
        observation: 'live' | 'stale';
        /**
         * This Home's machine list has been read and is current, so a machine absent from it has
         * left. Absent while the list is still loading, failed, or known only from the warm cache.
         */
        settled?: true;
        /** Current inventory read state; absence is an unobserved, still pending read. */
        inventoryStatus?: MachineInventoryStatus;
        /** Eligibility of the last opened live content for presentation, never fresh invocation authority. */
        executionEligibleMachineIds?: readonly string[];
        /** The live selector may request the scoped records for its eligible display choices. */
        executionEligibleMachines?: readonly Machine[];
        /** Online rows still opening content, including after a list read settles. */
        executionPendingMachineIds?: readonly string[];
        fleetAvailabilityByMachineId?: Readonly<Record<string, FleetAvailability>>;
        machines: readonly MachineDisplayRenderable[];
    }>
    | Readonly<{
        kind: 'unknown';
        inventoryStatus?: MachineInventoryStatus;
        profileId: string;
        serverIdentityId: string;
        serverName: string;
        machines: readonly MachineDisplayRenderable[];
    }>
    | Readonly<{
        kind: 'missingIdentity';
        profileId: string;
        serverName: string;
        machines: readonly MachineDisplayRenderable[];
    }>
    | Readonly<{
        kind: 'ambiguousIdentity';
        profileId: string;
        serverIdentityId: string;
        serverName: string;
        conflictingProfileIds: readonly string[];
        machines: readonly MachineDisplayRenderable[];
    }>;

function uniqueNonEmpty(values: readonly (string | null | undefined)[]): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const value of values) {
        const normalized = String(value ?? '').trim();
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        result.push(normalized);
    }
    return result;
}

function normalizePortableIdentity(value: unknown): string | null {
    const normalized = String(value ?? '').trim();
    return normalized || null;
}

function resolveRawMachineList(params: MachineInventoryState<Machine> & Readonly<{
    profile: ServerProfile;
    serverIdentityId: string;
}>, resolveScopeId: ProfileScopeResolver): Readonly<{ machines: readonly Machine[] | null; observation: 'live' | 'stale'; settled: boolean; inventoryStatus: MachineInventoryStatus }> {
    const keys = uniqueNonEmpty([
        params.serverIdentityId,
        params.profile.id,
        ...(params.profile.legacyServerIds ?? []),
    ]);
    const { machines, status } = resolveServerScopedMachineInventory({
        ...params,
        serverId: params.serverIdentityId,
        serverIdAliases: keys,
    }, resolveScopeId);
    const inventoryStatus = status ?? 'loading';
    return {
        machines,
        // Observation answers "are these the live store rows, whose presence is a self-expiring current fact"
        // (a warm-cache row never is). Whether the list has been read lives in `settled`/`inventoryStatus`,
        // so a refresh in flight over retained rows does not make an Online machine unselectable. A failed read
        // never proves a retained row gone (its presence still self-expires); only a signed-out Home leaves it stale.
        observation: machines !== null && inventoryStatus !== 'signedOut' ? 'live' : 'stale',
        settled: inventoryStatus === 'idle' && machines !== null,
        inventoryStatus,
    };
}

/**
 * The all-profile presentation projection over the incumbent machine store and
 * warm cache. It preserves raw live rows, but stale cache entries are always
 * explicitly labelled and can never become an RPC target by themselves.
 */
type InventoryParams = MachineInventoryState<Machine> & Readonly<{
    profiles: readonly ServerProfile[];
    /** Optional admitted Home demand; identity conflicts are still checked against all profiles. */
    serverId?: string;
    includeExecutionRows?: boolean;
    accountScopesByServerId: ReadonlyMap<string, ServerAccountScope>;
    nowMs?: number;
    loadWarmEntries: (
        serverId: string,
        accountId: string,
    ) => Record<string, MachineDisplayCacheEntryV1>;
}>;

type FleetAvailability = ReturnType<typeof resolveFleetMachineAvailability>;

export type MachineInventoryFactsSelector = (
    machine: Machine, scope: ServerAccountScope | null, nowMs: number, availability: FleetAvailability,
) => readonly unknown[];

/** A consumer may observe one summary of a Home's Machines. */
export type MachineInventoryFactsDemand = MachineInventoryFactsSelector | Readonly<{
    select: MachineInventoryFactsSelector;
    summarize: (machineFacts: readonly (readonly unknown[])[]) => readonly unknown[];
}>;

type LiveHomeSnapshot = Extract<ServerMachineInventorySnapshotV1, { kind: 'resolved' }>;
type LiveHomeHeader = Omit<LiveHomeSnapshot, 'machines' | 'executionEligibleMachineIds' | 'executionPendingMachineIds'>;
type InventoryRowFacts = Readonly<{
    id: string;
    scopedMember: boolean;
    display: MachineDisplayRenderable | null;
    executionRow: Machine | null;
    availability: FleetAvailability;
    eligible: boolean;
    pending: boolean;
    demand: readonly unknown[];
}>;
type LiveHomeRows = Readonly<{
    header: LiveHomeHeader;
    /** The last output a summarizing consumer received, and the summary it was built for. */
    readSummarized: () => Readonly<{ summary: readonly unknown[]; output: LiveHomeSnapshot }> | null;
    read: (nowMs: number, changed?: ReadonlySet<Machine>, replacement?: PresenceInventoryReplacement<Machine>) => LiveHomeSnapshot;
}>;

function isSameLiveHomeHeader(left: LiveHomeHeader, right: LiveHomeHeader): boolean {
    return left.accountId === right.accountId && left.profileId === right.profileId
        && left.serverIdentityId === right.serverIdentityId && left.serverName === right.serverName
        && left.observation === right.observation && left.settled === right.settled
        && left.inventoryStatus === right.inventoryStatus;
}

function createLiveHomeRows(
    header: LiveHomeHeader, machines: readonly Machine[], scopedRows: readonly Machine[] | null,
    scope: ServerAccountScope | null, readWarmDisplay: (id: string) => MachineDisplayRenderable | undefined,
    mounted: boolean, includeExecutionRows: boolean, demand?: MachineInventoryFactsDemand, previousRows?: LiveHomeRows,
): LiveHomeRows {
    const scoped = scopedRows === machines ? null : new Set(scopedRows);
    const select = typeof demand === 'function' ? demand : demand?.select;
    const summarize = typeof demand === 'function' ? undefined : demand?.summarize;
    const displayOrder = machines.map((row, index) => ({ id: row.id, index }))
        .sort((left, right) => compareCodeUnits(left.id, right.id)).map(row => row.index);
    // A full read of the same Home keeps the summary: only a changed summary is a new output for its consumer.
    const retained = summarize && previousRows && isSameLiveHomeHeader(previousRows.header, header) ? previousRows.readSummarized() : null;
    let output: LiveHomeSnapshot;
    if (retained) output = retained.output;
    let summary: readonly unknown[] | undefined = retained?.summary;
    let previousFacts: readonly InventoryRowFacts[] | undefined;
    const project = createOrderedPresenceProjection<InventoryRowFacts>(() => machines, [],
        (row, previous, nowMs, resolveScopeId, changed) => {
            const machine = row!;
            const availability = resolveFleetMachineAvailability(scope, machine, nowMs, resolveScopeId);
            const demanded = select?.(machine, scope, nowMs, availability) ?? [];
            // A consumer whose row facts are unchanged keeps its previous projection.
            if (select && previous && demanded.length === previous.demand.length
                && demanded.every((value, index) => Object.is(value, previous.demand[index]))) return previous;
            const scopedMember = changed && previous ? previous.scopedMember : scoped === null || scoped.has(machine);
            const selectable = isFleetMemberCurrent({ observation: 'live', availability });
            const display = isPersistentMachine(machine) ? buildMachineDisplayRenderableFromMachine(machine,
                scope && machine.metadata === null && machine.availability === undefined ? readWarmDisplay(machine.id) : undefined) : null;
            const eligible = selectable && scopedMember && isLiveMachineInventoryRow(machine, true);
            const pending = selectable && header.observation === 'live' && readMachineInventoryRowReadiness(machine) === 'pending';
            const executionRow = includeExecutionRows && eligible && display ? machine : null;
            return previous && previous.display === display && previous.eligible === eligible && previous.pending === pending
                && previous.availability === availability && previous.executionRow === executionRow && !select
                ? previous : { id: machine.id, scopedMember, display, executionRow, eligible, pending, availability, demand: demanded };
        });
    return { header, readSummarized: () => summary ? { summary, output } : null, read(nowMs, changed, replacement) {
        const facts = project(nowMs, changed, undefined, replacement);
        if (facts === previousFacts) return output;
        previousFacts = facts;
        if (summarize) {
            const next = summarize(facts.map(row => row.demand));
            if (summary && next.length === summary.length && next.every((value, index) => Object.is(value, summary![index]))) return output;
            summary = next;
        }
        output = Object.freeze({ ...header,
            executionEligibleMachineIds: Object.freeze(facts.flatMap(row => row.eligible ? [row.id] : [])),
            executionPendingMachineIds: Object.freeze(facts.flatMap(row => row.pending ? [row.id] : [])),
            machines: Object.freeze(displayOrder.flatMap(index => facts[index]!.display ?? [])),
            ...(includeExecutionRows ? { executionEligibleMachines: Object.freeze(displayOrder.flatMap(index => facts[index]!.executionRow ?? [])) } : {}),
            ...(mounted ? { fleetAvailabilityByMachineId: Object.freeze(Object.fromEntries(facts.map(row => [row.id, row.availability]))) } : {}),
        });
        return output;
    } };
}

export function createMachineInventorySnapshotReader(readInputs: () => InventoryParams, demand?: MachineInventoryFactsDemand) {
    const homes = new Map<string, LiveHomeRows>();
    let snapshots: readonly ServerMachineInventorySnapshotV1[] = [];
    return (nowMs: number, changed?: ReadonlySet<Machine>, _inputs?: readonly unknown[], replacement?: PresenceInventoryReplacement<Machine>) => {
        if (!changed) {
            const previousHomes = new Map(homes);
            homes.clear();
            snapshots = resolveAllProfileMachineInventorySnapshots({ ...readInputs(), nowMs }, homes, demand, previousHomes);
            return snapshots;
        }
        if (!homes.size) return snapshots;
        const resolveScopeId = captureServerProfileScopeResolver();
        let next: ServerMachineInventorySnapshotV1[] | undefined;
        for (const [index, snapshot] of snapshots.entries()) {
            if (replacement && !areServerProfileIdentifiersEquivalent(snapshot.profileId, replacement.serverId, resolveScopeId)) continue;
            const update = homes.get(snapshot.profileId)?.read(nowMs, changed, replacement);
            if (!update || update === snapshot) continue;
            next ??= snapshots.slice();
            next[index] = update;
        }
        if (next) snapshots = Object.freeze(next);
        return snapshots;
    };
}

export function resolveAllProfileMachineInventorySnapshots(params: InventoryParams,
    liveHomes?: Map<string, LiveHomeRows>, demand?: MachineInventoryFactsDemand,
    previousHomes?: ReadonlyMap<string, LiveHomeRows>): readonly ServerMachineInventorySnapshotV1[] {
    // Profile correspondence is immutable during this synchronous projection;
    // presence, content readiness and request failures below remain live facts.
    const resolveScopeId = captureServerProfileScopeResolver();
    const claims = new Map<string, Set<string>>();
    for (const profile of params.profiles) {
        const identities = uniqueNonEmpty([
            profile.serverIdentityId,
            ...(profile.legacyServerIds ?? []),
        ]).map(normalizePortableIdentity).filter((value): value is string => Boolean(value));
        for (const identity of identities) {
            const profileIds = claims.get(identity) ?? new Set<string>();
            profileIds.add(profile.id);
            claims.set(identity, profileIds);
        }
    }

    const snapshots: ServerMachineInventorySnapshotV1[] = [];
    for (const profile of params.profiles) {
        if (params.serverId && !areServerProfileIdentifiersEquivalent(profile.serverIdentityId, params.serverId, resolveScopeId)) continue;
        const serverName = resolveHomeDisplayLabel(profile, profile.id, params.activeServerId);
        const serverIdentityId = normalizePortableIdentity(profile.serverIdentityId);
        if (!serverIdentityId) {
            snapshots.push(Object.freeze({
                kind: 'missingIdentity',
                profileId: profile.id,
                serverName,
                machines: Object.freeze([]),
            }));
            continue;
        }
        const conflictingProfileIds = [...(claims.get(serverIdentityId) ?? [])].sort();
        if (conflictingProfileIds.length !== 1) {
            snapshots.push(Object.freeze({
                kind: 'ambiguousIdentity',
                profileId: profile.id,
                serverIdentityId,
                serverName,
                conflictingProfileIds: Object.freeze(conflictingProfileIds),
                machines: Object.freeze([]),
            }));
            continue;
        }

        const inventoryInputs = { ...params, profile, serverIdentityId };
        const raw = resolveRawMachineList(inventoryInputs, resolveScopeId);
        const inventoryStatus = raw.inventoryStatus;
        const scopeCandidate = params.accountScopesByServerId.get(serverIdentityId);
        const accountScope = scopeCandidate?.serverId === serverIdentityId ? scopeCandidate : null;
        if (raw.machines !== null) {
            let warmById: ReadonlyMap<string, MachineDisplayRenderable> | undefined;
            const readWarmDisplay = (id: string) => {
                if (!accountScope) return undefined;
                warmById ??= new Map(readWarmMachineDisplays({ profile, serverIdentityId,
                    accountId: accountScope.accountId, machineId: params.machineId,
                    loadWarmEntries: params.loadWarmEntries }).map(display => [display.id, display]));
                return warmById.get(id);
            };
            const rows = createLiveHomeRows({
                kind: 'resolved',
                accountId: accountScope?.accountId ?? null,
                profileId: profile.id,
                serverIdentityId,
                serverName,
                observation: raw.observation,
                inventoryStatus: raw.inventoryStatus,
                ...(raw.settled ? { settled: true as const } : {}),
            }, raw.machines, resolveScopedMachineInventoryForContent(inventoryInputs, resolveScopeId),
            accountScope, readWarmDisplay, liveHomes !== undefined, params.includeExecutionRows === true, demand, previousHomes?.get(profile.id));
            liveHomes?.set(profile.id, rows);
            snapshots.push(rows.read(params.nowMs ?? Date.now()));
            continue;
        }

        const cached = accountScope ? readWarmMachineDisplays({
            profile,
            serverIdentityId,
            accountId: accountScope.accountId,
            machineId: params.machineId,
            loadWarmEntries: params.loadWarmEntries,
        }) : [];
        snapshots.push(cached.length > 0
            ? Object.freeze({
                kind: 'resolved',
                accountId: accountScope?.accountId ?? null,
                profileId: profile.id,
                serverIdentityId,
                serverName,
                observation: 'stale',
                inventoryStatus,
                machines: cached,
            })
            : Object.freeze({
                kind: 'unknown',
                inventoryStatus,
                profileId: profile.id,
                serverIdentityId,
                serverName,
                machines: Object.freeze([]),
            }));
    }

    return Object.freeze(snapshots.sort((left, right) => {
        const leftIdentity = left.kind === 'missingIdentity' ? '' : left.serverIdentityId;
        const rightIdentity = right.kind === 'missingIdentity' ? '' : right.serverIdentityId;
        const identityOrder = compareCodeUnits(leftIdentity, rightIdentity);
        return identityOrder !== 0 ? identityOrder : compareCodeUnits(left.profileId, right.profileId);
    }));
}

/**
 * Whether a Home's machine list has been read, so that a machine absent from it has really left.
 */
export function isMachineInventorySettled(
    snapshots: readonly ServerMachineInventorySnapshotV1[],
    serverIdentityId: string,
): boolean {
    return snapshots.some((snapshot) => snapshot.kind === 'resolved'
        && snapshot.settled === true
        && areServerProfileIdentifiersEquivalent(snapshot.serverIdentityId, serverIdentityId));
}

/** An absent snapshot can mean a pending list read or a Home this device no longer has saved. */
export function readMachineInventoryStatus(
    snapshots: readonly ServerMachineInventorySnapshotV1[],
    serverIdentityId: string,
): MachineInventoryReadStatus {
    const snapshot = snapshots.find((entry) => entry.kind !== 'missingIdentity'
        && areServerProfileIdentifiersEquivalent(entry.serverIdentityId, serverIdentityId));
    if (snapshot?.kind === 'ambiguousIdentity') return 'error';
    if (snapshot?.kind === 'resolved' && snapshot.settled) return 'idle';
    if (snapshot?.kind === 'resolved' || snapshot?.kind === 'unknown') {
        return snapshot.inventoryStatus === 'error' || snapshot.inventoryStatus === 'signedOut'
            ? snapshot.inventoryStatus
            : 'loading';
    }
    // Saved profiles are read synchronously, including before Account and Machine inventory hydrate.
    return getServerProfileById(serverIdentityId) ? 'loading' : 'missingHome';
}
