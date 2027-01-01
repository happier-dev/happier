import { applyReducedMessages } from '@happier-dev/session-core/transcript';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import {
    inferLatestUserPermissionModeIntent,
    readPermissionModeIntentFromMetadata,
    type AgentStateRequestCoverageOptions,
} from '@happier-dev/agents';

import { createReducer, isDebugFlagEnabled, reducer, type ReducerState } from "@happier-dev/session-core/reducer";
import { readWorkflowTurnProvenance } from '@/sync/domains/session/input/readWorkflowTurnProvenance';
import { applyTranscriptEventEmphasisChanges, EMPTY_TRANSCRIPT_EVENT_EMPHASIS_INDEX, type TranscriptEventEmphasisIndex } from '@/sync/domains/session/input/transcriptEventEmphasis';
import type { Message } from "@happier-dev/session-core/messages";
import { messageAttentionImpact } from "@happier-dev/session-core/messages";
import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import type { Session } from '../../domains/state/storageTypes';
import { readSessionPresentationCompletedRequests } from '../../domains/session/presentation/readSessionPresentationCompletedRequests';
import { readSessionRequestCoverage } from '../../domains/session/pending/readSessionRequestCoverage';
import {
    loadSessionPermissionModeUpdatedAts,
    loadSessionPermissionModes,
} from '../../domains/state/sessionPersistence';
import { isToolPotentiallyMutableForScm } from '@/sync/domains/tools/toolMutationClassification';
import { syncPerformanceTelemetry } from '../../runtime/syncPerformanceTelemetry';
import { buildSessionListRenderableFromSession, type SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import {
    applyMessageChangeToTranscriptRenderableAggregate,
    buildTranscriptRenderableAggregate,
    canReuseTranscriptRenderableAggregateRequestStates,
    isTranscriptRenderableAggregate,
    type TranscriptRenderableAggregate,
} from '@/sync/domains/session/listing/transcriptRenderableAggregate';
import { areSessionValuesDeepEqual } from './areStoredSessionsEqual';
import { mutateSessionPermissionModeField } from '@/sync/state/mutators';
import { shouldIncludeSubagentSourceMessage } from '@/sync/domains/session/subagents/subagentSourceMessageDetection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    compareTranscriptMessagesOldestFirst,
    sortTranscriptMessagesOldestFirst,
    normalizeTranscriptSeq,
} from "@happier-dev/session-core/messages";
import { buildMessageRouteId } from "@happier-dev/session-core/messages";
import {
    reconcilePersistedSessionMessagePinRouteIds,
} from '@/sync/domains/state/sessionMessagePinsPersistence';
import type {
    SessionMessagePinRole,
} from "@happier-dev/session-core/pins";
import type {
    SessionMessagePinRouteHydrationFact,
} from "@happier-dev/session-core/pins";
import { shouldPreservePendingProjectionAfterCommittedUserLocalId } from '@/sync/domains/pending/pendingTranscriptProjection';
import { isRecoveredHistoryTranscriptObservation, type TranscriptMessageMetadataUpdate } from "@happier-dev/session-core/messages";
import { clearSessionTranscriptDerivedCachesForSession } from '../../runtime/sessionTranscriptDerivedCaches';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import { persistSessionPermissionData } from './sessionPermissionPersistence';
import type { SessionPending } from './pending';
import type { StoreGet, StoreSet } from './_shared';
import {
    buildNextSessionListRenderableDelta,
    finalizeSessionListIndexUpdate,
    type SessionListIndexFinalizationWarmCache,
} from './sessionListIndexFinalization';
import { resolveSessionListRenderableChangeImpact } from './sessionListRenderableChange';
import { hasSessionMessageToolChanges, publishSessionMessageChanges, type SessionMessageChange } from '../sessionMessageChanges';
import { applyLatestWorkerUpdateChanges, EMPTY_LATEST_WORKER_UPDATES, type LatestWorkerUpdates } from '../latestWorkerUpdates';
import { applySessionReturnedAnswerChanges, EMPTY_SESSION_RETURNED_ANSWERS, type SessionReturnedAnswersByRequest } from '../sessionReturnedAnswers';
import { projectReviewFollowUps, EMPTY_REVIEW_FOLLOW_UPS_BY_PARENT, type ReviewFollowUpsByParent } from '../reviewFollowUps';
import { hasExecutionRunSignals } from '@/sync/domains/session/participants/deriveExecutionRunPollingRefreshKey';
import { hasRunningToolCall } from '@/sync/domains/session/changes/derivation/runningToolCalls';
import { applySessionUserMessageHistory, removeSessionUserMessageHistory, EMPTY_SESSION_USER_MESSAGE_HISTORY, type SessionUserMessageHistory } from '../sessionUserMessageHistory';

export type SessionMessages = {
    messageIdsOldestFirst: string[];
    messagesById: Record<string, Message>;
    /** Device-local playback fact; published and retired with this transcript, never persisted. */
    voiceInterruptedEntryIds?: ReadonlySet<string>;
    /** Internal derived projection; replaced/retired with this transcript, never persisted. */
    latestWorkerUpdates?: LatestWorkerUpdates;
    /** Exact-request presentation index, derived once per transcript commit and never persisted. */
    returnedAnswersByRequest?: SessionReturnedAnswersByRequest;
    reviewFollowUpsByParent?: ReviewFollowUpsByParent;
    /** Transient kind index; plain text arrivals do not republish execution-run support. */
    executionRunSignalMessageIds?: ReadonlySet<string>;
    /** Transient index of root rows with a running tool call (live file writes); text deltas never republish it. */
    runningToolCallMessageIds?: ReadonlySet<string>;
    /** Transient membership of user prompts with stored Workflow invocation provenance. */
    workflowPromptMessageIds?: ReadonlySet<string>;
    /** Sparse Ready and event rows backing the transcript emphasis projection. */
    eventEmphasis?: TranscriptEventEmphasisIndex;
    messageRevisionsById?: Record<string, number>;
    // Back-compat alias for older call sites (do not use in new code).
    messagesMap: Record<string, Message>;
    /**
     * IMPORTANT ARCHITECTURE NOTE:
     * `messagesById` is an immutable snapshot with structurally shared rows.
     * `messageRevisionsById` remains an internal, in-place revision index.
     * - Prefer id-based subscriptions (`useMessage(sessionId, messageId)`) or
     *   selectors keyed on stable primitives (ids/version counters).
     */
    /**
     * Incrementally-maintained transcript aggregates backing the session-list
     * renderable refresh (O(changed) per apply instead of a full transcript
     * walk). Mutated in place like `reducerState`; `undefined` when
     * invalidated — rebuilt lazily at the next renderable refresh.
     */
    renderableAggregate?: TranscriptRenderableAggregate;
    reducerState: ReducerState;
    /**
     * `reducerState` is mutated in-place for performance.
     * Use this version counter to subscribe to reducer-only changes.
     */
    reducerVersion?: number;
    latestThinkingMessageId: string | null;
    latestThinkingMessageActivityAtMs: number | null;
    latestReadyEventSeq?: number | null;
    latestNonRenderableMessageSeq?: number | null;
    latestReadyEventAt?: number | null;
    messagesVersion: number;
    /** List structure excludes assistant text/tick updates, which live in row subscriptions. */
    transcriptStructureVersion?: number;
    subagentSourceVersion?: number;
    lastAppliedAgentStateVersion?: number | null;
    isLoaded: boolean;
};

type ApplyMessagesOptions = Readonly<{
    replaceExisting?: boolean;
    metadataUpdates?: readonly TranscriptMessageMetadataUpdate[];
    /** Activity delivered with this committed transcript batch. Publish it with the cursor advance. */
    sessionActivity?: Pick<Session, 'seq' | 'updatedAt' | 'meaningfulActivityAt' | 'latestTurnStatus'
        | 'latestTurnStatusObservedAt' | 'latestReadyEventSeq' | 'latestReadyEventAt' | 'lastViewedSessionSeq' | 'unreadSince'>;
}>;

export type MessagesDomain = {
    sessionMessages: Record<string, SessionMessages>;
    /** Ephemeral tool/transcript-lifecycle invalidation; assistant text does not move attention. */
    sessionMessageToolVersion: number;
    sessionUserMessageHistory: SessionUserMessageHistory;
    /** Transient materialized coverage, including final pages with no renderable messages. */
    sessionMessagesHistoryStartLoaded: Record<string, true>;
    markSessionMessagesHistoryStartLoaded: (sessionId: string) => void;
    isMutableToolCall: (sessionId: string, callId: string) => boolean;
    applyMessages: (
        sessionId: string,
        messages: NormalizedMessage[],
        options?: ApplyMessagesOptions,
    ) => {
        changed: string[];
        hasReadyEvent: boolean;
        latestReadyEventSeq?: number;
        latestReadyEventAt?: number;
    };
    replaceSessionMessages: (sessionId: string, messages: NormalizedMessage[]) => {
        changed: string[];
        hasReadyEvent: boolean;
        latestReadyEventSeq?: number;
        latestReadyEventAt?: number;
    };
    applyMessagesLoaded: (sessionId: string) => void;
    evictSessionMessages: (sessionId: string) => void;
    resetSessionMessages: (sessionId: string) => void;
};

