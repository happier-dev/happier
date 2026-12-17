import { SubagentRefInputV1Schema, SubagentRefV1Schema } from '@happier-dev/protocol/sessions/subagents/subagentRefV1';
import type { SubagentLifecycleDetailV1, SubagentRefInputV1, SubagentRefV1, SubagentStatusV1 } from '@happier-dev/protocol';

export type HostSubagentActor =
    | Readonly<{ kind: 'host' }>
    | Readonly<{ kind: 'externalRpc' }>
    | Readonly<{ kind: 'plugin'; pluginId: string; agentId: string }>;

export class HostSubagentStoreError extends Error {
    constructor(
        readonly code:
            | 'subagent_write_forbidden'
            | 'subagent_not_found'
            | 'subagent_parent_session_required'
            | 'subagent_capacity_exceeded'
            | 'subagent_watch_capacity_exceeded'
            | 'subagent_session_scope_forbidden',
        message = code,
    ) {
        super(message);
        this.name = 'HostSubagentStoreError';
    }
}

export type HostSubagentStoreOptions = Readonly<{
    maxListResults?: number;
    maxWatchers?: number;
    watchIdleTtlMs?: number;
    maxSubagentsPerParent?: number;
}>;

const DEFAULT_MAX_LIST_RESULTS = 256;
const DEFAULT_MAX_WATCHERS = 32;
const DEFAULT_WATCH_IDLE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_SUBAGENTS_PER_PARENT = 256;

export type HostSubagentListParams = Readonly<{
    parentSessionId?: string;
    groupId?: string | null;
    limit?: number;
}>;

export type HostSubagentGetParams = Readonly<{
    id: string;
    parentSessionId: string;
}>;

export type HostSubagentWatchParams = Readonly<{
    parentSessionId?: string;
    id?: string;
}>;

export type HostSubagentWatchOptions = Readonly<{
    onClose?: () => void;
}>;

export type HostSubagentWatchEvent = Readonly<{
    kind: 'snapshot' | 'changed' | 'removed';
    subagents?: readonly SubagentRefV1[];
    subagent?: SubagentRefV1;
    id?: string;
}>;

type SubagentWrite = Readonly<{ actor: HostSubagentActor; input: SubagentRefInputV1 }>;
type CustodyMaterialization = Readonly<{
    actor: Extract<HostSubagentActor, { kind: 'plugin' }>;
    input: SubagentRefInputV1;
}>;

export type HostSubagentStore = Readonly<{
    readLiveWork(parentSessionId: string): Readonly<{ state: 'active' | 'settled'; activeCount: number }>;
    subscribeLiveWork(parentSessionId: string, listener: () => void): () => void;
    list(params?: HostSubagentListParams): Promise<readonly SubagentRefV1[]>;
    listCustody(params: Omit<HostSubagentListParams, 'limit'> & { parentSessionId: string }): Promise<readonly SubagentRefV1[]>;
    get(params: HostSubagentGetParams): Promise<SubagentRefV1 | null>;
    watch(
        params: HostSubagentWatchParams,
        onEvent: (event: HostSubagentWatchEvent) => void,
        options?: HostSubagentWatchOptions,
    ): Readonly<{ unsubscribe(): void }>;
    upsert(params: SubagentWrite): Promise<SubagentRefV1>;
    materializeCustody(params: CustodyMaterialization): Promise<SubagentRefV1>;
    updateStatus(params: Readonly<{
        actor: HostSubagentActor;
        id: string;
        parentSessionId?: string;
        status: SubagentStatusV1;
        lifecycleDetail?: SubagentLifecycleDetailV1;
        completedAt?: number;
    }>): Promise<SubagentRefV1>;
    complete(params: Readonly<{
        actor: HostSubagentActor;
        id: string;
        parentSessionId?: string;
        status?: Extract<SubagentStatusV1, 'completed' | 'failed' | 'aborted'>;
        lifecycleDetail?: SubagentLifecycleDetailV1;
        completedAt?: number;
    }>): Promise<SubagentRefV1>;
}>;

