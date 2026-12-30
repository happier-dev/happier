import type { WorkspaceSyncStatusV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { getWorkspaceSyncStatus, listWorkspaceSyncStatusSnapshot, watchWorkspaceSyncStatuses } from '@/sync/ops/workspaceSync';
import type { WorkspaceSyncStatusWatchSnapshotV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { isMachineRpcTimeoutError } from '@happier-dev/protocol/rpcErrors';
import { createSharedSubscriptionStore } from '@/sync/runtime/subscriptions/sharedSubscriptionStore';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { invalidateWorkspaceSyncConflicts } from './workspaceSyncConflictStore';

export type WorkspaceSyncStatusScope = Readonly<{
    serverId?: string | null;
    controllerMachineId: string;
    relationshipId: string;
}>;

export type WorkspaceSyncStatusSnapshot = Readonly<{
    phase: 'idle' | 'loading' | 'refreshing' | 'ready' | 'error';
    status: WorkspaceSyncStatusV1 | null;
    error: unknown | null;
}>;

type Entry = {
    scope: WorkspaceSyncStatusScope;
    snapshot: WorkspaceSyncStatusSnapshot;
    listeners: Set<() => void>;
    inFlight: Promise<WorkspaceSyncStatusV1 | null> | null;
    admissionGeneration: number;
    requestController: AbortController | null;
};

const entries = new Map<string, Entry>();
type ControllerRead = {
    scopes: Map<string, Readonly<{ scope: WorkspaceSyncStatusScope; generation: number }>>;
    inFlight: Promise<void>;
    invalidated: boolean;
    controller: AbortController;
};

const controllerReads = new Map<string, ControllerRead>();
type StatusObservation = {
    entries: Set<Entry>;
    stop: (() => void) | null;
};
const statusObservations = new Map<string, StatusObservation>();
const seededControllerRevisions = new Map<string, number>();
const IDLE_SNAPSHOT: WorkspaceSyncStatusSnapshot = { phase: 'idle', status: null, error: null };

type ControllerScope = Pick<WorkspaceSyncStatusScope, 'serverId' | 'controllerMachineId'>;
type WatchSnapshot = Readonly<{
    snapshot: WorkspaceSyncStatusWatchSnapshotV1;
    admissions: readonly Readonly<{ entry: Entry; generation: number }>[];
}>;

// The Machine store reaches this module from storage. Keep the Socket transport
// off that static graph (storage -> apiSocket -> storage would be a cycle); the
// watch request itself is issued through the same lazily loaded transport.
function subscribeControllerRecovery(input: ControllerScope, recover: (revalidate?: boolean) => void): () => void {
    let stop: (() => void) | null = null;
    let retired = false;
    void import('@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery').then(({ subscribeMachineRpcRecovery }) => {
        if (!retired) stop = subscribeMachineRpcRecovery({ serverId: input.serverId, machineId: input.controllerMachineId }, recover);
    });
    return () => {
        retired = true;
        stop?.();
    };
}

// The shared owner supplies cancellation, parked renewal and transport recovery.
// Per-relationship entries remain the sole retained display/status owner.
const controllerWatches = createSharedSubscriptionStore<ControllerScope, number | undefined, WatchSnapshot, typeof watchWorkspaceSyncStatuses, typeof watchWorkspaceSyncStatuses>({
    emptyState: undefined,
    createState: () => undefined,
    normalizeInput: input => ({ ...input, serverId: input.serverId ?? null }),
    storeKey: controllerKeyFor,
    defaultSnapshotClient: watchWorkspaceSyncStatuses,
    watchAfterRefresh: true,
    shouldWatch: revision => revision !== undefined,
    // A fresh snapshot on arrival/reconnect also clears an observation error
    // when the daemon's material status has not changed since the last reply.
    refresh: async ({ input, snapshotClient, signal }) => {
        const key = controllerKeyFor(input);
        const seededRevision = seededControllerRevisions.get(key);
        if (seededRevision !== undefined) {
            seededControllerRevisions.delete(key);
            return seededRevision;
        }
        const admissions = statusWatchAdmissions(input);
        try {
            const reply = await snapshotClient({ ...input, relationshipIds: admissions.map(({ entry }) => entry.scope.relationshipId), signal });
            if (signal?.aborted || !reply.changed) return undefined;
            applyStatusWatchSnapshot({ snapshot: reply.snapshot, admissions });
            return reply.snapshot.revision;
        } catch (error) {
            if (!signal?.aborted) publishStatusWatchError(admissions, error);
            return undefined;
        }
    },
    defaultWatchClient: watchWorkspaceSyncStatuses,
    subscribeRecovery: subscribeControllerRecovery,
    applySnapshot: (_state, reply) => reply.snapshot.revision,
    onWatchSnapshot: (_input, reply) => applyStatusWatchSnapshot(reply),
    watch: async ({ input, state, watchClient, signal }) => {
        const admissions = statusWatchAdmissions(input);
        try {
            const reply = await watchClient({ ...input, relationshipIds: admissions.map(({ entry }) => entry.scope.relationshipId), sinceRevision: state, signal });
            return reply.changed
                ? { status: 'changed', snapshot: { snapshot: reply.snapshot, admissions } }
                : { status: 'idle' };
        } catch (error) {
            if (signal?.aborted) return { status: 'unavailable' };
            if (isMachineRpcTimeoutError(error)) return { status: 'retry' };
            publishStatusWatchError(admissions, error);
            return { status: 'unavailable' };
        }
    },
});

function statusWatchAdmissions(input: ControllerScope): WatchSnapshot['admissions'] {
    return [...(statusObservations.get(controllerKeyFor(input))?.entries ?? [])]
        .map(entry => ({ entry, generation: entry.admissionGeneration }));
}

function applyStatusWatchSnapshot(reply: WatchSnapshot): void {
    const byId = new Map(reply.snapshot.statuses.map(status => [status.relationshipId, status] as const));
    for (const { entry, generation } of reply.admissions) {
        if (entry.listeners.size === 0 || entry.admissionGeneration !== generation) continue;
        applyObservedStatus(entry, byId.get(entry.scope.relationshipId) ?? null);
    }
}

function publishStatusWatchError(admissions: WatchSnapshot['admissions'], error: unknown): void {
    for (const { entry, generation } of admissions) {
        if (entry.listeners.size > 0 && entry.admissionGeneration === generation) {
            publish(entry, { phase: 'error', status: entry.snapshot.status, error });
        }
    }
}

function pauseStatusObservation(observation: StatusObservation | undefined): void {
    observation?.stop?.();
    if (observation) observation.stop = null;
}

function startStatusObservation(key: string, observation: StatusObservation): void {
    if (observation.stop || controllerReads.has(key)) return;
    const observed = [...observation.entries];
    if (observed.length === 0 || observed.some(entry => entry.inFlight || entry.snapshot.phase === 'idle')) return;
    const scope = observed[0]?.scope;
    if (scope) observation.stop = controllerWatches.subscribe(scope, () => {});
}

type StatusRefreshOptions = Readonly<{ conflictsAlreadyInvalidated?: true }>;

function applyObservedStatus(
    entry: Entry,
    status: WorkspaceSyncStatusV1 | null,
    options?: StatusRefreshOptions,
): void {
    const previous = entry.snapshot.status;
    publish(entry, { phase: 'ready', status, error: null });
    if (!options?.conflictsAlreadyInvalidated && previous && entry.snapshot.status !== previous) {
        invalidateWorkspaceSyncConflicts(entry.scope);
    }
}

function keyFor(scope: WorkspaceSyncStatusScope): string {
    return JSON.stringify([scope.serverId ?? null, scope.controllerMachineId, scope.relationshipId]);
}

function controllerKeyFor(scope: Pick<WorkspaceSyncStatusScope, 'serverId' | 'controllerMachineId'>): string {
    return JSON.stringify([scope.serverId ?? null, scope.controllerMachineId]);
}

let homeCredentialChangeSubscribed = false;

function clearEntriesForDepartedHome(serverId: string): void {
    for (const [entryKey, entry] of [...entries.entries()]) {
        const matchesServer = !entry.scope.serverId
            || areServerProfileIdentifiersEquivalent(serverId, entry.scope.serverId);
        if (!matchesServer) continue;
        const controllerKey = controllerKeyFor(entry.scope);
        const currentRead = controllerReads.get(controllerKey);
        if (currentRead) {
            currentRead.invalidated = true;
            controllerReads.delete(controllerKey);
            currentRead.controller.abort();
        }
        const observation = statusObservations.get(controllerKey);
        if (observation) {
            pauseStatusObservation(observation);
            statusObservations.delete(controllerKey);
        }
        seededControllerRevisions.delete(controllerKey);
        controllerWatches.invalidate({
            serverId: entry.scope.serverId ?? null,
            controllerMachineId: entry.scope.controllerMachineId,
        });
        entry.admissionGeneration += 1;
        entry.requestController?.abort();
        entry.requestController = null;
        entry.inFlight = null;
        publish(entry, IDLE_SNAPSHOT);
        entries.delete(entryKey);
    }
}

function ensureHomeCredentialChangeSubscription(): void {
    if (homeCredentialChangeSubscribed) return;
    homeCredentialChangeSubscribed = true;
    subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!accountLeft) return;
        clearEntriesForDepartedHome(event.serverId);
    });
}

