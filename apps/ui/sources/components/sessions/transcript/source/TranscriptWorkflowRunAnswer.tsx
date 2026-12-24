import * as React from 'react';

import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { readWorkflowTurnProvenance } from '@/sync/domains/session/input/readWorkflowTurnProvenance';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { exactWorkflowRunWindowId, filterValidWorkflowRunIds } from '@/sync/domains/workflows/workflowRunListActions';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

import { useSessionTranscriptSource } from './SessionTranscriptSourceContext';
import { useTranscriptWorkflowRunCardsAvailable, useTranscriptWorkflowRunStarts } from './useTranscriptWorkflowRuns';

type TranscriptWorkflowRunAnswer = Readonly<{ runIds: ReadonlySet<string>; failed: boolean }>;

/** Null when nothing is asked: the reader's own Session, or every Run is already known here. */
const TranscriptWorkflowRunAnswerContext = React.createContext<TranscriptWorkflowRunAnswer | null>(null);

/**
 * A Run started from a shared Session belongs to the Session's owner, so another reader may not be able to open
 * it. In somebody else's Session this asks the Home once, through the exact Run window, for all Runs the
 * transcript names: started, finished, or behind its Workflow messages and turns. Cards, folds and chips
 * consume the answer; they never read or compare owners themselves.
 */
export function TranscriptWorkflowRunAnswerProvider(props: Readonly<{ children: React.ReactNode }>) {
    const source = useSessionTranscriptSource();
    const { sessionId, serverId } = source;
    const available = useTranscriptWorkflowRunCardsAvailable(serverId);
    const sharedWithReader = useStorage((state) => {
        const session = state.sessions[sessionId];
        return session !== undefined && !isSessionAccessOwner(session.access, session.accessLevel);
    }, { sessions: [sessionId] });
    const asks = source.kind === 'app' && available && sharedWithReader;
    const starts = useTranscriptWorkflowRunStarts(sessionId, serverId, asks);
    const address = asks ? normalizeSessionAddress(serverId, sessionId) : null;
    const notices = useStorage((state) => readStoredSessionTranscriptForAddress(state, address)?.latestWorkerUpdates?.workflow_run,
        { sessionMessages: address ? [address.sessionId] : [] });
    const prompts = useStorage((state) => readStoredSessionTranscriptForAddress(state, address)?.workflowPromptMessageIds,
        { sessionMessages: address ? [address.sessionId] : [] });
    const turns = source.useSessionTurns?.();
    // A message keeps its Workflow for good, so only a changed membership is read again.
    const injectedRunIds = React.useMemo(() => {
        if (!asks) return [];
        const messages = readStoredSessionTranscriptForAddress(storage.getState(), normalizeSessionAddress(serverId, sessionId))?.messagesById;
        return [...[...(prompts ?? [])].map(id => readWorkflowTurnProvenance(messages?.[id])?.runId),
            ...(turns ?? []).map(turn => turn.workflowInvocation?.runId)].filter(runId => runId !== undefined);
    }, [asks, prompts, serverId, sessionId, turns]);
    const named = [...(starts?.keys() ?? []), ...Object.keys(notices ?? {}), ...injectedRunIds];
    const windowId = exactWorkflowRunWindowId(named);
    const runIds = React.useMemo(() => filterValidWorkflowRunIds(named),
        // The window id is the sorted, deduplicated set: another notice about the same Runs changes nothing.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [windowId]);
    const keys = runIds.map(runId => workflowRunStoreKey(runId));
    const someUnknown = useStorage((state) => keys.some(key => state.workflowRunsById[key] === undefined), { workflowRunsById: keys });
    const window = useWorkflowRunWindow(windowId, { enabled: someUnknown, readMode: 'complete', includeFailureDetails: false });
    const failed = window.status === 'failed' || window.loadMoreFailed;
    const answer = React.useMemo(() => someUnknown ? { runIds: new Set(runIds), failed } : null, [failed, runIds, someUnknown]);
    return <TranscriptWorkflowRunAnswerContext.Provider value={answer}>{props.children}</TranscriptWorkflowRunAnswerContext.Provider>;
}

/** `asked`: this transcript reads the Run for its cards. `canOpen` is false until the Home lists the Run; a failed read hides nothing. */
export function useTranscriptWorkflowRunAnswer(runId: string | null, known: boolean): Readonly<{ asked: boolean; canOpen: boolean }> {
    const answer = React.useContext(TranscriptWorkflowRunAnswerContext);
    const asked = answer !== null && runId !== null && answer.runIds.has(runId);
    return { asked, canOpen: known || !asked || answer.failed };
}
