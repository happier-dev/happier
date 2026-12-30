import type { PlannedKvAction } from '@/sync/runtime/orchestration/changesPlanner';
import type { PluginAccountDataObservationV1, PluginAccountDataChangeV1 } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';
import { buildTaskResourceChangeEntityIdV1, readTaskResourceChangeEntityIdV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { classifyAccountJsonKvKey } from '@happier-dev/protocol/account/accountJsonKv';
import { ChangeEntrySchema, PluginDomainChangeEntrySchema } from '@happier-dev/protocol/changes';
import { readPluginDomainAccountChangeIdentity } from '@happier-dev/protocol/changes/pluginDomain';
import type { PluginCollectionInvalidation } from '@happier-dev/plugin-sdk/collections';

import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

export type PluginCollectionChangeWatchV1 = Readonly<{ dispose(): void }>;

export type WatchActivePluginCollectionChangesInput = Readonly<{
    pluginId: string;
    collectionId: string;
    rowId?: string;
    onInvalidated(invalidation?: PluginCollectionInvalidation): void;
    accountLifetime?: ActiveServerAccountScopeLifetime;
}>;

type ActivePluginCollectionChangeWatch = Readonly<{
    pluginId: string;
    collectionId?: string;
    kvKey?: string;
    kvPrefix?: string;
    internalTasks?: boolean;
    rowId?: string;
    lifetime: ActiveServerAccountScopeLifetime;
    onInvalidated: (invalidation?: PluginCollectionInvalidation, change?: PluginAccountDataChangeV1) => void;
    readBasis?: Readonly<{ owner: object; key: string }>;
    contractDigest?: string;
    indexSelection?: Readonly<{ indexId: string; prefixes: readonly string[] }>;
}> & { lastObservedCursor: number | null; acquiringReads: number; pendingChangeCursor: number | null };

const activeWatches = new Set<ActivePluginCollectionChangeWatch>();

function watchesForAccount(scope: ServerAccountScope | null): ActivePluginCollectionChangeWatch[] {
    if (!scope) return [];
    return [...activeWatches].filter(watch => watch.lifetime.scope.accountId === scope.accountId
        && areServerProfileIdentifiersEquivalent(watch.lifetime.scope.serverId, scope.serverId));
}

export function registerActivePluginCollectionChangeWatch(input: Readonly<{
    pluginId: string;
    collectionId?: string;
    kvKey?: string;
    kvPrefix?: string;
    internalTasks?: boolean;
    rowId?: string;
    lifetime: ActiveServerAccountScopeLifetime;
    onInvalidated(invalidation?: PluginCollectionInvalidation, change?: PluginAccountDataChangeV1): void;
    readBasis?: Readonly<{ owner: object; key: string }>;
    acquisitionCursor?: number;
    contractDigest?: string;
    indexSelection?: Readonly<{ indexId: string; prefixes: readonly string[] }>;
}>): PluginCollectionChangeWatchV1 {
    const watch: ActivePluginCollectionChangeWatch = {
        ...input, lastObservedCursor: input.acquisitionCursor ?? null, acquiringReads: 0, pendingChangeCursor: null,
    };
    let disposed = false;
    let retirement: Readonly<{ dispose(): void }> | null = null;
    let unsubscribeHome: (() => void) | undefined;
    const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        activeWatches.delete(watch);
        unsubscribeHome?.();
        retirement?.dispose();
        retirement = null;
    };
    activeWatches.add(watch);
    if (watch.internalTasks === true || watch.kvKey !== undefined) {
        // A failed keyed read may need retry even when catch-up finds no changed entities.
        unsubscribeHome = subscribeHomeAccountChange(event => {
            if (event.source === 'connected') notifyWatches([watch]);
        }, { serverIds: [watch.lifetime.scope.serverId], reconnect: { readNotCurrent: () => true } });
    } else if (watch.collectionId !== undefined) {
        unsubscribeHome = subscribeHomeAccountChange(event => {
            // Secondary Homes have no local change cursor. Re-read on their socket wakes
            // and reconnects. A Home with catch-up supplies the exact change below.
            if ((event.source !== 'socket' && event.source !== 'connected') || event.changesCatchUp) return;
            if (event.changeKinds && !event.changeKinds.includes('pluginDomain')) return;
            if (event.entityIds && !event.entityIds.some(entityId => {
                const identity = readPluginDomainAccountChangeIdentity(entityId);
                return identity === null || (identity?.domain === 'dataCollection'
                    && identity.pluginId === watch.pluginId && identity.collectionId === watch.collectionId);
            })) return;
            notifyWatches([watch]);
        }, { serverIds: [watch.lifetime.scope.serverId] });
    }
    retirement = input.lifetime.onRetire(dispose);
    if (!input.lifetime.isCurrent()) dispose();
    return Object.freeze({ dispose });
}

