import { PluginDomainChangeEntrySchema } from '@happier-dev/protocol/changes/pluginDomain';
import type { PluginCollectionIndexChanges } from '@happier-dev/protocol/changes/pluginDomain';
import type { ChangeEntry } from '@happier-dev/protocol/changes';

export type PluginAccountSettingsWatchInvalidation =
    | Readonly<{
        kind: 'record';
        pluginId: string;
        revision: number;
    }>
    | Readonly<{ kind: 'full' }>;

const listeners = new Set<(invalidation: PluginAccountSettingsWatchInvalidation) => void>();
const availabilityListeners = new Set<(accountScopeKey: string, pluginIds: readonly string[] | null) => void>();

/** Null re-reads a cursor reset; an empty list retries only unavailable admission. */
export function subscribePluginAccountAvailabilityChanges(
    listener: (accountScopeKey: string, pluginIds: readonly string[] | null) => void,
): () => void {
    availabilityListeners.add(listener);
    return () => { availabilityListeners.delete(listener); };
}

/**
 * Collection watchers consume the same canonical AccountChange cursor as
 * Settings. They receive only a qualified wake-up and re-read through the
 * authenticated Data client; rows and private payloads never cross this
 * process-local fan-out.
 */
type PluginAccountCollectionWatchExactChangeHint = Readonly<{
    kind: 'collection';
    pluginId: string;
    collectionId: string;
    contractDigest: string;
    /** Existing content-free AccountChange identities, retained for row selectors. */
    rowIds?: readonly string[];
    indexChanges?: PluginCollectionIndexChanges;
    full?: never;
    changeCursor: number;
}>;

/**
 * A full Collection hint is durable at plugin/collection identity, not at a
 * particular retained contract. The broker reprojects it to each subscriber
 * so existing contract-specific consumers still re-read their own contract.
 */
type PluginAccountCollectionWatchFullChangeHint = Readonly<{
    kind: 'collection';
    pluginId: string;
    collectionId: string;
    contractDigest: string;
    full: true;
    changeCursor: number;
}>;

type PluginAccountCollectionWatchResetChangeHint = Readonly<{
    kind: 'reset';
    /** The canonical AccountChange cursor at which re-query became mandatory. */
    changeCursor: number;
}>;

type PluginAccountCollectionWatchChangeHint =
    | PluginAccountCollectionWatchExactChangeHint
    | PluginAccountCollectionWatchFullChangeHint
    | PluginAccountCollectionWatchResetChangeHint;

type PluginAccountCollectionWatchScope = Readonly<{
    /** Canonical active-Account lifetime identity; never a raw credential. */
    accountScopeKey: string;
}>;

type PluginAccountCollectionWatchExactInvalidation =
    PluginAccountCollectionWatchExactChangeHint & PluginAccountCollectionWatchScope;
type PluginAccountCollectionWatchFullInvalidation =
    PluginAccountCollectionWatchFullChangeHint & PluginAccountCollectionWatchScope;
type PluginAccountCollectionWatchResetInvalidation =
    PluginAccountCollectionWatchResetChangeHint & PluginAccountCollectionWatchScope;

export type PluginAccountCollectionWatchInvalidation =
    | PluginAccountCollectionWatchExactInvalidation
    | PluginAccountCollectionWatchFullInvalidation
    | PluginAccountCollectionWatchResetInvalidation;

export type PluginAccountCollectionWatchSubscription = Readonly<{
    /** Must match the publisher's canonical active-Account lifetime identity. */
    accountScopeKey: string;
    pluginId: string;
    collectionId: string;
    contractDigest: string;
    /** An intrinsic physical row identity, not an index or a new wire query. */
    rowId?: string;
    /** Canonical encoded equality prefixes of an admitted static index. */
    indexSelection?: Readonly<{ indexId: string; prefixes: readonly string[] }>;
    /**
     * The cursor returned by the initial authenticated query. The broker uses
     * it only to coalesce a change that arrived before local registration.
     */
    startingCursor?: number;
}>;

