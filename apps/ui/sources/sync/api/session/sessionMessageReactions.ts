import * as React from 'react';
import {
    buildSessionMessageReactionsPathV1,
    MessageReactionMutationResponseV1Schema,
    MessageReactionMutationV1Schema,
    type MessageReactionChangeV1,
    type MessageReactionV1,
    type OpenedMessageReactionV1,
    type ReactionFactV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import {
    buildSessionReactionWakeMessageV1,
    formatMessageReactionV1,
} from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';

import {
    openMessageReactions,
    openReactionWithContentContext,
    sealReactionWithContentContext,
} from '@/sync/encryption/messageReactionContent';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '@/sync/domains/state/storage';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';

const EMPTY_REACTIONS: readonly OpenedMessageReactionV1[] = Object.freeze([]);

type Listener = () => void;
const reactionsByKey = new Map<string, readonly OpenedMessageReactionV1[]>();
const listenersByKey = new Map<string, Set<Listener>>();

function reactionStoreKey(sessionId: string, messageId: string): string {
    return `${sessionId}\u0000${messageId}`;
}

function notifyKey(key: string): void {
    const listeners = listenersByKey.get(key);
    if (!listeners) return;
    for (const listener of listeners) listener();
}

export function readSessionMessageReactions(sessionId: string, messageId: string): readonly OpenedMessageReactionV1[] {
    return reactionsByKey.get(reactionStoreKey(sessionId, messageId)) ?? EMPTY_REACTIONS;
}

export function setSessionMessageReactions(
    sessionId: string,
    messageId: string,
    reactions: readonly OpenedMessageReactionV1[],
): void {
    const key = reactionStoreKey(sessionId, messageId);
    if (reactions.length === 0) {
        if (!reactionsByKey.has(key)) return;
        reactionsByKey.delete(key);
    } else {
        reactionsByKey.set(key, reactions);
    }
    notifyKey(key);
}

export function clearSessionMessageReactions(): void {
    const keys = [...reactionsByKey.keys()];
    reactionsByKey.clear();
    for (const key of keys) notifyKey(key);
}

/** Narrow per-message subscription so reacting on one message never re-renders sibling transcript rows. */
export function useSessionMessageReactions(sessionId: string, messageId: string): readonly OpenedMessageReactionV1[] {
    const key = reactionStoreKey(sessionId, messageId);
    return React.useSyncExternalStore(
        React.useCallback((listener: Listener) => {
            let set = listenersByKey.get(key);
            if (!set) {
                set = new Set();
                listenersByKey.set(key, set);
            }
            set.add(listener);
            return () => {
                set?.delete(listener);
                if (set && set.size === 0) listenersByKey.delete(key);
            };
        }, [key]),
        () => reactionsByKey.get(key) ?? EMPTY_REACTIONS,
        () => EMPTY_REACTIONS,
    );
}

export type SessionReactionEncryption = Readonly<{
    sealMessageReaction(
        targetId: string,
        actorId: string,
        reaction: MessageReactionV1,
    ): Promise<Readonly<{ equalityToken: string; encryptedPayload: { t: 'encrypted'; c: string } | { t: 'plain'; v: MessageReactionV1 } }> | null>;
    openMessageReaction(fact: ReactionFactV1): Promise<MessageReactionV1 | null>;
    encryptRaw?(data: unknown): Promise<string>;
}>;

export type SessionMessageReactionMutationOutcome = Readonly<
    | {
        kind: 'succeeded';
        value: readonly OpenedMessageReactionV1[];
        wakeStatus?: 'fact_only' | 'queued' | 'removed' | 'already_delivered' | 'delivery_unknown';
    }
    | { kind: 'failed'; errorCode: string }
>;

async function openSessionFacts(
    messageId: string,
    facts: readonly ReactionFactV1[],
    encryption: SessionReactionEncryption | null,
): Promise<readonly OpenedMessageReactionV1[]> {
    const target = { targetKind: 'session_message' as const, targetId: messageId };
    return openMessageReactions(target, facts, (fact) =>
        encryption ? encryption.openMessageReaction(fact) : openReactionWithContentContext(fact, { mode: 'plain' }, null),
    );
}

/** Opens and publishes server-projected reaction facts from a fetched Session messages page. */
export async function publishSessionMessagePageReactions(
    sessionId: string,
    messages: readonly Readonly<{ id: string; reactions?: readonly ReactionFactV1[] }>[],
    encryption: SessionReactionEncryption | null,
): Promise<void> {
    await Promise.all(
        messages.map(async (message) => {
            if (!message.reactions || message.reactions.length === 0) {
                setSessionMessageReactions(sessionId, message.id, EMPTY_REACTIONS);
                return;
            }
            const opened = await openSessionFacts(message.id, message.reactions, encryption);
            setSessionMessageReactions(sessionId, message.id, opened);
        }),
    );
}

export type SessionReactionRequest = (path: string, init: RequestInit) => Promise<Response>;

/**
 * Canonical Session reaction mutation owner: seals the reaction with the Session's own content context,
 * PUTs `/v1/sessions/:sessionId/messages/:messageId/reactions`, opens settled facts, and updates the per-message store.
 */
export async function mutateSessionMessageReaction(input: Readonly<{
    sessionId: string;
    messageId: string;
    actorId: string;
    encryptionMode: 'plain' | 'e2ee';
    encryption: SessionReactionEncryption | null;
    request: SessionReactionRequest;
    change: MessageReactionChangeV1;
    quote?: string;
    changedFrom?: string;
    signal?: AbortSignal;
}>): Promise<SessionMessageReactionMutationOutcome> {
    const { sessionId, messageId, actorId, encryptionMode, encryption, request, change, quote, signal } = input;
    if (encryptionMode === 'e2ee' && !encryption) {
        return { kind: 'failed', errorCode: 'session_content_unavailable' };
    }
    try {
        let body: unknown = change;
        if (change.operation !== 'remove') {
            const sealed = encryptionMode === 'e2ee'
                ? await encryption!.sealMessageReaction(messageId, actorId, change.reaction)
                : await sealReactionWithContentContext({ targetKind: 'session_message', targetId: messageId, actorId }, change.reaction, { mode: 'plain' }, null);
            if (!sealed) return { kind: 'failed', errorCode: 'session_content_unavailable' };
            const emoji = formatMessageReactionV1(change.reaction);
            const replacedReaction = change.operation === 'replace'
                ? readSessionMessageReactions(sessionId, messageId).find((item) => item.equalityToken === change.replacesEqualityToken)?.reaction
                : undefined;
            const changedFrom = input.changedFrom ?? (replacedReaction ? formatMessageReactionV1(replacedReaction) : undefined);
            const wakeMessage = buildSessionReactionWakeMessageV1({
                emoji,
                target: { messageId, equalityToken: sealed.equalityToken },
                ...(changedFrom ? { changedFrom } : {}),
                ...(quote ? { quote } : {}),
            });
            let wake: { t: 'plain'; v: ReturnType<typeof buildSessionReactionWakeMessageV1> } | { t: 'encrypted'; c: string };
            if (encryptionMode === 'e2ee') {
                if (!encryption?.encryptRaw) return { kind: 'failed', errorCode: 'session_content_unavailable' };
                const encryptedWake = await encryption.encryptRaw(wakeMessage);
                if (!encryptedWake) return { kind: 'failed', errorCode: 'session_content_unavailable' };
                wake = { t: 'encrypted', c: encryptedWake };
            } else {
                wake = { t: 'plain', v: wakeMessage };
            }
            body = {
                operation: 'add',
                ...sealed,
                ...(change.operation === 'replace' ? { replacesEqualityToken: change.replacesEqualityToken } : {}),
                wake,
            };
        }
        const mutation = MessageReactionMutationV1Schema.safeParse(body);
        if (!mutation.success) return { kind: 'failed', errorCode: 'invalid_parameters' };
        const response = await request(buildSessionMessageReactionsPathV1(sessionId, messageId), {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(mutation.data),
            signal,
        });
        let raw: unknown = null;
        try { raw = await response.json(); } catch { /* Checked by response status below. */ }
        if (!response.ok) {
            const code = raw !== null && typeof raw === 'object' && 'error' in raw && typeof (raw as { error: unknown }).error === 'string'
                ? (raw as { error: string }).error
                : 'outcome_unknown';
            return { kind: 'failed', errorCode: code };
        }
        const parsed = MessageReactionMutationResponseV1Schema.safeParse(raw);
        if (!parsed.success) return { kind: 'failed', errorCode: 'outcome_unknown' };
        const opened = await openSessionFacts(messageId, parsed.data.facts, encryptionMode === 'e2ee' ? encryption : null);
        setSessionMessageReactions(sessionId, messageId, opened);
        return {
            kind: 'succeeded',
            value: opened,
            ...(parsed.data.wakeStatus ? { wakeStatus: parsed.data.wakeStatus } : {}),
        };
    } catch (error) {
        return {
            kind: 'failed',
            errorCode: signal?.aborted
                ? 'canceled'
                : error instanceof Error && 'code' in error && typeof error.code === 'string'
                    ? error.code
                    : 'outcome_unknown',
        };
    }
}

/**
 * A viewer's reaction on a Session message, written through the Session's own Home: the actor, the Session
 * key and the HTTP write all come from one captured Account authority for that Home. An E2EE Session whose
 * key is unavailable is refused with `session_content_unavailable`, never written as plain.
 */
export async function reactToSessionMessageOnHome(input: Readonly<{
    /** The exact Home, with the Account the viewer saw when known; the authority refuses a different Account. */
    home: Readonly<{ serverId: string; accountId?: string }>;
    sessionId: string;
    messageId: string;
    change: MessageReactionChangeV1;
    /** Already-admitted Session encryption mode from the loaded Session context, avoiding a redundant pre-action read. */
    encryptionMode?: 'plain' | 'e2ee';
    quote?: string;
    signal?: AbortSignal;
}>): Promise<SessionMessageReactionMutationOutcome> {
    const { home, sessionId, messageId, change, quote, signal } = input;
    const target = home.accountId
        ? { scope: { serverId: home.serverId, accountId: home.accountId } satisfies ServerAccountScope }
        : { serverId: home.serverId };
    try {
        return await runWithServerRequestAuthorityForServerAccountScope({ ...target,
            activeRequest: async () => { throw new Error('Session reactions require captured Account authority'); },
            ...(signal ? { signal } : {}),
        }, async (authority) => {
            const loaded = selectHomeQualifiedSession(storage.getState(), sessionId, authority.scope.serverId,
                getAppliedActiveServerSnapshot().serverId);
            let encryptionMode = input.encryptionMode ?? (loaded?.encryptionMode === 'plain' || loaded?.encryptionMode === 'e2ee'
                ? loaded.encryptionMode : undefined);
            let encryption = encryptionMode === 'e2ee'
                ? authority.context.encryption?.getSessionEncryption(sessionId) ?? null
                : null;
            if (encryptionMode === undefined || (encryptionMode === 'e2ee' && !encryption)) {
                const { session } = await readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false,
                    ...(signal ? { signal } : {}) });
                encryptionMode = session.encryptionMode;
                encryption = encryptionMode === 'e2ee'
                    ? authority.context.encryption?.getSessionEncryption(sessionId) ?? null
                    : null;
            }
            if (encryptionMode !== 'plain' && encryptionMode !== 'e2ee') return { kind: 'failed', errorCode: 'session_content_unavailable' };
            return mutateSessionMessageReaction({
                sessionId,
                messageId,
                actorId: authority.scope.accountId,
                encryptionMode,
                encryption,
                request: authority.request,
                change,
                ...(quote ? { quote } : {}),
                ...(signal ? { signal } : {}),
            });
        });
    } catch (error) {
        // Capture and the Session read fail before any write; only their typed Session cause passes through.
        return { kind: 'failed', errorCode: signal?.aborted ? 'canceled'
            : error instanceof SessionSnapshotReadError ? error.errorCode : 'session_content_unavailable' };
    }
}
