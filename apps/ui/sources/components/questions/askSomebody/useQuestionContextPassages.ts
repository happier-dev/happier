import * as React from 'react';
import { readStoredSessionMessagesFromStateLike } from '@happier-dev/session-core/messages';
import type { PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { registerSessionRealtimeTranscriptConsumer } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { sync } from '@/sync/sync';

type Passage = Readonly<{ id: string; text: string }>;
export type QuestionContextPassagesState = Readonly<{
    status: 'loading' | 'ready' | 'unavailable';
    passages: readonly Passage[];
}>;
const loading = { status: 'loading', passages: [] } as const;
const unavailable = { status: 'unavailable', passages: [] } as const;

/** Demand the initial transcript page while picking passages from one Session. */
export function useQuestionContextPassages(lifetime: ServerAccountScopeLifetime | null, occurrences: readonly PendingRequestOccurrence[]): QuestionContextPassagesState {
    const serverId = lifetime?.scope.serverId;
    const accountId = lifetime?.scope.accountId;
    const first = occurrences[0];
    const sessionId = first && 'sessionId' in first && occurrences.every(occurrence =>
        'sessionId' in occurrence && occurrence.sessionId === first.sessionId
        && (occurrence.serverId == null || occurrence.serverId === serverId)
        && (occurrence.accountId == null || occurrence.accountId === accountId))
        ? first.sessionId : null;
    const transcript = useStorage(state => serverId && sessionId
        ? readStoredSessionTranscriptForAddress(state, { serverId, sessionId })
        : null,
    { sessionMessages: sessionId ? [sessionId] : [], sessions: sessionId ? [sessionId] : [] });
    const issue = useStorage(state => serverId && sessionId && state.sessions[sessionId]?.serverId === serverId
        ? state.sessionTranscriptLoadIssues[sessionId] : undefined,
        { sessionTranscriptLoadIssues: sessionId ? [sessionId] : [], sessions: sessionId ? [sessionId] : [] });
    const demand = React.useMemo(() => lifetime && serverId && sessionId ? { lifetime, sessionId, serverId } : null, [lifetime, sessionId, serverId]);
    const [settled, setSettled] = React.useState<typeof demand>(null);

    React.useEffect(() => {
        if (!demand) return;
        const controller = new AbortController();
        const release = registerSessionRealtimeTranscriptConsumer(demand.sessionId, demand.serverId);
        const retirement = demand.lifetime.onRetire(() => { controller.abort(); release(); });
        const finish = () => { if (!controller.signal.aborted) setSettled(demand); };
        void sync.ensureSessionVisibleForMessageRoute(demand.sessionId, {
            serverId: demand.serverId, signal: controller.signal, awaitMessageHydration: true,
            scopeCurrentness: demand.lifetime.isCurrent,
        }).then(finish, finish);
        return () => { retirement.dispose(); controller.abort(); release(); };
    }, [demand]);

    return React.useMemo(() => {
        if (!demand) return unavailable;
        if (!transcript?.isLoaded) return issue || settled === demand ? unavailable : loading;
        return { status: 'ready', passages: readStoredSessionMessagesFromStateLike(transcript).reverse().flatMap(message => {
            if (message.kind !== 'agent-text' || message.isThinking) return [];
            const text = message.text.trim();
            return text ? [{ id: message.id, text }] : [];
        }) };
    }, [demand, issue, settled, transcript]);
}
