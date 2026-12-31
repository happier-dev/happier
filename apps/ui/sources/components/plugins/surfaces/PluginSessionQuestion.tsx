import * as React from 'react';
import type { SessionQuestionProps } from '@happier-dev/plugin-ui/components';
import { isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readQuestionTask } from '@happier-dev/session-core/pending';

import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { SessionViewerSourceAccountScopeProvider, useSessionViewerSourceAccountScope } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { derivePendingRequestFlagsFromSession, listPendingRequestListsFromSession, type SessionPendingRequest } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { useStorage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readWaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { areSessionValuesDeepEqual } from '@/sync/store/domains/areStoredSessionsEqual';
import type { StorageState } from '@/sync/store/types';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { deriveTranscriptInteractionFromSession, shouldShowSessionRuntimePrompts } from '@/utils/sessions/deriveTranscriptInteraction';

export function PluginSessionQuestion({ candidates, lifetime }: SessionQuestionProps & Readonly<{
    lifetime: ServerAccountScopeLifetime;
}>): React.ReactNode {
    const subscribe = React.useCallback((change: () => void) => {
        const retirement = lifetime.onRetire(change);
        return () => retirement.dispose();
    }, [lifetime]);
    const current = React.useSyncExternalStore(subscribe, lifetime.isCurrent, lifetime.isCurrent);
    return !current || candidates.length === 0 ? null
        : <SessionViewerSourceAccountScopeProvider accountLifetime={lifetime}>
            <CandidateQuestion candidates={candidates} serverId={lifetime.scope.serverId} />
        </SessionViewerSourceAccountScopeProvider>;
}

type Question = Readonly<{
    candidate: SessionQuestionProps['candidates'][number];
    session: Session;
    request: SessionPendingRequest;
}>;

function sameQuestion(previous: Question | null, next: Question | null): boolean {
    return previous === next || (previous !== null && next !== null
        && previous.candidate === next.candidate && previous.session === next.session
        && areSessionValuesDeepEqual(previous.request, next.request));
}

type AskedRequest = Readonly<{ request: SessionPendingRequest; task: ReturnType<typeof readQuestionTask> }>;
type OpenQuestions = Readonly<{ session: Session; requests: readonly AskedRequest[] }>;

type SessionQuestionRead = {
    mayHaveQuestions: boolean;
    pending?: Readonly<{ transcript: SessionMessages | null; requests: readonly AskedRequest[] }>;
};

function CandidateQuestion({ candidates, serverId }: SessionQuestionProps & Readonly<{ serverId: string }>): React.ReactNode {
    const activeServerId = useActiveServerSnapshot(true).serverId;
    const scope = useSessionViewerSourceAccountScope();
    const recordingVisible = useSessionRecordingVisibility();
    const sessionIds = React.useMemo(() => [...new Set(candidates.map(candidate => normalizeSessionId(candidate.sessionId)))], [candidates]);
    const bySession = React.useMemo(() => new WeakMap<Session, SessionQuestionRead>(), []);
    const readOpenQuestions = (state: StorageState, sessionId: string): OpenQuestions | null => {
        const session = selectHomeQualifiedSession(state, sessionId, serverId, activeServerId);
        if (!session?.access?.capabilities.readTranscript || !isSessionContentReadable(readSessionContentAvailability(session))
            || !recordingVisible({ serverId, sessionId: session.id })) return null;
        let read = bySession.get(session);
        if (!read) {
            read = { mayHaveQuestions: shouldShowSessionRuntimePrompts(deriveTranscriptInteractionFromSession(session).permissionDisabledReason)
                && derivePendingRequestFlagsFromSession(session, []).hasPendingUserActionRequests };
            bySession.set(session, read);
        }
        if (!read.mayHaveQuestions) return null;

        const transcript = readStoredSessionTranscriptForAddress(state, { serverId, sessionId: session.id }, { activeServerId });
        if (!read.pending || read.pending.transcript !== transcript) {
            // Attached Run questions are published in this Session; detached Runs have their own request store.
            const { userActionRequests } = listPendingRequestListsFromSession(session, undefined, () => transcript);
            // Also one its agent doesn't stop for: nothing else on a plugin's page says that it waits.
            read.pending = { transcript, requests: userActionRequests.filter(({ tool, kind, questionV1 }) => isStructuredAgentQuestion({ toolName: tool, requestKind: kind, questionV1 }))
                .map(request => ({ request, task: readQuestionTask(request.arguments) })) };
        }
        const waiting = state.sessionPending[normalizeSessionId(session.id)]?.messages;
        return { session, requests: read.pending.requests.filter(({ request }) => !readWaitingSessionAnswer(waiting, request, scope)) };
    };
    const question = useStorage((state): Question | null => {
        // Many candidates can name one Session: it is read once, then only their addresses are compared.
        const open = new Map<string, OpenQuestions | null>();
        for (const candidate of candidates) {
            const sessionId = normalizeSessionId(candidate.sessionId);
            let read = open.get(sessionId);
            if (read === undefined) open.set(sessionId, read = readOpenQuestions(state, sessionId));
            const asked = read?.requests.find(({ request, task }) =>
                (candidate.requestId === undefined || candidate.requestId === request.id)
                && (candidate.task === undefined || (candidate.task.taskId === task?.taskId && candidate.task.ownerAccountId === task.ownerAccountId)));
            if (read && asked) return { candidate, session: read.session, request: asked.request };
        }
        return null;
    }, { sessions: sessionIds, sessionMessages: sessionIds, sessionPending: sessionIds }, sameQuestion);
    const pendingPrompt = React.useMemo(() => question ? {
        session: question.session, requests: { permissionRequests: [], userActionRequests: [question.request] },
    } : undefined, [question]);
    if (!question) return null;
    const { candidate, session, request } = question;
    return <AppSessionTranscriptSourceProvider key={session.id} sessionId={session.id} serverId={serverId}
        pendingPrompt={pendingPrompt}>
        {candidate.detail}
        <CurrentQuestion key={request.id} session={session} request={request} />
    </AppSessionTranscriptSourceProvider>;
}

function CurrentQuestion({ session, request }: Readonly<{
    session: Session;
    request: SessionPendingRequest;
}>): React.ReactNode {
    const source = useSessionTranscriptSource();
    const metadata = source.useMetadata();
    const interaction = source.useInteraction();
    return <UserActionPromptCard request={request} session={session} sessionId={session.id}
        serverId={source.serverId ?? undefined} metadata={metadata} location={null} chrome="inline"
        canApprovePermissions={interaction.canApprovePermissions} disabledReason={interaction.permissionDisabledReason} />;
}
