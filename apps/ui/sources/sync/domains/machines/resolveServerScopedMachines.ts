import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import {
    areServerProfileIdentifiersEquivalent,
    captureServerProfileScopeResolver,
    resolveServerProfileForPortableIdentity,
    type ProfileScopeResolver,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';

type MachineLike = Readonly<{
    id?: string;
    revokedAt?: number | null;
}>;

type MachineWithId = MachineLike & Readonly<{
    id: string;
    historicalContentOmitted?: true;
    offlineDaemonStateOmitted?: true;
    availability?: Readonly<{ kind: string }>;
    metadata?: unknown;
    metadataVersion?: number;
    daemonStateVersion?: number;
    keyBasis?: Readonly<{ metadataVersion: number; daemonStateVersion: number }> | null;
}>;

type MachineInventoryRowReadiness = 'available' | 'pending' | 'unavailable';
const rowReadiness = new WeakMap<MachineWithId, Readonly<{
    metadata: unknown;
    availabilityKind: string | undefined;
    metadataVersion: number | undefined;
    daemonStateVersion: number | undefined;
    offlineDaemonStateOmitted: true | undefined;
    keyBasis: MachineWithId['keyBasis'];
    keyMetadataVersion: number | undefined;
    keyDaemonStateVersion: number | undefined;
    readiness: MachineInventoryRowReadiness;
}>>();

export function hasCurrentMachineMetadata(machine: MachineWithId): boolean {
    return machine.metadata != null && (!machine.keyBasis || (machine.metadataVersion ?? 0) >= machine.keyBasis.metadataVersion);
}

/** A newer published hint must be opened before its content can authorize execution. */
export function hasCurrentMachineContent(machine: MachineWithId): boolean {
    return !machine.offlineDaemonStateOmitted && hasCurrentMachineMetadata(machine)
        && (!machine.keyBasis || (machine.daemonStateVersion ?? 0) >= machine.keyBasis.daemonStateVersion);
}

/**
 * The newest daemon-state revision this row has observed: the revision it holds opened, or, before
 * anything opened (locked views, placeholders, shells), its published `keyBasis` hint. A compact
 * offline row preserves the observed revision and marks its body as omitted.
 */
export function readObservedMachineDaemonStateVersion(machine: MachineWithId): number {
    return machine.daemonStateVersion || machine.keyBasis?.daemonStateVersion || 0;
}

/** Content admission is independent of list settlement and presence. */
export function readMachineInventoryRowReadiness(machine: MachineWithId): MachineInventoryRowReadiness {
    // A retired identity settles inventory even when its historical display has no demand.
    if (machine.historicalContentOmitted) return 'unavailable';
    const { metadata, metadataVersion, daemonStateVersion, offlineDaemonStateOmitted, keyBasis } = machine;
    const availabilityKind = machine.availability?.kind;
    const keyMetadataVersion = keyBasis?.metadataVersion;
    const keyDaemonStateVersion = keyBasis?.daemonStateVersion;
    const previous = rowReadiness.get(machine);
    if (previous && previous.metadata === metadata && previous.availabilityKind === availabilityKind
        && previous.metadataVersion === metadataVersion && previous.daemonStateVersion === daemonStateVersion
        && previous.offlineDaemonStateOmitted === offlineDaemonStateOmitted
        && previous.keyBasis === keyBasis && previous.keyMetadataVersion === keyMetadataVersion
        && previous.keyDaemonStateVersion === keyDaemonStateVersion) return previous.readiness;
    const readiness = availabilityKind === 'locked' || (availabilityKind === 'available' && metadata == null)
        ? 'unavailable' : availabilityKind === 'available' && hasCurrentMachineContent(machine) ? 'available' : 'pending';
    rowReadiness.set(machine, { metadata, availabilityKind, metadataVersion, daemonStateVersion, offlineDaemonStateOmitted,
        keyBasis, keyMetadataVersion, keyDaemonStateVersion, readiness });
    return readiness;
}

const liveRowsByInventory = new WeakMap<readonly MachineWithId[], {
    current?: ReadonlySet<MachineWithId>;
    opened?: ReadonlySet<MachineWithId>;
}>();
const EMPTY_LIVE_MACHINE_ROWS: ReadonlySet<never> = new Set();

export function isLiveMachineInventoryRow(machine: MachineWithId, retainOpenedContent: boolean): boolean {
    return readMachineInventoryRowReadiness(machine) === 'available'
        || (retainOpenedContent && machine.availability?.kind === 'available' && machine.metadata != null);
}

/**
 * Resolves the Account-portable target at the existing profile and machine
 * inventory owners. The returned `serverId` is device-local routing data only;
 * callers must never persist it back into the portable target.
 */
export type PortableMachineAdministrationTargetResolution<T extends MachineWithId> =
    | Readonly<{
        kind: 'resolved';
        target: MachineAdministrationTargetV1;
        serverId: string;
        profile: ServerProfile;
        machine: T;
    }>
    | Readonly<{
        kind: 'missingServer';
        target: MachineAdministrationTargetV1;
    }>
    | Readonly<{
        kind: 'ambiguousServer';
        target: MachineAdministrationTargetV1;
        profiles: readonly ServerProfile[];
    }>
    | Readonly<{
        kind: 'missingMachine';
        target: MachineAdministrationTargetV1;
        serverId: string;
        profile: ServerProfile;
    }>;

/** Raw scoped membership shared by presentation and fresh invocation admission. */
type LiveMachineInventoryInput<T extends MachineWithId> = MachineInventoryState<T> & Readonly<{
    profile: ServerProfile;
    serverIdentityId: string;
    /** Presentation may retain opened content while a newer hint is pending; never grants fresh invocation authority. */
    retainOpenedContent?: boolean;
}>;

export function resolveScopedMachineInventoryForContent<T extends MachineWithId>(params: LiveMachineInventoryInput<T>,
    resolveScopeId: ProfileScopeResolver): readonly T[] | null {
    const inventory = resolveServerScopedMachineInventory({
        ...params,
        // Presentation's active fallback is not evidence of scoped membership.
        activeServerId: '',
        serverId: params.serverIdentityId,
        serverIdAliases: [params.profile.id, ...(params.profile.legacyServerIds ?? [])],
    }, resolveScopeId);
    // A failed list read (`error`) never proves a retained row gone; only an unobserved or signed-out Home admits nothing.
    if (inventory.status !== 'idle' && inventory.status !== 'loading' && inventory.status !== 'error') return null;
    return inventory.machines;
}

export function readLiveMachineInventoryRows<T extends MachineWithId>(params: LiveMachineInventoryInput<T>,
    resolveScopeId: ProfileScopeResolver = captureServerProfileScopeResolver()): ReadonlySet<T> {
    // A row's admitted content need not wait for unrelated fleet hydration.
    // Use scoped membership here: the active display fallback may still contain
    // an older row or a socket-only presence shell absent from the current list.
    // A refresh may retain the previous idle list status while newer content is
    // pending, so the row's readiness is required for both list states.
    const machines = resolveScopedMachineInventoryForContent(params, resolveScopeId);
    if (!machines) return EMPTY_LIVE_MACHINE_ROWS;
    const retainOpenedContent = params.retainOpenedContent === true;
    if (params.machineId) {
        const machine = machines[0];
        return machine && isLiveMachineInventoryRow(machine, retainOpenedContent) ? new Set([machine]) : EMPTY_LIVE_MACHINE_ROWS;
    }
    const mode = retainOpenedContent ? 'opened' : 'current';
    const cached = liveRowsByInventory.get(machines);
    const previous = cached?.[mode];
    if (previous) {
        let admittedCount = 0;
        let unchanged = true;
        for (const machine of machines) {
            const admitted = isLiveMachineInventoryRow(machine, retainOpenedContent);
            if (admitted) admittedCount += 1;
            if (previous.has(machine) !== admitted) { unchanged = false; break; }
        }
        // The cache is keyed by this exact array of T; only its original rows
        // are ever inserted. Scope/status were resolved fresh before this read.
        if (unchanged && admittedCount === previous.size) return previous as ReadonlySet<T>;
    }
    const rows = new Set<T>();
    for (const machine of machines) {
        if (isLiveMachineInventoryRow(machine, retainOpenedContent)) rows.add(machine);
    }
    const next = cached ?? { current: undefined, opened: undefined };
    next[mode] = rows;
    liveRowsByInventory.set(machines, next);
    return rows;
}

const inventoryKeysCache = new WeakMap<ProfileScopeResolver, WeakMap<object, Map<string, readonly string[]>>>();

/** The same ordered Home keys drive inventory reads and their subscription signatures. */
export function resolveServerScopedMachineInventoryKeys(params: Readonly<{
    serverId: string;
    serverIdAliases?: readonly string[];
    machineListByServerId: Readonly<Record<string, unknown>>;
}>, resolveScopeId: ProfileScopeResolver = captureServerProfileScopeResolver()): readonly string[] {
    const aliases = params.serverIdAliases;
    const rawServerId = String(params.serverId ?? '');
    const cacheKey = !aliases || aliases.length === 0
        ? rawServerId
        : `${rawServerId}\0${aliases.join('\0')}`;
    let byMap = inventoryKeysCache.get(resolveScopeId);
    let byKey = byMap?.get(params.machineListByServerId);
    const cached = byKey?.get(cacheKey);
    if (cached !== undefined) return cached;

    const requestedExact = new Set<string>();
    const requestedCanonical = new Set<string>();
    const addRequested = (raw: unknown) => {
        const trimmed = String(raw ?? '').trim();
        if (trimmed.length === 0 || requestedExact.has(trimmed)) return;
        requestedExact.add(trimmed);
        const resolved = resolveScopeId(trimmed);
        if (resolved) requestedCanonical.add(resolved);
    };
    addRequested(params.serverId);
    if (aliases) {
        for (let i = 0; i < aliases.length; i += 1) addRequested(aliases[i]);
    }
    // Scoped inventories can be keyed by either the portable Home identity or
    // this device's profile id. Resolve that correspondence once for every reader.
    const canonicalServerId = resolveScopeId(params.serverId);
    const matched: string[] = [];
    for (const serverId of requestedExact) {
        matched.push(serverId);
    }
    for (const key in params.machineListByServerId) {
        if (!Object.hasOwn(params.machineListByServerId, key) || requestedExact.has(key)) continue;
        if (requestedCanonical.size > 0) {
            const keyCanonical = resolveScopeId(key);
            if (keyCanonical && requestedCanonical.has(keyCanonical)) {
                matched.push(key);
            }
        }
    }
    if (matched.length > 1) matched.sort();
    const result: string[] = [];
    if (canonicalServerId) result.push(canonicalServerId);
    for (let i = 0; i < matched.length; i += 1) {
        const key = matched[i]!;
        if (key && key !== canonicalServerId) result.push(key);
    }
    const frozen = Object.freeze(result);
    if (!byMap) {
        byMap = new WeakMap();
        inventoryKeysCache.set(resolveScopeId, byMap);
    }
    if (!byKey) {
        byKey = new Map();
        byMap.set(params.machineListByServerId, byKey);
    }
    byKey.set(cacheKey, frozen);
    return frozen;
}

type MachineInventoryStatus = 'idle' | 'loading' | 'signedOut' | 'error' | undefined;
export type MachineInventoryState<T extends MachineLike> = Readonly<{
    activeServerId: string;
    activeMachines?: readonly T[];
    /** Read the addressed row through the store's index when one is available. */
    activeMachineRecords?: Readonly<Record<string, T | undefined>>;
    machineRecordsByServerId?: Readonly<Record<string, Readonly<Record<string, T | undefined>> | undefined>>;
    machineListByServerId: Readonly<Record<string, ReadonlyArray<T> | null | undefined>>;
    machineListStatusByServerId?: Readonly<Record<string, MachineInventoryStatus>>;
    machineId?: string;
}>;
type MachineInventoryInput<T extends MachineLike> = MachineInventoryState<T> & Readonly<{
    serverId: string;
    serverIdAliases?: readonly string[];
}>;

type ResolvedMachineInventorySource =
    | Readonly<{ kind: 'active'; status: MachineInventoryStatus }>
    | Readonly<{ kind: 'scoped'; serverId: string | undefined; status: MachineInventoryStatus }>;

type CachedMachineInventorySource =
    | Readonly<{ kind: 'fixed'; result: ResolvedMachineInventorySource }>
    | Readonly<{
        kind: 'activeIfRows';
        active: Readonly<{ kind: 'active'; status: MachineInventoryStatus }>;
        scoped: Readonly<{ kind: 'scoped'; serverId: string | undefined; status: MachineInventoryStatus }>;
    }>;

const EMPTY_STATUS_MAP: Readonly<Record<string, MachineInventoryStatus>> = Object.freeze({});
const inventorySourceCache = new WeakMap<
    ProfileScopeResolver,
    WeakMap<object, WeakMap<object, Map<string, CachedMachineInventorySource>>>
>();

function readCachedMachineInventorySource(
    params: Omit<MachineInventoryInput<MachineLike>, 'activeMachines'>,
    resolveScopeId: ProfileScopeResolver,
): CachedMachineInventorySource {
    const statusMap = params.machineListStatusByServerId ?? EMPTY_STATUS_MAP;
    const aliases = params.serverIdAliases;
    const rawServerId = String(params.serverId ?? '');
    const rawActiveServerId = String(params.activeServerId ?? '');
    const cacheKey = !aliases || aliases.length === 0
        ? `${rawServerId}\0${rawActiveServerId}`
        : `${rawServerId}\0${rawActiveServerId}\0${aliases.join('\0')}`;

    let byList = inventorySourceCache.get(resolveScopeId);
    let byStatus = byList?.get(params.machineListByServerId);
    let byKey = byStatus?.get(statusMap);
    const cached = byKey?.get(cacheKey);
    if (cached !== undefined) return cached;

    const activeServerId = rawActiveServerId.trim();
    const serverIds = resolveServerScopedMachineInventoryKeys(params, resolveScopeId);
    let status: MachineInventoryStatus;
    if (params.machineListStatusByServerId) {
        for (let i = 0; i < serverIds.length; i += 1) {
            const candidate = params.machineListStatusByServerId[serverIds[i]!];
            if (candidate !== undefined) {
                status = candidate;
                break;
            }
        }
    }
    // A refresh does not surrender the canonical Home's retained answer to an
    // older profile-alias snapshot. Rows and readiness resolve the same ordered keys.
    let scopedServerId: string | undefined;
    for (let i = 0; i < serverIds.length; i += 1) {
        const sid = serverIds[i]!;
        if (Array.isArray(params.machineListByServerId[sid])) {
            scopedServerId = sid;
            break;
        }
    }

    let entry: CachedMachineInventorySource;
    const scopedStatus = scopedServerId ? params.machineListStatusByServerId?.[scopedServerId] : undefined;
    if (scopedServerId && (scopedStatus === 'idle' || scopedStatus === 'error')) {
        entry = { kind: 'fixed', result: Object.freeze({ kind: 'scoped', serverId: scopedServerId, status }) };
    } else {
        let targetsActiveServer = false;
        if (activeServerId.length > 0) {
            for (let i = 0; i < serverIds.length; i += 1) {
                if (areServerProfileIdentifiersEquivalent(serverIds[i]!, activeServerId, resolveScopeId)) {
                    targetsActiveServer = true;
                    break;
                }
            }
        }
        if (targetsActiveServer) {
            const activeResult = Object.freeze({ kind: 'active' as const, status });
            entry = status === 'idle'
                ? { kind: 'fixed', result: activeResult }
                : {
                    kind: 'activeIfRows',
                    active: activeResult,
                    scoped: Object.freeze({ kind: 'scoped' as const, serverId: scopedServerId, status }),
                };
        } else {
            entry = { kind: 'fixed', result: Object.freeze({ kind: 'scoped', serverId: scopedServerId, status }) };
        }
    }

    if (!byList) {
        byList = new WeakMap();
        inventorySourceCache.set(resolveScopeId, byList);
    }
    if (!byStatus) {
        byStatus = new WeakMap();
        byList.set(params.machineListByServerId, byStatus);
    }
    if (!byKey) {
        byKey = new Map();
        byStatus.set(statusMap, byKey);
    }
    byKey.set(cacheKey, entry);
    return entry;
}

export function resolveServerScopedMachineInventory<T extends MachineLike>(params: MachineInventoryInput<T>,
    resolveScopeId: ProfileScopeResolver = captureServerProfileScopeResolver()): Readonly<{
    machines: ReadonlyArray<T> | null;
    status: MachineInventoryStatus;
}> {
    const { activeMachineRecords, machineId } = params;
    let activeRows: readonly T[] | undefined;
    const readActiveRows = (): readonly T[] => {
        if (activeRows !== undefined) return activeRows;
        if (params.activeMachines !== undefined) {
            activeRows = params.activeMachines;
            return activeRows;
        }
        if (!activeMachineRecords) {
            activeRows = [];
            return activeRows;
        }
        const rows: T[] = [];
        for (const id in activeMachineRecords) {
            if (!Object.hasOwn(activeMachineRecords, id)) continue;
            const row = activeMachineRecords[id];
            if (row !== undefined) rows.push(row);
        }
        activeRows = rows;
        return activeRows;
    };

    const cachedSource = readCachedMachineInventorySource(params, resolveScopeId);
    let source: ResolvedMachineInventorySource;
    if (cachedSource.kind === 'fixed') {
        source = cachedSource.result;
    } else {
        let hasActive = false;
        if (!machineId || !activeMachineRecords) {
            hasActive = readActiveRows().length > 0;
        } else if (Object.hasOwn(activeMachineRecords, machineId) && activeMachineRecords[machineId]) {
            hasActive = true;
        } else {
            for (const id in activeMachineRecords) {
                if (activeMachineRecords[id]) {
                    hasActive = true;
                    break;
                }
            }
        }
        source = hasActive ? cachedSource.active : cachedSource.scoped;
    }
    const { status } = source;
    if (source.kind === 'scoped' && !source.serverId) return { machines: null, status };
    const scopedServerId = source.kind === 'scoped' ? source.serverId : undefined;
    const records = scopedServerId ? params.machineRecordsByServerId?.[scopedServerId] : activeMachineRecords;
    if (machineId) {
        let machine: T | undefined;
        if (records) {
            machine = Object.hasOwn(records, machineId) ? records[machineId] : undefined;
        } else {
            const rows = scopedServerId ? params.machineListByServerId[scopedServerId] : readActiveRows();
            if (rows) {
                for (let i = 0; i < rows.length; i += 1) {
                    if (rows[i]!.id === machineId) {
                        machine = rows[i]!;
                        break;
                    }
                }
            }
        }
        // An observed list without the requested Machine still answers the inventory read.
        return { machines: machine ? [machine] : [], status };
    }
    const rows = scopedServerId ? params.machineListByServerId[scopedServerId] : readActiveRows();
    return { machines: rows ?? null, status };
}

/** Whether this Home's inventory has neither been read nor reported that it cannot be read. */
export function isServerScopedMachineInventoryUnread(
    state: Partial<Pick<MachineInventoryState<MachineLike>, 'machineListByServerId' | 'machineListStatusByServerId'>>,
    serverId: string,
): boolean {
    const { machines, status } = resolveServerScopedMachineInventory({
        serverId,
        activeServerId: '',
        machineListByServerId: state.machineListByServerId ?? {},
        machineListStatusByServerId: state.machineListStatusByServerId,
    });
    return machines === null && status !== 'error' && status !== 'signedOut';
}

export function resolveServerScopedMachines<T extends MachineLike>(params: Parameters<typeof resolveServerScopedMachineInventory<T>>[0], resolveScopeId?: ProfileScopeResolver): ReadonlyArray<T> | null {
    return resolveServerScopedMachineInventory(params, resolveScopeId).machines;
}

/** Select requested rows after scope resolution, keeping the first matching inventory row. */
export function selectMachineInventoryRowsById<T extends Readonly<{ id: string }>>(
    machines: readonly T[] | null | undefined,
    machineIds: readonly string[],
): readonly (T | null)[] {
    if (machineIds.length <= 1) return machineIds.map(id => id ? machines?.find(machine => machine.id === id) ?? null : null);
    const byId = new Map<string, T>();
    for (const machine of machines ?? []) {
        if (!byId.has(machine.id)) byId.set(machine.id, machine);
    }
    return machineIds.map(id => id ? byId.get(id) ?? null : null);
}

/**
 * Looks up one requested machine after server scope resolution. It deliberately
 * does not choose another machine when the requested id is absent.
 */
export function resolveExactServerScopedMachine<T extends MachineWithId>(params: MachineInventoryInput<T> & Readonly<{
    machineId: string;
}>): T | null {
    const machineId = String(params.machineId ?? '').trim();
    if (!machineId) return null;

    return resolveServerScopedMachineInventory({
        serverId: params.serverId, serverIdAliases: params.serverIdAliases, activeServerId: params.activeServerId,
        get activeMachines() { return params.activeMachines; },
        activeMachineRecords: params.activeMachineRecords,
        machineListByServerId: params.machineListByServerId,
        machineRecordsByServerId: params.machineRecordsByServerId,
        machineListStatusByServerId: params.machineListStatusByServerId,
        machineId,
    }).machines?.[0] ?? null;
}

/**
 * Converts an Administration-owned portable `{ serverIdentityId, machineId }`
 * into the incumbent machine-RPC routing pair. It never borrows another Home or
 * chooses a different machine: unavailable profile correspondence and a missing
 * exact machine remain distinct terminal results for the Administration owner.
 * `resolved` proves correspondence only; revoked/replaced/offline/locked facts
 * still require Administration availability admission before any RPC.
 */
export function resolvePortableMachineAdministrationTarget<T extends MachineWithId>(params: Readonly<{
    target: MachineAdministrationTargetV1;
    activeServerId: string;
    activeMachines: ReadonlyArray<T>;
    machineListByServerId: Readonly<Record<string, ReadonlyArray<T> | null | undefined>>;
    machineRecordsByServerId?: MachineInventoryState<T>['machineRecordsByServerId'];
    machineListStatusByServerId?: Readonly<Record<string, 'idle' | 'loading' | 'signedOut' | 'error' | undefined>>;
}>): PortableMachineAdministrationTargetResolution<T> {
    const profileResolution = resolveServerProfileForPortableIdentity(params.target.serverIdentityId);
    if (profileResolution.kind === 'missing') {
        return Object.freeze({ kind: 'missingServer', target: params.target });
    }
    if (profileResolution.kind === 'ambiguous') {
        return Object.freeze({
            kind: 'ambiguousServer',
            target: params.target,
            profiles: profileResolution.profiles,
        });
    }

    const { profile } = profileResolution;
    const serverIdAliases = [
        params.target.serverIdentityId,
        profile.serverIdentityId,
        ...(profile.legacyServerIds ?? []),
    ].filter((serverId, index, ids): serverId is string => (
        typeof serverId === 'string'
        && serverId.trim().length > 0
        && serverId !== profile.id
        && ids.indexOf(serverId) === index
    ));
    const machine = resolveExactServerScopedMachine<T>({
        machineId: params.target.machineId,
        serverId: profile.id,
        serverIdAliases,
        activeServerId: params.activeServerId,
        activeMachines: params.activeMachines,
        machineListByServerId: params.machineListByServerId,
        machineRecordsByServerId: params.machineRecordsByServerId,
        machineListStatusByServerId: params.machineListStatusByServerId,
    });
    if (!machine) {
        return Object.freeze({
            kind: 'missingMachine',
            target: params.target,
            serverId: profile.id,
            profile,
        });
    }

    return Object.freeze({
        kind: 'resolved',
        target: params.target,
        serverId: profile.id,
        profile,
        machine,
    });
}

export function filterVisibleMachines<T extends MachineLike>(machines: ReadonlyArray<T>): T[] {
    return machines.filter((machine) => {
        const revokedAt = machine.revokedAt;
        return !(typeof revokedAt === 'number' && Number.isFinite(revokedAt) && revokedAt > 0);
    });
}
