import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { applyReviewFollowUpChanges, EMPTY_REVIEW_FOLLOW_UPS_BY_PARENT, selectReviewFollowUps, type ReviewFollowUpsByParent } from '@/sync/store/reviewFollowUps';
import type { Message } from '@happier-dev/session-core/messages';
import type { AgentState, Metadata } from '@happier-dev/session-core/state';
import type { ReducerState } from '@happier-dev/session-core/reducer';
import { listPendingRequestLists, readSharedMetadataActionConfirmationState, readSharedMetadataPresentationCompletedRequests } from '@happier-dev/session-core/pending';
import { deriveTranscriptInteraction, type TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { areSessionValuesDeepEqual } from '@/sync/store/domains/areStoredSessionsEqual';
import type { SessionTranscriptActions, SessionTranscriptSource, TranscriptHistoryState } from './types';

export type ReadOnlySessionTranscriptSnapshot = Readonly<{
    messages: readonly Message[];
    messagesById?: Readonly<Record<string, Message>>;
    reducerState: ReducerState | null;
    metadata: Metadata | null;
    agentState: AgentState | null;
    metadataLayoutVersion?: number;
    workspacePath?: string | null;
    authorship?: Readonly<{ viewerScope: null; hasOtherNamedCollaborator: boolean }>;
    historyState?: TranscriptHistoryState;
}>;

type ReadOnlySessionTranscriptSourceInput = ReadOnlySessionTranscriptSnapshot & Readonly<{
    sessionId: string;
    serverId?: string | null;
    loadOlder?: SessionTranscriptSource['history']['loadOlder'];
    /**
     * A sample surface that lets people press prompts locally (the Settings embed preview) passes
     * its interaction and no-op actions. Default: the public, non-interactive transcript.
     */
    interaction?: TranscriptInteraction;
    actions?: SessionTranscriptActions;
    /** A Workflow step's or a Run's transcript: nobody restarts its Session. */
    sessionRestart?: 'unavailable';
}>;

/** Hosts replace the local dataset after a page fold; neither the source nor its hooks change identity. */
export function createReadOnlySessionTranscriptSource(input: ReadOnlySessionTranscriptSourceInput): SessionTranscriptSource & Readonly<{
    update(snapshot: ReadOnlySessionTranscriptSnapshot): void;
}> {
    const actions = input.actions ?? null;
    const interaction = actions === null
        ? deriveTranscriptInteraction({ kind: 'public' })
        : input.interaction ?? deriveTranscriptInteraction({ kind: 'public' });
    const loadOlder = input.loadOlder;
    let olderLoadCount = 0;
    let suppliedHistoryState = input.historyState;
    let historyStateCache: TranscriptHistoryState | null = null;
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    };
    function materialize(snapshot: ReadOnlySessionTranscriptSnapshot, previous?: Parameters<typeof projectReviewFollowUpsForSnapshot>[1]) {
        const materializedById: Record<string, Message> = {};
        function indexMessages(messages: readonly Message[]) {
            for (const message of messages) {
                materializedById[message.id] = message;
                if (message.kind === 'tool-call') indexMessages(message.children);
            }
        }
        // Materialized demo/tool datasets carry child rows on their parent, not
        // in app storage. Index them without adding sidechain rows to root order.
        if (!snapshot.messagesById) indexMessages(snapshot.messages);
        const messagesById = snapshot.messagesById ?? materializedById;
        return {
            ...snapshot,
            messagesById,
            ids: snapshot.messages.map((message) => message.id),
            reviewFollowUpsByParent: projectReviewFollowUpsForSnapshot(snapshot.messages, previous),
            authorship: { viewerScope: null, hasOtherNamedCollaborator: snapshot.authorship?.hasOtherNamedCollaborator === true } as const,
            historyState: readHistoryState(snapshot.historyState),
            pending: listPendingRequestLists({
                sessionId: input.sessionId,
                active: true,
                agentState: snapshot.agentState,
                actionConfirmations: readSharedMetadataActionConfirmationState(snapshot.metadata, snapshot.metadataLayoutVersion),
                presentationCompletedRequests: readSharedMetadataPresentationCompletedRequests(snapshot.metadata, snapshot.metadataLayoutVersion),
                projected: null,
            }, snapshot.messages),
        };
    }
    function readHistoryState(historyState: TranscriptHistoryState | undefined): TranscriptHistoryState {
        const state = historyState ?? { isLoaded: true, hasOlder: loadOlder != null, isLoadingOlder: false };
        const next = olderLoadCount > 0 && !state.isLoadingOlder ? { ...state, isLoadingOlder: true } : state;
        if (!historyStateCache || next.isLoaded !== historyStateCache.isLoaded || next.hasOlder !== historyStateCache.hasOlder
            || next.isLoadingOlder !== historyStateCache.isLoadingOlder || next.hasNewer !== historyStateCache.hasNewer
            || next.isLoadingNewer !== historyStateCache.isLoadingNewer || next.targetWindow !== historyStateCache.targetWindow) historyStateCache = next;
        return historyStateCache;
    }
    function projectReviewFollowUpsForSnapshot(
        messages: readonly Message[],
        previous?: Readonly<{ messages: readonly Message[]; reviewFollowUpsByParent: ReviewFollowUpsByParent }>,
    ) {
        const previousRoots = new Map(previous?.messages.map(message => [message.id, message]));
        const changes: { previous: Message | null; next: Message | null }[] = [];
        for (const next of messages) {
            const before = previousRoots.get(next.id) ?? null;
            previousRoots.delete(next.id);
            if (before !== next) changes.push({ previous: before, next });
        }
        for (const before of previousRoots.values()) changes.push({ previous: before, next: null });
        return applyReviewFollowUpChanges(previous?.reviewFollowUpsByParent ?? EMPTY_REVIEW_FOLLOW_UPS_BY_PARENT, changes);
    }
    let current = materialize(input);
    function notify() {
        for (const listener of listeners) listener();
    }
    function refreshHistoryState() {
        current = { ...current, historyState: readHistoryState(suppliedHistoryState) };
        notify();
    }
    function useSelected<T>(select: (snapshot: typeof current) => T): T {
        const getSnapshot = () => select(current);
        return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    }
    function useSelectedEqual<T>(select: (snapshot: typeof current) => T): T {
        const cache = React.useRef<{ hasValue: boolean; value: T }>({ hasValue: false, value: undefined as T });
        return useSelected((snapshot) => {
            const next = select(snapshot);
            if (!cache.current.hasValue || !areSessionValuesDeepEqual(cache.current.value, next)) {
                cache.current = { hasValue: true, value: next };
            }
            return cache.current.value;
        });
    }
    const emptyPending = { permissionRequests: [], userActionRequests: [] };
    const defaultUseAgentState = () => useSelected((snapshot) => snapshot.agentState);
    const defaultUsePendingRequests = (enabled = true) => useSelected((snapshot) => enabled ? snapshot.pending : emptyPending);
    return {
        kind: 'readOnly', sessionId: input.sessionId, serverId: input.serverId ?? null,
        useInteraction: () => interaction,
        useMessageIdsOldestFirst: () => useSelected((snapshot) => snapshot.ids),
        useMessagesById: () => useSelected((snapshot) => snapshot.messagesById),
        useMessage: (id) => useSelected((snapshot) => snapshot.messagesById[id] ?? null),
        useMessagesByIds: (ids) => {
            const cache = React.useRef<readonly (Message | null)[]>([]);
            return useSelected((snapshot) => {
                const next = ids.map((id) => snapshot.messagesById[id] ?? null);
                if (next.length !== cache.current.length || next.some((message, index) => message !== cache.current[index])) cache.current = next;
                return cache.current;
            });
        },
        useReviewFollowUps: (parentKeys) => useSelected(useShallow(snapshot => selectReviewFollowUps(snapshot.reviewFollowUpsByParent, parentKeys))),
        useReducerState: () => useSelected((snapshot) => snapshot.reducerState),
        useAwareness: () => null,
        useRuntimeLastObservedAt: () => null,
        useMetadata: () => useSelected((snapshot) => snapshot.metadata),
        useAgentState: defaultUseAgentState,
        useAgentStateSelection<T>(select: (agentState: AgentState | null) => T): T {
            if (this.useAgentState !== defaultUseAgentState) return select(this.useAgentState());
            return useSelectedEqual(snapshot => select(snapshot.agentState));
        },
        useWorkspacePath: () => useSelected((snapshot) => snapshot.workspacePath ?? null),
        useForkSupportSource: () => null,
        useAuthorship: () => useSelectedEqual((snapshot) => snapshot.authorship),
        usePendingRequests: defaultUsePendingRequests,
        usePendingPermissionRequest(requestId) {
            if (this.usePendingRequests !== defaultUsePendingRequests) {
                const pending = this.usePendingRequests();
                return requestId === null ? null : pending.permissionRequests.find((request) => request.id === requestId) ?? null;
            }
            return useSelectedEqual((snapshot) =>
                requestId === null ? null : snapshot.pending.permissionRequests.find((request) => request.id === requestId) ?? null);
        },
        usePendingUserActionRequest(requestId) {
            if (this.usePendingRequests !== defaultUsePendingRequests) {
                const pending = this.usePendingRequests();
                return requestId === null ? null : pending.userActionRequests.find((request) => request.id === requestId) ?? null;
            }
            return useSelectedEqual((snapshot) =>
                requestId === null ? null : snapshot.pending.userActionRequests.find((request) => request.id === requestId) ?? null);
        },
        useConnectionState: () => 'static',
        useSessionRestart: () => input.sessionRestart,
        history: {
            useState: () => useSelected((snapshot) => snapshot.historyState),
            loadOlder: loadOlder ? async (options) => {
                olderLoadCount += 1;
                refreshHistoryState();
                try {
                    return await loadOlder(options);
                } finally {
                    olderLoadCount -= 1;
                    refreshHistoryState();
                }
            } : null,
            loadTargetWindow: null,
        },
        loadSidechain: null, navigate: null, actions,
        update: (snapshot) => {
            suppliedHistoryState = snapshot.historyState;
            const next = materialize(snapshot, current);
            // An unrelated update keeps the pending projection's identity, so its subscribers do not re-render.
            current = { ...next, pending: retainDeep(current.pending, next.pending) };
            notify();
        },
    };
}
