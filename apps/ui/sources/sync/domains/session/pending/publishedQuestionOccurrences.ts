import { pendingRequestOccurrenceFacts, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';

import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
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

function readPublishedQuestionSource(state: StorageState | null, scope: ServerAccountScope, sessionId: string): Session | null {
    if (!state || !areServerAccountScopesEqual(state.sessionLocalStateScope, scope)
        || readCurrentServerCredentialAccountScopeLifetime(scope.serverId)?.scope.accountId !== scope.accountId) return null;
    const activeServerId = state.sessionLocalStateScope?.serverId;
    const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, activeServerId);
    if (!session || !isSessionContentReadable(readSessionContentAvailability(session))) return null;
    return session;
}

export function hasPublishedQuestionSource(scope: ServerAccountScope, sessionId: string): boolean {
    const session = readPublishedQuestionSource(readRegisteredStorageState(), scope, sessionId);
    return session !== null && (session.agentState != null || session.pendingUserActionRequestCount === 0);
}

function read(state: StorageState | null, scope: ServerAccountScope, sessionId: string): readonly PendingRequestOccurrence[] | null {
    if (!state) return null;
    const session = readPublishedQuestionSource(state, scope, sessionId);
    if (!session) return null;
    const activeServerId = state.sessionLocalStateScope?.serverId;
    const requests = listPendingRequestListsFromSession(session, undefined,
        () => readStoredSessionTranscriptForAddress(state, { serverId: scope.serverId, sessionId }, { activeServerId })).userActionRequests;
    if (session.agentState == null && (session.pendingUserActionRequestCount ?? 0) > requests.length) return null;
    return projectPublishedQuestionOccurrences(scope, sessionId, requests);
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
