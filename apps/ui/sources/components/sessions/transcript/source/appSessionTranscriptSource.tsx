import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { SessionForkVisualContextV1 } from '@happier-dev/protocol/sessions/board/forkVisualCopies';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { Message } from '@happier-dev/session-core/messages';
import type { AgentEvent } from '@happier-dev/session-core/raw';
import { readSessionViewerRemainingNativeRequestCount } from '@/sync/domains/session/readState/sessionViewer';
import { shouldReadTranscriptForPendingRequestList, type SessionPendingRequestLists } from '@happier-dev/session-core/pending';
import { listPendingRequestListsFromSession, readPendingRequestFactsFromSession, withRequestsHeldByAwayMachine } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { useSessionAwareness } from '@/sync/domains/session/awareness/useSessionAwareness';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { readWaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { useSessionViewerSourceAccountAuthority, useSessionViewerSourceAccountScope } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { EMPTY_TRANSCRIPT_EVENT_EMPHASIS } from '@/sync/domains/session/input/transcriptEventEmphasis';
import { areSessionValuesDeepEqual } from '@/sync/store/domains/areStoredSessionsEqual';
import { readForkedTranscriptLineage } from '@/sync/domains/sessionFork/forkedTranscriptSnapshot';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { resolveTranscriptMessageServerId } from './resolveTranscriptMessageServerId';
import { getAppliedActiveServerId, subscribeAppliedActiveServer } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { sync } from '@/sync/sync';
import { readSessionToolOutput } from '@/sync/api/session/sessionToolOutput';
import {
    useStorage, storage, useMessagesByRefs, useSessionReviewFollowUps,
    readSessionMessagesSnapshot,
    useSessionForkSupportSource, useSessionInteractionSource,
    useSessionMessages, useSessionMessagesById, useSessionMessagesReducerState,
    useSessionTranscriptIds, useSessionTranscriptLoaded, useSessionWorkspacePath, useSocketStatus,
    type MessageStoreRef,
} from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionSubagent, SessionSubagentStatus } from '@/sync/domains/session/subagents/types';
import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { readSessionRestart } from '@/components/sessions/work/readSessionWorkflowStepRunId';
import { useAccountInventoryDemand, useSessionSelector } from '@/sync/store/hooks';
import type { StorageState } from '@/sync/store/types';
import type { MessagesByRefsSelectorOptions } from '@/sync/store/messageSelection';
import { deriveTranscriptInteractionFromSession, type TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { useSessionMessageAuthorshipScope } from '../useSessionMessageAuthorshipScope';
import { useSessionMessageViewerScope } from '../useSessionMessageViewerScope';
import { deriveReadOnlyTranscriptInteraction } from '../forkContext/deriveReadOnlyTranscriptInteraction';
import { SessionTranscriptSourceProvider, TranscriptVisualContextProvider, useSessionTranscriptSource } from './SessionTranscriptSourceContext';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionWaitingAnswerIds } from './waitingAnswers';
import { useSessionPendingFirstRead, useSessionPendingMessagesRead } from './useSessionPendingMessagesRead';
export { useTranscriptVisualContext } from './SessionTranscriptSourceContext';
import type { SessionTranscriptSource, TranscriptHistoryState } from './types';
import type { SessionMessagesWindowState } from '@/sync/runtime/sessionMessagesWindowState';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { createAppSessionTranscriptActions } from './appSessionTranscriptActions';
import { TranscriptNicknameReferences } from '../references/TranscriptNicknameReferences';
import { useSessionRetainedAnswer } from './waitingAnswers';

const EMPTY_IDS: readonly string[] = [];
const EMPTY_MESSAGES: readonly Message[] = [];
const EMPTY_MESSAGES_BY_ID: Record<string, Message> = {};
const EMPTY_PENDING = { permissionRequests: [], userActionRequests: [] } as const;

function useSourceTargetWindow(sessionId: string, enabled = true): SessionMessagesWindowState | null {
    const subscribe = React.useCallback((listener: () => void) => sync.subscribeSessionTargetWindowState(sessionId, listener), [sessionId]);
    const read = React.useCallback(() => enabled ? sync.getSessionTargetWindowState(sessionId) : null, [enabled, sessionId]);
    return React.useSyncExternalStore(subscribe, read, read);
}

function useSourceForkPresence(sessionId: string, enabled: boolean): boolean {
    return useStorage(
        (state) => enabled && readForkedTranscriptLineage(state, sessionId) !== null,
        { sessions: enabled ? [sessionId] : EMPTY_IDS },
    );
}

function useSourceOlderHistoryAvailability(id: string, enabled = true): boolean | null {
    const sessionId = normalizeSessionId(id);
    // Only forks need to react to possible changes anywhere along the Session lineage.
    // Transcript and history events themselves are scoped to the currently known members.
    const forked = useSourceForkPresence(sessionId, enabled);
    const forkIds = useStorage(useShallow((state) => forked
        ? readForkedTranscriptLineage(state, sessionId)?.map(segment => segment.sessionId) ?? EMPTY_IDS
        : EMPTY_IDS), { sessions: forked ? true : EMPTY_IDS });
    const sessionIds = !enabled ? EMPTY_IDS : forkIds.length > 0 ? forkIds : [sessionId];
    return useStorage(() => enabled ? sync.getSessionOlderMessagesAvailability(sessionId) : null, {
        sessions: sessionIds,
        // External transcript cursors live in sync and can change with an admitted page.
        sessionMessages: sessionIds,
        sessionMessagesHistoryStartLoaded: sessionIds,
        sessionTailContiguousBoundary: enabled ? [sessionId] : EMPTY_IDS,
    });
}

function projectHistoryFrontiers(state: TranscriptHistoryState, window: SessionMessagesWindowState | null): TranscriptHistoryState {
    if (!window?.isWindowMode || window.windowId === null || window.targetSeq === null) return { ...state, hasNewer: false, targetWindow: null };
    return {
        ...state,
        isLoaded: true,
        hasNewer: window.hasMoreNewer !== false,
        targetWindow: {
            windowId: window.windowId,
            targetSeq: window.targetSeq,
            olderCursor: window.olderCursor,
            newerCursor: window.newerCursor,
            hasMoreOlder: window.hasMoreOlder,
        },
    };
}

