import * as React from 'react';

import { SessionPendingPromptCards } from '@/components/tools/shell/permissions/SessionPendingPromptCards';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useSessionWaitingAnswerIds, withoutAnswered } from '@/components/sessions/transcript/source/waitingAnswers';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { groupPendingSessionRequestsByRun, listPendingRequestListsFromSession, withRequestsHeldByAwayMachine } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { useSession, useStorage } from '@/sync/domains/state/storage';
import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';

/**
 * One exact session's waiting requests (permission and user-action prompts), through the canonical
 * request readers. `prompts` is null while there is nothing to decide. `unanswered` leaves out what the Home already
 * keeps an answer for: such a request still shows its card with that answer, and asks nothing.
 */
export function useSessionPendingPrompts(address: SessionAddress, runId?: string,
    options?: Readonly<{ includeDeferredQuestions?: boolean }>) {
    const includeDeferredQuestions = options?.includeDeferredQuestions;
    const session = useSession(address.sessionId, address.serverId);
    const { machineAway } = useSessionMachineAway(address.sessionId, address.serverId);
    const { serverId, sessionId } = address;
    const messageScope = React.useMemo(() => ({
        sessionMessages: runId ? [] : [sessionId],
        sessions: runId ? [] : [sessionId],
    }), [runId, sessionId]);
    const slice = useStorage(
        state => runId ? null : readStoredSessionTranscriptForAddress(state, { serverId, sessionId }),
        messageScope,
    );
    const prompts = React.useMemo(() => {
        if (!session) return null;
        const asking = withRequestsHeldByAwayMachine(session, machineAway);
        const runRequests = runId ? groupPendingSessionRequestsByRun(asking).get(runId) ?? [] : null;
        const { permissionRequests: permissions, userActionRequests: userActions } = runRequests
            ? {
                permissionRequests: runRequests.filter(request => request.kind === 'permission'),
                userActionRequests: runRequests.filter(request => request.kind === 'user_action'),
            }
            : listPendingRequestListsFromSession(asking, undefined, () => slice, { includeDeferredQuestions });
        return permissions.length + userActions.length > 0 ? { permissions, userActions } : null;
    }, [includeDeferredQuestions, machineAway, runId, session, slice]);
    const requests = React.useMemo(() => prompts ? [...prompts.permissions, ...prompts.userActions] : [], [prompts]);
    const answeredIds = useSessionWaitingAnswerIds(address.sessionId, requests);
    const unanswered = React.useMemo(() => {
        if (!prompts || answeredIds.length === 0) return prompts;
        const permissions = withoutAnswered(prompts.permissions, answeredIds);
        const userActions = withoutAnswered(prompts.userActions, answeredIds);
        return permissions.length + userActions.length > 0 ? { permissions, userActions } : null;
    }, [answeredIds, prompts]);
    return { session, prompts, unanswered };
}

/**
 * Needs you, in the Voice section (lab `voice-moments` N1): the conversation's waiting requests as the
 * real request cards, through the session's own approval custody. Spoken decisions use the same
 * owner under VI-04; the cards remain available for a person to decide here.
 *
 * Mounted only while the attempt projection reports Needs you for its exact conversation, so the
 * session's messages are read only while there is something to decide.
 */
export const VoiceNeedsYouPrompts = React.memo(function VoiceNeedsYouPrompts(props: Readonly<{
    address: SessionAddress;
    testID: string;
    /** Drawn under the prompts, and only while there are any. */
    hint?: React.ReactNode;
}>) {
    const { session, prompts } = useSessionPendingPrompts(props.address);
    if (!session || !prompts) return null;
    return (
        // Voice can sit beside a different Session's transcript. The exact
        // conversation owns request data, navigation and approval custody.
        <AppSessionTranscriptSourceProvider sessionId={props.address.sessionId} serverId={props.address.serverId}>
            <SessionPendingPromptCards
                testID={props.testID}
                sessionId={props.address.sessionId}
                serverId={props.address.serverId}
                session={session}
                permissions={prompts.permissions}
                userActions={prompts.userActions}
                chrome="card"
            />
            {props.hint}
        </AppSessionTranscriptSourceProvider>
    );
});
