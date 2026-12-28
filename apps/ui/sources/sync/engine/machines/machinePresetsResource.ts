import { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1, MANAGED_MACHINE_PRESET_PAGE_SIZE_V1, type ManagedMachinePresetRevisionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { retainDeep, retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import { createMachinePresetCollectionClient, type ManagedMachinePresetListEntryV1, type MachinePresetCollectionFilter } from '@/sync/ops/machines/machinePresetCollectionClient';
import { subscribeHomeAccountChange, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';

export type MachinePresetQueryState<T> = Readonly<{
    value: T | null;
    loading: boolean;
    error: string | null;
    approval?: ActionApprovalRegistration;
}>;
export type MachinePresetContentSnapshot = MachinePresetQueryState<readonly ManagedMachinePresetListEntryV1[]> & Readonly<{ nextCursor?: string }>;
type RevisionSnapshot = MachinePresetQueryState<Readonly<Record<string, ManagedMachinePresetRevisionV1>>>;
const projectionRank = { count: 1, revisions: 2, content: 3 } as const;
type Projection = keyof typeof projectionRank;
type Demand = Projection | 'page';
type ReadMode = 'refresh' | 'append' | 'metadata';

const readsContent = (projection: Demand) => projection === 'content' || projection === 'page';
type CountSnapshot = MachinePresetQueryState<number>;
type Consumer = Readonly<{ onApprovalPending?: (approval: ActionApprovalRegistration) => void; projection: Demand }>;
type PendingRead = { controller: AbortController; awaitingApproval: boolean; projection: Demand };
type Entry = {
    lifetime: ServerAccountScopeLifetime;
    homeId: string;
    sharedWithTeamId?: string;
    presetIds?: readonly string[];
    snapshot: MachinePresetContentSnapshot;
    revisions: RevisionSnapshot;
    count: CountSnapshot;
    settledProjection: Projection | null;
    consumers: Set<Consumer>;
    retirement: { dispose(): void };
    read: PendingRead | null;
    stale: boolean;
};
export type MachinePresetResourceFilter = MachinePresetCollectionFilter & Readonly<{ presetIds?: readonly string[] }>;

const empty: MachinePresetContentSnapshot = { value: null, loading: true, error: null };
const emptyRevisions: RevisionSnapshot = { value: null, loading: true, error: null };
const emptyCount: CountSnapshot = { value: null, loading: true, error: null };
const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const scopeId = (serverId: string) => resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
const queryKey = (serverId: string, filter?: MachinePresetResourceFilter) => JSON.stringify([scopeId(serverId), filter?.sharedWithTeamId ?? null, filter?.presetIds === undefined ? null : [...new Set(filter.presetIds)].sort()]);
const homeEntries = (serverId: string) => [...entries.values()].filter(entry => scopeId(entry.lifetime.scope.serverId) === scopeId(serverId));
let stopObserving: (() => void) | undefined;
let stopDemanding: (() => void) | undefined;
let demandedHomeSet = new Set<string>();
let demandedHomes = '';

export function isMachinePresetAccessLost(code: string): boolean {
    return code === 'permission_denied'
        || code === 'preset_not_found'
        || code === 'action_account_scope_changed'
        || code === 'team_authentication_required'
        || code === 'team_authentication_unavailable';
}

export function homeAccountChangeAffectsMachinePresetList(event: HomeAccountChangeEvent): boolean {
    return event.source === 'snapshot'
        || event.entityIds?.includes(MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1) === true
        || event.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1) === true;
}

function notify(serverId: string) {
    for (const listener of listeners.get(serverId) ?? []) listener();
}

function publish(serverId: string, entry: Entry, countNext: CountSnapshot, contentNext?: MachinePresetContentSnapshot, revisionsNext?: RevisionSnapshot) {
    const snapshot = contentNext ? retainShallow(entry.snapshot, contentNext) : entry.snapshot;
    const revisions = revisionsNext ? retainShallow(entry.revisions, revisionsNext) : entry.revisions;
    const count = retainShallow(entry.count, countNext);
    if (snapshot === entry.snapshot && revisions === entry.revisions && count === entry.count) return;
    entry.snapshot = snapshot;
    entry.revisions = revisions;
    entry.count = count;
    notify(serverId);
}

const contentIndexes = new WeakMap<readonly ManagedMachinePresetListEntryV1[], ReadonlyMap<string, ManagedMachinePresetListEntryV1>>();
function selectCurrentContent(serverId: string, entry: Entry): readonly ManagedMachinePresetListEntryV1[] | null {
    if (!entry.presetIds) return null;
    const full = entries.get(queryKey(serverId));
    const content = full?.snapshot.value;
    if (!full || !content || full.lifetime !== entry.lifetime || full.homeId !== entry.homeId
        || full.settledProjection !== 'content' || full.stale || full.snapshot.error) return null;
    let index = contentIndexes.get(content);
    if (!index) {
        index = new Map(content.map(preset => [preset.id, preset]));
        contentIndexes.set(content, index);
    }
    return entry.presetIds.flatMap(id => {
        const preset = index.get(id);
        return preset ? [preset] : [];
    });
}

function load(serverId: string, entry: Entry, mode: ReadMode = 'refresh') {
    if (entry.read || !entry.lifetime.isCurrent() || entry.consumers.size === 0) return;
    if (mode === 'refresh' && !entry.stale) return;
    const cursor = mode === 'append' ? entry.snapshot.nextCursor : undefined;
    if (mode === 'append' && (entry.stale || cursor === undefined)) return;
    let complete: Projection | undefined;
    let wantsPage = false;
    for (const { projection } of entry.consumers) {
        if (projection === 'page') wantsPage = true;
        else if (!complete || projectionRank[projection] > projectionRank[complete]) complete = projection;
    }
    if (mode === 'append' && !wantsPage) return;
    if (mode === 'metadata' && (!complete || complete === 'content'
        || (entry.settledProjection && projectionRank[entry.settledProjection] >= projectionRank[complete]))) return;
    const projection: Demand | undefined = mode === 'append' || (mode === 'refresh' && wantsPage && complete !== 'content')
        ? 'page' : complete;
    if (!projection) return;
    const read: PendingRead = { controller: new AbortController(), awaitingApproval: false, projection };
    entry.read = read;
    entry.stale = false;
    if (entry.count.approval || entry.snapshot.approval) {
        const { approval: _approval, ...settled } = entry.snapshot;
        const { approval: _revisionApproval, ...settledRevisions } = entry.revisions;
        const { approval: _countApproval, ...settledCount } = entry.count;
        publish(serverId, entry, settledCount, settled, settledRevisions);
    }
    if (mode === 'append') publish(serverId, entry, entry.count, { ...entry.snapshot, loading: true, error: null });
    const current = () => !read.controller.signal.aborted && entry.lifetime.isCurrent() && entry.read === read;
    const client = createMachinePresetCollectionClient(entry.lifetime.scope, entry.homeId);
    const options = {
        ...(entry.sharedWithTeamId === undefined ? {} : { sharedWithTeamId: entry.sharedWithTeamId }),
        signal: read.controller.signal,
        onApprovalPending: (approval: ActionApprovalRegistration) => {
            if (!current()) return;
            read.awaitingApproval = true;
            publish(serverId, entry, projection === 'page' ? entry.count : { ...entry.count, approval },
                readsContent(projection) ? { ...entry.snapshot, approval } : undefined,
                projection === 'content' || projection === 'revisions' ? { ...entry.revisions, approval } : undefined);
            for (const consumer of entry.consumers) consumer.onApprovalPending?.(approval);
        },
        onApprovalSettled: () => { read.awaitingApproval = false; },
    };
    const request = async () => {
        if (entry.presetIds && projection === 'content') {
            const existing = selectCurrentContent(serverId, entry);
            return existing ? { kind: 'succeeded' as const, value: existing } : client.listConfigured(entry.presetIds, options);
        }
        if (projection === 'content') return client.list(options);
        if (projection === 'page') {
            const result = await client.listPage({ ...options, limit: MANAGED_MACHINE_PRESET_PAGE_SIZE_V1, cursor });
            if (result.kind === 'failed') return result;
            if (result.value.kind !== 'listed') return { kind: 'failed' as const, code: 'invalid_action_output' };
            const held = cursor === undefined ? null : entry.snapshot.value;
            return { kind: 'succeeded' as const, value: held ? [...held, ...result.value.presets] : result.value.presets, cursor: result.value.cursor };
        }
        if (projection === 'count') {
            const result = await client.listPage({ ...options, projection });
            if (result.kind === 'failed') return result;
            return result.value.kind === 'count'
                ? { kind: 'succeeded' as const, value: result.value.count }
                : { kind: 'failed' as const, code: 'invalid_action_output' };
        }
        const presets: ManagedMachinePresetRevisionV1[] = [];
        let nextCursor: string | undefined;
        do {
            const result = await client.listPage({ ...options, projection, cursor: nextCursor, ...(entry.presetIds ? { ids: [...entry.presetIds] } : {}) });
            if (result.kind === 'failed') return result;
            if (result.value.kind !== 'revisions') return { kind: 'failed' as const, code: 'invalid_action_output' };
            presets.push(...result.value.presets);
            nextCursor = result.value.cursor;
        } while (nextCursor);
        return { kind: 'succeeded' as const, value: presets };
    };
    const publishFailure = (code: string) => {
        const lost = isMachinePresetAccessLost(code);
        publish(serverId, entry, projection === 'page' && !lost ? entry.count
            : { value: lost ? null : entry.count.value, loading: false, error: code },
            readsContent(projection) || lost ? {
                value: lost ? null : entry.snapshot.value, loading: false, error: code,
                ...(!lost && cursor !== undefined ? { nextCursor: cursor } : {}),
            } : undefined,
            projection === 'content' || projection === 'revisions' || lost
                ? { value: lost ? null : entry.revisions.value, loading: false, error: code } : undefined);
    };
    void request().then(result => {
        if (!current()) return;
        if (result.kind === 'failed') { publishFailure(result.code); return; }
        if (typeof result.value === 'number') {
            entry.settledProjection = 'count';
            publish(serverId, entry, { value: result.value, loading: false, error: null });
            return;
        }
        const nextCursor = 'cursor' in result ? result.cursor : undefined;
        const content = readsContent(projection) ? {
            value: retainKeyedRows(entry.snapshot.value,
                result.value.filter((preset): preset is ManagedMachinePresetListEntryV1 => 'contentEncryptionMode' in preset), preset => preset.id),
            loading: false, error: null,
            ...(nextCursor === undefined ? {} : { nextCursor }),
        } : undefined;
        // A prefix can answer picker demand. Counts, revision maps and exact-id reuse require the complete projection.
        if (nextCursor !== undefined) {
            publish(serverId, entry, entry.count, content);
            return;
        }
        entry.settledProjection = readsContent(projection) ? 'content' : 'revisions';
        let activeCount = 0;
        const headers: Record<string, ManagedMachinePresetRevisionV1> = Object.create(null);
        for (const preset of result.value) {
            if (preset.archivedAt === undefined) activeCount += 1;
            if (preset.setupRevision !== undefined) headers[preset.id] = {
                id: preset.id, homeId: preset.homeId, revision: preset.revision, setupRevision: preset.setupRevision,
                ...(preset.archivedAt === undefined ? {} : { archivedAt: preset.archivedAt }),
            };
        }
        publish(serverId, entry, { value: activeCount, loading: false, error: null }, content,
            { value: retainDeep(entry.revisions.value ?? undefined, headers), loading: false, error: null });
    }).catch(() => {
        if (current()) publishFailure('request_failed');
    }).finally(() => {
        if (entry.read !== read) return;
        entry.read = null;
        if (entry.stale) load(serverId, entry);
        else if (projection === 'page') load(serverId, entry, 'metadata');
    });
}

export function invalidateMachinePresets(serverId: string): void {
    const id = scopeId(serverId);
    const invalidated = homeEntries(id).filter(entry => !entry.read?.awaitingApproval);
    for (const entry of invalidated) {
        // An approved read has not executed yet; its eventual answer covers this change.
        entry.stale = true;
        entry.settledProjection = null;
        entry.read?.controller.abort();
        entry.read = null;
    }
    for (const entry of invalidated) load(id, entry);
}

function reconcileObservation() {
    const homes = [...new Set([...entries.values()].filter(entry => entry.consumers.size > 0)
        .map(entry => scopeId(entry.lifetime.scope.serverId)))].sort();
    const nextDemandedHomeSet = new Set(homes);
    const hasUndemandedEntries = [...entries.values()].some(entry => !nextDemandedHomeSet.has(scopeId(entry.lifetime.scope.serverId)));
    demandedHomeSet = nextDemandedHomeSet;

    if (hasUndemandedEntries && !stopObserving) {
        // Retained rows without active consumers hear changes on existing connections without demanding Home sockets.
        stopObserving = subscribeHomeAccountChange(event => {
            if (!demandedHomeSet.has(scopeId(event.serverId)) && homeAccountChangeAffectsMachinePresetList(event)) {
                invalidateMachinePresets(event.serverId);
            }
        });
    } else if (!hasUndemandedEntries) {
        stopObserving?.();
        stopObserving = undefined;
    }

    const key = JSON.stringify(homes);
    if (key === demandedHomes) return;
    stopDemanding?.();
    const readNotCurrent = (entry: Entry) => entry.read === null && [...entry.consumers].some(({ projection }) => {
        const snapshot = readsContent(projection) ? entry.snapshot : projection === 'count' ? entry.count : entry.revisions;
        return snapshot.value === null || snapshot.error !== null;
    });
    // One subscription owns both live invalidation and reconnect retry for actively demanded Homes.
    stopDemanding = homes.length ? subscribeHomeAccountChange(event => {
        if (homeAccountChangeAffectsMachinePresetList(event)
            || (event.source === 'connected' && homeEntries(event.serverId).some(readNotCurrent))) {
            invalidateMachinePresets(event.serverId);
        }
    }, { serverIds: homes, reconnect: { readNotCurrent: () => homes.some(id => homeEntries(id).some(readNotCurrent)) } }) : undefined;
    demandedHomes = key;
}

function retire(key: string, entry: Entry) {
    entry.read?.controller.abort();
    entry.retirement.dispose();
    if (entries.get(key) !== entry) return;
    entries.delete(key);
    reconcileObservation();
    notify(scopeId(entry.lifetime.scope.serverId));
}

/** Account-owned settled content survives page bindings; credential retirement withdraws it synchronously. */
export function retainMachinePresets(lifetime: ServerAccountScopeLifetime, homeId: string,
    onApprovalPending?: (approval: ActionApprovalRegistration) => void,
    options?: MachinePresetResourceFilter & Readonly<{ projection?: Demand }>): () => void {
    const projection = options?.projection ?? 'content';
    const owner = readServerAccountScopeOwnerLifetime(lifetime);
    if (!owner.isCurrent()) return () => {};
    const id = scopeId(owner.scope.serverId);
    const key = queryKey(id, options);
    let entry = entries.get(key);
    if (entry && (entry.homeId !== homeId || entry.lifetime !== owner)) {
        retire(key, entry);
        entry = undefined;
    }
    if (!entry) {
        const created: Entry = { lifetime: owner, homeId, sharedWithTeamId: options?.sharedWithTeamId, presetIds: options?.presetIds,
            snapshot: empty, revisions: emptyRevisions, count: emptyCount, settledProjection: null, consumers: new Set(),
            retirement: { dispose() {} }, read: null, stale: true };
        entries.set(key, created);
        created.retirement = owner.onRetire(() => retire(key, created));
        entry = created;
    }
    const retained = entry;
    const consumer: Consumer = { onApprovalPending, projection };
    retained.consumers.add(consumer);
    const pending = retained.read?.projection;
    const coveredRank = Math.max(retained.settledProjection ? projectionRank[retained.settledProjection] : 0,
        pending && pending !== 'page' ? projectionRank[pending] : 0);
    if (projection === 'page') {
        if (retained.snapshot.value === null && (!pending || !readsContent(pending))) retained.stale = true;
    } else if (projectionRank[projection] > coveredRank && (pending !== 'page' || projection === 'content')) {
        // A complete consumer can upgrade a pending first page. Count/revision readers can wait for that page:
        // a complete first page may already contain the metadata they need.
        if (retained.read) {
            retained.read.controller.abort();
            retained.read = null;
        }
        if (projection === 'content' || retained.snapshot.nextCursor === undefined) retained.stale = true;
    }
    reconcileObservation();
    load(id, retained, retained.stale ? 'refresh' : 'metadata');
    const approval = retained.count.approval ?? (readsContent(projection) ? retained.snapshot.approval : undefined);
    if (approval) onApprovalPending?.(approval);
    return () => {
        retained.consumers.delete(consumer);
        if (retained.consumers.size === 0 && retained.read) {
            retained.read.controller.abort();
            retained.read = null;
            retained.stale = true;
        }
        reconcileObservation();
    };
}

function readCurrentEntry(serverId: string, homeId: string, accountId?: string, filter?: MachinePresetResourceFilter): Entry | undefined {
    const entry = entries.get(queryKey(serverId, filter));
    return entry?.lifetime.isCurrent() && entry.homeId === homeId
        && getServerProfileById(serverId)?.serverIdentityId === homeId
        && (accountId === undefined || entry.lifetime.scope.accountId === accountId) ? entry : undefined;
}

export function loadNextMachinePresetsPage(lifetime: ServerAccountScopeLifetime, homeId: string, filter?: MachinePresetResourceFilter): void {
    const owner = readServerAccountScopeOwnerLifetime(lifetime);
    const { serverId, accountId } = owner.scope;
    const entry = readCurrentEntry(serverId, homeId, accountId, filter);
    if (entry?.lifetime === owner) load(scopeId(serverId), entry, 'append');
}

export function readMachinePresetsSnapshot(serverId: string, homeId: string, accountId?: string, filter?: MachinePresetResourceFilter): MachinePresetContentSnapshot {
    return readCurrentEntry(serverId, homeId, accountId, filter)?.snapshot ?? empty;
}

export function readMachinePresetRevisionsSnapshot(serverId: string, homeId: string, accountId?: string, filter?: MachinePresetResourceFilter): RevisionSnapshot {
    return readCurrentEntry(serverId, homeId, accountId, filter)?.revisions ?? emptyRevisions;
}

export function readMachinePresetCountSnapshot(serverId: string, homeId: string, accountId: string): CountSnapshot {
    return readCurrentEntry(serverId, homeId, accountId)?.count ?? emptyCount;
}

export function subscribeMachinePresets(serverIds: readonly string[], listener: () => void): () => void {
    const ids = [...new Set(serverIds.map(scopeId))];
    for (const id of ids) {
        const subscriptions = listeners.get(id) ?? new Set();
        subscriptions.add(listener);
        listeners.set(id, subscriptions);
    }
    return () => {
        for (const id of ids) {
            const subscriptions = listeners.get(id);
            subscriptions?.delete(listener);
            if (subscriptions?.size === 0) listeners.delete(id);
        }
    };
}
