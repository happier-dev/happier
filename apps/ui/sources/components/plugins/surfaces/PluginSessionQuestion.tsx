import * as React from 'react';
import type { SessionQuestionProps } from '@happier-dev/plugin-ui/components';

import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { SessionViewerSourceAccountScopeProvider, useSessionViewerSourceAccountScope } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import type { SessionPendingRequest } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { useStorage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { areSessionValuesDeepEqual } from '@/sync/store/domains/areStoredSessionsEqual';

import { readPluginSessionOpenQuestions } from './pluginSessionOpenQuestions';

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

function CandidateQuestion({ candidates, serverId }: SessionQuestionProps & Readonly<{ serverId: string }>): React.ReactNode {
    const activeServerId = useActiveServerSnapshot(true).serverId;
    const scope = useSessionViewerSourceAccountScope();
    const recordingVisible = useSessionRecordingVisibility();
    const sessionIds = React.useMemo(() => [...new Set(candidates.map(candidate => normalizeSessionId(candidate.sessionId)))], [candidates]);
    const question = useStorage((state): Question | null => {
        // Many candidates can name one Session: it is read once, then only their addresses are compared.
        const open = new Map<string, ReturnType<typeof readPluginSessionOpenQuestions>>();
        for (const candidate of candidates) {
            const sessionId = normalizeSessionId(candidate.sessionId);
            let current = open.get(sessionId);
            if (current === undefined) {
                current = readPluginSessionOpenQuestions(state, sessionId, scope ?? null, recordingVisible, activeServerId);
                open.set(sessionId, current);
            }
            const asked = current?.requests.find(({ request, task, structured }) => structured
                && (candidate.requestId === undefined || candidate.requestId === request.id)
                && (candidate.task === undefined || (candidate.task.taskId === task?.taskId && candidate.task.ownerAccountId === task.ownerAccountId)));
            if (current && asked) return { candidate, session: current.session, request: asked.request };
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