/** A successful first-page snapshot covers only its incumbent, bound selectors. */
export function captureActivePluginCollectionReadBasis(input: Readonly<{
    pluginId: string;
    collectionId: string;
    lifetime: ActiveServerAccountScopeLifetime;
    readBasis: Readonly<{ owner: object; key: string }>;
}>): (changeCursor?: number) => void {
    const watches = [...activeWatches].filter(watch => watch.pluginId === input.pluginId
        && watch.collectionId === input.collectionId && watch.lifetime === input.lifetime
        && watch.readBasis?.owner === input.readBasis.owner && watch.readBasis.key === input.readBasis.key);
    const acquiring = new Set(watches.filter(watch => watch.lastObservedCursor === null));
    for (const watch of acquiring) watch.acquiringReads++;
    let settled = false;
    return changeCursor => {
        if (settled) return;
        settled = true;
        for (const watch of watches) {
            if (!activeWatches.has(watch) || !watch.lifetime.isCurrent()) continue;
            if (changeCursor !== undefined) watch.lastObservedCursor = Math.max(watch.lastObservedCursor ?? 0, changeCursor);
            if (acquiring.has(watch)) watch.acquiringReads--;
            if ((watch.acquiringReads !== 0 && watch.lastObservedCursor === null) || watch.pendingChangeCursor === null) continue;
            const pendingCursor = watch.pendingChangeCursor;
            watch.pendingChangeCursor = null;
            if (watch.lastObservedCursor !== null && pendingCursor <= watch.lastObservedCursor) continue;
            watch.lastObservedCursor = pendingCursor;
            notifyWatches([watch], Object.freeze({ kind: 'changed', changeCursor: pendingCursor }));
        }
    };
}

function notifyWatches(watches: Iterable<ActivePluginCollectionChangeWatch>, invalidation?: PluginCollectionInvalidation, change?: PluginAccountDataChangeV1): void {
    for (const watch of watches) {
        if (!activeWatches.has(watch) || !watch.lifetime.isCurrent()) continue;
        try {
            watch.onInvalidated(invalidation, change);
        } catch {
            // Presentation callbacks cannot affect canonical Account changes.
        }
    }
}

export function watchActivePluginCollectionChanges(
    input: WatchActivePluginCollectionChangesInput,
): PluginCollectionChangeWatchV1 | null {
    const lifetime = input.accountLifetime ?? captureActiveServerAccountScopeLifetime();
    if (!lifetime || !lifetime.isCurrent()) return null;
    return registerActivePluginCollectionChangeWatch({ ...input, lifetime });
}

export function registerActivePluginAccountDataChangeWatch(input: Readonly<{
    pluginId: string;
    selection: PluginAccountDataObservationV1;
    lifetime: ActiveServerAccountScopeLifetime;
    onInvalidated(change?: PluginAccountDataChangeV1): void;
}>): PluginCollectionChangeWatchV1 {
    const selection = input.selection;
    return registerActivePluginCollectionChangeWatch({ ...input, onInvalidated: (_invalidation, change) => input.onInvalidated(change),
        ...(selection.kind === 'kv' ? { kvKey: selection.key }
            : selection.kind === 'collection' ? { collectionId: selection.collectionId } : { internalTasks: true }),
    });
}

