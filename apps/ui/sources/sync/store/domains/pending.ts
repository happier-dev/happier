import type { Message } from "@happier-dev/session-core/messages";
import { isRecoveredHistoryTranscriptObservation } from "@happier-dev/session-core/messages";
import type { DiscardedPendingMessage, PendingMessage } from '../../domains/state/storageTypes';
import { shouldPreservePendingProjectionAfterCommittedUserLocalId } from '../../domains/pending/pendingTranscriptProjection';
import { isPendingOutboxProjectionVisible } from '../../engine/pending/pendingOutboxProjectionIdentity';
import type { ArmedAgentContinuationInputCustody } from '../../domains/session/input/continueSessionWithArmedAgent';
import { isPendingMessageForRecipient } from '../../domains/pending/pendingMessageRecipient';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScope } from '../../domains/scope/serverAccountScope';

import type { StoreGet, StoreSet } from './_shared';
import { markChangedStorageKeys } from '../../domains/state/storageSubscriptions';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { isPendingTerminalTeamRefusal } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';

export type SessionPending = {
    messages: PendingMessage[];
    discarded: DiscardedPendingMessage[];
    isLoaded: boolean;
    /** Revision of the applied Main rows, including discarded history, for this Account. */
    mainSnapshot?: Readonly<{ scope: ServerAccountScope; version: number }>;
    /** Main-queue read state; a failed refresh can coexist with a retained snapshot. */
    readState?: 'loading' | 'error';
    /** A Main read settled for each named Home and Account, including unversioned snapshots and refusals. */
    mainReadScopes?: Readonly<Record<string, true | undefined>>;
};

type PendingSnapshot = Readonly<{
    messages: PendingMessage[];
    discarded: DiscardedPendingMessage[];
    mainSnapshot?: Readonly<{ scope: ServerAccountScope; version: number | null }>;
    recipient?: PendingMessage['recipient'];
}>;

export type PendingDomain = {
    sessionPending: Record<string, SessionPending>;
    setPendingReadState: (sessionId: string, scope: ServerAccountScope, readState: NonNullable<SessionPending['readState']>) => void;
    invalidatePendingMainSnapshot: (sessionId: string, scope: ServerAccountScope) => void;
    applyPendingLoaded: (sessionId: string) => void;
    applyPendingSnapshot: (sessionId: string, snapshot: PendingSnapshot) => void;
    applyPendingMessages: (sessionId: string, messages: PendingMessage[]) => void;
    applyDiscardedPendingMessages: (sessionId: string, messages: DiscardedPendingMessage[]) => void;
    pruneServerPendingMessages: (sessionId: string) => void;
    upsertPendingMessage: (sessionId: string, message: PendingMessage) => void;
    removePendingMessage: (sessionId: string, pendingId: string) => void;
};

type PendingDomainDependencies = {
    sessionMessages?: Record<string, {
        messagesById?: Record<string, Message>;
        messagesMap?: Record<string, Message>;
        reducerState?: {
            localIds?: ReadonlyMap<string, string>;
            messages?: ReadonlyMap<string, unknown>;
        };
    } | undefined>;
};

type PendingDomainState = PendingDomainDependencies & {
    sessionPending?: Record<string, SessionPending | undefined>;
};

const EMPTY_COMMITTED_LOCAL_IDS: ReadonlySet<string> = new Set();

function isCommittedUserMessageForLocalId(
    message: Message | undefined,
    expectedLocalId?: string,
): string | null {
    if (
        message?.kind !== 'user-text'
        || isRecoveredHistoryTranscriptObservation(message)
    ) {
        return null;
    }
    const localId = typeof message.localId === 'string' ? message.localId : '';
    if (!localId) return null;
    if (expectedLocalId !== undefined && localId !== expectedLocalId) return null;
    return localId;
}