type Watcher = {
    params: HostSubagentWatchParams;
    onEvent: (event: HostSubagentWatchEvent) => void;
    onClose: (() => void) | null;
    idleTimer: ReturnType<typeof setTimeout> | null;
};

type SubagentOwner = Readonly<
    | { kind: 'host' }
    | { kind: 'plugin' | 'custody'; pluginId: string }
>;

function normalizeOptionalString(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function subagentKey(ref: Readonly<{ parentSessionId: string; id: string }>): string {
    return `${ref.parentSessionId}\u0000${ref.id}`;
}

function cloneRef(ref: SubagentRefV1): SubagentRefV1 {
    return Object.freeze(SubagentRefV1Schema.parse(ref));
}

function isPluginOwner(actor: HostSubagentActor, ref: SubagentRefInputV1 | SubagentRefV1): boolean {
    if (actor.kind === 'host') return true;
    if (actor.kind !== 'plugin') return false;
    if (ref.origin === 'plugin') {
        const agentId = normalizeOptionalString(ref.agentRef?.agentId);
        return agentId === null || agentId === actor.agentId;
    }
    if (ref.origin === 'agent') {
        return normalizeOptionalString(ref.agentRef?.agentId) === actor.agentId;
    }
    return false;
}

function assertCanWrite(actor: HostSubagentActor, ref: SubagentRefInputV1 | SubagentRefV1): void {
    if (!isPluginOwner(actor, ref)) {
        throw new HostSubagentStoreError('subagent_write_forbidden');
    }
}

function matchesFilters(ref: SubagentRefV1, params?: HostSubagentListParams | HostSubagentWatchParams): boolean {
    if (!params) return true;
    const parentSessionId = normalizeOptionalString(params.parentSessionId);
    if (parentSessionId && ref.parentSessionId !== parentSessionId) return false;
    if ('id' in params) {
        const id = normalizeOptionalString(params.id);
        if (id && ref.id !== id) return false;
    }
    if ('groupId' in params && params.groupId !== undefined) {
        const groupId = normalizeOptionalString(params.groupId);
        if (groupId && ref.groupRef?.groupId !== groupId) return false;
        if (params.groupId === null && ref.groupRef?.groupId) return false;
    }
    return true;
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : fallback;
}

function isLive(ref: SubagentRefV1): boolean {
    return ref.status === 'pending' || ref.status === 'running';
}

function requireParentSessionId(parentSessionId: string | null): string {
    if (!parentSessionId) {
        throw new HostSubagentStoreError('subagent_parent_session_required');
    }
    return parentSessionId;
}

export function createHostSubagentStore(options: HostSubagentStoreOptions = {}): HostSubagentStore {
    const maxListResults = normalizePositiveInteger(options.maxListResults, DEFAULT_MAX_LIST_RESULTS);
    const maxWatchers = normalizePositiveInteger(options.maxWatchers, DEFAULT_MAX_WATCHERS);
    const watchIdleTtlMs = normalizePositiveInteger(options.watchIdleTtlMs, DEFAULT_WATCH_IDLE_TTL_MS);
    const maxSubagentsPerParent = normalizePositiveInteger(options.maxSubagentsPerParent, DEFAULT_MAX_SUBAGENTS_PER_PARENT);
    const refsByKey = new Map<string, SubagentRefV1>();
    const ownersByKey = new Map<string, SubagentOwner>();
    const watchers = new Set<Watcher>();
    // Host-lifetime observation is not a capped/expiring presentation watch.
    const liveWorkListeners = new Map<string, Set<() => void>>();
    const pendingChangedByKey = new Map<string, SubagentRefV1>();
    let changeFlushScheduled = false;

    const list = async (params?: HostSubagentListParams): Promise<readonly SubagentRefV1[]> => (
        Object.freeze([...refsByKey.values()]
            .filter((ref) => matchesFilters(ref, params))
            .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
            .slice(0, Math.min(maxListResults, normalizePositiveInteger(params?.limit, maxListResults)))
            .map(cloneRef))
    );

    const deleteWatcher = (watcher: Watcher): void => {
        if (!watchers.delete(watcher)) {
            return;
        }
        if (watcher.idleTimer) {
            clearTimeout(watcher.idleTimer);
            watcher.idleTimer = null;
        }
        watcher.onClose?.();
    };

    const refreshWatcherIdleTimer = (watcher: Watcher): void => {
        if (watcher.idleTimer) {
            clearTimeout(watcher.idleTimer);
        }
        watcher.idleTimer = setTimeout(() => {
            deleteWatcher(watcher);
        }, watchIdleTtlMs);
        watcher.idleTimer.unref?.();
    };

    const flushChangedNotifications = (): void => {
        changeFlushScheduled = false;
        const changedRefs = [...pendingChangedByKey.values()];
        pendingChangedByKey.clear();
        for (const watcher of watchers) {
            for (const ref of changedRefs) {
                if (matchesFilters(ref, watcher.params)) {
                    refreshWatcherIdleTimer(watcher);
                    watcher.onEvent(Object.freeze({ kind: 'changed', subagent: cloneRef(ref) }));
                }
            }
        }
    };

    const notifyChanged = (ref: SubagentRefV1): void => {
        for (const listener of liveWorkListeners.get(ref.parentSessionId) ?? []) {
            try { listener(); } catch { /* Observation cannot interrupt canonical subagent write custody. */ }
        }
        pendingChangedByKey.set(subagentKey(ref), ref);
        if (changeFlushScheduled) {
            return;
        }
        changeFlushScheduled = true;
        queueMicrotask(flushChangedNotifications);
    };

    const find = (params: HostSubagentGetParams): SubagentRefV1 | undefined => {
        const parentSessionId = requireParentSessionId(normalizeOptionalString(params.parentSessionId));
        return refsByKey.get(subagentKey({ parentSessionId, id: params.id }));
    };

    const getExisting = (params: HostSubagentGetParams): SubagentRefV1 => {
        const ref = find(params);
        if (!ref) {
            throw new HostSubagentStoreError('subagent_not_found');
        }
        return ref;
    };

    const assertCanMutateExisting = (actor: HostSubagentActor, key: string, custody = false): void => {
        const owner = ownersByKey.get(key);
        if (!custody && owner?.kind !== 'custody' && actor.kind === 'host') return;
        if (actor.kind !== 'plugin' || owner?.kind !== (custody ? 'custody' : 'plugin') || owner.pluginId !== actor.pluginId) {
            throw new HostSubagentStoreError('subagent_write_forbidden');
        }
    };

    const assertLocalActiveCapacity = (next: SubagentRefV1, existing?: SubagentRefV1): void => {
        if (!isLive(next) || (existing && isLive(existing))) return;
        let activeCount = 0;
        for (const [key, ref] of refsByKey) {
            if (ref.parentSessionId !== next.parentSessionId || !isLive(ref) || ownersByKey.get(key)?.kind === 'custody') continue;
            activeCount += 1;
            if (activeCount >= maxSubagentsPerParent) throw new HostSubagentStoreError('subagent_capacity_exceeded');
        }
    };

    const write = async (params: SubagentWrite, custody: boolean): Promise<SubagentRefV1> => {
        const parsed = SubagentRefInputV1Schema.parse(params.input);
        assertCanWrite(params.actor, parsed);
        const now = Date.now();
        const key = subagentKey(parsed);
        const existing = refsByKey.get(key);
        if (existing) {
            assertCanMutateExisting(params.actor, key, custody);
        }
        const next = cloneRef({
            ...existing,
            ...parsed,
            status: parsed.status ?? existing?.status ?? 'pending',
            createdAt: parsed.createdAt ?? existing?.createdAt ?? now,
        });
        if (!custody) assertLocalActiveCapacity(next, existing);
        refsByKey.set(key, next);
        if (!existing) {
            ownersByKey.set(key, params.actor.kind === 'plugin'
                ? Object.freeze({ kind: custody ? 'custody' : 'plugin', pluginId: params.actor.pluginId })
                : Object.freeze({ kind: 'host' }));
        }
        notifyChanged(next);
        return cloneRef(next);
    };

    return Object.freeze({
        readLiveWork(parentSessionId) {
            let activeCount = 0;
            for (const ref of refsByKey.values()) {
                if (ref.parentSessionId === parentSessionId && isLive(ref)) activeCount++;
            }
            return { state: activeCount > 0 ? 'active' : 'settled', activeCount };
        },
        subscribeLiveWork(parentSessionId, listener) {
            const listeners = liveWorkListeners.get(parentSessionId) ?? new Set<() => void>();
            liveWorkListeners.set(parentSessionId, listeners);
            listeners.add(listener);
            return () => { listeners.delete(listener); if (!listeners.size) liveWorkListeners.delete(parentSessionId); };
        },
        list,
        async listCustody(params) {
            return Object.freeze([...refsByKey.entries()]
                .filter(([key, ref]) => ownersByKey.get(key)?.kind === 'custody' && matchesFilters(ref, params))
                .map(([, ref]) => cloneRef(ref)));
        },
        async get(params) {
            const ref = find(params);
            return ref ? cloneRef(ref) : null;
        },
        watch(params, onEvent, watchOptions) {
            if (watchers.size >= maxWatchers) {
                throw new HostSubagentStoreError('subagent_watch_capacity_exceeded');
            }
            const watcher: Watcher = {
                params,
                onEvent,
                onClose: watchOptions?.onClose ?? null,
                idleTimer: null,
            };
            watchers.add(watcher);
            refreshWatcherIdleTimer(watcher);
            void list(params).then((subagents) => {
                if (watchers.has(watcher)) {
                    refreshWatcherIdleTimer(watcher);
                    onEvent(Object.freeze({ kind: 'snapshot', subagents }));
                }
            });
            return Object.freeze({
                unsubscribe() {
                    deleteWatcher(watcher);
                },
            });
        },
        upsert: params => write(params, false),
        materializeCustody: params => write(params, true),
        async updateStatus(params) {
            const parentSessionId = requireParentSessionId(normalizeOptionalString(params.parentSessionId));
            const existing = getExisting({ id: params.id, parentSessionId });
            assertCanMutateExisting(params.actor, subagentKey(existing));
            const next = cloneRef({
                ...existing,
                status: params.status,
                ...(params.lifecycleDetail ? { lifecycleDetail: params.lifecycleDetail } : {}),
                ...(typeof params.completedAt === 'number' ? { completedAt: params.completedAt } : {}),
            });
            assertLocalActiveCapacity(next, existing);
            refsByKey.set(subagentKey(next), next);
            notifyChanged(next);
            return cloneRef(next);
        },
        async complete(params) {
            const parentSessionId = requireParentSessionId(normalizeOptionalString(params.parentSessionId));
            const existing = getExisting({ id: params.id, parentSessionId });
            assertCanMutateExisting(params.actor, subagentKey(existing));
            const next = cloneRef({
                ...existing,
                status: params.status ?? 'completed',
                ...(params.lifecycleDetail ? { lifecycleDetail: params.lifecycleDetail } : {}),
                completedAt: params.completedAt ?? Date.now(),
            });
            refsByKey.set(subagentKey(next), next);
            notifyChanged(next);
            return cloneRef(next);
        },
    });
}

export const hostSubagentStore = createHostSubagentStore();