function entryFor(scope: WorkspaceSyncStatusScope): Entry {
    ensureHomeCredentialChangeSubscription();
    const key = keyFor(scope);
    const existing = entries.get(key);
    if (existing) return existing;
    const entry: Entry = { scope, snapshot: IDLE_SNAPSHOT, listeners: new Set(), inFlight: null, admissionGeneration: 0, requestController: null };
    entries.set(key, entry);
    return entry;
}

function publish(entry: Entry, snapshot: WorkspaceSyncStatusSnapshot): void {
    const previous = entry.snapshot;
    let status = snapshot.status;
    if (previous.status && status && previous.status !== status) {
        const alpha = sameStrictJsonValue(previous.status.endpointStates.alpha, status.endpointStates.alpha)
            ? previous.status.endpointStates.alpha : status.endpointStates.alpha;
        const beta = sameStrictJsonValue(previous.status.endpointStates.beta, status.endpointStates.beta)
            ? previous.status.endpointStates.beta : status.endpointStates.beta;
        const endpointStates = alpha === previous.status.endpointStates.alpha && beta === previous.status.endpointStates.beta
            ? previous.status.endpointStates : { alpha, beta };
        status = { ...status, endpointStates };
        if (sameStrictJsonValue(previous.status, status)) status = previous.status;
    }
    if (previous.phase === snapshot.phase && previous.status === status && previous.error === snapshot.error) return;
    if (snapshot.status !== status) snapshot = { ...snapshot, status };
    entry.snapshot = snapshot;
    for (const listener of entry.listeners) listener();
}