/** The app transport owns sidechain paging; presentation only supplies its exact target. */
export function createAppSidechainHistoryLoader(sessionId: string, sidechainId: string | null): NonNullable<SessionTranscriptSource['history']['loadOlder']> {
    return async () => sidechainId
        ? sync.loadOlderSidechainMessages(sessionId, sidechainId)
        : { loaded: 0, hasMore: false, status: 'not_ready' };
}

function readScopedSession(state: StorageState, sessionId: string, serverId: string | null, activeServerId: string): Session | null {
    return selectHomeQualifiedSession(state, sessionId, serverId ?? undefined, activeServerId);
}

function shouldReadSourcePendingRequests(session: Session | null): boolean {
    return session !== null && shouldReadTranscriptForPendingRequestList(readPendingRequestFactsFromSession(session));
}

type TranscriptIntentionalRestartEvent = Readonly<{ event: AgentEvent; createdAtMs: number }>;

/** Switch recovery consumes event evidence, not a subscription to every streamed row. */
export function useSessionIntentionalRestartSourceEvents(): readonly TranscriptIntentionalRestartEvent[] {
    const source = useSessionTranscriptSource();
    if (source.kind !== 'app') {
        const ids = source.useMessageIdsOldestFirst();
        const byId = source.useMessagesById();
        return React.useMemo(() => selectIntentionalRestartEvents(ids.flatMap((id) => byId[id] ? [byId[id]] : [])), [byId, ids]);
    }
    const sessionId = normalizeSessionId(source.sessionId);
    const activeServerId = useActiveServerSnapshot(Boolean(source.serverId)).serverId;
    const selector = React.useMemo(() => {
        let current: readonly TranscriptIntentionalRestartEvent[] = [];
        let messagesRef: readonly Message[] | null = null;
        let structureVersion: number | undefined;
        let previousTranscript: StorageState['sessionMessages'][string] | undefined;
        let previousReadsMessages: boolean | undefined;
        return (state: StorageState) => {
            const scoped = !source.serverId || readScopedSession(state, source.sessionId, source.serverId, activeServerId) !== null;
            const transcript = state.sessionMessages[sessionId];
            const ids = transcript?.messageIdsOldestFirst ?? EMPTY_IDS;
            // Restart recovery consumes the child's own evidence. A fork with no child
            // rows cannot revive a retained pre-fork messages snapshot.
            const readsMessages = scoped && (ids.length > 0 || readForkedTranscriptLineage(state, sessionId) === null);
            const version = transcript?.transcriptStructureVersion ?? transcript?.messagesVersion ?? 0;
            if (previousReadsMessages === readsMessages && previousTranscript?.reducerState === transcript?.reducerState
                && previousTranscript?.messageIdsOldestFirst === transcript?.messageIdsOldestFirst
                && previousTranscript?.isLoaded === transcript?.isLoaded && structureVersion === version) return current;
            previousReadsMessages = readsMessages;
            previousTranscript = transcript;
            structureVersion = version;
            const messages = readsMessages
                ? readSessionMessagesSnapshot(sessionId, ids, transcript?.messagesById ?? EMPTY_MESSAGES_BY_ID, transcript?.messagesVersion ?? 0, transcript?.isLoaded ?? false)
                : EMPTY_MESSAGES;
            if (messages === messagesRef) return current;
            messagesRef = messages;
            const next = selectIntentionalRestartEvents(messages);
            if (next.length !== current.length || next.some((item, index) => item.event !== current[index].event || item.createdAtMs !== current[index].createdAtMs)) current = next;
            return current;
        };
    }, [activeServerId, sessionId, source]);
    return useStorage(selector, { sessions: [sessionId], sessionMessages: [sessionId] });
}

function selectIntentionalRestartEvents(messages: readonly Message[]): readonly TranscriptIntentionalRestartEvent[] {
    const events: TranscriptIntentionalRestartEvent[] = [];
    // The owner's account switches aren't a visitor's to read, in a row or in the status line.
    if (isEmbedWindowContext()) return events;
    for (const message of messages) {
        if (message.kind === 'agent-event' && (message.event.type === 'connected-service-account-switch'
            || message.event.type === 'connected-service-account-switch-attempt'
            || message.event.type === 'connected-service-account-switch-deferral'
            || message.event.type === 'connected-service-account-switch-deferral-superseded'
            || message.event.type === 'connected-service-account-switch-deferral-completed')) {
            events.push({ event: message.event, createdAtMs: message.createdAt });
        }
    }
    return events;
}

/** Divider rows subscribe to machine identity, not metadata rewritten by live turns. */
export function useTranscriptMachineId(): string | null {
    const source = useSessionTranscriptSource();
    if (source.kind !== 'app') return source.useMetadata()?.machineId ?? null;
    return useSessionSelector(source.sessionId, source.serverId ?? undefined,
        (session) => session ? readSessionOwnerMetadataView(session)?.machineId ?? null : null);
}

/** Ancestor rows belong to this presentation but legitimately read another Session (plan I1). */
export function useTranscriptMessage(
    messageId: string,
    originSessionId?: string,
    options?: MessagesByRefsSelectorOptions,
): Message | null {
    const source = useSessionTranscriptSource();
    if (source.kind !== 'app') return source.useMessage(messageId);
    const foreign = Boolean(originSessionId && originSessionId !== source.sessionId);
    const ownIds = React.useMemo(() => foreign ? EMPTY_IDS : [messageId], [foreign, messageId]);
    const foreignRefs = React.useMemo(() => foreign && originSessionId ? [{ sessionId: originSessionId, messageId }] : [], [foreign, messageId, originSessionId]);
    const ownMessages = source.useMessagesByIds(ownIds, options);
    const foreignMessages = useMessagesByRefs(foreignRefs, options);
    return (foreign ? foreignMessages[0] : ownMessages[0]) ?? null;
}

