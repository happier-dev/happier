import type { SleepingComputer } from '@/components/sessions/model/useSessionMachineReachability';
import type { WaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';
import type { TranscriptEventEmphasisByMessageId } from '@/sync/domains/session/input/transcriptEventEmphasis';
import type { SessionToolOutputRead, SessionToolOutputReadTarget } from '@/sync/api/session/sessionToolOutput';
import type { Message, TranscriptOlderPageLoadResult, UserTextMessage } from '@happier-dev/session-core/messages';
import type { ReviewFollowUpEntry } from '@/sync/store/reviewFollowUps';
import type { MessagesByRefsSelectorOptions } from '@/sync/store/messageSelection';
import type { ReducerState } from '@happier-dev/session-core/reducer';
import type { AgentState, Metadata } from '@happier-dev/session-core/state';
import type { PendingRequestOccurrenceFacts, SessionPendingRequestLists } from '@happier-dev/session-core/pending';
import type { SessionAwarenessProjectionV1} from '@happier-dev/protocol/sessions/awareness/projectionV1';
import type { SessionPermissionRespondRpcParamsV1, SessionUserActionResponseRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { SessionMessageAuthorshipScope } from '../useSessionMessageAuthorshipScope';
import type { SessionForkSupportSource } from '@/sync/domains/sessionFork/forkUiSupport';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import type { sync } from '@/sync/sync';
import type { RetainedSessionAnswer, SessionAnswerRequest } from '@/sync/engine/pending/readWaitingSessionAnswer';

import type { SessionSubagentStatus } from '@/sync/domains/session/subagents/types';

export type TranscriptTargetWindowRequest = Parameters<typeof sync.loadTargetWindowMessages>[1];
export type TranscriptHistoryState = Readonly<{
    isLoaded: boolean;
    hasOlder: boolean;
    isLoadingOlder: boolean;
    hasNewer?: boolean;
    isLoadingNewer?: boolean;
    targetWindow?: Readonly<{
        windowId: string;
        targetSeq: number;
        olderCursor: number | null;
        newerCursor: number | null;
        hasMoreOlder: boolean | null;
    }> | null;
}>;
export type SessionTranscriptSubmitOptions = Pick<NonNullable<Parameters<typeof sync.submitMessage>[4]>, 'callerSurface'> & Readonly<{
    permissionModeOverride?: import('@/sync/domains/permissions/permissionTypes').PermissionMode;
}>;
export type SessionRequestReadOutcome = 'pending' | 'settled';
export type SessionTranscriptActions = Readonly<{
    /** 'waiting': the Home keeps the answer until the computer is back; `useWaitingAnswer` shows it. */
    respondToPermission(params: Omit<SessionPermissionRespondRpcParamsV1, 'answers'>): Promise<void | 'waiting'>;
    respondToMemberStart?(params: Readonly<{
        requestId: string; turnId: string; requestCreatedAt: number;
        decision: 'approve' | 'reject' | 'settings';
    }>): Promise<'open' | 'answered'>;
    answerUserAction(params: Pick<SessionUserActionResponseRpcParamsV1, 'id' | 'turnId' | 'requestCreatedAt' | 'handoverLocalId'> & (
        | (Pick<SessionUserActionResponseRpcParamsV1, 'answerDetails'> & Required<Pick<SessionUserActionResponseRpcParamsV1, 'answers'>> & { decision?: never; liveQuestionAnswer?: true })
        | { decision: 'reject'; answers?: never }
        /** Keeps the question open without asking for it now. */
        | { disposition: 'later'; decision?: never; answers?: never }
    )): Promise<void | 'waiting'>;
    abort(): Promise<void>;
    /**
     * Reads the exact Session on its own Home and says whether the request is still waiting for an answer
     * or has settled; a settled answer means the fresh Session is already published through the store owner.
     * Rejects when the read fails, cannot tell, or the Account it was bound to is no longer current; absent where the
     * source has no authority to read.
     */
    readRequestOutcome?(requestId: string, occurrence?: PendingRequestOccurrenceFacts): Promise<SessionRequestReadOutcome>;
    submitMessage(text: string, options?: SessionTranscriptSubmitOptions): Promise<void>;
}>;

export type SessionTranscriptSource = Readonly<{
    kind: 'app' | 'readOnly';
    sessionId: string;
    serverId: string | null;
    useInteraction(): TranscriptInteraction;
    /** Current Work statuses for these native teammate calls, by stable selection. */
    useTeamToolStatuses?(toolIds: readonly (string | null)[]): readonly (SessionSubagentStatus | undefined)[];
    useMessageIdsOldestFirst(): readonly string[];
    /** Structure consumers leave streaming text to the rendered row subscriptions. */
    useMessagesById(options?: Readonly<{ textUpdates?: boolean }>): Readonly<Record<string, Message>>;
    /** Undefined when this source uses a different transcript projection (retained or read-only history). */
    useHasWorkflowPrompt?(): boolean | undefined;
    /**
     * 'unavailable' when nobody restarts this transcript's Session (a Workflow step's, a Run's): every reader of its
     * rows (row, Find, copy, navigation) leaves the restart advice out. Absent or undefined: the Session can be restarted.
     */
    useSessionRestart?(): 'unavailable' | undefined;
    /**
     * For a transcript whose questions are asked by cards outside it (a Run without a Session): true while the card
     * for this call stands below, false when none does. Absent or undefined: the question is answered in its row.
     */
    useQuestionAskedBelow?(toolCallId: string | null): boolean | undefined;
    useEventEmphasis?(ids: readonly string[] | null, active: boolean): TranscriptEventEmphasisByMessageId | undefined;
    /** The first committed user input, once the owning transcript has covered its start. */
    useInitialUserMessage?(enabled: boolean): UserTextMessage | null;
    useMessage(messageId: string): Message | null;
    /** `retain` keeps a held message across a change this reader does not present (see `createMessagesByRefsSelector`). */
    useMessagesByIds(ids: readonly string[], options?: MessagesByRefsSelectorOptions): readonly (Message | null)[];
    useReviewFollowUps(parentKeys: readonly (string | null)[]): readonly (readonly ReviewFollowUpEntry[])[];
    useReducerState(options?: Readonly<{ textUpdates?: boolean }>): ReducerState | null;
    useAwareness(): SessionAwarenessProjectionV1 | null;
    /** Runtime observation time for offline labels; static datasets have no runtime. */
    useRuntimeLastObservedAt(enabled?: boolean): number | null;
    useMetadata(): Metadata | null;
    useAgentState(): AgentState | null;
    useAgentStateSelection<T>(select: (agentState: AgentState | null) => T): T;
    useArchivedAt?(): number | null;
    useSessionTurns?(): readonly SessionTurnV1[] | null;
    /** The Home's answer for this exact card, including a terminal delivery refusal. */
    useRetainedAnswer?(request: SessionAnswerRequest | null): RetainedSessionAnswer | null;
    useWorkspacePath(): string | null;
    useForkSupportSource(): SessionForkSupportSource | null;
    useAuthorship(): SessionMessageAuthorshipScope;
    usePendingRequests(enabled?: boolean): SessionPendingRequestLists;
    /** Narrow subscription for one pending permission request; returns null when absent or not requested. */
    usePendingPermissionRequest?(requestId: string | null): SessionPendingRequestLists['permissionRequests'][number] | null;
    /** Narrow subscription for one pending user-action request; returns null when absent or not requested. */
    usePendingUserActionRequest?(requestId: string | null, includeDeferredQuestions?: boolean): SessionPendingRequestLists['userActionRequests'][number] | null;
    /** The kept answer, or 'loading' while the scoped queue cannot yet identify its request. */
    useWaitingAnswer?(request: Readonly<{ id: string; turnId?: string; createdAt?: number | null }> | null): WaitingSessionAnswer | null;
    /** The same fact for a list of waiting requests: the ids the Home keeps an answer for, by a stable reference. */
    useWaitingAnswerIds?(requests: readonly Readonly<{ id: string; turnId?: string }>[]): readonly string[];
    /** Reads the kept answers once while a shown card's request waits for its computer: another device may have answered it. */
    useWaitingAnswersRead?(enabled: boolean): void;
    /**
     * True while an open request can't be answered yet: until the Session's queue was read once, which this asks for, an
     * answer given elsewhere may be kept there. A failed read ends it too, and it never comes back on a mounted card.
     */
    useAnswersHeld?(enabled: boolean): boolean;
    useRemainingNativeRequestCount?(kind: 'permission' | 'userAction' | 'all'): number | undefined;

    /** The Session's computer while it sleeps, for a request that waits for an answer; null when it doesn't or `enabled` is false. */
    useSleepingComputer?(enabled: boolean): SleepingComputer | null;
    useConnectionState(): 'live' | 'connecting' | 'offline' | 'static';
    history: Readonly<{
        useState(): TranscriptHistoryState;
        loadOlder: ((options?: Parameters<typeof sync.loadOlderMessages>[1]) => Promise<TranscriptOlderPageLoadResult>) | null;
        /** Find consumes both missing frontiers without leaving an active historical window. */
        loadFindPage?: ((direction: 'older' | 'newer', options?: Parameters<typeof sync.loadOlderMessages>[1]) => Promise<TranscriptOlderPageLoadResult>) | null;
        /** Read preview rows without applying them to the live transcript. */
        readSelection?: (seqs: readonly number[], signal: AbortSignal) => ReturnType<typeof sync.readSessionTranscriptSelection>;
        loadTargetWindow: ((target: TranscriptTargetWindowRequest, options?: Parameters<typeof sync.loadTargetWindowMessages>[2]) => ReturnType<typeof sync.loadTargetWindowMessages>) | null;
    }>;
    loadToolOutput?: (target: SessionToolOutputReadTarget) => Promise<SessionToolOutputRead>;
    loadSidechain: ((sidechainId: string) => ReturnType<typeof sync.ensureSidechainMessagesLoaded>) | null;
    navigate: ((href: string) => void) | null;
    actions: SessionTranscriptActions | null;
}>;