export function getWorkspaceSyncStatusSnapshot(scope: WorkspaceSyncStatusScope): WorkspaceSyncStatusSnapshot {
    return entryFor(scope).snapshot;
}

/** Whether a mounted subscriber is actively keeping this scope's ready status current. */
export function hasLiveWorkspaceSyncStatusSubscriber(scope: WorkspaceSyncStatusScope): boolean {
    const existing = entries.get(keyFor(scope));
    return Boolean(existing && existing.listeners.size > 0 && existing.snapshot.phase === 'ready');
}

function attachStatusSubscriber(scope: WorkspaceSyncStatusScope, listener: () => void, startImmediately: boolean): () => void {
    const entry = entryFor(scope);
    entry.listeners.add(listener);
    const key = controllerKeyFor(scope);
    let observation = statusObservations.get(key);
    if (observation) {
        if (!observation.entries.has(entry)) pauseStatusObservation(observation);
        observation.entries.add(entry);
    }
    else {
        observation = { entries: new Set([entry]), stop: null };
        statusObservations.set(key, observation);
    }
    if (startImmediately) startStatusObservation(key, observation);
    return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0) return;
        const current = statusObservations.get(key);
        pauseStatusObservation(current);
        current?.entries.delete(entry);
        if (current?.entries.size === 0) {
            pauseStatusObservation(current);
            statusObservations.delete(key);
            seededControllerRevisions.delete(key);
        }
        entry.admissionGeneration += 1;
        entry.requestController?.abort();
        entry.requestController = null;
        entry.inFlight = null;
        // Reopening a view must read the engine again even if no daemon command
        // published an invalidation while the relationship was unobserved.
        publish(entry, { ...entry.snapshot, phase: 'idle', error: null });
        if (current && current.entries.size > 0) startStatusObservation(key, current);
        const read = controllerReads.get(key);
        read?.scopes.delete(keyFor(scope));
        // Mounted summary consumers subscribe before admitting a shared list read.
        // One departing relationship must not cancel another relationship's read.
        if (read && ![...read.scopes.values()].some(value => entryFor(value.scope).listeners.size > 0)) {
            controllerReads.delete(key);
            read.controller.abort();
        }
    };
}

export function subscribeWorkspaceSyncStatus(scope: WorkspaceSyncStatusScope, listener: () => void): () => void {
    return attachStatusSubscriber(scope, listener, true);
}