/** Mixed ancestor/child groups retain the existing narrow, revision-aware selector. */
export function useTranscriptMessagesByRefs(refs: readonly MessageStoreRef[]): readonly (Message | null)[] {
    const source = useSessionTranscriptSource();
    const ids = React.useMemo(() => refs.map((ref) => ref.messageId), [refs]);
    if (source.kind !== 'app') return source.useMessagesByIds(ids);
    // Provenance may change within a mounted group. Keep this hook graph fixed;
    // only explicit foreign refs subscribe to another Session's app storage.
    const ownIds = React.useMemo(() => refs.filter((ref) => ref.sessionId === source.sessionId).map((ref) => ref.messageId), [refs, source.sessionId]);
    const foreignRefs = React.useMemo(() => refs.filter((ref) => ref.sessionId !== source.sessionId), [refs, source.sessionId]);
    const ownMessages = source.useMessagesByIds(ownIds);
    const foreignMessages = useMessagesByRefs(foreignRefs);
    const cache = React.useRef<Readonly<{
        refs: readonly MessageStoreRef[];
        ownMessages: readonly (Message | null)[];
        foreignMessages: readonly (Message | null)[];
        value: readonly (Message | null)[];
    }> | null>(null);
    const previous = cache.current;
    if (previous && previous.ownMessages === ownMessages && previous.foreignMessages === foreignMessages
        && previous.refs.length === refs.length && previous.refs.every((ref, index) =>
            ref.sessionId === refs[index].sessionId && ref.messageId === refs[index].messageId)) return previous.value;
    let ownIndex = 0;
    let foreignIndex = 0;
    const value = refs.map((ref) => ref.sessionId === source.sessionId
        ? ownMessages[ownIndex++] ?? null : foreignMessages[foreignIndex++] ?? null);
    cache.current = { refs, ownMessages, foreignMessages, value };
    return value;
}

/** Live roots and ancestry share the same narrow app data readers. */
type SessionMachineAwayFacts = ReturnType<typeof useSessionMachineAway>;
const MACHINE_NOT_AWAY: SessionMachineAwayFacts = Object.freeze({ machineAway: false, machineAwayUnread: false, machinePowerWord: null });
const MACHINES = ['machines'] as const;

/** What an inactive Session asked, kept open for who may answer it until its computer's state is read; its cards hold their answers then. */
function withRequestsOpen(interaction: TranscriptInteraction): TranscriptInteraction {
    return interaction.permissionDisabledReason === 'inactive' && interaction.canApproveActions === true && !interaction.processLost
        ? { ...interaction, canApprovePermissions: true, permissionDisabledReason: undefined } : interaction;
}

function usePendingAnswerReadAccount(serverId: string | null, enabled: boolean) {
    const viewer = useSessionViewerSourceAccountAuthority();
    const capturedViewer = enabled ? viewer : null;
    const subscribe = React.useCallback((listener: () => void) => {
        const retirement = capturedViewer?.onRetire(listener);
        return () => retirement?.dispose();
    }, [capturedViewer]);
    const readCurrent = React.useCallback(() => capturedViewer?.isCurrent() === true, [capturedViewer]);
    const viewerIsCurrent = React.useSyncExternalStore(subscribe, readCurrent, readCurrent);
    const resolveHome = enabled && (viewer === undefined || (viewer === null && !isEmbedWindowContext()));
    const { serverId: activeServerId } = useActiveServerSnapshot(resolveHome && !serverId);
    const { binding, resolution } = useServerCredentialAccountScopeBinding(resolveHome ? serverId || activeServerId : null);
    if (viewer === undefined) {
        return { lifetime: binding, mayRead: resolveHome && (resolution.kind === 'bound' || resolution.kind === 'resolving') };
    }
    // During a destination credential recheck the page can stay open. Its pending reader
    // waits for the destination to bind, and only that destination supplies its authority.
    return { lifetime: viewerIsCurrent ? viewer : null, mayRead: viewerIsCurrent || (viewer === null && resolution.kind === 'resolving') };
}