export function publishActivePluginCollectionChanges(
    changes: readonly unknown[],
    kv?: PlannedKvAction,
    scope = captureActiveServerAccountScopeLifetime()?.scope ?? null,
): void {
    const watches = watchesForAccount(scope);
    if (watches.length === 0) return;
    // Sync already normalized the content-free KV hint. Consume that fact
    // rather than parsing a second copy of the hinted-key/full contract.
    const taskKeysChanged = kv?.type === 'refresh-feature'
        || kv?.type === 'bulk-keys' && kv.keys.some(key => classifyAccountJsonKvKey(key) === 'todo');
    const affected = new Map<ActivePluginCollectionChangeWatch, number>();
    const taskChanges = new Map<ActivePluginCollectionChangeWatch, Map<string, PluginAccountDataChangeV1['tasks'][number]> | null>();
    for (const rawChange of changes) {
        const accountChange = ChangeEntrySchema.safeParse(rawChange);
        if (accountChange.success && accountChange.data.kind === 'kv') {
            const { entityId, cursor } = accountChange.data;
            const qualifiedTask = readTaskResourceChangeEntityIdV1(entityId);
            if (taskKeysChanged || qualifiedTask || classifyAccountJsonKvKey(entityId) === 'todo') {
                for (const watch of watches) {
                    if (!watch.internalTasks || (watch.lastObservedCursor !== null && cursor <= watch.lastObservedCursor)) continue;
                    affected.set(watch, Math.max(affected.get(watch) ?? cursor, cursor));
                    watch.lastObservedCursor = cursor;
                    const keys = kv?.type === 'bulk-keys' ? kv.keys : [entityId];
                    const tasks = qualifiedTask ? [qualifiedTask] : keys.flatMap(key => classifyAccountJsonKvKey(key) === 'todo' && key !== 'todo.index'
                        ? [{ ownerAccountId: watch.lifetime.scope.accountId, taskId: key.slice('todo.'.length) }] : []);
                    let identities = taskChanges.get(watch);
                    if (identities === null) continue;
                    if (tasks.length === 0) {
                        // An unidentified change needs the existing broad source refresh.
                        taskChanges.set(watch, null);
                        continue;
                    }
                    if (!identities) { identities = new Map(); taskChanges.set(watch, identities); }
                    for (const task of tasks) identities.set(buildTaskResourceChangeEntityIdV1(task), task);
                }
            }
            continue;
        }
        const parsed = PluginDomainChangeEntrySchema.safeParse(rawChange);
        if (!parsed.success) continue;
        if (parsed.data.hint.pluginDomain === 'dataKv') {
            const { hint, cursor } = parsed.data;
            for (const watch of watches) {
                if ((watch.kvKey === undefined && watch.kvPrefix === undefined) || watch.pluginId !== hint.pluginId
                    || (watch.lastObservedCursor !== null && cursor <= watch.lastObservedCursor)) continue;
                if ('full' in hint || hint.keys.some(key => key === watch.kvKey || watch.kvPrefix !== undefined && key.startsWith(watch.kvPrefix))) affected.set(watch, cursor);
                watch.lastObservedCursor = cursor;
            }
            continue;
        }
        if (parsed.data.hint.pluginDomain !== 'dataCollection') continue;
        const { hint } = parsed.data;
        const { pluginId, collectionId } = hint;
        for (const watch of watches) {
            if (watch.pluginId !== pluginId || watch.collectionId !== collectionId) continue;
            const observed = watch.lastObservedCursor;
            const awaitingBasis = watch.acquiringReads > 0 && observed === null;
            // The query snapshot or a prior publication already covers this
            // cursor. Catch-up is not itself a change to the observed data.
            if (observed !== null && parsed.data.cursor <= observed) continue;
            const missedPredecessor = 'indexChanges' in hint && hint.indexChanges
                && (observed === null || observed < hint.indexChanges.previousCursor);
            const differentContract = watch.contractDigest !== undefined && watch.contractDigest !== hint.contractDigest;
            const indexChanges = 'indexChanges' in hint ? hint.indexChanges : undefined;
            const selection = watch.indexSelection;
            const matchesIndex = !selection || !indexChanges || indexChanges.keys.some(key => key.indexId === selection.indexId
                && selection.prefixes.some(prefix => key.key.startsWith(prefix)));
            if ('full' in hint || missedPredecessor || differentContract
                || (watch.rowId === undefined ? matchesIndex : hint.rowIds.includes(watch.rowId))) {
                if (awaitingBasis) {
                    // Let the pending initial snapshot establish whether this
                    // feed row precedes acquisition. A later fact is delivered
                    // once when that read settles, including read failure.
                    watch.pendingChangeCursor = Math.max(watch.pendingChangeCursor ?? 0, parsed.data.cursor);
                } else {
                    affected.set(watch, Math.max(affected.get(watch) ?? parsed.data.cursor, parsed.data.cursor));
                }
            }
            if (!awaitingBasis) watch.lastObservedCursor = Math.max(observed ?? 0, parsed.data.cursor);
        }
    }
    for (const [watch, changeCursor] of affected) {
        const tasks = taskChanges.get(watch);
        notifyWatches([watch], Object.freeze({ kind: 'changed', changeCursor }), tasks == null ? undefined
            : { kind: 'internalTasks', accountId: watch.lifetime.scope.accountId, tasks: [...tasks.values()] });
    }
}

export function resetActivePluginCollectionChanges(): void {
    captureActivePluginCollectionChangeReset()();
}

/** Snapshot repair covers observations that precede its base, not later fresh reads. */
export function captureActivePluginCollectionChangeReset(
    scope = captureActiveServerAccountScopeLifetime()?.scope ?? null,
): () => void {
    const watches = watchesForAccount(scope);
    return () => {
        for (const watch of watches) {
            if (activeWatches.has(watch)) watch.lastObservedCursor = null;
        }
        notifyWatches(watches);
    };
}