function collectCommittedUserLocalIds<S extends PendingDomainDependencies>(
    state: S,
    sessionId: string,
    candidateLocalIds: ReadonlySet<string>,
): ReadonlySet<string> {
    if (candidateLocalIds.size === 0) return EMPTY_COMMITTED_LOCAL_IDS;

    const sessionMessages = state.sessionMessages?.[sessionId];
    const messagesById = sessionMessages?.messagesById ?? sessionMessages?.messagesMap;
    if (!messagesById) return EMPTY_COMMITTED_LOCAL_IDS;

    const reducerState = sessionMessages?.reducerState;
    const reducerLocalIds = reducerState?.localIds;
    const reducerMessages = reducerState?.messages;
    if (reducerLocalIds && reducerMessages && reducerMessages.size > 0) {
        const committed = new Set<string>();
        for (const localId of candidateLocalIds) {
            const messageId = reducerLocalIds.get(localId);
            if (messageId === undefined) continue;
            if (isCommittedUserMessageForLocalId(messagesById[messageId], localId) !== null) {
                committed.add(localId);
            }
        }
        return committed;
    }

    const committed = new Set<string>();
    for (const id in messagesById) {
        if (!Object.prototype.hasOwnProperty.call(messagesById, id)) continue;
        const localId = isCommittedUserMessageForLocalId(messagesById[id]);
        if (localId && candidateLocalIds.has(localId)) {
            committed.add(localId);
            if (committed.size === candidateLocalIds.size) break;
        }
    }
    return committed;
}

function hasCommittedUserLocalId<S extends PendingDomainDependencies>(
    state: S,
    sessionId: string,
    localId: string,
): boolean {
    if (!localId) return false;

    const sessionMessages = state.sessionMessages?.[sessionId];
    const messagesById = sessionMessages?.messagesById ?? sessionMessages?.messagesMap;
    if (!messagesById) return false;

    const reducerState = sessionMessages?.reducerState;
    const reducerLocalIds = reducerState?.localIds;
    const reducerMessages = reducerState?.messages;
    if (reducerLocalIds && reducerMessages && reducerMessages.size > 0) {
        const messageId = reducerLocalIds.get(localId);
        return messageId !== undefined
            && isCommittedUserMessageForLocalId(messagesById[messageId], localId) !== null;
    }

    for (const id in messagesById) {
        if (!Object.prototype.hasOwnProperty.call(messagesById, id)) continue;
        if (isCommittedUserMessageForLocalId(messagesById[id], localId) !== null) return true;
    }
    return false;
}

/** The transcript wins while the same admitted input is still visible in Pending. */
export function selectCanonicalOutboundHandoffForLocalId(
    state: PendingDomainState,
    sessionId: string,
    localId: string | null,
    scope?: ServerAccountScope,
): ArmedAgentContinuationInputCustody {
    if (!localId) return 'absent';
    if (hasCommittedUserLocalId(state, sessionId, localId)) return 'delivered';

    const pending = state.sessionPending?.[sessionId];
    const isAdmitted = (message: PendingMessage) =>
        message.source === 'server_pending' && message.localId === localId
        && (scope === undefined || (
            isPendingMessageForRecipient(message, undefined) && isPendingOutboxProjectionVisible(message, scope)
        ));
    if (pending?.messages.some(isAdmitted)) return 'queued';
    // A discarded row proves admission and carries no remaining work.
    return pending?.discarded.some(isAdmitted) ? 'delivered' : 'absent';
}

function withSessionPendingBucket(
    previous: Record<string, SessionPending>,
    sessionId: string,
    bucket: SessionPending,
): Record<string, SessionPending> {
    return markChangedStorageKeys(
        {
            ...previous,
            [sessionId]: bucket,
        },
        previous,
        [sessionId],
    );
}