type PluginAccountCollectionWatchListener = (
    invalidation: PluginAccountCollectionWatchInvalidation,
) => void;

type PluginAccountCollectionWatchListenerRegistration = {
    subscription: PluginAccountCollectionWatchSubscription | PluginAccountCollectionPresenceWatchSubscription;
    listener: PluginAccountCollectionWatchListener;
    lastObservedCursor: number | null;
    pending: PluginAccountCollectionWatchInvalidation | null;
    scheduled: boolean;
};

/** Host activation consumes physical presence across retained contract versions. */
type PluginAccountCollectionPresenceWatchSubscription = Omit<PluginAccountCollectionWatchSubscription, 'contractDigest' | 'rowId'> & Readonly<{
    contractDigest?: never;
    rowId?: never;
}>;

const collectionListeners = new Set<PluginAccountCollectionWatchListenerRegistration>();
type PluginAccountCollectionWatchState = {
    latestInvalidations: Map<string, PluginAccountCollectionWatchExactInvalidation>;
    latestFullInvalidations: Map<string, PluginAccountCollectionWatchFullInvalidation>;
    latestResetCursor: number | null;
    latestAvailabilityCursors: Map<string, number>;
    latestKvCursors: Map<string, number>;
};

const collectionWatchStateByAccountScopeKey = new Map<string, PluginAccountCollectionWatchState>();

function collectionWatchState(accountScopeKey: string): PluginAccountCollectionWatchState {
    let state = collectionWatchStateByAccountScopeKey.get(accountScopeKey);
    if (!state) {
        state = {
            latestInvalidations: new Map(),
            latestFullInvalidations: new Map(),
            latestResetCursor: null,
            latestAvailabilityCursors: new Map(),
            latestKvCursors: new Map(),
        };
        collectionWatchStateByAccountScopeKey.set(accountScopeKey, state);
    }
    return state;
}

function collectionWatchKey(input: Readonly<{
    pluginId: string;
    collectionId: string;
    contractDigest: string;
}>): string {
    return `${input.pluginId}\u0000${input.collectionId}\u0000${input.contractDigest}`;
}

function collectionWatchIdentityKey(input: Readonly<{
    pluginId: string;
    collectionId: string;
}>): string {
    return `${input.pluginId}\u0000${input.collectionId}`;
}

function projectFullCollectionInvalidationForSubscription(
    invalidation: PluginAccountCollectionWatchExactInvalidation | PluginAccountCollectionWatchFullInvalidation,
    subscription?: PluginAccountCollectionWatchSubscription | PluginAccountCollectionPresenceWatchSubscription,
): PluginAccountCollectionWatchFullInvalidation {
    return Object.freeze({
        kind: 'collection',
        accountScopeKey: invalidation.accountScopeKey,
        pluginId: invalidation.pluginId,
        collectionId: invalidation.collectionId,
        contractDigest: subscription?.contractDigest ?? invalidation.contractDigest,
        changeCursor: invalidation.changeCursor,
        full: true,
    });
}

function invokeCollectionListener(
    listener: PluginAccountCollectionWatchListener,
    invalidation: PluginAccountCollectionWatchInvalidation,
): void {
    try {
        listener(invalidation);
    } catch {
        // A watcher can re-read later; it cannot obstruct the one Account
        // cursor consumer that owns Data convergence.
    }
}

function coalesceCollectionInvalidation(
    pending: PluginAccountCollectionWatchInvalidation | null,
    next: PluginAccountCollectionWatchInvalidation,
): PluginAccountCollectionWatchInvalidation {
    if (!pending) return next;
    // A reset is an authoritative cursor-domain rebase, not an ordinary
    // high-water event. It therefore replaces older pending work and is not
    // advanced by a following exact hint from the newly rebased domain.
    if (next.kind === 'reset') return next;
    if (pending.kind === 'reset') return pending;
    if (pending.changeCursor >= next.changeCursor) return pending;
    if (next.full) return next;
    const nextRowIds = next.rowIds;
    if (!pending.full && pending.rowIds && nextRowIds && pending.rowIds.every(id => nextRowIds.includes(id))) return next;
    return projectFullCollectionInvalidationForSubscription(next);
}