function createAppSessionTranscriptReads(sessionId: string, serverId: string | null, useMachineAwayFacts: () => SessionMachineAwayFacts = () => MACHINE_NOT_AWAY) {
    // Until its Home's computers are read, nobody knows whether an inactive Session only waits for its computer: what it asked isn't taken as over.
    const useRequestsStayOpen = () => {
        const { machineAway, machineAwayUnread } = useMachineAwayFacts();
        return machineAway || machineAwayUnread;
    };
    function useSessionField<T>(select: (session: Session | null) => T): T {
        return useSessionSelector(sessionId, serverId ?? undefined, select);
    }
    function useWaitingAnswersRead(enabled: boolean) {
        useSessionPendingMessagesRead(sessionId, usePendingAnswerReadAccount(serverId, enabled).lifetime, enabled);
    }
    function useMessageScope(): boolean {
        return useSessionField((session) => !serverId || session !== null);
    }
    function useSelectedMessages(ids: readonly string[], options?: MessagesByRefsSelectorOptions): readonly (Message | null)[] {
        const scoped = useMessageScope();
        const refs = React.useMemo(() => scoped ? ids.map((messageId) => ({ sessionId, messageId })) : [], [ids, scoped]);
        const selected = useMessagesByRefs(refs, options);
        // Live rows keep their revision-local subscription. Only a row absent
        // from the live map reads the same retained snapshot as the list's ids.
        const needsRetained = scoped && selected.some((message) => message === null);
        const { messages } = useSessionMessages(sessionId, { enabled: needsRetained });
        return React.useMemo(() => needsRetained
            ? selected.map((message, index) => message ?? messages.find((candidate) => candidate.id === ids[index]) ?? null)
            : selected, [ids, messages, needsRetained, selected]);
    }
    return {
        useRetainedAnswer: (request) => useSessionRetainedAnswer(sessionId, request),
        useMessageIdsOldestFirst: () => {
            const scoped = useMessageScope();
            const { ids } = useSessionTranscriptIds(sessionId, scoped);
            const forked = useSourceForkPresence(normalizeSessionId(sessionId), scoped);
            const { messages } = useSessionMessages(sessionId, { enabled: scoped && !forked && ids.length === 0 });
            return React.useMemo(() => !scoped ? EMPTY_IDS : !forked && ids.length === 0 && messages.length > 0
                ? messages.map((message) => message.id) : ids, [forked, ids, messages, scoped]);
        },
        useMessagesById: (options?: Readonly<{ textUpdates?: boolean }>) => {
            const scoped = useMessageScope();
            const { ids } = useSessionTranscriptIds(sessionId, scoped);
            const byId = useSessionMessagesById(sessionId, scoped, options);
            const forked = useSourceForkPresence(normalizeSessionId(sessionId), scoped);
            const { messages } = useSessionMessages(sessionId, { enabled: scoped && !forked && ids.length === 0 });
            return React.useMemo(() => scoped && !forked && ids.length === 0 && messages.length > 0
                ? Object.fromEntries(messages.map((message) => [message.id, message])) : byId, [byId, forked, ids, messages, scoped]);
        },
        useEventEmphasis: (ids, active) => {
            const scoped = useMessageScope();
            const normalizedSessionId = normalizeSessionId(sessionId);
            return useStorage((state) => {
                if (!active) return EMPTY_TRANSCRIPT_EVENT_EMPHASIS;
                const transcript = state.sessionMessages[normalizedSessionId];
                return scoped && ids !== null && transcript?.messageIdsOldestFirst === ids
                    ? transcript.eventEmphasis?.emphasis : undefined;
            }, { sessionMessages: scoped && active && ids !== null ? [normalizedSessionId] : EMPTY_IDS });
        },
        useHasWorkflowPrompt: () => {
            const scoped = useMessageScope();
            const normalizedSessionId = normalizeSessionId(sessionId);
            return useStorage(state => {
                const transcript = scoped ? state.sessionMessages[normalizedSessionId] : undefined;
                // Empty live content may still be presenting retained history.
                return transcript?.messageIdsOldestFirst.length && transcript.workflowPromptMessageIds
                    ? transcript.workflowPromptMessageIds.size > 0 : undefined;
            }, { sessionMessages: scoped ? [normalizedSessionId] : EMPTY_IDS });
        },
        useInitialUserMessage: (enabled) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            const activeServerId = useActiveServerSnapshot(enabled && Boolean(serverId)).serverId;
            const select = React.useMemo(() => {
                let previousInputs: StorageState['sessionUserMessageHistory'][string] | undefined;
                let firstId: string | null = null;
                return (state: StorageState) => {
                    if (!enabled || state.sessionMessagesHistoryStartLoaded[normalizedSessionId] !== true
                        || (serverId && !readScopedSession(state, sessionId, serverId, activeServerId))) return null;
                    const transcript = state.sessionMessages[normalizedSessionId];
                    const inputs = state.sessionUserMessageHistory[normalizedSessionId];
                    // The user-only index stays stable while assistant output is streaming.
                    if (inputs !== previousInputs) {
                        previousInputs = inputs;
                        firstId = transcript?.messageIdsOldestFirst.find(id => inputs?.[id]) ?? null;
                    }
                    const message = firstId === null ? null : transcript?.messagesById[firstId];
                    return message?.kind === 'user-text' ? message : null;
                };
            }, [activeServerId, enabled, normalizedSessionId, serverId, sessionId]);
            return useStorage(select, {
                sessions: enabled && serverId ? [normalizedSessionId] : EMPTY_IDS,
                sessionMessages: enabled ? [normalizedSessionId] : EMPTY_IDS,
            });
        },
        useMessage: (id) => {
            const ids = React.useMemo(() => [id], [id]);
            return useSelectedMessages(ids)[0] ?? null;
        },
        useMessagesByIds: useSelectedMessages,
        useReviewFollowUps: (parentKeys) => {
            const scoped = useMessageScope();
            return useSessionReviewFollowUps(sessionId, parentKeys, scoped);
        },
        useReducerState: (options?: Readonly<{ textUpdates?: boolean }>) => {
            const scoped = useMessageScope();
            const state = useSessionMessagesReducerState(sessionId, options);
            return scoped ? state : null;
        },
        useMetadata: () => useSessionField((session) => session ? readSessionOwnerMetadataView(session) : null),
        useAgentState: () => useSessionField((session) => session?.agentState ?? null),
        useAgentStateSelection: <T,>(select: (agentState: Session['agentState']) => T) => {
            const selector = React.useMemo(() => {
                let hasValue = false;
                let current: T;
                return (session: Session | null): T => {
                    const next = select(session?.agentState ?? null);
                    if (!hasValue || !areSessionValuesDeepEqual(current, next)) {
                        hasValue = true;
                        current = next;
                    }
                    return current;
                };
            }, [select]);
            return useSessionSelector(sessionId, serverId, selector);
        },
        useArchivedAt: () => useSessionField((session) => session?.archivedAt ?? null),
        useSessionTurns: () => useSessionField((session) => session?.sessionTurns?.turns ?? null),
        useWorkspacePath: () => useSessionWorkspacePath(sessionId, serverId),
        useForkSupportSource: () => useSessionForkSupportSource(sessionId, serverId),
        useAuthorship: () => useSessionMessageAuthorshipScope(sessionId, serverId),
        loadToolOutput: (target) => readSessionToolOutput({ ...target, sessionId }),
        usePendingRequests: (enabled = true) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            const staysOpen = useRequestsStayOpen();
            const activeServerId = useActiveServerSnapshot(Boolean(serverId) && enabled).serverId;
            const readsTranscript = useStorage(
                (state) => enabled && shouldReadSourcePendingRequests(withRequestsHeldByAwayMachine(readScopedSession(state, sessionId, serverId, activeServerId), staysOpen)),
                { sessions: enabled ? [normalizedSessionId] : EMPTY_IDS },
            );
            const selector = React.useMemo(() => {
                let current: ReturnType<SessionTranscriptSource['usePendingRequests']> = EMPTY_PENDING;
                let previousSession: Session | null | undefined;
                let previousTranscript: StorageState['sessionMessages'][string] | undefined;
                let previousReadsTranscript = false;
                return (state: StorageState) => {
                    if (!enabled) return EMPTY_PENDING;
                    const stored = selectHomeQualifiedSession(state, sessionId, serverId ?? undefined, activeServerId);
                    if (stored === previousSession
                        && (!previousReadsTranscript || state.sessionMessages[normalizedSessionId] === previousTranscript)) return current;
                    const session = withRequestsHeldByAwayMachine(stored, staysOpen);
                    const readTranscript = shouldReadSourcePendingRequests(session);
                    const transcript = readTranscript ? state.sessionMessages[normalizedSessionId] : undefined;
                    previousSession = stored;
                    previousTranscript = transcript;
                    previousReadsTranscript = readTranscript;
                    const next = session ? listPendingRequestListsFromSession(session, undefined, () => transcript ?? null) : EMPTY_PENDING;
                    if (!areSessionValuesDeepEqual(current, next)) current = next;
                    return current;
                };
            }, [activeServerId, enabled, staysOpen]);
            return useStorage(selector, {
                sessions: enabled ? [normalizedSessionId] : EMPTY_IDS, sessionMessages: readsTranscript ? [normalizedSessionId] : EMPTY_IDS,
            });
        },
        usePendingPermissionRequest: (requestId: string | null) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            const staysOpen = useRequestsStayOpen();
            const activeServerId = useActiveServerSnapshot(Boolean(serverId) && requestId !== null).serverId;
            const readsTranscript = useStorage(
                (state) => requestId !== null && shouldReadSourcePendingRequests(withRequestsHeldByAwayMachine(readScopedSession(state, sessionId, serverId, activeServerId), staysOpen)),
                { sessions: requestId !== null ? [normalizedSessionId] : EMPTY_IDS },
            );
            const selector = React.useMemo(() => {
                type PendingPermissionItem = ReturnType<SessionTranscriptSource['usePendingRequests']>['permissionRequests'][number];
                let current: PendingPermissionItem | null = null;
                let previousSession: Session | null | undefined;
                let previousTranscript: StorageState['sessionMessages'][string] | undefined;
                let previousReadsTranscript = false;
                return (state: StorageState): PendingPermissionItem | null => {
                    if (requestId === null) return null;
                    const stored = selectHomeQualifiedSession(state, sessionId, serverId ?? undefined, activeServerId);
                    if (stored === previousSession
                        && (!previousReadsTranscript || state.sessionMessages[normalizedSessionId] === previousTranscript)) return current;
                    const session = withRequestsHeldByAwayMachine(stored, staysOpen);
                    const readTranscript = shouldReadSourcePendingRequests(session);
                    const transcript = readTranscript ? state.sessionMessages[normalizedSessionId] : undefined;
                    previousSession = stored;
                    previousTranscript = transcript;
                    previousReadsTranscript = readTranscript;
                    const next = session
                        ? listPendingRequestListsFromSession(session, undefined, () => transcript ?? null).permissionRequests.find(request => request.id === requestId) ?? null
                        : null;
                    if (!areSessionValuesDeepEqual(current, next)) current = next;
                    return current;
                };
            }, [activeServerId, requestId, staysOpen]);
            return useStorage(selector, {
                sessions: requestId !== null ? [normalizedSessionId] : EMPTY_IDS,
                sessionMessages: requestId !== null && readsTranscript ? [normalizedSessionId] : EMPTY_IDS,
            });
        },
        usePendingUserActionRequest: (requestId: string | null, includeDeferredQuestions?: boolean) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            const staysOpen = useRequestsStayOpen();
            const activeServerId = useActiveServerSnapshot(Boolean(serverId) && requestId !== null).serverId;
            const readsTranscript = useStorage(
                (state) => requestId !== null && shouldReadSourcePendingRequests(withRequestsHeldByAwayMachine(readScopedSession(state, sessionId, serverId, activeServerId), staysOpen)),
                { sessions: requestId !== null ? [normalizedSessionId] : EMPTY_IDS },
            );
            const selector = React.useMemo(() => {
                type PendingUserActionItem = ReturnType<SessionTranscriptSource['usePendingRequests']>['userActionRequests'][number];
                let current: PendingUserActionItem | null = null;
                let previousSession: Session | null | undefined;
                let previousTranscript: StorageState['sessionMessages'][string] | undefined;
                let previousReadsTranscript = false;
                return (state: StorageState): PendingUserActionItem | null => {
                    if (requestId === null) return null;
                    const stored = selectHomeQualifiedSession(state, sessionId, serverId ?? undefined, activeServerId);
                    if (stored === previousSession
                        && (!previousReadsTranscript || state.sessionMessages[normalizedSessionId] === previousTranscript)) return current;
                    const session = withRequestsHeldByAwayMachine(stored, staysOpen);
                    const readTranscript = shouldReadSourcePendingRequests(session);
                    const transcript = readTranscript ? state.sessionMessages[normalizedSessionId] : undefined;
                    previousSession = stored;
                    previousTranscript = transcript;
                    previousReadsTranscript = readTranscript;
                    const next = session
                        ? listPendingRequestListsFromSession(session, undefined, () => transcript ?? null, { includeDeferredQuestions })
                            .userActionRequests.find(request => request.id === requestId) ?? null
                        : null;
                    if (!areSessionValuesDeepEqual(current, next)) current = next;
                    return current;
                };
            }, [activeServerId, includeDeferredQuestions, requestId, staysOpen]);
            return useStorage(selector, {
                sessions: requestId !== null ? [normalizedSessionId] : EMPTY_IDS,
                sessionMessages: requestId !== null && readsTranscript ? [normalizedSessionId] : EMPTY_IDS,
            });
        },
        useWaitingAnswer: (request) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            const scope = useSessionViewerSourceAccountScope();
            return useStorage((state) => readWaitingSessionAnswer(state.sessionPending[normalizedSessionId]?.messages, request, scope),
                { sessionPending: request ? [normalizedSessionId] : EMPTY_IDS });
        },
        useWaitingAnswerIds: (requests) => useSessionWaitingAnswerIds(sessionId, requests),
        useRemainingNativeRequestCount: (kind) => useSessionField(session =>
            readSessionViewerRemainingNativeRequestCount(session, kind)),
        useWaitingAnswersRead,
        useAnswersHeld: (enabled) => {
            const { lifetime, mayRead } = usePendingAnswerReadAccount(serverId, enabled);
            const machineUnread = useMachineAwayFacts().machineAwayUnread && enabled && mayRead;
            useAccountInventoryDemand(MACHINES, machineUnread, lifetime);
            const queueUnread = useSessionPendingFirstRead(sessionId, lifetime, enabled && mayRead);
            return machineUnread || queueUnread;
        },
        useSleepingComputer: (enabled) => useSessionMachineReachability(enabled ? sessionId : '', serverId).sleepingComputer,
        useSessionRestart: () => useSessionField(readSessionRestart),
        useAwareness: () => useSessionAwareness(sessionId, serverId).awareness,
        useRuntimeLastObservedAt: (enabled = true) => useSessionField((session) => (
            enabled && typeof session?.activeAt === 'number' && Number.isFinite(session.activeAt) ? session.activeAt : null
        )),
    } satisfies Pick<SessionTranscriptSource,
        | 'useMessageIdsOldestFirst' | 'useMessagesById' | 'useReviewFollowUps' | 'useHasWorkflowPrompt' | 'useEventEmphasis' | 'useInitialUserMessage' | 'useMessage' | 'useMessagesByIds'
        | 'useReducerState' | 'useMetadata' | 'useAgentState' | 'useAgentStateSelection' | 'useWorkspacePath'
        | 'useArchivedAt' | 'useSessionTurns' | 'useRetainedAnswer'
        | 'useForkSupportSource' | 'useAuthorship' | 'loadToolOutput' | 'usePendingRequests' | 'usePendingPermissionRequest' | 'usePendingUserActionRequest' | 'useWaitingAnswer' | 'useWaitingAnswerIds' | 'useWaitingAnswersRead' | 'useAnswersHeld' | 'useRemainingNativeRequestCount' | 'useSleepingComputer' | 'useAwareness' | 'useRuntimeLastObservedAt' | 'useSessionRestart'>;
}