function filterUncommittedPendingMessages<S extends PendingDomainDependencies>(
    state: S,
    sessionId: string,
    messages: PendingMessage[],
): PendingMessage[] {
    const candidateLocalIds = new Set<string>();
    for (const message of messages) {
        if (message.localId) candidateLocalIds.add(message.localId);
    }

    const committedLocalIds = collectCommittedUserLocalIds(state, sessionId, candidateLocalIds);
    if (committedLocalIds.size === 0) return messages;

    return messages.filter((message) => (
        !message.localId
        || !committedLocalIds.has(message.localId)
        || shouldPreservePendingProjectionAfterCommittedUserLocalId(message)
    ));
}

/**
 * The other half of {@link filterUncommittedPendingMessages}, at the same owner.
 *
 * That filter can DROP a pending projection once its committed twin exists, but it can never add
 * one, so it only closes the "both rows" hole. This closes the "neither row" hole: a bulk server
 * write speaks for exactly the rows it names, and a locally owned direct-send projection is not one
 * of them ({@link isLocallyOwnedUncommittedOutboundProjection}). Dropping it because a snapshot
 * omitted it publishes a transcript with neither row for that utterance.
 *
 * `sync/engine/pending/pendingQueueV2.ts#shouldPreserveUnscopedLocalOutbound` answers a DIFFERENT
 * question one layer up — which rows a given snapshot speaks for — and normally means the store
 * never sees such a snapshot at all. This is the store's own invariant, not a second copy of that
 * decision: the store may not drop a row it owns, whoever hands it the snapshot.
 */
function retainLocallyOwnedOutboundProjections<S extends PendingDomain & PendingDomainDependencies>(
    state: S,
    sessionId: string,
    nextMessages: PendingMessage[],
    nextDiscarded: readonly DiscardedPendingMessage[],
): PendingMessage[] {
    const existing = state.sessionPending[sessionId]?.messages;
    if (!existing || existing.length === 0) return nextMessages;

    const serverKnownIds = new Set<string>();
    const serverKnownLocalIds = new Set<string>();
    for (const message of nextMessages) {
        serverKnownIds.add(message.id);
        serverKnownLocalIds.add(message.localId ?? message.id);
    }
    for (const message of nextDiscarded) {
        serverKnownIds.add(message.id);
        serverKnownLocalIds.add(message.localId ?? message.id);
    }
    const candidates: Array<{ message: PendingMessage; localId: string }> = [];
    const candidateLocalIds = new Set<string>();
    for (const message of existing) {
        if (serverKnownIds.has(message.id) || serverKnownLocalIds.has(message.localId ?? message.id)) {
            continue;
        }
        const localId = getLocallyOwnedOutboundLocalId(message);
        if (localId === null) continue;
        candidates.push({ message, localId });
        candidateLocalIds.add(localId);
    }
    if (candidates.length === 0) return nextMessages;

    const committedLocalIds = collectCommittedUserLocalIds(state, sessionId, candidateLocalIds);
    const retained: PendingMessage[] = [];
    for (const candidate of candidates) {
        if (!committedLocalIds.has(candidate.localId)) {
            retained.push(candidate.message);
        }
    }
    if (retained.length === 0) return nextMessages;
    return [...nextMessages, ...retained];
}

function isPendingMessageAlreadyCommitted<S extends PendingDomainDependencies>(
    state: S,
    sessionId: string,
    message: PendingMessage,
): boolean {
    if (!message.localId) return false;
    if (shouldPreservePendingProjectionAfterCommittedUserLocalId(message)) return false;
    return hasCommittedUserLocalId(state, sessionId, message.localId);
}