function scheduleCollectionListener(
    registration: PluginAccountCollectionWatchListenerRegistration,
    invalidation: PluginAccountCollectionWatchInvalidation,
): void {
    if (!collectionListeners.has(registration)) return;
    if (invalidation.kind === 'reset') {
        // Cursor-gone is authoritative even when a restore or rollback moves
        // the current cursor below this process's previously observed value.
        // Replace any pending old-domain hint before the coalesced wake-up.
        registration.lastObservedCursor = invalidation.changeCursor;
        registration.pending = invalidation;
        if (registration.scheduled) return;
        registration.scheduled = true;
        queueMicrotask(() => {
            registration.scheduled = false;
            const pending = registration.pending;
            registration.pending = null;
            if (!pending || !collectionListeners.has(registration)) return;
            invokeCollectionListener(registration.listener, pending);
        });
        return;
    }
    if (
        registration.lastObservedCursor !== null
        && invalidation.changeCursor <= registration.lastObservedCursor
    ) {
        return;
    }
    registration.lastObservedCursor = invalidation.changeCursor;
    registration.pending = coalesceCollectionInvalidation(registration.pending, invalidation);
    if (registration.scheduled) return;
    registration.scheduled = true;
    queueMicrotask(() => {
        registration.scheduled = false;
        const pending = registration.pending;
        registration.pending = null;
        if (!pending || !collectionListeners.has(registration)) return;
        invokeCollectionListener(registration.listener, pending);
    });
}

/**
 * This is the existing process-local Settings watch wake-up, extended only
 * with the closed AccountChange.settings arm. It transports no values and is
 * not a second cursor or cross-domain plugin event bus.
 */
export function publishPluginAccountSettingsWatchInvalidation(
    invalidation: PluginAccountSettingsWatchInvalidation,
): void {
    for (const listener of listeners) {
        try {
            listener(invalidation);
        } catch {
            // A watcher can re-read later; one local listener cannot block the
            // canonical /v2/changes cursor consumer.
        }
    }
}

let accountChangeFeedRunning = false;
/** The Account change consumer (daemon machine client) runs in this process, so record notices arrive. */
export function notePluginAccountSettingsChangeFeedRunning(): void {
    accountChangeFeedRunning = true;
}
export function isPluginAccountSettingsChangeFeedRunning(): boolean {
    return accountChangeFeedRunning;
}