/** Subscribe a set of scopes atomically: list any idle controller first, then arm its watch once. */
export function subscribeWorkspaceSyncStatuses(
    scopes: readonly WorkspaceSyncStatusScope[],
    listener: () => void,
): () => void {
    const idleScopes: WorkspaceSyncStatusScope[] = [];
    const controllerKeys = new Set<string>();
    const unsubscribers = scopes.map((scope) => {
        const unsubscribe = attachStatusSubscriber(scope, listener, false);
        const key = controllerKeyFor(scope);
        controllerKeys.add(key);
        if (getWorkspaceSyncStatusSnapshot(scope).phase === 'idle') {
            idleScopes.push(scope);
        }
        return unsubscribe;
    });
    if (idleScopes.length > 0) {
        void refreshWorkspaceSyncStatuses(idleScopes).catch(() => undefined);
    }
    for (const key of controllerKeys) {
        const observation = statusObservations.get(key);
        if (observation) startStatusObservation(key, observation);
    }
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
}

export function setWorkspaceSyncStatus(scope: WorkspaceSyncStatusScope, status: WorkspaceSyncStatusV1): void {
    const entry = entryFor(scope);
    entry.admissionGeneration += 1;
    publish(entry, { phase: 'ready', status, error: null });
    const key = controllerKeyFor(scope);
    const observation = statusObservations.get(key);
    if (observation) startStatusObservation(key, observation);
}

/** Settle unknown status after a refused command without replacing known engine state. */
export function setWorkspaceSyncStatusError(scope: WorkspaceSyncStatusScope, error: unknown): void {
    const entry = entryFor(scope);
    if (entry.snapshot.status) return;
    entry.admissionGeneration += 1;
    publish(entry, { phase: 'error', status: entry.snapshot.status, error });
}

export function applyWorkspaceSyncStatusEvent(scope: WorkspaceSyncStatusScope, status: WorkspaceSyncStatusV1): void {
    if (status.relationshipId !== scope.relationshipId || status.controllerMachineId !== scope.controllerMachineId) return;
    setWorkspaceSyncStatus(scope, status);
}

/** Machine publications carry no private status; refresh only current consumers. */
export function invalidateWorkspaceSyncStatuses(controller: Readonly<{
    serverId: string | null;
    controllerMachineId: string;
}>, options?: StatusRefreshOptions): void {
    seededControllerRevisions.delete(controllerKeyFor(controller));
    controllerWatches.invalidate(controller);
    const scopes: WorkspaceSyncStatusScope[] = [];
    const currentRead = controllerReads.get(controllerKeyFor(controller));
    if (currentRead) {
        currentRead.invalidated = true;
        controllerReads.delete(controllerKeyFor(controller));
        currentRead.controller.abort();
    }
    for (const entry of entries.values()) {
        if (controllerKeyFor(entry.scope) !== controllerKeyFor(controller)) continue;
        entry.admissionGeneration += 1;
        if (entry.listeners.size > 0) scopes.push(entry.scope);
        else publish(entry, { ...entry.snapshot, phase: 'idle', error: null });
    }
    if (scopes.length > 0) void refreshWorkspaceSyncStatuses(scopes, options).catch(() => undefined);
}

export function refreshWorkspaceSyncStatus(scope: WorkspaceSyncStatusScope): Promise<WorkspaceSyncStatusV1 | null> {
    const entry = entryFor(scope);
    if (entry.inFlight) return entry.inFlight;
    const key = controllerKeyFor(scope);
    pauseStatusObservation(statusObservations.get(key));
    publish(entry, {
        phase: entry.snapshot.status ? 'refreshing' : 'loading',
        status: entry.snapshot.status,
        error: null,
    });
    const admissionGeneration = entry.admissionGeneration;
    const controller = new AbortController();
    entry.requestController = controller;
    const inFlight = getWorkspaceSyncStatus({ ...scope, signal: controller.signal }).then(
        (status) => {
            if (entry.admissionGeneration !== admissionGeneration) return entry.snapshot.status;
            publish(entry, { phase: 'ready', status, error: null });
            return entry.snapshot.status;
        },
        (error: unknown) => {
            if (entry.admissionGeneration === admissionGeneration) {
                publish(entry, { phase: 'error', status: entry.snapshot.status, error });
            }
            throw error;
        },
    ).finally(() => {
        if (entry.inFlight === inFlight) {
            entry.inFlight = null;
            entry.requestController = null;
            const observation = statusObservations.get(key);
            if (observation) startStatusObservation(key, observation);
        }
    });
    entry.inFlight = inFlight;
    return inFlight;
}