type MessagesDomainDependencies = {
    sessions: Record<string, Session>;
    sessionLocalStateScope?: ServerAccountScope | null;
    sessionListRowsByServerId: Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>;
    ordinarySessionListMembershipByServerId?: Readonly<Record<string, readonly string[] | undefined>>;
    sessionListIndexByServerId: Readonly<Record<string, import('../../domains/sessionList/sessionListIndex').SessionListIndexItem[] | null | undefined>>;
    sessionListRenderableDelta: import('./sessionListIndexFinalization').SessionListRenderableDelta;
    machines: Record<string, import('../../domains/state/storageTypes').Machine>;
    machineDisplayById: Record<string, import('../../domains/machines/machineDisplayRenderable').MachineDisplayRenderable>;
    profile: { id?: string | null } | null;
    settings: {
        sessionListLayoutV1?: 'projects' | 'recent_activity';
    };
    getProjectForSession?: (sessionId: string) => import('../../runtime/orchestration/projectManager').Project | null;
    sessionPending: Record<string, SessionPending>;
};

function mergeLatestNumber(existing: number | null | undefined, incoming: number | null | undefined): number | null {
    if (typeof incoming !== 'number' || !Number.isFinite(incoming)) {
        return typeof existing === 'number' && Number.isFinite(existing) ? Math.trunc(existing) : null;
    }
    const normalizedIncoming = Math.trunc(incoming);
    return typeof existing === 'number' && Number.isFinite(existing)
        ? Math.max(Math.trunc(existing), normalizedIncoming)
        : normalizedIncoming;
}

function contributesExecutionRunSignal(message: Message): boolean {
    return message.kind === 'tool-call' && hasExecutionRunSignals([message]);
}

function applyExecutionRunSignalChanges(
    previous: ReadonlySet<string> | undefined,
    messages: Readonly<Record<string, Message>>,
    changed: readonly Message[],
): ReadonlySet<string> {
    return applyMessageMembershipChanges(previous, messages, changed, contributesExecutionRunSignal);
}

function applyRunningToolCallChanges(
    previous: ReadonlySet<string> | undefined,
    messages: Readonly<Record<string, Message>>,
    changed: readonly Message[],
    removedRootMessageIds?: readonly string[],
): ReadonlySet<string> {
    return applyMessageMembershipChanges(previous, messages, changed, hasRunningToolCall, removedRootMessageIds);
}

function applyWorkflowPromptChanges(
    previous: ReadonlySet<string> | undefined,
    messages: Readonly<Record<string, Message>>,
    changed: readonly Message[],
): ReadonlySet<string> {
    return applyMessageMembershipChanges(previous, messages, changed, message => readWorkflowTurnProvenance(message) !== null);
}

function applyMessageMembershipChanges(
    previous: ReadonlySet<string> | undefined,
    messages: Readonly<Record<string, Message>>,
    changed: readonly Message[],
    contributesMessage: (message: Message) => boolean,
    removedRootMessageIds?: readonly string[],
): ReadonlySet<string> {
    if (previous === undefined) {
        return new Set(Object.values(messages).filter(contributesMessage).map(message => message.id));
    }
    // Membership stays O(changed), even with many historical tools.
    // The reducer may mutate a retained ToolCall, so its previous object is not
    // the authority for whether this message used to contribute.
    let updated: Set<string> | undefined;
    for (const id of removedRootMessageIds ?? []) {
        if (!previous.has(id)) continue;
        updated ??= new Set(previous);
        updated.delete(id);
    }
    for (const message of changed) {
        const present = (updated ?? previous).has(message.id);
        const contributes = contributesMessage(message);
        if (present === contributes) continue;
        updated ??= new Set(previous);
        if (contributes) updated.add(message.id);
        else updated.delete(message.id);
    }
    return updated ?? previous;
}

function coerceSessionMessages(input: unknown): SessionMessages {
    const raw = typeof input === 'object' && input !== null && !Array.isArray(input)
        ? input as Record<string, unknown>
        : {};
    const reducerState: ReducerState = raw?.reducerState ? (raw.reducerState as ReducerState) : createReducer();

    const messagesById: Record<string, Message> =
        raw?.messagesById && typeof raw.messagesById === 'object'
            ? (raw.messagesById as Record<string, Message>)
            : (raw?.messagesMap && typeof raw.messagesMap === 'object'
                ? (raw.messagesMap as Record<string, Message>)
                : {});
    // In-place mutation contract (see SessionMessages): reuse the record.
    const messageRevisionsById: Record<string, number> =
        raw?.messageRevisionsById && typeof raw.messageRevisionsById === 'object'
            ? (raw.messageRevisionsById as Record<string, number>)
            : {};
    const renderableAggregate: TranscriptRenderableAggregate | undefined =
        isTranscriptRenderableAggregate(raw?.renderableAggregate)
            ? raw.renderableAggregate
            : undefined;

    const messageIdsOldestFirst: string[] = Array.isArray(raw?.messageIdsOldestFirst)
        ? (raw.messageIdsOldestFirst as string[])
        : (() => {
            const fromMessages: Message[] | null = Array.isArray(raw?.messages) ? (raw.messages as Message[]) : null;
            const list = fromMessages ?? Object.values(messagesById);
            return sortTranscriptMessagesOldestFirst(list).map((m) => m.id);
        })();

    const latestThinkingMessageId: string | null =
        typeof raw?.latestThinkingMessageId === 'string' || raw?.latestThinkingMessageId === null
            ? raw.latestThinkingMessageId
            : findLatestThinkingMessageId({ idsOldestFirst: messageIdsOldestFirst, messagesById });

    const latestThinkingMessageActivityAtMs: number | null =
        typeof raw?.latestThinkingMessageActivityAtMs === 'number' && Number.isFinite(raw.latestThinkingMessageActivityAtMs)
            ? Math.trunc(raw.latestThinkingMessageActivityAtMs)
            : null;
    const latestReadyEventSeq: number | null =
        typeof raw?.latestReadyEventSeq === 'number' && Number.isFinite(raw.latestReadyEventSeq)
            ? Math.trunc(raw.latestReadyEventSeq)
            : null;
    const latestReadyEventAt: number | null =
        typeof raw?.latestReadyEventAt === 'number' && Number.isFinite(raw.latestReadyEventAt)
            ? raw.latestReadyEventAt
            : null;

    const messagesVersion: number =
        typeof raw?.messagesVersion === 'number' && Number.isFinite(raw.messagesVersion)
            ? Math.trunc(raw.messagesVersion)
            : 0;
    const subagentSourceVersion: number =
        typeof raw?.subagentSourceVersion === 'number' && Number.isFinite(raw.subagentSourceVersion)
            ? Math.trunc(raw.subagentSourceVersion)
            : messagesVersion;

    const lastAppliedAgentStateVersion: number | null =
        typeof raw?.lastAppliedAgentStateVersion === 'number' && Number.isFinite(raw.lastAppliedAgentStateVersion)
            ? Math.trunc(raw.lastAppliedAgentStateVersion)
            : null;

    const isLoaded = raw?.isLoaded === true;

    const normalized: SessionMessages = {
        messageIdsOldestFirst,
        messagesById,
        latestWorkerUpdates: raw.latestWorkerUpdates as LatestWorkerUpdates | undefined,
        returnedAnswersByRequest: raw.returnedAnswersByRequest as SessionReturnedAnswersByRequest | undefined,
        reviewFollowUpsByParent: raw.reviewFollowUpsByParent as ReviewFollowUpsByParent | undefined,
        executionRunSignalMessageIds: raw.executionRunSignalMessageIds as ReadonlySet<string> | undefined,
        runningToolCallMessageIds: raw.runningToolCallMessageIds as ReadonlySet<string> | undefined,
        workflowPromptMessageIds: raw.workflowPromptMessageIds as ReadonlySet<string> | undefined,
        eventEmphasis: raw.eventEmphasis as TranscriptEventEmphasisIndex | undefined,
        messageRevisionsById,
        messagesMap: messagesById,
        renderableAggregate,
        reducerState,
        latestThinkingMessageId,
        latestThinkingMessageActivityAtMs,
        latestReadyEventSeq,
        latestNonRenderableMessageSeq: normalizeTranscriptSeq(raw?.latestNonRenderableMessageSeq),
        latestReadyEventAt,
        messagesVersion,
        transcriptStructureVersion: typeof raw.transcriptStructureVersion === 'number'
            ? raw.transcriptStructureVersion : messagesVersion,
        subagentSourceVersion,
        lastAppliedAgentStateVersion,
        isLoaded,
    };
    // Already-normalized transcripts retain their subscription identity when
    // a refreshed Session snapshot has no message or reducer changes.
    return Object.entries(normalized).every(([key, value]) => raw[key] === value)
        ? input as SessionMessages
        : normalized;
}

/**
 * A streamed agent text delta: only the text and its stream tick moved, so readers of the transcript's
 * structure (`transcriptStructureVersion`) are not notified. The one classifier for text-only changes.
 */