export function subscribePluginAccountSettingsWatchInvalidation(
    listener: (invalidation: PluginAccountSettingsWatchInvalidation) => void,
): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function publishPluginAccountCollectionWatchInvalidation(
    invalidation: PluginAccountCollectionWatchInvalidation,
): void {
    const state = collectionWatchState(invalidation.accountScopeKey);
    if (invalidation.kind === 'reset') {
        // `/v2/changes` cursor-gone supplies the current authoritative cursor.
        // It may be lower after a restore/rebase, so replace rather than take a
        // maximum and drop exact hints from the former cursor domain.
        state.latestResetCursor = invalidation.changeCursor;
        state.latestInvalidations.clear();
        state.latestFullInvalidations.clear();
        state.latestAvailabilityCursors.clear();
        state.latestKvCursors.clear();
        for (const listener of availabilityListeners) listener(invalidation.accountScopeKey, null);
        for (const registration of collectionListeners) {
            if (registration.subscription.accountScopeKey === invalidation.accountScopeKey) {
                scheduleCollectionListener(registration, invalidation);
            }
        }
        return;
    }

    if (
        state.latestResetCursor !== null
        && invalidation.changeCursor <= state.latestResetCursor
    ) {
        return;
    }
    if (invalidation.full === true) {
        const key = collectionWatchIdentityKey(invalidation);
        const previous = state.latestFullInvalidations.get(key);
        if (!previous || invalidation.changeCursor > previous.changeCursor) {
            state.latestFullInvalidations.set(key, invalidation);
        }
    } else {
        const key = collectionWatchKey(invalidation);
        const previous = state.latestInvalidations.get(key);
        if (!previous || invalidation.changeCursor > previous.changeCursor) {
            state.latestInvalidations.set(key, invalidation);
        }
        if (invalidation.indexChanges) {
            // Reuse the identity-scoped catch-up slot: a newly registered
            // retained reader cannot interpret another contract's index keys.
            // Live listeners below still receive the precise hint.
            const identity = collectionWatchIdentityKey(invalidation);
            const previousFull = state.latestFullInvalidations.get(identity);
            if (!previousFull || invalidation.changeCursor > previousFull.changeCursor) {
                state.latestFullInvalidations.set(identity, {
                    kind: 'collection', accountScopeKey: invalidation.accountScopeKey,
                    pluginId: invalidation.pluginId, collectionId: invalidation.collectionId,
                    contractDigest: invalidation.contractDigest, full: true, changeCursor: invalidation.changeCursor,
                });
            }
        }
    }
    for (const registration of collectionListeners) {
        const subscription = registration.subscription;
        if (
            subscription.accountScopeKey === invalidation.accountScopeKey
            &&
            subscription.pluginId === invalidation.pluginId
            && subscription.collectionId === invalidation.collectionId
        ) {
            if (invalidation.full === true) {
                scheduleCollectionListener(
                    registration,
                    projectFullCollectionInvalidationForSubscription(
                        invalidation,
                        subscription,
                    ),
                );
            } else if (subscription.contractDigest === undefined || subscription.contractDigest === invalidation.contractDigest || invalidation.indexChanges) {
                const changes = invalidation.indexChanges;
                if (changes && ((subscription.contractDigest !== undefined && subscription.contractDigest !== invalidation.contractDigest)
                    || registration.lastObservedCursor === null || registration.lastObservedCursor < changes.previousCursor)) {
                    // The coalesced row may have replaced an unseen relevant
                    // change (including a full hint). Keys of a newer contract
                    // also cannot narrow a retained reader's selection.
                    scheduleCollectionListener(registration, projectFullCollectionInvalidationForSubscription({
                        kind: 'collection', accountScopeKey: invalidation.accountScopeKey,
                        pluginId: invalidation.pluginId, collectionId: invalidation.collectionId,
                        contractDigest: invalidation.contractDigest, full: true, changeCursor: invalidation.changeCursor,
                    }, subscription));
                } else if ((!subscription.rowId || !invalidation.rowIds || invalidation.rowIds.includes(subscription.rowId))
                    && (!changes || !subscription.indexSelection || changes.keys.some(key =>
                        key.indexId === subscription.indexSelection!.indexId
                        && subscription.indexSelection!.prefixes.some(prefix => key.key.startsWith(prefix))))) {
                    scheduleCollectionListener(registration, invalidation);
                } else if (changes) {
                    // Observing an irrelevant successor still establishes its
                    // predecessor coverage. Do not replace queued relevant work.
                    registration.lastObservedCursor = Math.max(registration.lastObservedCursor ?? 0, invalidation.changeCursor);
                }
            }
        }
    }
}

/**
 * End one canonical authenticated Account lifetime. A later Account lifetime
 * may create fresh state for the same scope identity, but it must not inherit
 * a retained cursor or a queued callback from this retired runtime.
 */