type AppSourceProviderProps = Readonly<{
    sessionId: string;
    serverId?: string | null;
    interaction?: TranscriptInteraction;
    /** The loaded Session's existing Work roster. Other hosts may show a transcript without it. */
    subagents?: readonly SessionSubagent[];
    /** Sidechain/run roots retain their existing history loader beneath the same source. */
    loadOlder?: NonNullable<SessionTranscriptSource['history']['loadOlder']>;
    /** Inherited fork rows are inspect-only while retaining exact app authorship. */
    readOnly?: boolean;
    /** Frame hosts hide app-route affordances without disabling session actions. */
    navigation?: 'app' | 'none';
    /** A Run's transcript: nobody restarts the Session it runs in, whatever that Session is. */
    sessionRestart?: 'unavailable';
    /** Already scoped request facts from the Inbox's transient read. These do not replace transcript history. */
    pendingPrompt?: Readonly<{ session: Session; requests: SessionPendingRequestLists }>;
    children: React.ReactNode;
}>;

export function AppSessionTranscriptSourceProvider(props: AppSourceProviderProps) {
    const promptSource = props.pendingPrompt === undefined ? 'storage' : 'snapshot';
    const historySource = props.loadOlder === undefined ? 'session' : 'supplied';
    return <AppSessionTranscriptSourceRoot key={`app:${props.serverId ?? ''}:${props.sessionId}:${props.readOnly === true ? 'readOnly' : 'live'}:${props.navigation ?? 'app'}:${props.sessionRestart ?? ''}:${promptSource}:${historySource}`} {...props} />;
}