/** One daemon list read serves every demanded relationship on this controller. */
export async function refreshWorkspaceSyncStatuses(
    scopes: readonly WorkspaceSyncStatusScope[],
    options?: StatusRefreshOptions,
): Promise<void> {
    const controllers = new Map<string, WorkspaceSyncStatusScope>();
    for (const scope of scopes) controllers.set(controllerKeyFor(scope), scope);
    await Promise.all([...controllers].map(async ([key, controller]) => {
        const current = controllerReads.get(key);
        // A dispatched selector cannot acquire later demand. Let the existing
        // read finish, then read the newly requested rows together.
        if (current) {
            const added = scopes.filter(scope => controllerKeyFor(scope) === key && !current.scopes.has(keyFor(scope)));
            if (added.length > 0) {
                await current.inFlight;
                return await refreshWorkspaceSyncStatuses(added, options);
            }
        }
        const read: ControllerRead = current ?? { scopes: new Map(), inFlight: Promise.resolve(), invalidated: false,
            controller: new AbortController() };
        for (const scope of scopes.filter((candidate) => controllerKeyFor(candidate) === key)) {
            const entry = entryFor(scope);
            const previous = read.scopes.get(keyFor(scope));
            if (previous) {
                if (previous.generation !== entry.admissionGeneration) read.invalidated = true;
                continue;
            }
            read.scopes.set(keyFor(scope), { scope, generation: entry.admissionGeneration });
            if (entry.snapshot.phase === 'idle' || entry.snapshot.phase === 'ready' || entry.snapshot.phase === 'error') {
                publish(entry, { phase: entry.snapshot.status ? 'refreshing' : 'loading', status: entry.snapshot.status, error: null });
            }
        }
        if (current) return await current.inFlight;
        // A fresh explicit read supersedes the old parked reply. Re-arm only
        // after this read settles, so an older watch cannot overwrite it.
        seededControllerRevisions.delete(key);
        pauseStatusObservation(statusObservations.get(key));
        read.inFlight = listWorkspaceSyncStatusSnapshot({ ...controller, relationshipIds: [...read.scopes.values()].map(({ scope }) => scope.relationshipId), signal: read.controller.signal }).then((snapshot) => {
            if (read.invalidated || read.controller.signal.aborted) return;
            if (snapshot.statusRevision !== undefined) {
                seededControllerRevisions.set(key, snapshot.statusRevision);
            }
            const byId = new Map(snapshot.statuses
                .filter((status) => status.controllerMachineId === controller.controllerMachineId)
                .map((status) => [status.relationshipId, status] as const));
            for (const { scope, generation } of read.scopes.values()) {
                const entry = entryFor(scope);
                if (entry.admissionGeneration !== generation) continue;
                const status = byId.get(scope.relationshipId) ?? null;
                applyObservedStatus(entry, status, options);
            }
        }, (error: unknown) => {
            for (const { scope, generation } of read.scopes.values()) {
                const entry = entryFor(scope);
                if (!read.invalidated && !read.controller.signal.aborted && entry.admissionGeneration === generation) {
                    publish(entry, { phase: 'error', status: entry.snapshot.status, error });
                }
            }
            throw error;
        }).finally(async () => {
            if (controllerReads.get(key) === read) controllerReads.delete(key);
            if (read.invalidated && !read.controller.signal.aborted) {
                const pending = [...read.scopes.values()].filter(({ scope }) => {
                    const entry = entryFor(scope);
                    return entry.listeners.size > 0;
                }).map(({ scope }) => scope);
                if (pending.length > 0) await refreshWorkspaceSyncStatuses(pending, options);
            }
            const observation = statusObservations.get(key);
            if (observation) startStatusObservation(key, observation);
        });
        controllerReads.set(key, read);
        await read.inFlight;
    }));
}

export function resetWorkspaceSyncStatusStoreForTests(): void {
    for (const observation of statusObservations.values()) {
        pauseStatusObservation(observation);
    }
    statusObservations.clear();
    seededControllerRevisions.clear();
    controllerWatches.reset();
    for (const entry of entries.values()) entry.requestController?.abort();
    for (const read of controllerReads.values()) read.controller.abort();
    entries.clear();
    controllerReads.clear();
}