export function retirePluginAccountCollectionWatchScope(accountScopeKey: string): void {
    collectionWatchStateByAccountScopeKey.delete(accountScopeKey);
    for (const registration of collectionListeners) {
        if (registration.subscription.accountScopeKey !== accountScopeKey) continue;
        collectionListeners.delete(registration);
        registration.pending = null;
    }
}

export function subscribePluginAccountCollectionWatchInvalidation(
    subscription: PluginAccountCollectionWatchSubscription | PluginAccountCollectionPresenceWatchSubscription,
    listener: PluginAccountCollectionWatchListener,
): () => void {
    const registration: PluginAccountCollectionWatchListenerRegistration = {
        subscription,
        listener,
        lastObservedCursor: subscription.startingCursor ?? null,
        pending: null,
        scheduled: false,
    };
    collectionListeners.add(registration);

    if (subscription.startingCursor !== undefined) {
        const state = collectionWatchStateByAccountScopeKey.get(subscription.accountScopeKey);
        if (
            state
            && state.latestResetCursor !== null
            && state.latestResetCursor > subscription.startingCursor
        ) {
            scheduleCollectionListener(registration, Object.freeze({
                kind: 'reset' as const,
                accountScopeKey: subscription.accountScopeKey,
                changeCursor: state.latestResetCursor,
            }));
        } else {
            const latestExact = subscription.contractDigest === undefined
                ? [...(state?.latestInvalidations.values() ?? [])]
                    .filter(hint => hint.pluginId === subscription.pluginId && hint.collectionId === subscription.collectionId)
                    .reduce<PluginAccountCollectionWatchExactInvalidation | undefined>((latest, hint) =>
                        !latest || hint.changeCursor > latest.changeCursor ? hint : latest, undefined)
                : state?.latestInvalidations.get(collectionWatchKey(subscription));
            const latestFull = state?.latestFullInvalidations.get(
                collectionWatchIdentityKey(subscription),
            );
            const latest = (
                latestFull
                && (!latestExact || latestFull.changeCursor >= latestExact.changeCursor)
            )
                ? projectFullCollectionInvalidationForSubscription(
                    latestFull,
                    subscription,
                )
                : latestExact;
            if (latest && latest.changeCursor > subscription.startingCursor) {
                // The existing retained collection cursor coalesces intervening
                // changes. A later unrelated row must not hide an earlier
                // relevant change between the initial read and registration.
                scheduleCollectionListener(registration, projectFullCollectionInvalidationForSubscription(latest, subscription));
            }
        }
    }
    return () => {
        collectionListeners.delete(registration);
        registration.pending = null;
    };
}

/** Parse only the strict AccountChange arm that this Settings owner consumes. */
export function readPluginAccountSettingsWatchInvalidations(
    changes: readonly ChangeEntry[],
): readonly PluginAccountSettingsWatchInvalidation[] {
    const invalidations: PluginAccountSettingsWatchInvalidation[] = [];
    for (const change of changes) {
        const parsed = PluginDomainChangeEntrySchema.safeParse(change);
        if (!parsed.success || parsed.data.hint.pluginDomain !== 'settings') continue;
        invalidations.push(Object.freeze({
            kind: 'record',
            pluginId: parsed.data.hint.pluginId,
            revision: parsed.data.hint.revision,
        }));
    }
    return Object.freeze(invalidations);
}

/** Availability hints wake their readers, never select an intent locally. */
export function publishPluginAccountAvailabilityChanges(
    accountScopeKey: string,
    changes: readonly ChangeEntry[],
    options?: Readonly<{ accountReadable: true }>,
): void {
    const changedPluginIds = new Set<string>();
    for (const change of changes) {
        const parsed = PluginDomainChangeEntrySchema.safeParse(change);
        if (!parsed.success || parsed.data.hint.pluginDomain !== 'availability') continue;
        const state = collectionWatchState(accountScopeKey);
        const { cursor, hint } = parsed.data;
        if (state.latestResetCursor !== null && cursor <= state.latestResetCursor) continue;
        const previous = state.latestAvailabilityCursors.get(hint.pluginId);
        if (previous === undefined || cursor > previous) {
            state.latestAvailabilityCursors.set(hint.pluginId, cursor);
            changedPluginIds.add(hint.pluginId);
        }
    }
    if (changedPluginIds.size === 0 && !options?.accountReadable) return;
    const pluginIds = Object.freeze([...changedPluginIds]);
    for (const listener of availabilityListeners) listener(accountScopeKey, pluginIds);
}

