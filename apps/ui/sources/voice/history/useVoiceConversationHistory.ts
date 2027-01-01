import { useSetting } from '@/sync/store/settingsReadHooks';
import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { readStoredSessionMessagesFromStateLike } from '@happier-dev/session-core/messages';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useSessionListQueryHomeStates } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { readSessionListRowsForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readVoiceConversationHistory } from './voiceConversationHistory';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { projectVoiceHistoryRows } from './voiceHistoryConsumer';
import { selectVoiceConversationHistorySession } from './voiceConversationHistorySelection';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { usePreferredLanguage } from '@/text';

const ACTIVE_QUERY: SessionListQueryV1 = {
    v: 1, storage: 'active', includeInactive: true, scope: 'my_work',
    attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
};
const ARCHIVED_QUERY: SessionListQueryV1 = { ...ACTIVE_QUERY, storage: 'archived' };

function summarizeTranscript(transcript: SessionMessages | null, ownerAccountId: string | undefined) {
    const spokenRows = projectVoiceHistoryRows(readStoredSessionMessagesFromStateLike(transcript), () => '', '', () => ownerAccountId);
    const lastText = spokenRows.map(row => row.text.trim()).filter(Boolean).at(-1);
    return {
        lastLine: lastText?.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).at(-1) ?? null,
        loadedMessageCount: transcript?.isLoaded === true ? spokenRows.length : null,
        transcriptSearchText: spokenRows.map(row => row.text).join('\n').toLocaleLowerCase(),
    };
}

type Conversation = ReturnType<typeof readVoiceConversationHistory>['conversations'][number];
type TranscriptSummary = ReturnType<typeof summarizeTranscript>;
type ConversationSummary = Readonly<{
    conversation: Conversation & Pick<TranscriptSummary, 'lastLine' | 'loadedMessageCount'>;
    searchText: string;
}>;
type CachedSummary = Readonly<{
    transcript: SessionMessages | null;
    ownerAccountId: string | undefined;
    content: TranscriptSummary;
    summary: ConversationSummary;
}>;