/**
 * A LOCALLY OWNED outbound projection the server pending queue never learned about.
 *
 * `pruneServerPendingMessages` retires every projection the server queue speaks for. A DIRECT send
 * (`sync/sync.ts`, active-session RPC/socket accept) creates a projection the queue never learns
 * about: a `pending-changed` count of 0 says nothing about it. Retiring it there publishes a
 * transcript frame carrying NEITHER row for that utterance — the list renders one row shorter than
 * both the before and the after state, which is the send flicker seen from the data side.
 *
 * Such a row is retired by the ARRIVAL of its committed twin (`applyMessages` does that in one store
 * update), never by server pending state, which never owned it. A Direct Session gets no twin; there
 * the reader of its queue retires it (`pendingQueueV2.ts#readAcceptedDirectSessionLocalIds`).
 *
 * "Locally owned" is checked, not assumed:
 *  - `pendingOutboxScope` present means the row is a DURABLE outbox projection and the server queue
 *    addresses it through that scope, so server pending state IS authoritative for it.
 *  - `pendingDeliveryStatus` present means the server has already reported on this row's delivery,
 *    so the queue knows it and may retire it.
 *  - `deliveryStatus` is deliberately NOT consulted: it records how far THIS device's send has got,
 *    not who owns the row, and a send spends real time in every one of its states. Consulting it
 *    would disagree with `pendingQueueV2#shouldPreserveUnscopedLocalOutbound`, which preserves an
 *    unscoped `local_outbound` row the snapshot does not name regardless of `deliveryStatus`.
 *
 * A retention rule about ownership, not a delay: the row leaves the moment its twin EXISTS, and an
 * owner-driven retirement (cancel, discard, delete, send failure) still removes it immediately
 * through `removePendingMessage`.
 */
export function getLocallyOwnedOutboundLocalId(message: PendingMessage): string | null {
    if (message.source !== 'local_outbound') return null;
    if (message.pendingOutboxScope !== undefined) return null;
    if (message.pendingDeliveryStatus !== undefined) return null;
    const localId = message.localId ?? message.id;
    return localId || null;
}

/**
 * Returns whether the UI still owns an outbound projection whose committed transcript twin has
 * not reached this store. The server pending count cannot settle this row because direct and
 * first-turn provider handoffs never enter that queue.
 */
export function hasUncommittedLocalOutboundProjection(
    state: PendingDomainState,
    sessionId: string,
): boolean {
    const messages = state.sessionPending?.[sessionId]?.messages;
    if (!messages || messages.length === 0) return false;
    const candidateLocalIds = new Set<string>();
    for (const message of messages) {
        const localId = getLocallyOwnedOutboundLocalId(message);
        if (localId !== null) candidateLocalIds.add(localId);
    }
    if (candidateLocalIds.size === 0) return false;
    const committedLocalIds = collectCommittedUserLocalIds(state, sessionId, candidateLocalIds);
    return committedLocalIds.size < candidateLocalIds.size;
}

function reconcilePendingMessages<T extends { id: string }>(previous: T[], incoming: T[]): T[] {
    if (sameStrictJsonValue(previous, incoming)) return previous;
    const byId = new Map(previous.map(message => [message.id, message]));
    return incoming.map(message => {
        const known = byId.get(message.id);
        return known && sameStrictJsonValue(known, message) ? known : message;
    });
}

function recordSettledMainRead(previous: SessionPending['mainReadScopes'], scope: ServerAccountScope) {
    const key = serverAccountScopeKeySuffix(scope);
    return previous?.[key] ? previous : { ...previous, [key]: true as const };
}