export function isTranscriptTextOnlyChange(previous: Message, next: Message): boolean {
    return previous !== next && !transcriptStructureChanged(previous, next);
}

function hasNonBlankAgentText(text: unknown): boolean {
    if (typeof text !== 'string' || text.length === 0) return false;
    const first = text.charCodeAt(0);
    if (first > 32 && first < 127) return true;
    return text.trim().length > 0;
}

function transcriptStructureChanged(previous: Message | undefined, next: Message): boolean {
    if (previous === next) return false;
    if (previous?.kind !== 'agent-text' || next.kind !== 'agent-text') return true;
    if (hasNonBlankAgentText(previous.text) !== hasNonBlankAgentText(next.text)) return true;
    const project = (message: Extract<Message, { kind: 'agent-text' }>) => {
        const { text: _text, sourceUpdatedAt: _sourceUpdatedAt, meta, ...structure } = message;
        const segment = meta?.happierStreamSegmentV1;
        if (!segment || typeof segment !== 'object' || Array.isArray(segment)) return { ...structure, meta };
        const { updatedAtMs: _tick, ...segmentStructure } = segment;
        return { ...structure, meta: { ...meta, happierStreamSegmentV1: segmentStructure } };
    };
    return !areSessionValuesDeepEqual(project(previous), project(next));
}

function inferLatestUserPermissionModeFromChangedMessages(
    messages: ReadonlyArray<Message>,
): { mode: PermissionMode; updatedAt: number } | null {
    const inferred = inferLatestUserPermissionModeIntent(
        messages.filter((message) => !isRecoveredHistoryTranscriptObservation(message)),
    );
    return inferred ? { mode: inferred.permissionMode as PermissionMode, updatedAt: inferred.updatedAt } : null;
}

export function inferLatestUserPermissionModeFromMessages(
    messages: ReadonlyArray<Message>,
): { mode: PermissionMode; updatedAt: number } | null {
    return inferLatestUserPermissionModeFromChangedMessages(messages);
}

function findLatestThinkingMessageId(params: Readonly<{
    idsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
}>): string | null {
    for (let i = params.idsOldestFirst.length - 1; i >= 0; i -= 1) {
        const id = params.idsOldestFirst[i]!;
        const message = params.messagesById[id];
        if (!message) continue;
        if (isRecoveredHistoryTranscriptObservation(message)) continue;
        if (message.kind !== 'agent-text') continue;
        if (message.isThinking === true) return message.id;
    }
    return null;
}

function deriveLatestCommittedMessageSeq(messages: ReadonlyArray<Message>): number | null {
    let latest: number | null = null;
    for (const message of messages) {
        const seq = normalizeTranscriptSeq((message as { seq?: unknown }).seq);
        if (seq === null) continue;
        latest = latest === null ? seq : Math.max(latest, seq);
    }
    return latest;
}

function resolvePinRoleForMessage(message: Message): SessionMessagePinRole | null {
    if (message.kind === 'user-text') return 'user';
    if (message.kind === 'agent-text') return 'assistant';
    if (message.kind === 'tool-call') return 'tool';
    return null;
}

function isDebugMessageDecryptEnabled(): boolean {
    return isDebugFlagEnabled({
        globalKey: '__HAPPIER_DEBUG_MESSAGE_DECRYPT__',
        localStorageKey: 'happier.debug.messageDecrypt',
    });
}

function incomingMessagesCanAffectAgentStatePermissions(
    existingSession: SessionMessages,
    messages: readonly NormalizedMessage[],
): boolean {
    if (messages.length === 0) return false;
    if (existingSession.reducerState.orphanToolResults.size > 0) return true;
    const oldestId = existingSession.messageIdsOldestFirst[0];
    const oldestCreatedAt = oldestId ? existingSession.messagesById[oldestId]?.createdAt : undefined;
    const hasOldestCreatedAt = typeof oldestCreatedAt === 'number' && Number.isFinite(oldestCreatedAt);

    for (const message of messages) {
        if (!hasOldestCreatedAt) return true;
        if (
            !message.isSidechain
            && !message.sidechainId
            && typeof message.createdAt === 'number'
            && Number.isFinite(message.createdAt)
            && message.createdAt < oldestCreatedAt
        ) {
            return true;
        }
        if (message.role === 'agent' && Array.isArray(message.content)) {
            for (const block of message.content) {
                if (block && (block.type === 'tool-call' || block.type === 'tool-result')) {
                    return true;
                }
            }
        }
    }
    return false;
}

function buildPinRouteHydrationFacts(messages: ReadonlyArray<Message>): readonly SessionMessagePinRouteHydrationFact[] {
    const facts: SessionMessagePinRouteHydrationFact[] = [];
    for (const message of messages) {
        const role = resolvePinRoleForMessage(message);
        if (!role) continue;
        const seq = normalizeTranscriptSeq((message as { seq?: unknown }).seq);
        // Ephemeral streaming chunks (seq === 0) and uncommitted local rows (seq === null) cannot
        // upgrade any persisted pin route id to a committed server row; skip them to
        // avoid per-chunk persistence reads.
        if (seq === null || seq <= 0) continue;
        const routeMessageId = buildMessageRouteId(message);
        const candidateLocalId = (message as { localId?: unknown }).localId;
        const localId = typeof candidateLocalId === 'string' && candidateLocalId.trim().length > 0
            ? candidateLocalId
            : '';
        const previousRouteMessageIds = localId ? [`local:${localId}`] : [];
        facts.push({
            seq,
            transcriptBlockIndex: (message as { transcriptBlockIndex?: number | null }).transcriptBlockIndex ?? null,
            routeMessageId,
            previousRouteMessageIds,
            role,
        });
    }
    return facts;
}

export function applyAgentStateUpdateToSessionMessages(params: Readonly<{
    existing: SessionMessages;
    agentState: Session['agentState'] | null;
    requestCoverage?: AgentStateRequestCoverageOptions;
    mainHistoryStartLoaded?: boolean;
}>): {
    sessionMessages: SessionMessages;
    messageChanges: readonly SessionMessageChange[];
    sessionLatestUsage?: Session['latestUsage'];
} {
    const existing = coerceSessionMessages(params.existing);
    const reducerResult = reducer(existing.reducerState, [], params.agentState, undefined, {
        mainHistoryStartLoaded: params.mainHistoryStartLoaded,
        requestCoverage: params.requestCoverage,
    });
    const processedMessages = reducerResult.messages;

    const messageRevisionsById = existing.messageRevisionsById ?? {};
    const previousMessages = new Map(processedMessages.map((message) => [message.id, existing.messagesById[message.id]]));
    const messageChanges = processedMessages.map(message => ({ previous: previousMessages.get(message.id) ?? null, next: message }));
    const didStructureChange = processedMessages.some(message => transcriptStructureChanged(previousMessages.get(message.id), message))
        || reducerResult.reducerStateChanged === true;
    const orderedTranscript = applyReducedMessages(existing, processedMessages);
    const messagesById = orderedTranscript.messagesById;
    const nextIds = orderedTranscript.messageIdsOldestFirst;

    let latestThinkingMessageId = existing.latestThinkingMessageId;
    let shouldRecomputeLatestThinking = false;
    let didSeeThinkingTextChange = false;
    let latestThinkingMessageActivityAtMs = existing.latestThinkingMessageActivityAtMs ?? null;
    let didSubagentSourceChange = false;

    for (const message of processedMessages) {
        const prev = previousMessages.get(message.id);
        if ((prev && shouldIncludeSubagentSourceMessage(prev)) || shouldIncludeSubagentSourceMessage(message)) {
            didSubagentSourceChange = true;
        }

        if (message.kind === 'agent-text' && message.isThinking === true) {
            const prevText = prev && prev.kind === 'agent-text' ? prev.text : null;
            if (!prev || prev.kind !== 'agent-text' || prev.isThinking !== true || prevText !== message.text) {
                didSeeThinkingTextChange = true;
            }
        }

        messageRevisionsById[message.id] = (messageRevisionsById[message.id] ?? 0) + 1;

        if (message.kind === 'agent-text' && message.isThinking === true) {
            if (latestThinkingMessageId == null) {
                latestThinkingMessageId = message.id;
            } else {
                const curr = messagesById[latestThinkingMessageId];
                if (!curr || compareTranscriptMessagesOldestFirst(curr, message) < 0) {
                    latestThinkingMessageId = message.id;
                }
            }
        } else if (latestThinkingMessageId === message.id) {
            shouldRecomputeLatestThinking = true;
        }
    }

    if (shouldRecomputeLatestThinking) {
        latestThinkingMessageId = findLatestThinkingMessageId({ idsOldestFirst: nextIds, messagesById });
    }

    if (latestThinkingMessageId == null) {
        latestThinkingMessageActivityAtMs = null;
    } else if (didSeeThinkingTextChange) {
        latestThinkingMessageActivityAtMs = Date.now();
    }

    const latestUsage = existing.reducerState.latestUsage
        ? { ...existing.reducerState.latestUsage }
        : undefined;

    const didMessageChange = processedMessages.length > 0 || reducerResult.reducerStateChanged === true;
    const didThinkingMetadataChange =
        latestThinkingMessageId !== existing.latestThinkingMessageId
        || latestThinkingMessageActivityAtMs !== (existing.latestThinkingMessageActivityAtMs ?? null);
    const needsLatestWorkerUpdates = existing.latestWorkerUpdates === undefined;
    const needsReturnedAnswers = existing.returnedAnswersByRequest === undefined;
    const needsMessageMembershipIndexes = existing.reviewFollowUpsByParent === undefined || existing.executionRunSignalMessageIds === undefined
        || existing.runningToolCallMessageIds === undefined
        || existing.workflowPromptMessageIds === undefined || existing.eventEmphasis === undefined;

    if (!didMessageChange && !didThinkingMetadataChange && !needsLatestWorkerUpdates && !needsReturnedAnswers && !needsMessageMembershipIndexes) {
        return {
            sessionMessages: existing,
            messageChanges,
            sessionLatestUsage: latestUsage,
        };
    }

    return {
        messageChanges,
        sessionMessages: {
            ...existing,
            messageIdsOldestFirst: nextIds,
            messagesById,
            latestWorkerUpdates: applyLatestWorkerUpdateChanges({ previous: existing.latestWorkerUpdates,
                messages: messagesById, changed: processedMessages, previousById: previousMessages }),
            returnedAnswersByRequest: applySessionReturnedAnswerChanges({ previous: existing.returnedAnswersByRequest,
                messages: messagesById, changes: messageChanges }),
            reviewFollowUpsByParent: projectReviewFollowUps(existing.reviewFollowUpsByParent, messagesById, messageChanges),
            executionRunSignalMessageIds: applyExecutionRunSignalChanges(existing.executionRunSignalMessageIds, messagesById, processedMessages),
            runningToolCallMessageIds: applyRunningToolCallChanges(existing.runningToolCallMessageIds, messagesById, processedMessages),
            workflowPromptMessageIds: applyWorkflowPromptChanges(existing.workflowPromptMessageIds, messagesById, processedMessages),
            eventEmphasis: applyTranscriptEventEmphasisChanges(existing.eventEmphasis, messagesById, processedMessages),
            messageRevisionsById,
            messagesMap: messagesById,
            // This reconcile path bypasses the incremental aggregate
            // maintenance, so a stored aggregate must be rebuilt on next use.
            renderableAggregate: processedMessages.length > 0 ? undefined : existing.renderableAggregate,
            reducerState: existing.reducerState,
            reducerVersion: (existing.reducerVersion ?? 0) + 1,
            latestThinkingMessageId,
            latestThinkingMessageActivityAtMs,
            messagesVersion: existing.messagesVersion + (processedMessages.length > 0 || needsLatestWorkerUpdates ? 1 : 0),
            transcriptStructureVersion: (existing.transcriptStructureVersion ?? existing.messagesVersion) + (didStructureChange ? 1 : 0),
            subagentSourceVersion: (existing.subagentSourceVersion ?? existing.messagesVersion) + (didSubagentSourceChange ? 1 : 0),
            lastAppliedAgentStateVersion: existing.lastAppliedAgentStateVersion,
        },
        sessionLatestUsage: latestUsage,
    };
}

