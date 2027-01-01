import { pendingRequestOccurrenceFacts, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';

import type { ToolCall } from '@happier-dev/session-core/messages';

import { readStoredSessionMessagesForAddress, readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { StorageState } from '@/sync/store/types';
import type { Session } from '@/sync/domains/state/storageTypes';

import { isSessionContentReadable, readSessionContentAvailability } from '../encryptedContentAvailability';
import { selectHomeQualifiedSession } from '../selectHomeQualifiedSession';
import { listPendingRequestListsFromSession, type SessionPendingRequest } from './listPendingSessionRequests';

export function projectPublishedQuestionOccurrences(
    scope: ServerAccountScope, sessionId: string, requests: readonly SessionPendingRequest[],
): readonly PendingRequestOccurrence[] {
    return requests.filter(request => resolvePendingRequestAttentionReasonV1(request) === 'user_action_required')
        .map(request => ({ ...scope, sessionId, requestId: request.id, ...pendingRequestOccurrenceFacts(request) }));
}

export function readScopedSessionForPendingAnswer(
    state: StorageState | null, scope: ServerAccountScope, sessionId: string,
    lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId),
): Session | null {
    if (!state || !areServerAccountScopesEqual(state.sessionLocalStateScope, scope)
        || !lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, scope)) return null;
    const activeServerId = state.sessionLocalStateScope?.serverId;
    const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, activeServerId);
    if (!session || !isSessionContentReadable(readSessionContentAvailability(session))) return null;
    return session;
}

export function hasPublishedQuestionSource(scope: ServerAccountScope, sessionId: string): boolean {
    const session = readScopedSessionForPendingAnswer(readRegisteredStorageState(), scope, sessionId);
    return session !== null && (session.agentState != null || session.pendingUserActionRequestCount === 0);
}

function readPublishedQuestions(
    state: StorageState | null, scope: ServerAccountScope, sessionId: string, lifetime?: ServerAccountScopeLifetime,
) {
    if (!state) return null;
    const session = readScopedSessionForPendingAnswer(state, scope, sessionId, lifetime);
    if (!session) return null;
    const activeServerId = state.sessionLocalStateScope?.serverId;
    const requests = listPendingRequestListsFromSession(session, undefined,
        () => readStoredSessionTranscriptForAddress(state, { serverId: scope.serverId, sessionId }, { activeServerId })).userActionRequests;
    return { session, requests };
}

function read(state: StorageState | null, scope: ServerAccountScope, sessionId: string): readonly PendingRequestOccurrence[] | null {
    const source = readPublishedQuestions(state, scope, sessionId);
    if (!source) return null;
    const { session, requests } = source;
    if (session.agentState == null && (session.pendingUserActionRequestCount ?? 0) > requests.length) return null;
    return projectPublishedQuestionOccurrences(scope, sessionId, requests);
}

/** For retaining an answer from a shared form, read the same open question the form can see. */
export function readPublishedQuestionForAnswer(
    lifetime: ServerAccountScopeLifetime, sessionId: string,
    occurrence: Readonly<{ requestId: string; turnId?: string; requestCreatedAt: number }>,
): SessionPendingRequest | undefined {
    return readPublishedQuestions(readRegisteredStorageState(), lifetime.scope, sessionId, lifetime)?.requests.find(request =>
        request.id === occurrence.requestId && request.turnId === occurrence.turnId
        && (request.createdAtIsTranscriptOnly === true || request.createdAt === null || request.createdAt === occurrence.requestCreatedAt)
        && resolvePendingRequestAttentionReasonV1(request) === 'user_action_required');
}

/** The same question once an answer was accepted, as the chat tells everybody who can read it. */
export function readPublishedQuestionAnswer(
    lifetime: ServerAccountScopeLifetime, sessionId: string,
    occurrence: Readonly<{ requestId: string; turnId?: string; requestCreatedAt: number }>,
): ToolCall | null {
    const { scope } = lifetime;
    const state = readRegisteredStorageState();
    if (!state || !readScopedSessionForPendingAnswer(state, scope, sessionId, lifetime)) return null;
    const messages = readStoredSessionMessagesForAddress(state, { serverId: scope.serverId, sessionId },
        { activeServerId: state.sessionLocalStateScope?.serverId });
    for (const message of messages) {
        if (message.kind !== 'tool-call') continue;
        const { permission } = message.tool;
        if (permission?.id === occurrence.requestId && permission.status === 'approved' && permission.turnId === occurrence.turnId
            && (permission.requestCreatedAt === undefined || permission.requestCreatedAt === occurrence.requestCreatedAt)) return message.tool;
    }
    return null;
}

export function readPublishedQuestionOccurrences(scope: ServerAccountScope, sessionId: string): readonly PendingRequestOccurrence[] | null {
    return read(readRegisteredStorageState(), scope, sessionId);
}

export function subscribePublishedQuestionOccurrences(
    scope: ServerAccountScope, sessionId: string, listener: (waiting: readonly PendingRequestOccurrence[]) => void,
): () => void {
    return subscribeRegisteredStorageState(state => {
        const waiting = read(state, scope, sessionId);
        if (waiting) listener(waiting);
    }, { sessions: [sessionId], sessionMessages: [sessionId] });
}