function replacePendingBucket<S extends PendingDomain & PendingDomainDependencies>(
    state: S,
    sessionId: string,
    snapshot: PendingSnapshot & Readonly<{ isLoaded: boolean }>,
): S {
    const filteredMessages = retainLocallyOwnedOutboundProjections(
        state,
        sessionId,
        filterUncommittedPendingMessages(state, sessionId, snapshot.messages),
        snapshot.discarded,
    );
    const existing = state.sessionPending[sessionId];
    const previousMessages = existing?.messages ?? [];
    const previousDiscarded = existing?.discarded ?? [];
    const nextMessages = reconcilePendingMessages(previousMessages, filteredMessages);
    const nextDiscarded = reconcilePendingMessages(previousDiscarded, snapshot.discarded);
    const readSnapshot = snapshot.mainSnapshot;
    const mainSnapshot = !readSnapshot ? existing?.mainSnapshot
        : readSnapshot.version === null ? undefined : { scope: readSnapshot.scope, version: readSnapshot.version };
    const mainReadScopes = readSnapshot ? recordSettledMainRead(existing?.mainReadScopes, readSnapshot.scope)
        : existing?.mainReadScopes;
    const readState = snapshot.recipient || !snapshot.isLoaded ? existing?.readState : undefined;
    if (
        existing
        && nextMessages === previousMessages
        && nextDiscarded === previousDiscarded
        && existing.isLoaded === snapshot.isLoaded
        && sameStrictJsonValue(existing.mainSnapshot, mainSnapshot)
        && existing.readState === readState
        && existing.mainReadScopes === mainReadScopes
    ) {
        return state;
    }
    return {
        ...state,
        sessionPending: withSessionPendingBucket(state.sessionPending, sessionId, {
            messages: nextMessages,
            discarded: nextDiscarded,
            isLoaded: snapshot.isLoaded,
            ...(mainSnapshot ? { mainSnapshot } : {}),
            ...(readState ? { readState } : {}),
            ...(mainReadScopes ? { mainReadScopes } : {}),
        }),
    };
}