/** Demand-only secondary Session-list consumer. The incumbent page owners keep cursors and cancellation. */
export function useVoiceConversationHistory(query = '') {
    const language = usePreferredLanguage();
    const voice = useSetting('voice');
    const deferRead = !useLayoutPresentationActive();
    const isSessionVisible = useSessionRecordingVisibility();
    const scope = useActiveServerAccountScope();
    const serverId = scope?.serverId ?? '';
    const activeHomes = React.useMemo(() => serverId ? [{ serverId, query: ACTIVE_QUERY, deferRead, selectSession: selectVoiceConversationHistorySession,
        queryMembership: 'rowOnly' as const, ordinaryAdapter: { path: '/v2/sessions',
            allowV1Fallback: true, membership: 'ordinary' as const } }] : [], [serverId, deferRead]);
    const archivedHomes = React.useMemo(() => serverId ? [{ serverId, query: ARCHIVED_QUERY, deferRead, selectSession: selectVoiceConversationHistorySession,
        queryMembership: 'rowOnly' as const, ordinaryAdapter: { path: '/v2/sessions/archived',
            allowV1Fallback: false, membership: 'archived' as const } }] : [], [serverId, deferRead]);
    // Each source has one corpus per Home; combining them would deduplicate the archived corpus.
    const active = useSessionListQueryHomeStates({ enabled: Boolean(scope), homes: activeHomes });
    const archived = useSessionListQueryHomeStates({ enabled: Boolean(scope), homes: archivedHomes });
    const rowsScope = React.useMemo(() => ({
        sessionListRowsByServerId: serverId ? resolveSessionListHomeSubscriptionKeys(serverId) : [],
    }), [serverId]);
    const rows = useStorage(React.useCallback(state => {
        const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId);
        // Readable ordinary rows cannot contribute History. Keep unreadable rows so
        // the projection still reports incomplete coverage until their display arrives.
        return rows ? Object.fromEntries(Object.entries(rows).filter(([, row]) => row.metadata?.hiddenSystemSession === true
            || row.metadata === null || row.metadataUnavailable === true)) : null;
    }, [serverId]), rowsScope, shallow);
    const hiddenSessionIds = React.useMemo(() => Object.values(rows ?? {}).filter(row => row.metadata?.hiddenSystemSession === true)
        .map(row => row.id), [rows]);
    const hiddenSessionsScope = React.useMemo(() => ({ sessions: hiddenSessionIds }), [hiddenSessionIds]);
    const hiddenSessions = useStorage(React.useCallback(state => hiddenSessionIds.map(id => state.sessions[id]), [hiddenSessionIds]),
        hiddenSessionsScope, shallow);
    const sessions = React.useMemo(() => Object.fromEntries(hiddenSessions.flatMap(session => session ? [[session.id, session] as const] : [])), [hiddenSessions]);
    const projection = React.useMemo(() => readVoiceConversationHistory({ sessions, settings: { voice },
        sessionListRowsByServerId: rows ? { [serverId]: rows } : {} }, {
        serverId, coverageComplete: active.coverageComplete && archived.coverageComplete, isSessionVisible,
    }), [active.coverageComplete, archived.coverageComplete, language, rows, sessions, serverId, isSessionVisible, voice]);
    const sessionIds = React.useMemo(() => projection.conversations.map(row => row.address.sessionId), [projection.conversations]);
    const transcriptsScope = React.useMemo(() => ({ sessions: sessionIds, sessionMessages: sessionIds }), [sessionIds]);
    const transcripts = useStorage(React.useCallback(state => projection.conversations.map(row =>
        readStoredSessionTranscriptForAddress(state, row.address)), [projection.conversations]),
        transcriptsScope, shallow);
    const [summaryCache] = React.useState(() => ({ current: new Map<string, CachedSummary>() }));
    const summaries = React.useMemo(() => {
        const nextCache = new Map<string, CachedSummary>();
        const summaries = projection.conversations.map((conversation, index) => {
            const transcript = transcripts[index] ?? null;
            const key = sessionAddressKey(conversation.address);
            const previous = summaryCache.current.get(key);
            const ownerAccountId = sessions[conversation.address.sessionId]?.ownerAccountId;
            const content = previous && previous.transcript === transcript && previous.ownerAccountId === ownerAccountId
                ? previous.content : summarizeTranscript(transcript, ownerAccountId);
            const retainedConversation = retainDeep(previous?.summary.conversation, {
                ...conversation, lastLine: content.lastLine, loadedMessageCount: content.loadedMessageCount,
            });
            const summary = previous && previous.summary.conversation === retainedConversation && previous.content === content ? previous.summary : {
                conversation: retainedConversation,
                searchText: `${conversation.title.toLocaleLowerCase()}\n${content.transcriptSearchText}`,
            };
            nextCache.set(key, { transcript, ownerAccountId, content, summary });
            return summary;
        });
        // Removed conversations and superseded transcript slices leave with this projection.
        summaryCache.current = nextCache;
        return summaries;
    }, [projection.conversations, sessions, transcripts]);
    const conversations = React.useMemo(() => {
        const normalizedQuery = query.trim().toLocaleLowerCase();
        return summaries.filter(row => !normalizedQuery || row.searchText.includes(normalizedQuery)).map(row => row.conversation);
    }, [query, summaries]);
    const loadNext = React.useCallback(async () => { await Promise.all([active.loadNext(), archived.loadNext()]); }, [active.loadNext, archived.loadNext]);
    const refresh = React.useCallback(async () => { await Promise.all([active.refresh(), archived.refresh()]); }, [active.refresh, archived.refresh]);
    const retry = React.useCallback(async () => { await Promise.all([active.retry(), archived.retry()]); }, [active.retry, archived.retry]);
    const activeState = active.statesByServerId[serverId] ?? null;
    const archivedState = archived.statesByServerId[serverId] ?? null;
    return React.useMemo(() => ({ ...projection, conversations, loadNext, refresh, retry,
        nextCursor: activeState?.hasNext || archivedState?.hasNext ? {
            active: activeState?.hasNext ? activeState.nextCursor : null,
            archived: archivedState?.hasNext ? archivedState.nextCursor : null,
        } : null,
        states: { active: activeState, archived: archivedState },
    }), [activeState, archivedState, conversations, loadNext, projection, refresh, retry]);
}