/** Fork ancestry changes the dataset authority, while read-only snapshots retain their own source. */
export function TranscriptOriginSourceProvider(props: Readonly<{
    originSessionId?: string;
    readOnly: boolean;
    visualContext?: SessionForkVisualContextV1;
    children: React.ReactNode;
}>) {
    const source = useSessionTranscriptSource();
    const children = source.kind !== 'app' || !props.readOnly
        || (source.actions === null && (props.originSessionId ?? source.sessionId) === source.sessionId)
        ? props.children
        : <TranscriptOriginAppSourceRoot key={`app:${source.serverId ?? ''}:${props.originSessionId ?? source.sessionId}`} source={source} sessionId={props.originSessionId ?? source.sessionId}>
            {props.children}
        </TranscriptOriginAppSourceRoot>;
    // Without its own fork visual context a row inherits the transcript's: a provider here would only
    // re-publish that value, one more layer and one origin parse per mounted row.
    if (props.visualContext === undefined) return children;
    return <TranscriptVisualContextProvider visualContext={props.visualContext}>{children}</TranscriptVisualContextProvider>;
}

/** Ancestry changes data scope without mounting another live action/paging controller. */
function TranscriptOriginAppSourceRoot(props: Readonly<{ source: SessionTranscriptSource; sessionId: string; children: React.ReactNode }>) {
    const [source] = React.useState<SessionTranscriptSource>(() => {
        const parent = props.source;
        const sessionId = props.sessionId;
        return {
            kind: 'app', sessionId, serverId: parent.serverId,
            ...createAppSessionTranscriptReads(sessionId, parent.serverId),
            // Ancestry rows belong to the transcript that shows them: they read its answer.
            useSessionRestart: parent.useSessionRestart,
            useInteraction: () => {
                const interaction = parent.useInteraction();
                const current = useSessionInteractionSource(sessionId, parent.serverId);
                return React.useMemo(() => {
                    const ancestor = deriveTranscriptInteractionFromSession(current ?? {});
                    return deriveReadOnlyTranscriptInteraction({
                        ...interaction,
                        ownWorkEnd: ancestor.ownWorkEnd,
                        canOpenFiles: interaction.canOpenFiles === true && ancestor.canOpenFiles === true,
                        canPreviewMedia: interaction.canPreviewMedia === true && ancestor.canPreviewMedia === true,
                    }, true);
                }, [current, interaction]);
            },
            useConnectionState: parent.useConnectionState,
            history: {
                useState: () => {
                    const isLoaded = useSessionTranscriptLoaded(sessionId);
                    const window = useSourceTargetWindow(sessionId);
                    const available = useSourceOlderHistoryAvailability(sessionId);
                    return React.useMemo(() => projectHistoryFrontiers({ isLoaded, hasOlder: available ?? true, isLoadingOlder: false }, window), [available, isLoaded, window]);
                },
                loadOlder: null, loadTargetWindow: null,
            },
            actions: null, navigate: null, loadSidechain: null,
        };
    });
    return <SessionTranscriptSourceProvider source={source}>{props.children}</SessionTranscriptSourceProvider>;
}