function createEmptySessionMessages(): SessionMessages {
    const messagesById: Record<string, Message> = {};
    return {
        messageIdsOldestFirst: [],
        messagesById,
        latestWorkerUpdates: EMPTY_LATEST_WORKER_UPDATES,
        returnedAnswersByRequest: EMPTY_SESSION_RETURNED_ANSWERS,
        reviewFollowUpsByParent: EMPTY_REVIEW_FOLLOW_UPS_BY_PARENT,
        executionRunSignalMessageIds: new Set(),
        runningToolCallMessageIds: new Set(),
        workflowPromptMessageIds: new Set(),
        eventEmphasis: EMPTY_TRANSCRIPT_EVENT_EMPHASIS_INDEX,
        messageRevisionsById: {},
        messagesMap: messagesById,
        reducerState: createReducer(),
        reducerVersion: 0,
        latestThinkingMessageId: null,
        latestThinkingMessageActivityAtMs: null,
        latestReadyEventSeq: null,
        latestNonRenderableMessageSeq: null,
        latestReadyEventAt: null,
        messagesVersion: 0,
        transcriptStructureVersion: 0,
        subagentSourceVersion: 0,
        lastAppliedAgentStateVersion: null,
        isLoaded: false,
    };
}

export function createMessagesDomain<S extends MessagesDomain & MessagesDomainDependencies>({
    set,
    get,
    sessionListWarmCache,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
    sessionListWarmCache?: SessionListIndexFinalizationWarmCache<S>;
}): MessagesDomain {
    return {
        sessionMessages: {},
        sessionMessageToolVersion: 0,
        sessionUserMessageHistory: EMPTY_SESSION_USER_MESSAGE_HISTORY,
        sessionMessagesHistoryStartLoaded: {},
        markSessionMessagesHistoryStartLoaded: (sessionId) => {
            let didChange = false;
            set((state) => {
                const previous = state.sessionMessagesHistoryStartLoaded ?? {};
                if (previous[sessionId] === true) return state;
                didChange = true;
                const existing = state.sessionMessages[sessionId];
                return {
                    ...state,
                    sessionMessagesHistoryStartLoaded: { ...previous, [sessionId]: true as const },
                    sessionMessageToolVersion: state.sessionMessageToolVersion + (existing ? 1 : 0),
                    // Coverage changed the permission projection even if AgentState did not.
                    sessionMessages: existing ? {
                        ...state.sessionMessages,
                        [sessionId]: { ...existing, lastAppliedAgentStateVersion: null },
                    } : state.sessionMessages,
                };
            });
            if (didChange && get().sessions[sessionId]?.agentState) get().applyMessages(sessionId, []);
        },
        isMutableToolCall: (sessionId: string, callId: string) => {
            const rawSessionMessages = get().sessionMessages[sessionId];
            if (!rawSessionMessages) {
                return true;
            }
            const sessionMessages = coerceSessionMessages(rawSessionMessages);
            const toolCall = sessionMessages.reducerState.toolIdToMessageId.get(callId);
            if (!toolCall) {
                return true;
            }
            const toolCallMessage = sessionMessages.messagesById[toolCall] ?? sessionMessages.messagesMap[toolCall];
            if (!toolCallMessage || toolCallMessage.kind !== 'tool-call') {
                return true;
            }
            return toolCallMessage.tool?.name ? isToolPotentiallyMutableForScm(toolCallMessage.tool.name, toolCallMessage.tool.input) : true;
        },
        applyMessages: (
            sessionId: string,
            messages: NormalizedMessage[],
            options?: ApplyMessagesOptions,
        ) => {
            const telemetryFields: Record<string, number> = { messages: messages.length };
            return syncPerformanceTelemetry.measure(
                'sync.store.messages.apply',
                telemetryFields,
                () => {
            let changed = new Set<string>();
            let hasReadyEvent = false;
            let latestReadyEventSeq: number | null = null;
            let latestReadyEventAt: number | null = null;
            let messageChanges: readonly SessionMessageChange[] = [];
            set((state) => {
                const DEBUG_MESSAGE_DECRYPT = isDebugMessageDecryptEnabled();

                // Resolve session messages state
                const existingSession = options?.replaceExisting === true
                    ? createEmptySessionMessages()
                    : coerceSessionMessages(state.sessionMessages[sessionId]);
                const needsLatestWorkerUpdates = state.sessionMessages[sessionId] !== undefined
                    && existingSession.latestWorkerUpdates === undefined;
                const needsReturnedAnswers = state.sessionMessages[sessionId] !== undefined
                    && existingSession.returnedAnswersByRequest === undefined;
                const needsMessageMembershipIndexes = state.sessionMessages[sessionId] !== undefined
                    && (existingSession.reviewFollowUpsByParent === undefined || existingSession.executionRunSignalMessageIds === undefined
                        || existingSession.runningToolCallMessageIds === undefined
                        || existingSession.workflowPromptMessageIds === undefined || existingSession.eventEmphasis === undefined);
                const needsUserMessageHistory = state.sessionMessages[sessionId] !== undefined
                    && state.sessionUserMessageHistory?.[sessionId] === undefined;

                // Get the session's agentState if available
                const session = state.sessions[sessionId];
                const agentState = session?.agentState;
                const agentStateVersion =
                    typeof session?.agentStateVersion === 'number' && Number.isFinite(session.agentStateVersion)
                        ? Math.trunc(session.agentStateVersion)
                        : null;
                const shouldApplyAgentState = agentState != null && !(messages.length === 0 && options?.metadataUpdates) && (
                    agentStateVersion === null
                    || existingSession.lastAppliedAgentStateVersion !== agentStateVersion
                    // Incoming tool history or earlier history pages can change how existing permission records resolve.
                    || ((agentState.requests != null || agentState.completedRequests != null)
                        && incomingMessagesCanAffectAgentStatePermissions(existingSession, messages))
                );
                telemetryFields.agentStateApplied = shouldApplyAgentState ? 1 : 0;
                if (messages.length === 0 && !options?.metadataUpdates?.length && !shouldApplyAgentState
                    && !needsLatestWorkerUpdates && !needsReturnedAnswers && !needsMessageMembershipIndexes && !needsUserMessageHistory && options?.replaceExisting !== true) {
                    telemetryFields.processed = 0;
                    telemetryFields.changed = 0;
                    telemetryFields.noop = 1;
                    telemetryFields.stateChanged = 0;
                    return state;
                }

                // Messages are already normalized, no need to process them again
                const normalizedMessages = messages;
                const didSeeThinkingUpdateFromInput = normalizedMessages.some((m) => {
                    if (isRecoveredHistoryTranscriptObservation(m)) return false;
                    if (!m || (m as any).role !== 'agent') return false;
                    const content = (m as any).content;
                    if (!Array.isArray(content)) return false;
                    return content.some((c) => c && (c as any).type === 'thinking');
                });

                // Run reducer with agentState
                const reducerResult = syncPerformanceTelemetry.measure(
                    'sync.store.messages.reducer',
                    {
                        messages: normalizedMessages.length,
                        agentStateApplied: shouldApplyAgentState ? 1 : 0,
                    },
                    () => reducer(
                        existingSession.reducerState,
                        normalizedMessages,
                        shouldApplyAgentState ? agentState : null,
                        options?.metadataUpdates,
                        {
                            mainHistoryStartLoaded: state.sessionMessagesHistoryStartLoaded?.[sessionId] === true,
                            requestCoverage: shouldApplyAgentState ? readSessionRequestCoverage(session ?? {}) : undefined,
                        },
                    ),
                );
                const { messages: processedMessages, removedRootMessageIds } = reducerResult;
                const didRemoveRoot = (removedRootMessageIds?.length ?? 0) > 0;
                telemetryFields.processed = processedMessages.length;
                telemetryFields.reducerStateChanged = reducerResult.reducerStateChanged === true ? 1 : 0;
                if (processedMessages.length > 0) {
                    const pinRouteHydrationFacts = buildPinRouteHydrationFacts(processedMessages);
                    if (pinRouteHydrationFacts.length > 0) {
                        reconcilePersistedSessionMessagePinRouteIds(
                            sessionId,
                            pinRouteHydrationFacts,
                            state.sessionLocalStateScope ?? null,
                        );
                    }
                }
                for (let message of processedMessages) {
                    changed.add(message.id);
                }
                if (reducerResult.hasReadyEvent) {
                    hasReadyEvent = true;
                    latestReadyEventSeq = mergeLatestNumber(latestReadyEventSeq, reducerResult.latestReadyEventSeq ?? null);
                    latestReadyEventAt = mergeLatestNumber(latestReadyEventAt, reducerResult.latestReadyEventAt ?? null);
                }

                if (DEBUG_MESSAGE_DECRYPT) {
                    const byKind: Record<string, number> = {};
                    for (const m of processedMessages) {
                        byKind[m.kind] = (byKind[m.kind] ?? 0) + 1;
                    }
                    const sample = processedMessages.slice(0, 8).map((m) => ({
                        id: m.id,
                        kind: m.kind,
                        seq: normalizeTranscriptSeq((m as any).seq),
                        createdAt: m.createdAt,
                    }));
                    // eslint-disable-next-line no-console
                    console.log(
                        `[debug] applyMessages ${sessionId}: `
                            + `normalized=${normalizedMessages.length} `
                            + `reducerOut=${processedMessages.length} `
                            + `kinds=${Object.entries(byKind).map(([k, v]) => `${k}:${v}`).join(',') || 'none'}`,
                        { sample }
                    );
                }

                const messageRevisionsById = existingSession.messageRevisionsById ?? {};
                const previousMessages = new Map(processedMessages.map((message) => [message.id, existingSession.messagesById[message.id]]));
                const reducedMessageChanges = processedMessages.map(message => ({ previous: previousMessages.get(message.id) ?? null, next: message }));
                // A fresh reducer is published by the replacement subscription. Ordinary
                // updates carry only their changed rows, after the store commit below.
                if (state.sessionMessages[sessionId] && options?.replaceExisting !== true) {
                    messageChanges = reducedMessageChanges;
                }
                const didStructureChange = didRemoveRoot || processedMessages.some(message => transcriptStructureChanged(previousMessages.get(message.id), message))
                    || reducerResult.reducerStateChanged === true;
                const orderedTranscript = syncPerformanceTelemetry.measure(
                    'sync.store.messages.index',
                    { processed: processedMessages.length },
                    () => applyReducedMessages(existingSession, processedMessages, removedRootMessageIds),
                );
                const messagesById = orderedTranscript.messagesById;
                const nextIds = orderedTranscript.messageIdsOldestFirst;
                telemetryFields.idsChanged = nextIds !== existingSession.messageIdsOldestFirst ? 1 : 0;

                let latestThinkingMessageId = existingSession.latestThinkingMessageId;
                let shouldRecomputeLatestThinking = false;
                let didSeeThinkingTextChange = false;
                let latestThinkingMessageActivityAtMs = existingSession.latestThinkingMessageActivityAtMs ?? null;
                let didSubagentSourceChange = false;
                // Incremental transcript aggregates (O(changed) instead of a
                // full transcript walk per apply). Invalidated when a change
                // is non-monotone; rebuilt lazily at the renderable refresh.
                let renderableAggregate = didRemoveRoot ? undefined : existingSession.renderableAggregate;
                for (const id of removedRootMessageIds ?? []) delete messageRevisionsById[id];

                for (const message of processedMessages) {
                    const prev = previousMessages.get(message.id);
                    if (renderableAggregate) {
                        const appliedToAggregate = applyMessageChangeToTranscriptRenderableAggregate({
                            aggregate: renderableAggregate,
                            previous: prev ?? null,
                            next: message,
                        });
                        if (!appliedToAggregate) {
                            renderableAggregate = undefined;
                        }
                    }
                    if ((prev && shouldIncludeSubagentSourceMessage(prev)) || shouldIncludeSubagentSourceMessage(message)) {
                        didSubagentSourceChange = true;
                    }

                    if (
                        !isRecoveredHistoryTranscriptObservation(message)
                        && message.kind === 'agent-text'
                        && message.isThinking === true
                    ) {
                        const prevText = prev && prev.kind === 'agent-text' ? prev.text : null;
                        if (!prev || prev.kind !== 'agent-text' || prev.isThinking !== true || prevText !== message.text) {
                            didSeeThinkingTextChange = true;
                        }
                    }

                    messageRevisionsById[message.id] = (messageRevisionsById[message.id] ?? 0) + 1;

                    if (
                        !isRecoveredHistoryTranscriptObservation(message)
                        && message.kind === 'agent-text'
                        && message.isThinking === true
                    ) {
                        if (latestThinkingMessageId == null) {
                            latestThinkingMessageId = message.id;
                        } else {
                            const curr = messagesById[latestThinkingMessageId];
                            if (!curr || compareTranscriptMessagesOldestFirst(curr, message) < 0) {
                                latestThinkingMessageId = message.id;
                            }
                        }
                    } else if (latestThinkingMessageId === message.id) {
                        shouldRecomputeLatestThinking = true;
                    }
                }

                if (shouldRecomputeLatestThinking) {
                    latestThinkingMessageId = findLatestThinkingMessageId({ idsOldestFirst: nextIds, messagesById });
                }

                if (latestThinkingMessageId == null) {
                    latestThinkingMessageActivityAtMs = null;
                } else if (didSeeThinkingUpdateFromInput || didSeeThinkingTextChange) {
                    latestThinkingMessageActivityAtMs = Date.now();
                }
                const didThinkingMetadataChange =
                    latestThinkingMessageId !== existingSession.latestThinkingMessageId
                    || latestThinkingMessageActivityAtMs !== (existingSession.latestThinkingMessageActivityAtMs ?? null);
                telemetryFields.thinkingMetadataChanged = didThinkingMetadataChange ? 1 : 0;

                const inferred = inferLatestUserPermissionModeFromChangedMessages(processedMessages);
                const inferredPermissionMode = inferred?.mode ?? null;
                const inferredPermissionModeAt = inferred?.updatedAt ?? null;

                // Under claim-until-accept, local optimistic pending projections can be cleared
                // by a committed same-localId user message. Server-owned pending rows remain
                // visible until the server pending state resolves them.
                let updatedSessionPending = state.sessionPending;
                const pendingState = state.sessionPending[sessionId];
                if (pendingState && pendingState.messages.length > 0) {
                    const localIdsToClear = new Set<string>();
                    for (const m of processedMessages) {
                        if (
                            !isRecoveredHistoryTranscriptObservation(m)
                            && m.kind === 'user-text'
                            && m.localId
                        ) {
                            localIdsToClear.add(m.localId);
                        }
                    }
                    if (localIdsToClear.size > 0) {
                        const filtered = pendingState.messages.filter((p) => (
                            !p.localId
                            || !localIdsToClear.has(p.localId)
                            || shouldPreservePendingProjectionAfterCommittedUserLocalId(p)
                        ));
                        if (filtered.length !== pendingState.messages.length) {
                            updatedSessionPending = {
                                ...state.sessionPending,
                                [sessionId]: {
                                    ...pendingState,
                                    messages: filtered
                                }
                            };
                        }
                    }
                }

                // Update session with todos and latestUsage
                // IMPORTANT: We extract latestUsage from the mutable reducerState and copy it to the Session object
                // This ensures latestUsage is available immediately on load, even before messages are fully loaded
                let updatedSessions = state.sessions;
                let updatedSessionListRowsByServerId = state.sessionListRowsByServerId;
                let needsSessionListIndexRebuild = false;
                let didAnyImmediateWarmCacheRelevantRenderableChange = false;
                const latestCommittedMessageSeq = deriveLatestCommittedMessageSeq(processedMessages);
                const nextLatestReadyEventSeq = mergeLatestNumber(
                    existingSession.latestReadyEventSeq,
                    reducerResult.latestReadyEventSeq ?? null,
                );
                const nextLatestReadyEventAt = mergeLatestNumber(
                    existingSession.latestReadyEventAt,
                    reducerResult.latestReadyEventAt ?? null,
                );
                const nextLatestNonRenderableMessageSeq = mergeLatestNumber(
                    existingSession.latestNonRenderableMessageSeq,
                    reducerResult.latestNonRenderableMessageSeq ?? null,
                );
                const didReadyMetadataChange =
                    nextLatestReadyEventSeq !== existingSession.latestReadyEventSeq
                    || nextLatestReadyEventAt !== existingSession.latestReadyEventAt;
                const didSessionReadyMetadataChange = session != null && (
                    nextLatestReadyEventSeq !== session.latestReadyEventSeq
                    || nextLatestReadyEventAt !== session.latestReadyEventAt
                );
                const currentSessionSeq = normalizeTranscriptSeq(session?.seq) ?? 0;
                const shouldAdvanceSessionSeq =
                    session != null
                    && latestCommittedMessageSeq !== null
                    && latestCommittedMessageSeq > currentSessionSeq;
                const sessionActivity = options?.sessionActivity;
                const shouldApplySessionActivity = session != null && sessionActivity != null
                    && sessionActivity.seq === (shouldAdvanceSessionSeq ? latestCommittedMessageSeq : currentSessionSeq);
                // Only produce a new Session identity when a session-visible
                // value actually changed. The reducer retains `latestUsage`
                // across applies, so check its value before publishing the Session.
                const reducerLatestUsage = existingSession.reducerState.latestUsage ?? null;
                const didLatestUsageChange =
                    session != null
                    && reducerLatestUsage !== null
                    && !areSessionValuesDeepEqual(session.latestUsage ?? null, reducerLatestUsage);
                const didApplyNewAgentStateVersion =
                    shouldApplyAgentState
                    && agentStateVersion !== null
                    && existingSession.lastAppliedAgentStateVersion !== agentStateVersion;

                const canInferPermissionMode = Boolean(
                    session &&
                    inferredPermissionMode &&
                    inferredPermissionModeAt &&
                    // If the session has a canonical permission mode in metadata, that is the source of truth.
                    // Message-level permissionMode is per-turn and must not rewrite the session's stored mode.
                    !readPermissionModeIntentFromMetadata((readSessionOwnerMetadataView(session) ?? {}) as any) &&
                    // NOTE: inferredPermissionModeAt comes from message.createdAt (server timestamp for remote messages,
                    // and best-effort server-aligned timestamp for locally-created optimistic messages).
                    // permissionModeUpdatedAt is stamped using nowServerMs() for clock-safe ordering across devices.
                    inferredPermissionModeAt > (session.permissionModeUpdatedAt ?? 0)
                );

                const shouldWritePermissionMode =
                    canInferPermissionMode &&
                    (session!.permissionMode ?? 'default') !== inferredPermissionMode;
                let nextSessionForRenderable = session ?? null;

                if (didLatestUsageChange || shouldWritePermissionMode || shouldAdvanceSessionSeq || shouldApplySessionActivity
                    || (session && didReadyMetadataChange && didSessionReadyMetadataChange)) {
                    const baseSession: Session = {
                        ...session,
                        ...(shouldApplySessionActivity && sessionActivity),
                        ...(shouldAdvanceSessionSeq && { seq: latestCommittedMessageSeq }),
                        ...(didReadyMetadataChange && didSessionReadyMetadataChange && {
                            latestReadyEventSeq: nextLatestReadyEventSeq,
                            latestReadyEventAt: nextLatestReadyEventAt,
                        }),
                        // Copy latestUsage from the mutable reducerState only when
                        // its value actually changed, so the Session identity (and
                        // every useSession subscriber) stays stable per tick.
                        ...(didLatestUsageChange && reducerLatestUsage
                            ? { latestUsage: { ...reducerLatestUsage } }
                            : {}),
                    };
                    const nextSession = shouldWritePermissionMode
                        ? mutateSessionPermissionModeField({
                            session: baseSession,
                            mode: inferredPermissionMode ?? 'default',
                            updatedAt: inferredPermissionModeAt ?? 0,
                        })
                        : baseSession;

                    updatedSessions = {
                        ...state.sessions,
                        [sessionId]: nextSession
                    };
                    nextSessionForRenderable = nextSession;

                    // Persist timestamped permission modes inferred from session messages so they load instantly on app restart.
                    if (shouldWritePermissionMode) {
                        const sessionLocalStateScope = state.sessionLocalStateScope ?? null;
                        persistSessionPermissionData(updatedSessions, sessionLocalStateScope, {
                            modes: loadSessionPermissionModes(sessionLocalStateScope),
                            updatedAts: loadSessionPermissionModeUpdatedAts(sessionLocalStateScope),
                        });
                    }
                }

                const isEphemeralExistingAgentTextOnlyUpdate =
                    !shouldAdvanceSessionSeq
                    && !didReadyMetadataChange
                    && !didApplyNewAgentStateVersion
                    && !didStructureChange
                    && nextSessionForRenderable === session
                    && processedMessages.length > 0
                    && processedMessages.every((message) => {
                        const seq = normalizeTranscriptSeq(message.seq);
                        return message.kind === 'agent-text'
                            && previousMessages.get(message.id)?.kind === 'agent-text'
                            && (seq === null || seq <= 0);
                    });
                const activeServerId = !isEphemeralExistingAgentTextOnlyUpdate
                    && Object.keys(state.sessionListRowsByServerId).length > 0
                    ? String(getActiveServerSnapshot().serverId ?? '').trim()
                    : '';
                const activeRows = activeServerId ? state.sessionListRowsByServerId[activeServerId] ?? {} : {};
                const previousRenderable = activeRows[sessionId];
                const shouldRefreshSessionListRenderable = Boolean(
                    previousRenderable
                    && nextSessionForRenderable
                    && (!nextSessionForRenderable.serverId
                        || areServerProfileIdentifiersEquivalent(nextSessionForRenderable.serverId, activeServerId))
                    && (
                        shouldAdvanceSessionSeq
                        || didReadyMetadataChange
                        || didApplyNewAgentStateVersion
                        || processedMessages.length > 0
                        || reducerResult.reducerStateChanged === true
                    ),
                );
                // The open chat reads the request states too, also for a Session without a list row.
                if (nextSessionForRenderable && (shouldRefreshSessionListRenderable || processedMessages.length > 0)) {
                    const renderableCompletedRequests =
                        readSessionPresentationCompletedRequests(nextSessionForRenderable);
                    const requestCoverage = readSessionRequestCoverage(nextSessionForRenderable);
                    const canReuseAggregate =
                        renderableAggregate != null
                        && canReuseTranscriptRenderableAggregateRequestStates(renderableAggregate, renderableCompletedRequests, requestCoverage);
                    telemetryFields.aggregateReused = canReuseAggregate ? 1 : 0;
                    if (!canReuseAggregate) {
                        // Cold start / fallback: one full transcript walk, then
                        // the aggregate is maintained incrementally.
                        const renderableMessages = nextIds
                            .map((id) => messagesById[id])
                            .filter((message): message is Message => Boolean(message));
                        renderableAggregate = buildTranscriptRenderableAggregate({
                            messages: renderableMessages,
                            completedRequests: renderableCompletedRequests,
                            requestCoverage,
                        });
                    }
                }
                if (previousRenderable && nextSessionForRenderable && shouldRefreshSessionListRenderable) {
                    // Quiet transcript arrivals advance the Session's transport cursor,
                    // but that cursor alone must not replace its visible list row.
                    const quietArrivals = processedMessages.length > 0 && processedMessages.every((message) => {
                        const impact = messageAttentionImpact(message);
                        return !impact.affectsUnread && !impact.affectsMeaningfulActivity;
                    });
                    const nextRenderable = buildSessionListRenderableFromSession(
                        quietArrivals ? { ...nextSessionForRenderable, seq: previousRenderable.seq } : nextSessionForRenderable,
                        previousRenderable,
                        undefined,
                        renderableAggregate,
                    );
                    if (nextRenderable !== previousRenderable) {
                        const renderableChangeImpact = resolveSessionListRenderableChangeImpact(previousRenderable, nextRenderable, {
                            sessionListIndexSettings: {
                                layoutV1: state.settings.sessionListLayoutV1,
                            },
                        });
                        needsSessionListIndexRebuild = needsSessionListIndexRebuild || renderableChangeImpact.needsSessionListIndexRebuild;
                        didAnyImmediateWarmCacheRelevantRenderableChange =
                            didAnyImmediateWarmCacheRelevantRenderableChange
                            || renderableChangeImpact.didWarmCacheRelevantRenderableChange;
                        updatedSessionListRowsByServerId = {
                            ...state.sessionListRowsByServerId,
                            [activeServerId]: { ...activeRows, [sessionId]: nextRenderable },
                        };
                    }
                }

                const didSessionMessagesChange =
                    options?.replaceExisting === true
                    || didRemoveRoot
                    || processedMessages.length > 0
                    || reducerResult.reducerStateChanged === true
                    || didThinkingMetadataChange
                    || needsLatestWorkerUpdates
                    || needsReturnedAnswers
                    || needsMessageMembershipIndexes
                    || needsUserMessageHistory
                    || didReadyMetadataChange
                    || nextLatestNonRenderableMessageSeq !== (existingSession.latestNonRenderableMessageSeq ?? null)
                    || didApplyNewAgentStateVersion;
                telemetryFields.agentStateVersionChanged = didApplyNewAgentStateVersion ? 1 : 0;
                telemetryFields.messageStateChanged = didSessionMessagesChange ? 1 : 0;
                telemetryFields.sessionChanged = updatedSessions === state.sessions ? 0 : 1;
                telemetryFields.renderableChanged = updatedSessionListRowsByServerId === state.sessionListRowsByServerId ? 0 : 1;
                telemetryFields.pendingChanged = updatedSessionPending === state.sessionPending ? 0 : 1;
                if (
                    !didSessionMessagesChange
                    && updatedSessions === state.sessions
                    && updatedSessionListRowsByServerId === state.sessionListRowsByServerId
                    && updatedSessionPending === state.sessionPending
                ) {
                    telemetryFields.noop = 1;
                    telemetryFields.stateChanged = 0;
                    return state;
                }
                telemetryFields.noop = 0;
                telemetryFields.stateChanged = 1;

                let nextHistoryStartLoaded = state.sessionMessagesHistoryStartLoaded;
                if (options?.replaceExisting === true && nextHistoryStartLoaded?.[sessionId] === true) {
                    const { [sessionId]: _coverage, ...remainingHistoryStartLoaded } = nextHistoryStartLoaded;
                    nextHistoryStartLoaded = remainingHistoryStartLoaded;
                }
                const nextStateBase = {
                    ...state,
                    sessionMessageToolVersion: state.sessionMessageToolVersion + (options?.replaceExisting === true
                        || didRemoveRoot || hasSessionMessageToolChanges(reducedMessageChanges) ? 1 : 0),
                    sessionUserMessageHistory: applySessionUserMessageHistory(state.sessionUserMessageHistory, sessionId,
                        orderedTranscript, options?.replaceExisting === true ? null : reducedMessageChanges, updatedSessions[sessionId]?.ownerAccountId),
                    sessionMessagesHistoryStartLoaded: nextHistoryStartLoaded,
                    sessions: updatedSessions,
                    sessionListRowsByServerId: updatedSessionListRowsByServerId,
                    sessionMessages: {
                        ...state.sessionMessages,
                        [sessionId]: {
                            ...existingSession,
                            messageIdsOldestFirst: nextIds,
                            messagesById,
                            latestWorkerUpdates: applyLatestWorkerUpdateChanges({ previous: existingSession.latestWorkerUpdates,
                                messages: messagesById, changed: processedMessages, previousById: previousMessages }),
                            returnedAnswersByRequest: applySessionReturnedAnswerChanges({ previous: existingSession.returnedAnswersByRequest,
                                messages: messagesById, changes: reducedMessageChanges }),
                            reviewFollowUpsByParent: projectReviewFollowUps(existingSession.reviewFollowUpsByParent, messagesById, reducedMessageChanges),
                            executionRunSignalMessageIds: applyExecutionRunSignalChanges(existingSession.executionRunSignalMessageIds, messagesById, processedMessages),
                            runningToolCallMessageIds: applyRunningToolCallChanges(existingSession.runningToolCallMessageIds, messagesById, processedMessages, removedRootMessageIds),
                            workflowPromptMessageIds: applyWorkflowPromptChanges(existingSession.workflowPromptMessageIds, messagesById, processedMessages),
                            eventEmphasis: applyTranscriptEventEmphasisChanges(existingSession.eventEmphasis, messagesById, processedMessages),
                            messageRevisionsById,
                            messagesMap: messagesById,
                            renderableAggregate,
                            reducerState: existingSession.reducerState, // Explicitly include the mutated reducer state
                            reducerVersion: (existingSession.reducerVersion ?? 0) + 1,
                            latestThinkingMessageId,
                            latestThinkingMessageActivityAtMs,
                            latestReadyEventSeq: nextLatestReadyEventSeq,
                            latestNonRenderableMessageSeq: nextLatestNonRenderableMessageSeq,
                            latestReadyEventAt: nextLatestReadyEventAt,
                            // Replacements start a fresh reducer, but not a fresh subscription
                            // version: equal-width authority swaps must invalidate cached views.
                            messagesVersion: options?.replaceExisting === true
                                ? (state.sessionMessages[sessionId]?.messagesVersion ?? 0) + 1
                                : existingSession.messagesVersion + (didRemoveRoot || processedMessages.length > 0 || needsLatestWorkerUpdates ? 1 : 0),
                            transcriptStructureVersion: options?.replaceExisting === true
                                ? (state.sessionMessages[sessionId]?.transcriptStructureVersion ?? state.sessionMessages[sessionId]?.messagesVersion ?? 0) + 1
                                : (existingSession.transcriptStructureVersion ?? existingSession.messagesVersion) + (didStructureChange ? 1 : 0),
                            subagentSourceVersion: options?.replaceExisting === true
                                ? (state.sessionMessages[sessionId]?.subagentSourceVersion ?? state.sessionMessages[sessionId]?.messagesVersion ?? 0) + 1
                                : (existingSession.subagentSourceVersion ?? existingSession.messagesVersion) + (didSubagentSourceChange ? 1 : 0),
                            lastAppliedAgentStateVersion: shouldApplyAgentState
                                ? agentStateVersion
                                : existingSession.lastAppliedAgentStateVersion,
                            isLoaded: options?.replaceExisting === true || existingSession.isLoaded
                        }
                    },
                    sessionPending: updatedSessionPending
                };
                if (updatedSessionListRowsByServerId === state.sessionListRowsByServerId) {
                    return updatedSessions === state.sessions ? nextStateBase : {
                        ...nextStateBase,
                        sessionListRenderableDelta: buildNextSessionListRenderableDelta({
                            previous: state.sessionListRenderableDelta,
                            changedSessionIds: [], removedSessionIds: [], hydratedSessionIds: [sessionId],
                            rebuiltSessionListIndex: false, ordinaryMembershipChanges: [],
                        }),
                    };
                }
                return finalizeSessionListIndexUpdate(
                    state,
                    nextStateBase,
                    needsSessionListIndexRebuild,
                    didAnyImmediateWarmCacheRelevantRenderableChange,
                    false,
                    undefined,
                    sessionListWarmCache,
                    {
                        changedSessionIds: [sessionId],
                        removedSessionIds: [],
                    },
                );
            });

                publishSessionMessageChanges(sessionId, messageChanges);
                telemetryFields.changed = changed.size;
                return {
                    changed: Array.from(changed),
                    hasReadyEvent,
                    ...(latestReadyEventSeq !== null && { latestReadyEventSeq }),
                    ...(latestReadyEventAt !== null && { latestReadyEventAt }),
                };
                },
            );
        },
        replaceSessionMessages: (sessionId: string, messages: NormalizedMessage[]) => (
            get().applyMessages(sessionId, messages, {
                replaceExisting: true,
            })
        ),
        applyMessagesLoaded: (sessionId: string) => set((state) => {
            const rawExistingSession = state.sessionMessages[sessionId];
            if (rawExistingSession?.isLoaded === true && rawExistingSession.latestWorkerUpdates !== undefined
                && rawExistingSession.reviewFollowUpsByParent !== undefined
                && rawExistingSession.returnedAnswersByRequest !== undefined && rawExistingSession.executionRunSignalMessageIds !== undefined
                && rawExistingSession.runningToolCallMessageIds !== undefined && rawExistingSession.workflowPromptMessageIds !== undefined
                && rawExistingSession.eventEmphasis !== undefined
                && state.sessionUserMessageHistory?.[sessionId] !== undefined) {
                return state;
            }
            const existingSession = rawExistingSession ? coerceSessionMessages(rawExistingSession) : null;

            if (!existingSession) {
                // First time loading - check for AgentState
                const session = state.sessions[sessionId];
                const agentState = session?.agentState;

                // Create new reducer state
                const reducerState = createReducer();

                // Process AgentState if it exists
                const messagesById: Record<string, Message> = {};
                const messageRevisionsById: Record<string, number> = {};
                let messageIdsOldestFirst: string[] = [];
                let latestThinkingMessageId: string | null = null;
                let latestThinkingMessageActivityAtMs: number | null = null;
                let latestReadyEventSeq: number | null = null;
                let latestReadyEventAt: number | null = null;
                let messagesVersion = 0;
                let subagentSourceVersion = 0;

                if (agentState) {
                    // Process AgentState through reducer to get initial permission messages
                    const reducerResult = reducer(reducerState, [], agentState, undefined, {
                        mainHistoryStartLoaded: state.sessionMessagesHistoryStartLoaded?.[sessionId] === true,
                        requestCoverage: readSessionRequestCoverage(session ?? {}),
                    });
                    const processedMessages = reducerResult.messages;

                    for (const message of processedMessages) {
                        messagesById[message.id] = message;
                        messageRevisionsById[message.id] = 1;
                    }
                    messageIdsOldestFirst = sortTranscriptMessagesOldestFirst(Object.values(messagesById))
                        .map((m) => m.id);
                    latestThinkingMessageId = findLatestThinkingMessageId({ idsOldestFirst: messageIdsOldestFirst, messagesById });
                    latestThinkingMessageActivityAtMs = latestThinkingMessageId ? Date.now() : null;
                    if (processedMessages.length > 0) messagesVersion = 1;
                    if (processedMessages.some(shouldIncludeSubagentSourceMessage)) subagentSourceVersion = 1;
                }

                // Extract latestUsage from reducerState if available and update session
                let updatedSessions = state.sessions;
                if (session && reducerState.latestUsage) {
                    updatedSessions = {
                        ...state.sessions,
                        [sessionId]: {
                            ...session,
                            latestUsage: { ...reducerState.latestUsage }
                        }
                    };
                }

                return {
                    ...state,
                    sessionUserMessageHistory: applySessionUserMessageHistory(state.sessionUserMessageHistory, sessionId,
                        { messageIdsOldestFirst, messagesById }, null, updatedSessions[sessionId]?.ownerAccountId),
                    sessions: updatedSessions,
                    sessionListRenderableDelta: updatedSessions === state.sessions ? state.sessionListRenderableDelta
                        : buildNextSessionListRenderableDelta({
                            previous: state.sessionListRenderableDelta,
                            changedSessionIds: [], removedSessionIds: [], hydratedSessionIds: [sessionId],
                            rebuiltSessionListIndex: false, ordinaryMembershipChanges: [],
                        }),
                    sessionMessageToolVersion: state.sessionMessageToolVersion + 1,
                    sessionMessages: {
                        ...state.sessionMessages,
                        [sessionId]: {
                            reducerState,
                            reducerVersion: agentState ? 1 : 0,
                            messageIdsOldestFirst,
                            messagesById,
                            latestWorkerUpdates: applyLatestWorkerUpdateChanges({ previous: EMPTY_LATEST_WORKER_UPDATES,
                                messages: messagesById, changed: Object.values(messagesById) }),
                            returnedAnswersByRequest: applySessionReturnedAnswerChanges({ previous: undefined,
                                messages: messagesById, changes: [] }),
                            reviewFollowUpsByParent: projectReviewFollowUps(undefined, messagesById, []),
                            executionRunSignalMessageIds: applyExecutionRunSignalChanges(undefined, messagesById, []),
                            runningToolCallMessageIds: applyRunningToolCallChanges(undefined, messagesById, []),
                            workflowPromptMessageIds: applyWorkflowPromptChanges(undefined, messagesById, []),
                            eventEmphasis: applyTranscriptEventEmphasisChanges(undefined, messagesById, []),
                            messageRevisionsById,
                            messagesMap: messagesById,
                            latestThinkingMessageId,
                            latestThinkingMessageActivityAtMs,
                            latestReadyEventSeq,
                            latestReadyEventAt,
                            messagesVersion,
                            subagentSourceVersion,
                            lastAppliedAgentStateVersion:
                                typeof session?.agentStateVersion === 'number' && Number.isFinite(session.agentStateVersion)
                                    ? Math.trunc(session.agentStateVersion)
                                    : null,
                            isLoaded: true
                        } satisfies SessionMessages
                    }
                };
            }

            return {
                ...state,
                sessionUserMessageHistory: applySessionUserMessageHistory(state.sessionUserMessageHistory, sessionId, existingSession, [], state.sessions[sessionId]?.ownerAccountId),
                sessionMessageToolVersion: state.sessionMessageToolVersion + 1,
                sessionMessages: {
                    ...state.sessionMessages,
                    [sessionId]: {
                        ...existingSession,
                        latestWorkerUpdates: applyLatestWorkerUpdateChanges({ previous: existingSession.latestWorkerUpdates,
                            messages: existingSession.messagesById, changed: [] }),
                        returnedAnswersByRequest: applySessionReturnedAnswerChanges({ previous: existingSession.returnedAnswersByRequest,
                            messages: existingSession.messagesById, changes: [] }),
                        reviewFollowUpsByParent: projectReviewFollowUps(existingSession.reviewFollowUpsByParent, existingSession.messagesById, []),
                        executionRunSignalMessageIds: applyExecutionRunSignalChanges(existingSession.executionRunSignalMessageIds, existingSession.messagesById, []),
                        runningToolCallMessageIds: applyRunningToolCallChanges(existingSession.runningToolCallMessageIds, existingSession.messagesById, []),
                        workflowPromptMessageIds: applyWorkflowPromptChanges(existingSession.workflowPromptMessageIds, existingSession.messagesById, []),
                        eventEmphasis: applyTranscriptEventEmphasisChanges(existingSession.eventEmphasis, existingSession.messagesById, []),
                        messagesVersion: existingSession.messagesVersion + (existingSession.latestWorkerUpdates === undefined ? 1 : 0),
                        isLoaded: true
                    } satisfies SessionMessages
                }
            };
        }),
        evictSessionMessages: (sessionId: string) => set((state) => {
            const existingSession = state.sessionMessages[sessionId];
            const { [sessionId]: _coverage, ...remainingHistoryStartLoaded } = state.sessionMessagesHistoryStartLoaded ?? {};
            if (!existingSession && !_coverage) {
                return state;
            }

            // Bounded transcript retention: drop the whole materialized transcript
            // (messages, reducer state, renderable aggregate). Re-opening the session
            // re-runs the first-open load pipeline because the entry — and with it the
            // `isLoaded` flag — no longer exists. Unlike `resetSessionMessages` (which
            // keeps an empty entry for in-place truncation under a mounted view), this
            // is only safe when no mounted surface renders the transcript; the caller
            // (sessionTranscriptRetention) enforces that.
            const { [sessionId]: _evicted, ...remainingSessionMessages } = state.sessionMessages;
            clearSessionTranscriptDerivedCachesForSession(sessionId);
            return {
                ...state,
                sessionMessages: remainingSessionMessages,
                sessionMessageToolVersion: state.sessionMessageToolVersion + (existingSession ? 1 : 0),
                sessionUserMessageHistory: removeSessionUserMessageHistory(state.sessionUserMessageHistory, sessionId),
                sessionMessagesHistoryStartLoaded: remainingHistoryStartLoaded,
            };
        }),
        resetSessionMessages: (sessionId: string) => set((state) => {
            const existingSession = state.sessionMessages[sessionId];
            const { [sessionId]: _coverage, ...remainingHistoryStartLoaded } = state.sessionMessagesHistoryStartLoaded ?? {};
            if (!existingSession) {
                return _coverage ? { ...state, sessionMessagesHistoryStartLoaded: remainingHistoryStartLoaded } : state;
            }
            // Every reducer mutation advances reducerVersion. A pristine,
            // unloaded entry with no coverage already represents this reset.
            if (!_coverage && existingSession.isLoaded === false
                && existingSession.reducerVersion === 0 && existingSession.messagesVersion === 0
                && existingSession.subagentSourceVersion === 0
                && existingSession.lastAppliedAgentStateVersion === null
                && existingSession.messageIdsOldestFirst.length === 0
                && Object.keys(existingSession.messagesById).length === 0
                && existingSession.latestThinkingMessageId === null
                && existingSession.latestThinkingMessageActivityAtMs === null
                && existingSession.latestReadyEventSeq === null && existingSession.latestReadyEventAt === null) return state;
            return {
                ...state,
                sessionMessagesHistoryStartLoaded: remainingHistoryStartLoaded,
                sessionMessages: {
                    ...state.sessionMessages,
                    [sessionId]: createEmptySessionMessages(),
                },
                sessionMessageToolVersion: state.sessionMessageToolVersion + 1,
                sessionUserMessageHistory: applySessionUserMessageHistory(state.sessionUserMessageHistory, sessionId,
                    { messageIdsOldestFirst: [], messagesById: {} }, null),
            };
        }),
    };
}
