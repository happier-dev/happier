import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import * as React from 'react';
import { type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    buildSessionMessageReactionsPathV1,
    MessageReactionMutationResponseV1AnswerSchema,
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

const sessionMessagesPageAnswer = answerReader(SessionMessagesPageV1Schema);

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

export type SessionMessageReactionPage = Readonly<{
    order: number;
    lifetime: ServerAccountScopeLifetime;
    emptyTargets: Set<string>;
    release: () => void;
}>;
const activePages = new Map<string, Set<SessionMessageReactionPage>>();

function sessionReactionPageKey(lifetime: ServerAccountScopeLifetime, sessionId: string): string {
    return serverAccountScopedResourceKey(lifetime.scope, sessionId);
}

export function admitSessionMessageReactionPage(): number {
    return ++reactionOrder;
}

export function registerSessionMessageReactionPage(
    lifetime: ServerAccountScopeLifetime,
    sessionId: string,
    order = admitSessionMessageReactionPage(),
): SessionMessageReactionPage {
    const key = sessionReactionPageKey(lifetime, sessionId);
    let pages = activePages.get(key);
    if (!pages) activePages.set(key, pages = new Set());
    const ownedPages = pages;
    const page = {
        order,
        lifetime,
        emptyTargets: new Set<string>(),
        release: () => {
            if (ownedPages.delete(page) && ownedPages.size === 0) activePages.delete(key);
        },
    };
    pages.add(page);
    return page;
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
    for (const pages of activePages.values()) pages.clear();
    activePages.clear();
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
    | { kind: 'failed'; errorCode: string; failureCause?: ActionFailureCauseV1 }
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
    olderPages: readonly SessionMessageReactionPage[] = [],
): Promise<readonly OpenedMessageReactionV1[]> {
    const key = lifetime?.isCurrent() ? serverAccountScopedResourceKey(lifetime.scope, sessionId, messageId) : null;
    if (key !== null && lifetime && source === 'page') {
        const previous = reactionsByScope.get(serverAccountScopeKeySuffix(lifetime.scope))?.values.get(key);
        if ((pendingOpenings.get(key) ?? 0) > order || (previous?.order ?? 0) > order) return EMPTY_REACTIONS;
    }
    if (facts.length === 0) {
        if (key !== null && lifetime) {
            // Earlier HTTP reads have no pending opening yet. Keep the empty
            // decision with those reads so it retires with them.
            for (const page of olderPages) page.emptyTargets.add(messageId);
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
    admission?: SessionMessageReactionPage,
): Promise<void> {
    const page = admission ?? registerSessionMessageReactionPage(lifetime, sessionId);
    const olderPages = [...activePages.get(sessionReactionPageKey(lifetime, sessionId)) ?? []]
        .filter(older => older.lifetime === lifetime && older.order < page.order);
    try {
        await Promise.all(messages.map(message => page.emptyTargets.has(message.id) ? undefined :
            openAndPublishSessionFacts(lifetime, sessionId, message.id, message.reactions ?? [], encryption, 'page', page.order, olderPages),
        ));
    } finally {
        if (!admission) page.release();
    }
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
        const writeKey = accountLifetime?.isCurrent() ? serverAccountScopedResourceKey(accountLifetime.scope, sessionId, messageId) : null;
        if (accountLifetime && writeKey !== null && !pendingOpenings.has(writeKey)
            && !reactionsByScope.get(serverAccountScopeKeySuffix(accountLifetime.scope))?.values.has(writeKey)) {
            // An unreacted message has no entry. Give it one, older than every read, so an empty page
            // that settles during this write keeps its order.
            commitSessionMessageReactions(accountLifetime, writeKey, EMPTY_REACTIONS, 'ready', 0, true);
        }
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
            const cause = ActionFailureCauseV1AnswerSchema.safeParse('failureCause' in failure ? failure.failureCause : undefined);
            const errorCode = admission.success
                ? admission.data
                : 'error' in failure && typeof failure.error === 'string' ? failure.error : 'outcome_unknown';
            return { kind: 'failed', errorCode, ...(cause.success ? { failureCause: cause.data } : {}) };
        }
        const parsed = MessageReactionMutationResponseV1AnswerSchema.safeParse(raw);
        if (!parsed.success) return { kind: 'failed', errorCode: 'outcome_unknown' };
        const contentEncryption = encryptionMode === 'e2ee' ? encryption : null;
        const key = accountLifetime?.isCurrent() ? serverAccountScopedResourceKey(accountLifetime.scope, sessionId, messageId) : null;
        const committed = key && accountLifetime
            ? reactionsByScope.get(serverAccountScopeKeySuffix(accountLifetime.scope))?.values.get(key)
            : undefined;
        const overlapped = key !== null && Math.max(committed?.order ?? 0, pendingOpenings.get(key) ?? 0) > orderAtWriteStart;
        const pages = key !== null && accountLifetime
            ? activePages.get(sessionReactionPageKey(accountLifetime, sessionId)) : undefined;
        const readInFlight = pages && [...pages].some(page => page.lifetime === accountLifetime && page.order > orderAtWriteStart);
        let opened = overlapped ? readOwnedSessionMessageReactions(accountLifetime, sessionId, messageId)
            : await openAndPublishSessionFacts(
                accountLifetime, sessionId, messageId, parsed.data.facts, contentEncryption, 'mutation', ++reactionOrder,
            );
        if ((overlapped || readInFlight) && accountLifetime) {
            // The overlapping read and write may have snapshotted in either order.
            // Keep the published facts visible while the exact page settles.
            const page = registerSessionMessageReactionPage(accountLifetime, sessionId);
            let needsOwnFacts = true;
            try {
                const exact = await request(buildSessionMessagesPath({ sessionId, messageId, scope: 'all' }), { method: 'GET', signal });
                if (exact.ok) {
                    const responsePage = sessionMessagesPageAnswer.safeParse(await exact.json());
                    const row = responsePage.success ? responsePage.data.messages.find(message => message.id === messageId) : undefined;
                    if (row) {
                        needsOwnFacts = false;
                        await publishSessionMessagePageReactions(accountLifetime, sessionId, [row], contentEncryption, page);
                    }
                } else if (exact.status < 500) needsOwnFacts = false;
            } catch {
                // A failed refresh can still use the accepted write's own facts.
            } finally {
                page.release();
            }
            if (needsOwnFacts && key !== null && !signal?.aborted) {
                const own = await openSessionFacts(messageId, parsed.data.facts.filter(fact => fact.actorId === actorId),
                    contentEncryption).catch(() => undefined);
                const latest = reactionsByScope.get(serverAccountScopeKeySuffix(accountLifetime.scope))?.values.get(key);
                if (own && latest && !signal?.aborted && Math.max(latest.order, pendingOpenings.get(key) ?? 0) < page.order) {
                    const peers = latest.state.reactions.filter(reaction => reaction.actorId !== actorId);
                    commitSessionMessageReactions(accountLifetime, key, [...peers, ...own], latest.state.availability, page.order, true);
                }
            }
            opened = readOwnedSessionMessageReactions(accountLifetime, sessionId, messageId);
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