/** Read the existing AccountChange ordering inputs, including cursor-domain resets. */
export function readPluginAccountAvailabilityChangeKey(accountScopeKey: string, pluginId: string): string {
    const state = collectionWatchStateByAccountScopeKey.get(accountScopeKey);
    return `${state?.latestResetCursor ?? ''}\u0000${state?.latestAvailabilityCursors.get(pluginId) ?? ''}`;
}

export function publishPluginAccountKvChanges(accountScopeKey: string, changes: readonly ChangeEntry[]): void {
    for (const change of changes) {
        const parsed = PluginDomainChangeEntrySchema.safeParse(change);
        if (!parsed.success || parsed.data.hint.pluginDomain !== 'dataKv') continue;
        const { cursor, hint } = parsed.data;
        const state = collectionWatchState(accountScopeKey);
        if (state.latestResetCursor !== null && cursor <= state.latestResetCursor) continue;
        const previous = state.latestKvCursors.get(hint.pluginId);
        if (previous === undefined || cursor > previous) state.latestKvCursors.set(hint.pluginId, cursor);
    }
}

export function readPluginAccountKvChangeKey(accountScopeKey: string, pluginId: string): string {
    const state = collectionWatchStateByAccountScopeKey.get(accountScopeKey);
    return `${state?.latestResetCursor ?? ''}\u0000${state?.latestKvCursors.get(pluginId) ?? ''}`;
}

/** The newest stored-row change of one plugin this host has heard of, from any writer. */
export function readPluginAccountCollectionChangeKey(accountScopeKey: string, pluginId: string): string {
    const state = collectionWatchStateByAccountScopeKey.get(accountScopeKey);
    const cursors = [...(state?.latestInvalidations.values() ?? []), ...(state?.latestFullInvalidations.values() ?? [])]
        .filter(change => change.pluginId === pluginId).map(change => change.changeCursor);
    return `${state?.latestResetCursor ?? ''}\u0000${cursors.length === 0 ? '' : Math.max(...cursors)}`;
}

/** Parse only the strict Data Collection AccountChange arm for local wake-ups. */
export function readPluginAccountCollectionWatchInvalidations(
    changes: readonly ChangeEntry[],
): readonly PluginAccountCollectionWatchChangeHint[] {
    const invalidations: PluginAccountCollectionWatchChangeHint[] = [];
    for (const change of changes) {
        const parsed = PluginDomainChangeEntrySchema.safeParse(change);
        if (!parsed.success || parsed.data.hint.pluginDomain !== 'dataCollection') continue;
        if ('full' in parsed.data.hint) {
            invalidations.push(Object.freeze({
                kind: 'collection',
                pluginId: parsed.data.hint.pluginId,
                collectionId: parsed.data.hint.collectionId,
                contractDigest: parsed.data.hint.contractDigest,
                full: true as const,
                changeCursor: parsed.data.cursor,
            }));
        } else {
            invalidations.push(Object.freeze({
                kind: 'collection',
                pluginId: parsed.data.hint.pluginId,
                collectionId: parsed.data.hint.collectionId,
                contractDigest: parsed.data.hint.contractDigest,
                rowIds: parsed.data.hint.rowIds,
                ...(parsed.data.hint.indexChanges ? { indexChanges: parsed.data.hint.indexChanges } : {}),
                changeCursor: parsed.data.cursor,
            }));
        }
    }
    return Object.freeze(invalidations);
}
