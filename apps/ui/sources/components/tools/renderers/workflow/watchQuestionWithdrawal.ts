import { readWaitingSessionAnswerMessage } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { listPendingUserActionRequestsFromSession, shouldReadTranscriptForPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { matchesQuestionFormRequest, type QuestionFormRequest } from './useQuestionForm';

/** Observe the original occurrence only while a grouped editor is detached. */
export function watchQuestionWithdrawal(address: SessionAddress, accountId: string, request: QuestionFormRequest, withdraw: () => void): () => void {
    const lifetime = readCurrentServerCredentialAccountScopeLifetime(address.serverId);
    if (lifetime?.scope.accountId !== accountId) {
        withdraw();
        return () => {};
    }
    const read = (state: NonNullable<ReturnType<typeof readRegisteredStorageState>>) => {
        if (readWaitingSessionAnswerMessage(state.sessionPending[address.sessionId]?.messages, request, lifetime.scope)) {
            withdraw();
            return;
        }
        const activeServerId = state.sessionLocalStateScope?.serverId;
        const session = selectHomeQualifiedSession(state, address.sessionId, address.serverId, activeServerId);
        if (session === null) return;
        const messages = shouldReadTranscriptForPendingSessionRequests(session)
            ? readStoredSessionMessagesForAddress(state, address, { activeServerId }) : undefined;
        if (!listPendingUserActionRequestsFromSession(session, messages).some(current => matchesQuestionFormRequest(current, request))) withdraw();
    };
    const unsubscribe = subscribeRegisteredStorageState(read, { sessions: [address.sessionId], sessionMessages: [address.sessionId], sessionPending: [address.sessionId] });
    const retirement = lifetime.onRetire(withdraw);
    const initial = readRegisteredStorageState();
    if (initial) read(initial);
    return () => { unsubscribe(); retirement.dispose(); };
}