export function createPendingDomain<S extends PendingDomain & PendingDomainDependencies>({
    set,
    get: _get,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): PendingDomain {
    return {
        sessionPending: {},
        setPendingReadState: (sessionId, scope, readState) => set(state => {
            const existing = state.sessionPending[sessionId];
            const mainReadScopes = readState === 'error'
                ? recordSettledMainRead(existing?.mainReadScopes, scope) : existing?.mainReadScopes;
            if ((existing?.readState === readState || (existing?.isLoaded && readState === 'loading'))
                && existing?.mainReadScopes === mainReadScopes) return state;
            return {
                ...state,
                sessionPending: withSessionPendingBucket(state.sessionPending, sessionId, {
                    ...(existing ?? { messages: [], discarded: [], isLoaded: false }),
                    readState,
                    ...(mainReadScopes ? { mainReadScopes } : {}),
                }),
            };
        }),
        invalidatePendingMainSnapshot: (sessionId, scope) => set(state => {
            const existing = state.sessionPending[sessionId];
            if (!existing?.mainSnapshot || !areServerAccountScopesEqual(existing.mainSnapshot.scope, scope)) return state;
            return {
                ...state,
                sessionPending: withSessionPendingBucket(state.sessionPending, sessionId, {
                    ...existing,
                    mainSnapshot: undefined,
                }),
            };
        }),
        applyPendingLoaded: (sessionId: string) => set((state) => {
            const existing = state.sessionPending[sessionId];
            if (existing?.isLoaded === true) return state;
            return {
                ...state,
                sessionPending: withSessionPendingBucket(state.sessionPending, sessionId, {
                    ...(existing ?? { messages: [], discarded: [] }),
                    isLoaded: true,
                }),
            };
        }),
        applyPendingSnapshot: (sessionId, snapshot) => set((state) => replacePendingBucket(state, sessionId, {
            ...snapshot,
            isLoaded: snapshot.recipient ? state.sessionPending[sessionId]?.isLoaded ?? false : true,
        })),
        applyPendingMessages: (sessionId, messages) => set((state) => replacePendingBucket(state, sessionId, {
            messages,
            discarded: state.sessionPending[sessionId]?.discarded ?? [],
            isLoaded: true,
        })),
        applyDiscardedPendingMessages: (sessionId, discarded) => set((state) => replacePendingBucket(state, sessionId, {
            messages: state.sessionPending[sessionId]?.messages ?? [],
            discarded,
            isLoaded: state.sessionPending[sessionId]?.isLoaded ?? false,
        })),
        pruneServerPendingMessages: (sessionId: string) => set((state) => {
            const existing = state.sessionPending[sessionId];
            if (!existing || existing.messages.length === 0) return state;
            const localOwnedCandidateIds = new Set<string>();
            for (const message of existing.messages) {
                if (!isPendingMessageForRecipient(message, undefined) || message.source === 'server_pending') continue;
                const localId = getLocallyOwnedOutboundLocalId(message);
                if (localId !== null) localOwnedCandidateIds.add(localId);
            }
            const committedLocalIds = collectCommittedUserLocalIds(state, sessionId, localOwnedCandidateIds);
            const nextMessages = existing.messages.filter((message) => {
                // `pendingCount` counts the MAIN queue only (server pending state I08); a Run-scoped
                // enqueue on a Session whose main queue is empty publishes `pendingCount: 0`. The
                // receipt for an exact Run target is that target's own snapshot refresh
                // (`sync/engine/socket/socket.ts` pending-changed → `fetchPendingMessages(…, recipient)`),
                // never this main-queue count, so rows addressed to a Run are left alone here.
                if (!isPendingMessageForRecipient(message, undefined)) return true;
                // Home excludes native answers from pendingCount. Their own snapshot settles them.
                if (message.pendingRequestedAction?.kind === PENDING_NATIVE_ANSWER_REQUESTED_ACTION.kind) return true;
                // A settled refusal stays visible for recovery until a snapshot removes it.
                if (isPendingTerminalTeamRefusal(message.pendingDeliveryStatus, message.pendingDeliveryBlockedReason)) return true;
                if (message.source === 'server_pending') return false;
                // The server pending queue never spoke for this row, so a queue-empty notice is not
                // a receipt for it. Retiring it here is the "neither row" frame.
                const localId = getLocallyOwnedOutboundLocalId(message);
                if (localId !== null && !committedLocalIds.has(localId)) return true;
                const acceptedOrdinaryServerProjection =
                    message.source === 'local_outbound'
                    && message.deliveryStatus === 'accepted'
                    && message.pendingOutboxOperation === undefined
                    && (
                        message.pendingDeliveryStatus === undefined
                        || message.pendingDeliveryStatus === 'server_queued'
                        || message.pendingDeliveryStatus === 'server_delivering'
                    );
                return !acceptedOrdinaryServerProjection;
            });
            if (nextMessages.length === existing.messages.length) return state;
            return {
                ...state,
                sessionPending: withSessionPendingBucket(state.sessionPending, sessionId, {
                    ...existing,
                    messages: nextMessages,
                }),
            };
        }),
        upsertPendingMessage: (sessionId: string, message: PendingMessage) => set((state) => {
            if (isPendingMessageAlreadyCommitted(state, sessionId, message)) {
                return state;
            }
            const existing = state.sessionPending[sessionId] ?? { messages: [], discarded: [], isLoaded: false };
            const idx = existing.messages.findIndex((m) => m.id === message.id);
            if (idx >= 0 && sameStrictJsonValue(existing.messages[idx], message)) {
                return state;
            }
            const next = idx >= 0
                ? [...existing.messages.slice(0, idx), message, ...existing.messages.slice(idx + 1)]
                : [...existing.messages, message];
            return {
                ...state,
                sessionPending: withSessionPendingBucket(state.sessionPending, sessionId, {
                    ...existing,
                    messages: next,
                    discarded: existing.discarded,
                    isLoaded: existing.isLoaded,
                }),
            };
        }),
        removePendingMessage: (sessionId: string, pendingId: string) => set((state) => {
            const existing = state.sessionPending[sessionId];
            if (!existing) return state;
            if (!existing.messages.some((message) => message.id === pendingId)) return state;
            return {
                ...state,
                sessionPending: withSessionPendingBucket(state.sessionPending, sessionId, {
                    ...existing,
                    messages: existing.messages.filter((m) => m.id !== pendingId),
                }),
            };
        }),
    };
}
