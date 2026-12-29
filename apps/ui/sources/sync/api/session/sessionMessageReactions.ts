import * as React from 'react';
import {
    buildSessionMessageReactionsPathV1,
    MessageReactionMutationResponseV1Schema,
    SessionMessageReactionMutationV1Schema,
    type SessionMessageReactionChangeV1,
    type MessageReactionV1,
    type OpenedMessageReactionV1,
    type ReactionFactV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import {
    buildSessionReactionWakeMessageV1,
    formatMessageReactionV1,
    type SessionReactionTargetPositionV1,
} from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SessionInputAdmissionRejectionCodeV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { AccountEncryptionMaterialUnavailableError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import {
    openMessageReactions,
    openReactionWithContentContext,
    sealReactionWithContentContext,
} from '@/sync/encryption/messageReactionContent';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { admitExactSessionMode } from '@/sync/domains/session/admitExactSessionMode';
import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { serverAccountScopedResourceKey, serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';

type SessionMessageReactionState = Readonly<{
    reactions: readonly OpenedMessageReactionV1[];
    availability: 'ready' | 'encrypted_content_unavailable';
}>;
const EMPTY_REACTIONS: readonly OpenedMessageReactionV1[] = Object.freeze([]);
const EMPTY_STATE: SessionMessageReactionState = Object.freeze({ reactions: EMPTY_REACTIONS, availability: 'ready' });

type Listener = () => void;
const listenersByKey = new Map<string, Set<Listener>>();
const pendingOpenings = new Map<string, number>();
let reactionOrder = 0;

export function admitSessionMessageReactionPage(): number {
    return ++reactionOrder;
}

type OrderedReactionState = Readonly<{ order: number; state: SessionMessageReactionState }>;
const reactionsByScope = new Map<string, Readonly<{
    lifetime: ServerAccountScopeLifetime;
    values: Map<string, OrderedReactionState>;
    dispose: () => void;
}>>();

export function captureSessionReactionAccountLifetime(
    scope: ServerAccountScope | null,
    credentials: AuthCredentials | null | undefined,
): ServerAccountScopeLifetime | null {
    return scope && credentials ? captureServerCredentialAccountScopeLifetime({
        kind: 'bound', scope, credentialKey: resolveAuthCredentialsScopeKey(credentials),
    }) : null;
}

function notifyKey(key: string): void {
    const listeners = listenersByKey.get(key);
    if (!listeners) return;
    for (const listener of listeners) listener();
}

export function readSessionMessageReactions(scope: ServerAccountScope | null, sessionId: string, messageId: string): readonly OpenedMessageReactionV1[] {
    return readSessionMessageReactionState(scope, sessionId, messageId).reactions;
}

export function readSessionMessageReactionState(scope: ServerAccountScope | null, sessionId: string, messageId: string): SessionMessageReactionState {
    if (!scope) return EMPTY_STATE;
    return reactionsByScope.get(serverAccountScopeKeySuffix(scope))?.values.get(
        serverAccountScopedResourceKey(scope, sessionId, messageId),
    )?.state ?? EMPTY_STATE;
}

function readOwnedSessionMessageReactions(
    lifetime: ServerAccountScopeLifetime | null,
    sessionId: string,
    messageId: string,
): readonly OpenedMessageReactionV1[] {
    if (!lifetime) return EMPTY_REACTIONS;
    const entry = reactionsByScope.get(serverAccountScopeKeySuffix(lifetime.scope));
    if (entry?.lifetime !== lifetime) return EMPTY_REACTIONS;
    return entry.values.get(serverAccountScopedResourceKey(lifetime.scope, sessionId, messageId))?.state.reactions ?? EMPTY_REACTIONS;
}

export function setSessionMessageReactions(
    lifetime: ServerAccountScopeLifetime | null,
    sessionId: string,
    messageId: string,
    reactions: readonly OpenedMessageReactionV1[],
    availability: SessionMessageReactionState['availability'] = 'ready',
): void {
    if (!lifetime?.isCurrent()) return;
    commitSessionMessageReactions(lifetime, serverAccountScopedResourceKey(lifetime.scope, sessionId, messageId),
        reactions, availability, ++reactionOrder, true);
}

function commitSessionMessageReactions(
    lifetime: ServerAccountScopeLifetime,
    key: string,
    reactions: readonly OpenedMessageReactionV1[],
    availability: SessionMessageReactionState['availability'],
    order: number,
    rememberEmpty: boolean,
): void {
    if (!lifetime.isCurrent()) return;
    const scopeKey = serverAccountScopeKeySuffix(lifetime.scope);
    const values = reactionsByScope.get(scopeKey)?.values;
    const previous = values?.get(key);
    const interruptedOpening = pendingOpenings.delete(key);
    const before = previous?.state ?? EMPTY_STATE;
    const state = reactions.length === 0 && availability === 'ready' ? EMPTY_STATE : retainDeep(before, { reactions, availability });
    // Remember a confirmed removal even though readers see the same shared empty state.
    // Ordinary unreacted page rows need no entry unless an earlier opening must be retired.
    if (!previous && !interruptedOpening && state === EMPTY_STATE && !rememberEmpty) return;
    const entry = { order, state };
    if (values) values.set(key, entry);
    else {
        const ownedValues = new Map([[key, entry]]);
        const retirement = lifetime.onRetire(() => {
            reactionsByScope.delete(scopeKey);
            for (const ownedKey of ownedValues.keys()) notifyKey(ownedKey);
        });
        reactionsByScope.set(scopeKey, { lifetime, values: ownedValues, dispose: retirement.dispose });
    }
    if (state !== before) notifyKey(key);
}

export function clearSessionMessageReactions(): void {
    for (const entry of reactionsByScope.values()) entry.dispose();
    reactionsByScope.clear();
    pendingOpenings.clear();
    for (const key of listenersByKey.keys()) notifyKey(key);
}

/** Narrow per-message subscription so reacting on one message never re-renders sibling transcript rows. */
export function useSessionMessageReactions(scope: ServerAccountScope | null, sessionId: string, messageId: string): SessionMessageReactionState {
    const key = scope ? serverAccountScopedResourceKey(scope, sessionId, messageId) : null;
    return React.useSyncExternalStore(
        React.useCallback((listener: Listener) => {
            if (key === null) return () => {};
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
        () => readSessionMessageReactionState(scope, sessionId, messageId),
        () => EMPTY_STATE,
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

async function openAndPublishSessionFacts(
    lifetime: ServerAccountScopeLifetime | null,
    sessionId: string,
    messageId: string,
    facts: readonly ReactionFactV1[],
    encryption: SessionReactionEncryption | null,
    source: 'page' | 'mutation',
    order: number,
): Promise<readonly OpenedMessageReactionV1[]> {
    const key = lifetime?.isCurrent() ? serverAccountScopedResourceKey(lifetime.scope, sessionId, messageId) : null;
    if (key !== null && lifetime && source === 'page') {
        const previous = reactionsByScope.get(serverAccountScopeKeySuffix(lifetime.scope))?.values.get(key);
        if ((pendingOpenings.get(key) ?? 0) > order || (previous?.order ?? 0) > order) return EMPTY_REACTIONS;
    }
    if (facts.length === 0) {
        if (key !== null && lifetime) {
            commitSessionMessageReactions(lifetime, key, EMPTY_REACTIONS, 'ready', order, source === 'mutation');
        }
        return EMPTY_REACTIONS;
    }

    if (key !== null) pendingOpenings.set(key, order);
    let availability: SessionMessageReactionState['availability'] = 'ready';
    try {
        const opened = await openSessionFacts(messageId, facts, encryption).catch((error: unknown) => {
            if (source !== 'page' || !(error instanceof AccountEncryptionMaterialUnavailableError)) throw error;
            availability = 'encrypted_content_unavailable';
            return readOwnedSessionMessageReactions(lifetime, sessionId, messageId);
        });
        if (key !== null && lifetime && pendingOpenings.get(key) === order) {
            commitSessionMessageReactions(lifetime, key, opened, availability, order, source === 'mutation');
        }
        return opened;
    } finally {
        if (key !== null && pendingOpenings.get(key) === order) pendingOpenings.delete(key);
    }
}

/** Opens and publishes server-projected reaction facts from a fetched Session messages page. */
export async function publishSessionMessagePageReactions(
    lifetime: ServerAccountScopeLifetime,
    sessionId: string,
    messages: readonly Readonly<{ id: string; reactions?: readonly ReactionFactV1[] }>[],
    encryption: SessionReactionEncryption | null,
    order = admitSessionMessageReactionPage(),
): Promise<void> {
    await Promise.all(messages.map((message) =>
        openAndPublishSessionFacts(lifetime, sessionId, message.id, message.reactions ?? [], encryption, 'page', order),
    ));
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
    accountLifetime: ServerAccountScopeLifetime | null;
    encryptionMode: 'plain' | 'e2ee';
    encryption: SessionReactionEncryption | null;
    request: SessionReactionRequest;
    change: SessionMessageReactionChangeV1;
    targetPosition?: SessionReactionTargetPositionV1;
    quote?: string;
    signal?: AbortSignal;
}>): Promise<SessionMessageReactionMutationOutcome> {
    const { sessionId, messageId, actorId, accountLifetime, encryptionMode, encryption, request, change, quote, signal } = input;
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
                ? readOwnedSessionMessageReactions(accountLifetime, sessionId, messageId)
                    .find((item) => item.equalityToken === change.replacesEqualityToken)?.reaction
                : undefined;
            const changedFrom = replacedReaction ? formatMessageReactionV1(replacedReaction) : undefined;
            const wakeMessage = buildSessionReactionWakeMessageV1({
                emoji,
                target: { messageId, equalityToken: sealed.equalityToken, ...input.targetPosition },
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
        const mutation = SessionMessageReactionMutationV1Schema.safeParse(body);
        if (!mutation.success) return { kind: 'failed', errorCode: 'invalid_parameters' };
        const orderAtWriteStart = reactionOrder;
        const response = await request(buildSessionMessageReactionsPathV1(sessionId, messageId), {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(mutation.data),
            signal,
        });
        let raw: unknown = null;
        try { raw = await response.json(); } catch { /* Checked by response status below. */ }
        if (!response.ok) {
            const failure = raw !== null && typeof raw === 'object' ? raw : {};
            const admission = SessionInputAdmissionRejectionCodeV1Schema.safeParse(
                'admissionRejectionCode' in failure ? failure.admissionRejectionCode : undefined,
            );
            if (admission.success) return { kind: 'failed', errorCode: admission.data };
            const code = 'error' in failure && typeof failure.error === 'string'
                ? failure.error
                : 'outcome_unknown';
            return { kind: 'failed', errorCode: code };
        }
        const parsed = MessageReactionMutationResponseV1Schema.safeParse(raw);
        if (!parsed.success) return { kind: 'failed', errorCode: 'outcome_unknown' };
        const contentEncryption = encryptionMode === 'e2ee' ? encryption : null;
        const key = accountLifetime?.isCurrent() ? serverAccountScopedResourceKey(accountLifetime.scope, sessionId, messageId) : null;
        const committed = key && accountLifetime
            ? reactionsByScope.get(serverAccountScopeKeySuffix(accountLifetime.scope))?.values.get(key)
            : undefined;
        const overlapped = key !== null && Math.max(committed?.order ?? 0, pendingOpenings.get(key) ?? 0) > orderAtWriteStart;
        let opened: readonly OpenedMessageReactionV1[];
        if (overlapped && accountLifetime) {
            // The overlapping read and write may have snapshotted in either order.
            // Keep the published facts visible while the exact page settles.
            const order = admitSessionMessageReactionPage();
            try {
                const exact = await request(buildSessionMessagesPath({ sessionId, messageId, scope: 'all' }), { method: 'GET', signal });
                if (exact.ok) {
                    const page = SessionMessagesPageV1Schema.safeParse(await exact.json());
                    const row = page.success ? page.data.messages.find(message => message.id === messageId) : undefined;
                    if (row) await publishSessionMessagePageReactions(accountLifetime, sessionId, [row], contentEncryption, order);
                }
            } catch {
                // A failed refresh leaves the last projection and the accepted write intact.
            }
            opened = readOwnedSessionMessageReactions(accountLifetime, sessionId, messageId);
        } else {
            opened = await openAndPublishSessionFacts(
                accountLifetime, sessionId, messageId, parsed.data.facts, contentEncryption, 'mutation', ++reactionOrder,
            );
        }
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
    targetPosition?: SessionReactionTargetPositionV1;
    change: SessionMessageReactionChangeV1;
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
            const accountLifetime = captureSessionReactionAccountLifetime(authority.scope, authority.context.credentials);
            const loaded = selectHomeQualifiedSession(storage.getState(), sessionId, authority.scope.serverId,
                getAppliedActiveServerSnapshot().serverId);
            let encryptionMode = input.encryptionMode ?? (loaded?.encryptionMode === 'plain' || loaded?.encryptionMode === 'e2ee'
                ? loaded.encryptionMode : undefined);
            if (encryptionMode === 'plain') {
                const owner = loaded?.[SESSION_OWNER_METADATA_PROJECTION];
                admitExactSessionMode({ reported: encryptionMode, sessionId, serverId: authority.scope.serverId,
                    dataEncryptionKey: null, admittedE2ee: loaded?.encryptionMode === 'e2ee',
                    openedOwnerRecord: owner?.ownerMetadataEnvelope.t === 'encrypted'
                        ? { sessionId, metadata: owner.ownerMetadata } : null,
                });
            }
            let encryption = encryptionMode === 'e2ee'
                ? authority.context.encryption?.getSessionEncryption(sessionId) ?? null
                : null;
            if (encryptionMode === undefined || (encryptionMode === 'e2ee' && !encryption)) {
                const { session } = await readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false,
                    ...(encryptionMode === 'e2ee' || loaded?.encryptionMode === 'e2ee' ? { admittedE2ee: true } : {}),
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
                accountLifetime,
                encryptionMode,
                encryption,
                request: authority.request,
                change,
                targetPosition: input.targetPosition,
                ...(quote ? { quote } : {}),
                ...(signal ? { signal } : {}),
            });
        });
    } catch (error) {
        // Capture and the Session read fail before any write; only their typed Session cause passes through.
        return { kind: 'failed', errorCode: signal?.aborted ? 'canceled'
            : error instanceof SessionSnapshotReadError ? error.errorCode
                : isAccountModeDowngradeUnverifiedError(error) ? ACCOUNT_MODE_DOWNGRADE_UNVERIFIED : 'session_content_unavailable' };
    }
}