function indexTeamToolStatuses(subagents: readonly SessionSubagent[] | undefined): ReadonlyMap<string, SessionSubagentStatus> {
    const statuses = new Map<string, SessionSubagentStatus>();
    for (const subagent of subagents ?? []) {
        const toolId = subagent.transcript.toolId;
        if (subagent.kind === 'agent_team_member' && toolId) statuses.set(toolId, subagent.status);
    }
    return statuses;
}

const EMPTY_TEAM_TOOL_STATUSES: readonly (SessionSubagentStatus | undefined)[] = [];
const skipTeamStatusSubscription = () => () => {};

function AppSessionTranscriptSourceRoot(props: AppSourceProviderProps) {
    const teamToolStatuses = React.useMemo(() => indexTeamToolStatuses(props.subagents), [props.subagents]);
    const { machineAway, machineAwayUnread: rosterUnread, machinePowerWord } = useSessionMachineAway(
        props.sessionId, props.serverId, props.pendingPrompt?.session,
    );
    const canReadAccountInventory = rosterUnread && !isEmbedWindowContext();
    const { mayRead } = usePendingAnswerReadAccount(props.serverId ?? null, canReadAccountInventory);
    const machineAwayUnread = canReadAccountInventory && mayRead;
    const currentAway = React.useMemo(() => ({ machineAway, machineAwayUnread, machinePowerWord }), [machineAway, machineAwayUnread, machinePowerWord]);
    const router = useRouter();
    const routerRef = React.useRef(router);
    React.useLayoutEffect(() => { routerRef.current = router; }, [router]);
    const [cell] = React.useState(() => {
        let interaction = props.interaction;
        let away = currentAway;
        let pendingPrompt = props.pendingPrompt;
        let teamStatuses = teamToolStatuses;
        let loadOlderOverride = props.loadOlder;
        let olderLoadCount = 0;
        let newerLoadCount = 0;
        let overrideHasOlder = true;
        const listeners = new Set<() => void>();
        const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
        const notify = () => { for (const listener of listeners) listener(); };
        const readPendingPrompt = () => pendingPrompt;
        const usePendingPrompt = () => React.useSyncExternalStore(subscribe, readPendingPrompt, readPendingPrompt);
        const useMachineAwayFacts = () => React.useSyncExternalStore(subscribe, () => away, () => away);
        const sessionId = props.sessionId;
        const serverId = props.serverId ?? null;
        const source: SessionTranscriptSource = {
            kind: 'app', sessionId, serverId,
            ...createAppSessionTranscriptReads(sessionId, serverId, useMachineAwayFacts),
            ...(pendingPrompt ? {
                useMetadata: () => {
                    const session = usePendingPrompt()?.session;
                    return session ? readSessionOwnerMetadataView(session) : null;
                },
                useAgentState: () => usePendingPrompt()?.session.agentState ?? null,
                useAgentStateSelection: <T,>(select: (state: Session['agentState']) => T) =>
                    select(usePendingPrompt()?.session.agentState ?? null),
                useArchivedAt: () => usePendingPrompt()?.session.archivedAt ?? null,
                usePendingRequests: (enabled = true) => {
                    const prompt = usePendingPrompt();
                    return enabled ? prompt?.requests ?? EMPTY_PENDING : EMPTY_PENDING;
                },
                usePendingPermissionRequest: (id) => usePendingPrompt()?.requests.permissionRequests.find(request => request.id === id) ?? null,
                usePendingUserActionRequest: (id) => usePendingPrompt()?.requests.userActionRequests.find(request => request.id === id) ?? null,
            } satisfies Pick<SessionTranscriptSource, 'useMetadata' | 'useAgentState' | 'useAgentStateSelection' | 'useArchivedAt'
                | 'usePendingRequests' | 'usePendingPermissionRequest' | 'usePendingUserActionRequest'> : {}),
            ...(props.sessionRestart ? { useSessionRestart: () => props.sessionRestart } : {}),
            useTeamToolStatuses: (toolIds) => {
                const enabled = toolIds.some(id => id !== null);
                const read = React.useMemo(() => {
                    let selection = EMPTY_TEAM_TOOL_STATUSES;
                    let previous: typeof teamStatuses | undefined;
                    return () => {
                        if (!enabled || previous === teamStatuses) return selection;
                        previous = teamStatuses;
                        if (selection.length === toolIds.length && toolIds.every((id, index) =>
                            (id === null ? undefined : teamStatuses.get(id)) === selection[index])) return selection;
                        selection = toolIds.map(id => id === null ? undefined : teamStatuses.get(id));
                        return selection;
                    };
                }, [enabled, toolIds]);
                return React.useSyncExternalStore(enabled ? subscribe : skipTeamStatusSubscription, read, read);
            },
            useInteraction: () => {
                const supplied = React.useSyncExternalStore(subscribe, () => interaction, () => interaction);
                const { machineAway, machineAwayUnread, machinePowerWord } = useMachineAwayFacts();
                const current = useSessionInteractionSource(sessionId, serverId);
                return React.useMemo(() => {
                    const interaction = supplied ?? deriveTranscriptInteractionFromSession(
                        current ?? {}, machineAway ? 'unreachable' : undefined, machinePowerWord);
                    return deriveReadOnlyTranscriptInteraction(machineAwayUnread ? withRequestsOpen(interaction) : interaction, props.readOnly === true);
                }, [current, machineAway, machineAwayUnread, machinePowerWord, supplied]);
            },
            useConnectionState: () => {
                const { status } = useSocketStatus();
                return status === 'connected' ? 'live' : status === 'connecting' ? 'connecting' : 'offline';
            },
            history: {
                useState: () => {
                    const isLoaded = useSessionTranscriptLoaded(sessionId);
                    const window = useSourceTargetWindow(sessionId, loadOlderOverride == null);
                    const loading = React.useSyncExternalStore(subscribe, () => olderLoadCount > 0, () => olderLoadCount > 0);
                    const loadingNewer = React.useSyncExternalStore(subscribe, () => newerLoadCount > 0, () => newerLoadCount > 0);
                    const more = React.useSyncExternalStore(subscribe, () => overrideHasOlder, () => overrideHasOlder);
                    const available = useSourceOlderHistoryAvailability(sessionId, loadOlderOverride == null);
                    return React.useMemo(() => projectHistoryFrontiers({ isLoaded, hasOlder: available ?? more, isLoadingOlder: loading, isLoadingNewer: loadingNewer }, window), [available, isLoaded, loading, loadingNewer, more, window]);
                },
                loadOlder: props.readOnly === true && props.loadOlder === undefined ? null : async (options) => {
                    olderLoadCount += 1;
                    notify();
                    try {
                        const state = storage.getState();
                        const forked = readForkedTranscriptLineage(state, sessionId) !== null;
                        // Older-page cursors only exist after initial hydration.
                        // Every app transcript consumer uses this one history owner,
                        // including a Run route opened before its Session transcript.
                        // Fork ancestry and supplied sidechain histories retain their
                        // own initial-load owner rather than hydrating the parent tail.
                        const hasTargetWindow = sync.getSessionTargetWindowState(sessionId).isWindowMode;
                        if (!loadOlderOverride && !forked && !hasTargetWindow && state.sessionMessages[sessionId]?.isLoaded !== true) {
                            const hydration = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
                                serverId: serverId ?? undefined,
                                forceRefresh: true,
                                awaitMessageHydration: true,
                            });
                            if (hydration.kind !== 'available') return { loaded: 0, hasMore: true, status: 'not_ready' };
                        }
                        const result = loadOlderOverride
                            ? await loadOlderOverride(options)
                            : forked || hasTargetWindow
                                ? await sync.loadOlderMessagesForkAware(sessionId, options)
                                : await sync.loadOlderMessages(sessionId, options);
                        if (loadOlderOverride && (result.status === 'loaded' || result.status === 'no_more')) overrideHasOlder = result.hasMore;
                        return result;
                    } finally { olderLoadCount -= 1; notify(); }
                },
                readSelection: props.readOnly === true ? undefined : (seqs, signal) => sync.readSessionTranscriptSelection(sessionId, seqs, signal),
                loadTargetWindow: props.readOnly === true ? null : (target, options) => sync.loadTargetWindowMessages(sessionId, target, options),
                loadFindPage: props.readOnly === true ? null : async (direction, options) => {
                    if (direction === 'older') return source.history.loadOlder!(options);
                    const window = loadOlderOverride == null ? sync.getSessionTargetWindowState(sessionId) : null;
                    if (!window?.isWindowMode || window.windowId === null || window.targetSeq === null) {
                        return { loaded: 0, hasMore: false, status: 'no_more' };
                    }
                    newerLoadCount += 1;
                    notify();
                    try {
                        const result = await sync.loadTargetWindowMessages(sessionId, { kind: 'seq', seq: window.targetSeq }, {
                            direction, limit: options?.limit, continuationWindowId: window.windowId,
                        });
                        const hasMore = result.hasMoreNewer !== false;
                        return {
                            loaded: result.appliedSeqs.length,
                            hasMore,
                            status: result.status === 'loaded' ? hasMore ? 'loaded' : 'no_more'
                                : result.status === 'retryable_error' ? 'retryable_error' : 'not_ready',
                        };
                    } finally {
                        newerLoadCount -= 1;
                        notify();
                    }
                },
            },
            loadSidechain: props.readOnly === true ? null : (sidechainId) => sync.ensureSidechainMessagesLoaded(sessionId, sidechainId),
            navigate: props.readOnly === true || props.navigation === 'none' ? null : (href) => {
                const query = new URLSearchParams(href.split('?')[1] ?? '');
                const jumpSeq = query.get('jumpSeq');
                if (jumpSeq !== null && href === buildScopedSessionRouteHref({ sessionId, serverId, query: { jumpSeq } })) {
                    routerRef.current.setParams({ jumpSeq });
                    return;
                }
                routerRef.current.push(href as Parameters<typeof router.push>[0]);
            },
            actions: props.readOnly === true ? null : createAppSessionTranscriptActions(sessionId, serverId),
        };
        return { source, update(next: AppSourceProviderProps, nextAway: SessionMachineAwayFacts, nextTeamStatuses: typeof teamStatuses) {
            loadOlderOverride = next.loadOlder;
            if (interaction === next.interaction && pendingPrompt === next.pendingPrompt
                && away === nextAway && teamStatuses === nextTeamStatuses) return;
            teamStatuses = nextTeamStatuses;
            away = nextAway;
            interaction = next.interaction;
            pendingPrompt = next.pendingPrompt;
            notify();
        } };
    });
    React.useLayoutEffect(() => { cell.update(props, currentAway, teamToolStatuses); },
        [cell, currentAway, props.interaction, props.loadOlder, props.pendingPrompt, teamToolStatuses]);
    const readReactionHome = React.useCallback(() =>
        resolveTranscriptMessageServerId(props.sessionId, props.serverId, getAppliedActiveServerId()),
    [props.serverId, props.sessionId]);
    const reactionHome = React.useSyncExternalStore(subscribeAppliedActiveServer, readReactionHome, readReactionHome);
    const reactionViewer = useSessionMessageViewerScope(props.sessionId, reactionHome);
    const reactionsEnabled = useFeatureEnabled(reactionHome && props.readOnly !== true ? 'sessions.reactions' : null,
        { scopeKind: 'spawn', serverId: reactionHome ?? undefined });
    return <SessionTranscriptSourceProvider source={cell.source} reactionsEnabled={reactionsEnabled} reactionViewer={reactionViewer}>
        <TranscriptNicknameReferences source={cell.source}>{props.children}</TranscriptNicknameReferences>
    </SessionTranscriptSourceProvider>;
}
