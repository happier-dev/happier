import { isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readQuestionTask } from '@happier-dev/session-core/pending';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { derivePendingRequestFlagsFromSession, listPendingRequestListsFromSession, type SessionPendingRequest } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readWaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { deriveTranscriptInteractionFromSession, shouldShowSessionRuntimePrompts } from '@/utils/sessions/deriveTranscriptInteraction';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { StorageState } from '@/sync/store/types';

type AskedRequest = Readonly<{
    request: SessionPendingRequest;
    structured: boolean;
    task: ReturnType<typeof readQuestionTask>;
}>;

type SessionQuestionRead = {
    mayHaveQuestions: boolean;
    pending?: Readonly<{ transcript: SessionMessages | null; requests: readonly AskedRequest[] }>;
};

const bySession = new WeakMap<Session, SessionQuestionRead>();

export function readPluginSessionOpenQuestions(state: StorageState, sessionId: string, scope: ServerAccountScope | null,
    recordingVisible: SessionRecordingVisibility, activeServerId = getActiveServerSnapshot().serverId) {
    if (!scope) return null;
    const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, activeServerId);
    if (!session?.access?.capabilities.readTranscript || !isSessionContentReadable(readSessionContentAvailability(session))
        || !recordingVisible({ serverId: scope.serverId, sessionId: session.id })) return null;
    let read = bySession.get(session);
    if (!read) {
        read = { mayHaveQuestions: shouldShowSessionRuntimePrompts(deriveTranscriptInteractionFromSession(session).permissionDisabledReason)
            && derivePendingRequestFlagsFromSession(session, []).hasPendingUserActionRequests };
        bySession.set(session, read);
    }
    if (!read.mayHaveQuestions) return null;

    const transcript = readStoredSessionTranscriptForAddress(state, { serverId: scope.serverId, sessionId: session.id }, { activeServerId });
    if (!read.pending || read.pending.transcript !== transcript) {
        // Attached Run questions belong to this Session. Detached Runs have their own request store.
        const { userActionRequests } = listPendingRequestListsFromSession(session, undefined, () => transcript);
        read.pending = { transcript, requests: userActionRequests.map(request => {
            const structured = isStructuredAgentQuestion({ toolName: request.tool, requestKind: request.kind, questionV1: request.questionV1 });
            return { request, structured, task: structured ? readQuestionTask(request.arguments) : undefined };
        }) };
    }
    const waiting = state.sessionPending[normalizeSessionId(session.id)]?.messages;
    const requests = read.pending.requests;
    const complete = session.agentState != null || (session.pendingUserActionRequestCount ?? 0) <= requests.length;
    return { session, complete, requests: waiting?.length
        ? requests.filter(({ request }) => !readWaitingSessionAnswer(waiting, request, scope)) : requests };
}

/** Partial knowledge cannot narrow the Session's attention to just some of its Tasks. */
export function readPluginSessionQuestionTaskAddresses(state: StorageState, sessionId: string, scope: ServerAccountScope,
    recordingVisible: SessionRecordingVisibility) {
    const open = readPluginSessionOpenQuestions(state, sessionId, scope, recordingVisible);
    if (!open?.complete) return undefined;
    const tasks = [];
    for (const { task } of open.requests) {
        if (!task) return undefined;
        tasks.push(task);
    }
    return tasks.length > 0 ? tasks : undefined;
}
