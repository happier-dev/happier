/**
 * Message Reducer for Real-time Sync System
 * 
 * This reducer is the core message processing engine that transforms raw messages from
 * the sync system into a structured, deduplicated message history. It handles complex
 * scenarios including tool permissions, sidechains, and message deduplication.
 * 
 * ## Core Responsibilities:
 * 
 * 1. **Message Deduplication**: Prevents duplicate messages using multiple tracking mechanisms:
 *    - localId tracking for user messages
 *    - messageId tracking for all messages
 *    - Permission ID tracking for tool permissions
 * 
 * 2. **Tool Permission Management**: Integrates with AgentState to handle tool permissions:
 *    - Creates placeholder messages for pending permission requests
 *    - Updates permission status (pending → approved/denied/canceled)
 *    - Matches incoming tool calls to approved permissions
 *    - Prioritizes tool calls over permissions when both exist
 * 
 * 3. **Tool Call Lifecycle**: Manages the complete lifecycle of tool calls:
 *    - Creation from permission requests or direct tool calls
 *    - Matching tool calls to existing permission messages
 *    - Processing tool results and updating states
 *    - Handling errors and completion states
 * 
 * 4. **Sidechain Processing**: Handles nested conversation branches (sidechains):
 *    - Identifies sidechain messages using the tracer
 *    - Stores sidechain messages separately
 *    - Links sidechains to their parent tool calls
 * 
 * ## Processing Phases:
 * 
 * The reducer processes messages in a specific order to ensure correct behavior:
 * 
 * **Phase 0: AgentState Permissions**
 *   - Processes pending and completed permission requests
 *   - Creates tool messages for permissions
 *   - Skips completed permissions if matching tool call (same name AND arguments) exists in incoming messages
 *   - Phase 2 will handle matching tool calls to existing permission messages
 * 
 * **Phase 0.5: Message-to-Event Conversion**
 *   - Parses messages to check if they should be converted to events
 *   - Converts matching messages to events immediately
 *   - Converted messages skip all subsequent processing phases
 *   - Supports user commands, tool results, and metadata-driven conversions
 * 
 * **Phase 1: User and Text Messages**
 *   - Processes user messages with deduplication
 *   - Processes agent text messages
 *   - Skips tool calls for later phases
 * 
 * **Phase 2: Tool Calls**
 *   - Processes incoming tool calls from agents
 *   - Matches to existing permission messages when possible
 *   - Creates new tool messages when no match exists
 *   - Prioritizes newest permission when multiple matches
 * 
 * **Phase 3: Tool Results**
 *   - Updates tool messages with results
 *   - Sets completion or error states
 *   - Updates completion timestamps
 * 
 * **Phase 4: Sidechains**
 *   - Processes sidechain messages separately
 *   - Stores in sidechain map linked to parent tool
 *   - Handles nested tool calls within sidechains
 * 
 * **Phase 5: Mode Switch Events**
 *   - Processes agent event messages
 *   - Handles mode changes and other events
 * 
 * ## Key Behaviors:
 * 
 * - **Idempotency**: Calling the reducer multiple times with the same data produces no duplicates
 * - **Priority Rules**: When both tool calls and permissions exist, tool calls take priority
 * - **Argument Matching**: Tool calls match to permissions based on both name AND arguments
 * - **Timestamp Preservation**: Original timestamps are preserved when matching tools to permissions
 * - **State Persistence**: The ReducerState maintains all mappings across calls
 * - **Message Immutability**: NEVER modify message timestamps or core properties after creation
 *   Messages can only have their tool state/result updated, never their creation metadata
 * - **Timestamp Preservation**: NEVER change a message's createdAt timestamp. The timestamp
 *   represents when the message was originally created and must be preserved throughout all
 *   processing phases. This is critical for maintaining correct message ordering.
 * - **Transcript Ordering Reconciliation**: AgentState permission placeholders are created before
 *   their transcript row exists. When the matching tool-call row arrives, missing transcript
 *   ordering coordinates (`seq`, `transcriptBlockIndex`) may be filled in without changing the
 *   placeholder's original `createdAt`.
 * 
 * ## Permission Matching Algorithm:
 * 
 * When a tool call arrives, the matching algorithm:
 * 1. Checks if the tool has already been processed (via toolIdToMessageId)
 * 2. Searches for approved permission messages with:
 *    - Same tool name
 *    - Matching arguments (deep equality)
 *    - Not already linked to another tool
 * 3. Prioritizes the newest matching permission
 * 4. Updates the permission message with tool execution details
 * 5. Falls back to creating a new tool message if no match
 * 
 * ## Data Flow:
 * 
 * Raw Messages → Normalizer → Reducer → Structured Messages
 *                              ↑
 *                         AgentState
 * 
 * The reducer receives:
 * - Normalized messages from the sync system
 * - Current AgentState with permission information
 * 
 * And produces:
 * - Structured Message objects for UI rendering
 * - Updated internal state for future processing
 */

import { Message, ToolCall } from "../messages/messageTypes.js";
import { AgentEvent, NormalizedMessage, UsageData } from "../raw/index.js";
import { createTracer, traceMessages, TracerState } from "./reducerTracer.js";
import { AgentState } from '../state/index.js';
import { MessageMeta } from "../messages/messageMetaTypes.js";
import type { TranscriptPeerSenderV1 } from '@happier-dev/protocol';
import type { AgentStateRequestCoverageOptions } from '@happier-dev/agents/runtime/agent-state-request-coverage';
import { compareToolCalls } from "../tools/toolComparison.js";
import { runMessageToEventConversion } from "./phases/messageToEventConversion.js";
import { runAgentStatePermissionsPhase } from "./phases/agentStatePermissions.js";
import { runUserAndTextPhase } from "./phases/userAndText.js";
import { runToolCallsPhase } from "./phases/toolCalls.js";
import { runToolResultsPhase, markSidechainParentsChanged } from "./phases/toolResults.js";
import { convertReducerMessageToMessage } from "./publishedMessages.js";
import { runSidechainsPhase } from "./phases/sidechains.js";
import { runTranscriptPermissionsPhase, type DeferredTranscriptPermission, type LinkedPermission } from "./phases/transcriptPermissions.js";
import { runModeSwitchEventsPhase } from "./phases/modeSwitchEvents.js";
import { equalOptionalStringArrays } from "./helpers/arrays.js";
import { coerceStreamingToolResultChunk, mergeExistingStdStreamsIntoFinalResultIfMissing, mergeStreamingChunkIntoResult } from "./helpers/streamingToolResult.js";
import type { OrphanToolResultBucket } from "./helpers/orphanToolResults.js";
import type { ReducerStoredPermission } from "./helpers/toolCallProjection.js";
import { isDebugFlagEnabled } from "./helpers/debugFlags.js";
import { readStreamSegmentMetaV1 } from "./helpers/streamSegmentMeta.js";
import { compareIncomingTranscriptRowsOldestFirst, compareTranscriptMessagesOldestFirst, normalizeTranscriptSeq, type TranscriptOrderFields } from "../messages/transcriptOrdering.js";
import { SessionContextUsageSnapshotV1Schema } from '@happier-dev/protocol/usage/contextUsage';
import type { MessageStructuredPresentationV1, SessionContextUsageSnapshotV1 } from '@happier-dev/protocol';
import {
    applyTranscriptObservationMetadata,
    isRecoveredHistoryTranscriptObservation,
    type TranscriptObservationMetadata,
    type TranscriptMessageMetadataUpdate,
} from "../messages/transcriptObservationProvenance.js";
import { applyTranscriptAccountActorMetadata, type TranscriptAccountActorMetadata } from "../messages/transcriptAccountActor.js";
import {indexSidechainRow, indexTranscriptRow, readTranscriptIndex, syncClearableTranscriptMetadataRow, type TranscriptMetadataIndex} from './helpers/transcriptIndex.js';
import {ReducerMessageIdMap} from './helpers/messageIdMap.js';
import { readAuthoritativeTranscriptTarget, applyAuthoritativeTranscriptUpdate, areTranscriptSemanticValuesEqual,
    readTranscriptObservationMetadata, areTranscriptObservationMetadataEqual, type AuthoritativeTranscriptTarget } from './authoritativeTranscriptUpdates.js';

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function firstString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}


function extractPermissionRequestId(input: unknown): string | null {
    const obj = asRecord(input);
    if (!obj) return null;

    const direct =
        firstString(obj.permissionId) ??
        firstString(obj.toolCallId) ??
        null;
    if (direct) return direct;

    const toolCall = asRecord(obj.toolCall);
    if (!toolCall) return null;

    return (
        firstString(toolCall.permissionId) ??
        firstString(toolCall.toolCallId) ??
        null
    );
}

function isPermissionRequestToolCall(toolId: string, input: unknown): boolean {
    const extracted = extractPermissionRequestId(input);
    if (!extracted || extracted !== toolId) return false;

    const obj = asRecord(input);
    const toolCall = obj ? asRecord(obj.toolCall) : null;
    const status = firstString(toolCall?.status) ?? firstString(obj?.status) ?? null;

    // Only treat as a permission request when it looks pending.
    return status === 'pending' || toolCall !== null;
}

export type ReducerMessage = {
    id: string;
    realID: string | null;
    seq: number | null;
    transcriptBlockIndex?: number | null;
    localId: string | null;
    createdAt: number;
    role: 'user' | 'agent';
    text: string | null;
    isThinking?: boolean;
    thinkingUpdatedAtMs?: number;
    peer?: TranscriptPeerSenderV1;
    event: AgentEvent | null;
    tool: ToolCall | null;
    toolResultSeq?: number;
    meta?: MessageMeta;
    structuredPresentation?: MessageStructuredPresentationV1;
} & TranscriptObservationMetadata & TranscriptAccountActorMetadata;

export type ReducerState = {
    /** One durable source can render as several text/tool/sidechain projections. */
    transcriptMetadataIndex?: TranscriptMetadataIndex;
    toolIdToMessageId: Map<string, string>; // Root tool ID to message ID
    linkedRootToolRows?: Map<string, string>; // Linked tool occurrence to message ID
    sidechainToolIdToMessageId: Map<string, string>; // toolId -> sidechain messageId (for dual tracking)
    permissions: Map<string, ReducerStoredPermission>; // Store permission details by ID for quick lookup
    // Settlements from a newer page whose exact transcript offers are still unloaded.
    deferredTranscriptPermissions?: Map<string, DeferredTranscriptPermission>;
    orphanToolResults: Map<string, OrphanToolResultBucket>; // Buffer tool results that arrive before their tool call
    localIds: Map<string, string>;
    messageIds: Map<string, string>; // originalId -> internalId
    messages: Map<string, ReducerMessage>;
    sidechains: Map<string, ReducerMessage[]>;
    /** Changes with sidechain projection, including nested tools and metadata-only updates. */
    sidechainsVersion?: number;
    tracerState: TracerState; // Tracer state for sidechain processing
    streamMergeCursor: { messageId: string; streamKey: string } | null;
    /**
     * Tracks the most recent main-timeline thinking message so streamed thinking deltas can append
     * even when server sequence metadata is missing or arrives later than the deltas.
     */
    thinkingMergeCursor: string | null;
    /**
     * Tracks main-timeline thinking messages by a stable segment key derived from provider UUID
     * plus a per-message thinking run index. This lets late-arriving or out-of-order thinking
     * updates merge into the existing rendered block even if merge cursors were cleared by
     * interleaved tool calls or text blocks.
     */
    thinkingSegmentKeyToMessageId: Map<string, string>;
    /**
     * Tracks the most recent thinking message for each sidechain. This allows streamed deltas to append
     * even when providers emit interleaved keepalive chunks or the reducer processes messages in separate invocations.
     */
    sidechainThinkingMergeCursors: Map<string, string>;
    latestUsage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        contextWindowTokens?: number;
        contextSnapshot: SessionContextUsageSnapshotV1;
        contextSnapshotStale: boolean;
        timestamp: number;
    };
    latestUsageObservations?: {
        totals?: TranscriptOrderFields;
        contextSize?: TranscriptOrderFields & { usedTokens: number };
        contextWindow?: TranscriptOrderFields & { windowTokens: number | null };
        provider?: TranscriptOrderFields;
        reset?: TranscriptOrderFields;
    };
};


function hasExplicitAgentStreamIdentity(source: Extract<NormalizedMessage, { role: 'agent' }>): boolean {
    const meta = source.meta as Record<string, unknown> | undefined;
    return typeof meta?.happierStreamKey === 'string' || readStreamSegmentMetaV1(source.meta) !== null;
}

function isUnmarkedDurableAgentTextDuplicate(
    state: ReducerState,
    source: NormalizedMessage,
): boolean {
    if (
        source.role !== 'agent'
        || source.isAuthoritativeUpdate === true
        || isRecoveredHistoryTranscriptObservation(source)
        || source.content.length !== 1
        || source.content[0]?.type !== 'text'
        || hasExplicitAgentStreamIdentity(source)
    ) {
        return false;
    }
    const sourceSeq = normalizeTranscriptSeq(source.seq);
    if (sourceSeq === null) return false;

    for (const message of readTranscriptIndex(state).byId.get(source.id) ?? []) {
        if (
            message.role === 'agent'
            && message.realID === source.id
            && message.text !== null
            && message.isThinking !== true
            && message.tool === null
            && message.event === null
            && message.transcriptBlockIndex === 0
            && message.seq === sourceSeq
        ) {
            return true;
        }
    }
    return false;
}


export function createReducer(): ReducerState {
    return {
        toolIdToMessageId: new Map(),
        sidechainToolIdToMessageId: new Map(),
        permissions: new Map(),
        orphanToolResults: new Map(),
        messages: new Map(),
        localIds: new Map(),
        messageIds: new ReducerMessageIdMap(),
        sidechains: new Map(),
        tracerState: createTracer(),
        streamMergeCursor: null,
        thinkingMergeCursor: null,
        thinkingSegmentKeyToMessageId: new Map(),
        sidechainThinkingMergeCursors: new Map(),
    };
}

export function reconcileLatestUsageContextSnapshotModel(
    state: ReducerState,
    activeModelId: string | null | undefined,
): void {
    const latestUsage = state.latestUsage;
    const normalizedActiveModelId = typeof activeModelId === 'string' ? activeModelId.trim() : '';
    const snapshotModelId = latestUsage?.contextSnapshot.modelId?.trim() ?? '';
    if (!latestUsage || !normalizedActiveModelId || !snapshotModelId) return;

    const contextSnapshotStale = snapshotModelId !== normalizedActiveModelId;
    if (latestUsage.contextSnapshotStale === contextSnapshotStale) return;
    state.latestUsage = {
        ...latestUsage,
        contextSnapshotStale,
    };
}

const ENABLE_LOGGING = false;

export type ReducerResult = {
    messages: Message[];
    removedRootMessageIds?: readonly string[];
    usage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
    };
    hasReadyEvent?: boolean;
    latestReadyEventSeq?: number;
    latestNonRenderableMessageSeq?: number;
    latestReadyEventAt?: number;
    reducerStateChanged?: boolean;
};

function hasMetadataUpdateFields(source: TranscriptMessageMetadataUpdate): boolean {
    return source.toolOutputAvailability !== undefined
        || source.sourceCreatedAt !== undefined
        || source.sourceUpdatedAt !== undefined
        || source.transcriptObservationProvenance !== undefined
        || source.deliveryResolution !== undefined
        || source.reactionWakeAdmitted === true
        || source.reactionWithdrawn === true
        || source.notDelivered !== undefined
        || source.followDeliveryProjection !== undefined
        || source.messageActionReference !== undefined
        || source.accountActor !== undefined;
}

function applySingleTranscriptMetadataSource(
    index: TranscriptMetadataIndex,
    target: ReducerMessage,
    source: TranscriptMessageMetadataUpdate,
    changed: Set<string>,
): void {
    if (!hasMetadataUpdateFields(source)
        && target.followDeliveryProjection === undefined
        && target.messageActionReference === undefined) {
        return;
    }
    const before = readTranscriptObservationMetadata(target);
    applyTranscriptObservationMetadata(target, source);
    syncClearableTranscriptMetadataRow(index, target);
    const actorChanged = applyTranscriptAccountActorMetadata(target, source);
    if (actorChanged || !areTranscriptObservationMetadataEqual(before, target)) changed.add(target.id);
}

function reconcileTranscriptMetadata(
    state: ReducerState,
    primarySources: readonly TranscriptMessageMetadataUpdate[],
    secondarySources: readonly TranscriptMessageMetadataUpdate[],
    changed: Set<string>,
): void {
    const totalLength = primarySources.length + secondarySources.length;
    if (totalLength === 0) return;
    const index = readTranscriptIndex(state);
    const hasClearableRows = index.clearableMetadataRowIds.size > 0;
    if (!hasClearableRows) {
        let singleSource: TranscriptMessageMetadataUpdate | null = null;
        let activeCount = 0;
        for (let i = 0; i < primarySources.length; i += 1) {
            const source = primarySources[i]!;
            if (hasMetadataUpdateFields(source)) {
                singleSource = source;
                activeCount += 1;
                if (activeCount > 1) break;
            }
        }
        if (activeCount <= 1) {
            for (let i = 0; i < secondarySources.length; i += 1) {
                const source = secondarySources[i]!;
                if (hasMetadataUpdateFields(source)) {
                    singleSource = source;
                    activeCount += 1;
                    if (activeCount > 1) break;
                }
            }
        }
        if (activeCount === 0) return;
        if (activeCount === 1 && singleSource !== null) {
            const idTargets = index.byId.get(singleSource.id);
            const localTargets = singleSource.localId ? index.byLocalId.get(singleSource.localId) : undefined;
            if (idTargets) {
                for (const target of idTargets) applySingleTranscriptMetadataSource(index, target, singleSource, changed);
            }
            if (localTargets) {
                for (const target of localTargets) {
                    if (idTargets?.has(target)) continue;
                    applySingleTranscriptMetadataSource(index, target, singleSource, changed);
                }
            }
            return;
        }
    }
    if (totalLength === 1) {
        const source = primarySources.length === 1 ? primarySources[0]! : secondarySources[0]!;
        const idTargets = index.byId.get(source.id);
        const localTargets = source.localId ? index.byLocalId.get(source.localId) : undefined;
        if (idTargets) {
            for (const target of idTargets) applySingleTranscriptMetadataSource(index, target, source, changed);
        }
        if (localTargets) {
            for (const target of localTargets) {
                if (idTargets?.has(target)) continue;
                applySingleTranscriptMetadataSource(index, target, source, changed);
            }
        }
        return;
    }
    const byId = new Map<string, TranscriptMessageMetadataUpdate>();
    const byLocalId = new Map<string, TranscriptMessageMetadataUpdate>();
    const targets = new Set<ReducerMessage>();
    const collect = (sources: readonly TranscriptMessageMetadataUpdate[]) => {
        for (const source of sources) {
            if (!hasClearableRows && !hasMetadataUpdateFields(source)) continue;
            byId.set(source.id, source);
            if (source.localId !== null) byLocalId.set(source.localId, source);
            const idTargets = index.byId.get(source.id);
            if (idTargets) for (const target of idTargets) targets.add(target);
            if (source.localId) {
                const localTargets = index.byLocalId.get(source.localId);
                if (localTargets) for (const target of localTargets) targets.add(target);
            }
        }
    };
    collect(primarySources);
    collect(secondarySources);
    for (const target of targets) {
        const source = (target.realID ? byId.get(target.realID) : undefined)
            ?? (target.localId ? byLocalId.get(target.localId) : undefined);
        if (!source) continue;
        applySingleTranscriptMetadataSource(index, target, source, changed);
    }
}

function publishSidechainChanges(state: ReducerState, changed: boolean): true | undefined {
    if (!changed) return;
    state.sidechainsVersion = (state.sidechainsVersion ?? 0) + 1;
    return true;
}

function collectMetadataUpdatedMessages(state: ReducerState, changed: Set<string>): ReducerResult {
    if (changed.size === 0) return { messages: [] };
    let sidechainChanged = false;
    const sidechainByMessageId = state.transcriptMetadataIndex!.sidechainByMessageId;
    for (const id of changed) {
        const sidechainId = sidechainByMessageId.get(id);
        if (!sidechainId) continue;
        sidechainChanged = true;
        markSidechainParentsChanged(state, sidechainId, changed);
    }
    const messages: Message[] = [];
    for (const id of changed) {
        if (sidechainByMessageId.has(id)) continue;
        const row = state.messages.get(id);
        const message = row ? convertReducerMessageToMessage(row, state, undefined, changed) : null;
        if (message) messages.push(message);
    }
    return { messages, reducerStateChanged: publishSidechainChanges(state, sidechainChanged) };
}

export type ReducerSessionContext = Readonly<{
    mainHistoryStartLoaded?: boolean;
    requestCoverage?: AgentStateRequestCoverageOptions;
}>;

export function reducer(
    state: ReducerState,
    messages: NormalizedMessage[],
    agentState?: AgentState | null,
    metadataUpdates: readonly TranscriptMessageMetadataUpdate[] = [],
    context?: ReducerSessionContext,
): ReducerResult {
    if (messages.length === 0 && !agentState && metadataUpdates.length > 0) {
        const changed = new Set<string>();
        reconcileTranscriptMetadata(state, metadataUpdates, [], changed);
        return collectMetadataUpdatedMessages(state, changed);
    }
	    const DEBUG_SIDECHAINS = isDebugFlagEnabled({
	        // Enable in browser devtools via: `window.__HAPPIER_DEBUG_SIDECHAINS__ = true`
	        // (kept off by default to avoid noisy logs for users).
	        globalKey: '__HAPPIER_DEBUG_SIDECHAINS__',
	        localStorageKey: 'happier.debug.sidechains',
	    });

	    const DEBUG_MESSAGE_DECRYPT = isDebugFlagEnabled({
	        globalKey: '__HAPPIER_DEBUG_MESSAGE_DECRYPT__',
	        localStorageKey: 'happier.debug.messageDecrypt',
	    });

    if (ENABLE_LOGGING) {
        console.log(`[REDUCER] Called with ${messages.length} messages, agentState: ${agentState ? 'YES' : 'NO'}`);
        if (agentState?.requests) {
            console.log(`[REDUCER] AgentState has ${Object.keys(agentState.requests).length} pending requests`);
        }
        if (agentState?.completedRequests) {
            console.log(`[REDUCER] AgentState has ${Object.keys(agentState.completedRequests).length} completed requests`);
        }
    }

    let newMessages: Message[] = [];
    let changed: Set<string> = new Set();
    let hasReadyEvent = false;
    let latestReadyEventSeq: number | null = null;
    let latestReadyEventAt: number | null = null;

    // Only allow streaming chunks to append when the *latest* main-timeline message
    // is itself appendable. Use transcript ordering (`seq`) when available to avoid
    // relying on non-monotonic timestamps (e.g. mixed clock sources during streaming).
    const transcriptIndex = readTranscriptIndex(state);
    const lastMainMessageId = transcriptIndex.lastMainMessageId;
    let completedRequestHistoryStartAt = transcriptIndex.completedRequestHistoryStartAt;

    const lastMain = lastMainMessageId != null ? state.messages.get(lastMainMessageId) : null;
    const cursorThinking = state.thinkingMergeCursor != null ? state.messages.get(state.thinkingMergeCursor) : null;
    const lastMainThinkingMessageId =
        cursorThinking && cursorThinking.role === 'agent' && cursorThinking.isThinking && typeof cursorThinking.text === 'string'
            ? state.thinkingMergeCursor
            : (
                lastMain && lastMain.role === 'agent' && lastMain.isThinking && typeof lastMain.text === 'string'
                    ? lastMainMessageId
                    : null
            );

    // Seed streaming merge from a cursor that persists across reducer invocations.
    // This avoids losing the merge position when thinking deltas arrive between text chunks.
    const lastMainStreamKey =
        state.streamMergeCursor && typeof state.streamMergeCursor.streamKey === 'string'
            ? state.streamMergeCursor.streamKey
            : null;
    const lastMainStreamMessageId =
        state.streamMergeCursor && typeof state.streamMergeCursor.messageId === 'string'
            ? state.streamMergeCursor.messageId
            : null;


    // Socket batches are not guaranteed to arrive in chronological order. If we apply streamed
    // chunks out-of-order, streaming merge can produce fragmented blocks (or reversed text) and
    // the transcript ordering can temporarily look wrong until a full reload.
    //
    // Normalize ordering upfront so all phases (sidechain tracing, streaming merge, tool updates)
    // see a coherent timeline.
    const orderedIncomingMessages = (() => {
        if (messages.length <= 1 || isIncomingMessagesAlreadyOrdered(messages)) return messages;

        const indexed = messages.map((msg, index) => ({
            msg,
            id: msg.id,
            seq: normalizeTranscriptSeq(msg.seq),
            createdAt: msg.createdAt,
            inputIndex: index,
        }));

        indexed.sort(compareIncomingTranscriptRowsOldestFirst);

        return indexed.map((e) => e.msg);
    })();

    // A server-declared correction for an existing durable transcript row is
    // owned by that row, not by the live stream/event parser. Claim it before
    // tracing or conversion: replacement text can legitimately look like an
    // event payload, but it must never create a second rendered/event row.
    const authoritativeTranscriptTargetsBySource = new Map<
        NormalizedMessage,
        AuthoritativeTranscriptTarget
    >();
    const durableAgentDuplicates = new Set<NormalizedMessage>();
    for (const source of orderedIncomingMessages) {
        const target = readAuthoritativeTranscriptTarget(state, source);
        if (target) {
            authoritativeTranscriptTargetsBySource.set(source, target);
        } else if (isUnmarkedDurableAgentTextDuplicate(state, source)) {
            // The same one-block durable row can be delivered by an ordinary
            // page more than once. It is inert, including when its text happens
            // to match an event parser pattern; genuine streamed rows carry an
            // explicit stream identity and are intentionally excluded here.
            durableAgentDuplicates.add(source);
        }
    }
    const messagesForLivePhases = authoritativeTranscriptTargetsBySource.size === 0 && durableAgentDuplicates.size === 0
        ? orderedIncomingMessages
        : orderedIncomingMessages.filter((message) => (
            !authoritativeTranscriptTargetsBySource.has(message)
            && !durableAgentDuplicates.has(message)
        ));

    // First, trace all messages to identify sidechains
    const tracedMessages = traceMessages(state.tracerState, messagesForLivePhases);
    // Read acknowledgement follows activity actually applied by this owner, including
    // worker rows omitted from the main timeline and terminal markers without ready.
    let latestNonRenderableMessageSeq: number | undefined;
    // Separate sidechain and non-sidechain messages in a single pass.
    // Important: sidechain messages must never appear in the main transcript, even if sidechainId
    // isn't resolved yet (otherwise subagent tool execution leaks into the main timeline).
    let nonSidechainMessages: typeof tracedMessages = [];
    const sidechainMessages: typeof tracedMessages = [];
    for (let i = 0; i < tracedMessages.length; i += 1) {
        const message = tracedMessages[i]!;
        if (
            !isRecoveredHistoryTranscriptObservation(message)
            && (
                message.sidechainId
                || message.isSidechain
                || (message.role === 'event' && message.content.type === 'task-lifecycle'
                    && message.content.event !== 'task_started')
            )
        ) {
            const seq = normalizeTranscriptSeq(message.seq);
            if (seq !== null) latestNonRenderableMessageSeq = Math.max(latestNonRenderableMessageSeq ?? 0, seq);
        }
        if (message.sidechainId) {
            sidechainMessages.push(message);
        } else if (!message.isSidechain) {
            nonSidechainMessages.push(message);
            if (Number.isFinite(message.createdAt)) {
                completedRequestHistoryStartAt = Math.min(completedRequestHistoryStartAt ?? message.createdAt, message.createdAt);
            }
        }
    }

    if (DEBUG_MESSAGE_DECRYPT) {
        const isSidechainCount = tracedMessages.filter((m) => m.isSidechain).length;
        const hasSidechainIdCount = tracedMessages.filter((m) => Boolean(m.sidechainId)).length;
        // eslint-disable-next-line no-console
        console.log(
            `[debug][reducer] traced=${tracedMessages.length} `
                + `incoming=${messages.length} `
                + `nonSidechain=${nonSidechainMessages.length} `
                + `sidechain=${sidechainMessages.length} `
                + `flags={isSidechain:${isSidechainCount},sidechainId:${hasSidechainIdCount}}`
        );
    }

    //
    const conversion = runMessageToEventConversion({
        state,
        nonSidechainMessages,
        changed,
        allocateId,
        processUsageData,
        enableLogging: ENABLE_LOGGING,
    });
    nonSidechainMessages = conversion.nonSidechainMessages.filter((message) => (
        !isUnmarkedDurableAgentTextDuplicate(state, message)
    ));
	    const incomingToolIds = conversion.incomingToolIds;
	    hasReadyEvent = hasReadyEvent || conversion.hasReadyEvent;
	    const readyAt = conversion.readyAt;
        if (conversion.latestReadyEventSeq !== null) {
            latestReadyEventSeq = latestReadyEventSeq === null
                ? conversion.latestReadyEventSeq
                : Math.max(latestReadyEventSeq, conversion.latestReadyEventSeq);
        }
        if (conversion.latestReadyEventAt !== null) {
            latestReadyEventAt = latestReadyEventAt === null
                ? conversion.latestReadyEventAt
                : Math.max(latestReadyEventAt, conversion.latestReadyEventAt);
        }

        const linkedPermissions: LinkedPermission[] = [];
	    runAgentStatePermissionsPhase({
            linkedPermissions,
	        state,
	        agentState,
	        incomingToolIds,
	        incomingToolResultIds: conversion.incomingToolResultIds,
	        completedRequestHistoryStartAt,
	        mainHistoryStartLoaded: context?.mainHistoryStartLoaded,
	        requestCoverage: context?.requestCoverage,
	        changed,
	        allocateId,
	        enableLogging: ENABLE_LOGGING,
	    });

	    runUserAndTextPhase({
	        state,
	        nonSidechainMessages,
	        changed,
	        allocateId,
	        processUsageData,
	        lastMainThinkingMessageId,
            lastMainStreamMessageId,
            lastMainStreamKey,
	        isPermissionRequestToolCall,
	    });
	    // Phase 1 controls the only thinking merge state within this reducer call; no other phase should append.
	    // We intentionally do not carry this across phases, because tool calls/results can interleave.

	    runToolCallsPhase({
	        state,
	        nonSidechainMessages,
	        changed,
	        allocateId,
	        enableLogging: ENABLE_LOGGING,
	        isPermissionRequestToolCall,
	    });

	    runToolResultsPhase({
	        state,
	        nonSidechainMessages,
	        changed,
	    });

    //
    // Phase 4: Process sidechains and store them in state
    //

    const removedRootMessageIds = new Set<string>();
    let sidechainStateChanged = runSidechainsPhase({
        removedRootMessageIds,
        state,
        sidechainMessages,
        changed,
        allocateId,
        onChildInserted: (message, sidechainId) => {
            indexSidechainRow(transcriptIndex, message, sidechainId);
        },
    });

    runTranscriptPermissionsPhase({
        state,
        linkedPermissions,
        nonSidechainMessages,
        changed,
        allocateId,
    });

    runModeSwitchEventsPhase({
        state,
        nonSidechainMessages,
        changed,
        allocateId,
    });

    // Content phases can create, merge or re-identify rows. Retain lookup
    // buckets and ordering facts for all rows outside this apply's change set.
    for (const id of changed) {
        const message = state.messages.get(id);
        if (message) indexTranscriptRow(transcriptIndex, message);
    }
    for (const [source, target] of authoritativeTranscriptTargetsBySource) {
        if (applyAuthoritativeTranscriptUpdate(target, source)) {
            changed.add(target.messageId);
        }
    }
    reconcileTranscriptMetadata(state, orderedIncomingMessages, metadataUpdates, changed);

    //
    // Collect changed messages (only root-level messages)
    //

    // Sidechain children should never be emitted as top-level transcript updates. They belong to
    // sidechain state only and are rendered under the owning tool-call when that tool-call exists.
    const sidechainChildIds = transcriptIndex.sidechainByMessageId;
    for (const id of changed) {
        const sidechainId = sidechainChildIds.get(id);
        if (!sidechainId) continue;
        sidechainStateChanged = true;
        markSidechainParentsChanged(state, sidechainId, changed);
    }

    const filteredSidechainChildIds: string[] = [];
    for (let id of changed) {
        if (sidechainChildIds.has(id)) {
            if (DEBUG_SIDECHAINS) filteredSidechainChildIds.push(id);
            continue;
        }

        let existing = state.messages.get(id);
        if (!existing) continue;

        let message = convertReducerMessageToMessage(existing, state, undefined, changed);
        if (message) {
            newMessages.push(message);
        } else {
            removedRootMessageIds.add(id);
        }
    }

    if (DEBUG_SIDECHAINS && filteredSidechainChildIds.length > 0) {
        console.debug('[REDUCER][sidechains] filtered sidechain child messages from root transcript update', {
            count: filteredSidechainChildIds.length,
            ids: filteredSidechainChildIds,
        });
    }

    //
    // Debug changes
    //

    if (ENABLE_LOGGING) {
        console.log(JSON.stringify(messages, null, 2));
        console.log(`[REDUCER] Changed messages: ${changed.size}`);
    }

    return {
        messages: newMessages,
        ...(removedRootMessageIds.size > 0 ? { removedRootMessageIds: [...removedRootMessageIds] } : {}),
        usage: state.latestUsage ? {
            inputTokens: state.latestUsage.inputTokens,
            outputTokens: state.latestUsage.outputTokens,
            cacheCreation: state.latestUsage.cacheCreation,
            cacheRead: state.latestUsage.cacheRead,
            contextSize: state.latestUsage.contextSize,
            ...(typeof state.latestUsage.contextWindowTokens === 'number'
                ? { contextWindowTokens: state.latestUsage.contextWindowTokens }
                : {})
        } : undefined,
        hasReadyEvent: hasReadyEvent || undefined,
        latestReadyEventSeq: latestReadyEventSeq ?? undefined,
        latestNonRenderableMessageSeq,
        latestReadyEventAt: latestReadyEventAt ?? undefined,
        reducerStateChanged: publishSidechainChanges(state, sidechainStateChanged),
    };
}

//
// Helpers
//

function allocateId() {
    return Math.random().toString(36).substring(2, 15);
}

function readContextUsageTelemetryNumber(usage: UsageData, key: string): number | null {
    const record = asRecord(usage);
    const value = record?.[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
}

function readContextWindowTokensFromUsage(usage: UsageData): number | null {
    return readContextUsageTelemetryNumber(usage, 'context_window_tokens');
}

function readContextUsedTokensFromUsage(usage: UsageData): number | null {
    return readContextUsageTelemetryNumber(usage, 'context_used_tokens');
}

function isIncomingMessagesAlreadyOrdered(messages: readonly NormalizedMessage[]): boolean {
    const first = messages[0]!;
    let prevSeq = normalizeTranscriptSeq(first.seq);
    let prevCreatedAt = typeof first.createdAt === 'number' && Number.isFinite(first.createdAt) ? first.createdAt : null;
    for (let i = 1; i < messages.length; i += 1) {
        const curr = messages[i]!;
        const currSeq = normalizeTranscriptSeq(curr.seq);
        const currCreatedAt = typeof curr.createdAt === 'number' && Number.isFinite(curr.createdAt) ? curr.createdAt : null;
        if (prevSeq !== null && currSeq !== null) {
            if (prevSeq > currSeq) return false;
            if (prevSeq < currSeq) {
                prevSeq = currSeq;
                prevCreatedAt = currCreatedAt;
                continue;
            }
        } else if (prevSeq === null && currSeq !== null) {
            return false;
        } else if (prevSeq !== null && currSeq === null) {
            prevSeq = currSeq;
            prevCreatedAt = currCreatedAt;
            continue;
        }
        if (prevCreatedAt !== null && currCreatedAt !== null) {
            if (prevCreatedAt > currCreatedAt) return false;
        } else if (prevCreatedAt === null && currCreatedAt !== null) {
            return false;
        }
        prevSeq = currSeq;
        prevCreatedAt = currCreatedAt;
    }
    return true;
}

function readContextSnapshotFromUsage(usage: UsageData): SessionContextUsageSnapshotV1 | null {
    const usageRecord = asRecord(usage);
    const rawSnapshot = usageRecord?.contextSnapshot ?? usageRecord?.context_snapshot;
    if (!rawSnapshot || typeof rawSnapshot !== 'object') return null;
    const result = SessionContextUsageSnapshotV1Schema.safeParse(rawSnapshot);
    return result.success ? result.data : null;
}

function buildDerivedContextSnapshot(params: Readonly<{
    usedTokens: number;
    windowTokens: number | null;
    observedAtMs: number;
}>): SessionContextUsageSnapshotV1 {
    return {
        v: 1,
        modelId: null,
        usedTokens: params.usedTokens,
        windowTokens: params.windowTokens,
        totalProcessedTokens: null,
        baselineTokens: null,
        isAutoCompactEnabled: null,
        categories: null,
        observedAtMs: params.observedAtMs,
        source: 'derived_estimate',
    };
}

function processUsageData(state: ReducerState, usage: UsageData | null, row: TranscriptOrderFields) {
    const previousUsage = state.latestUsage;
    const observations = state.latestUsageObservations ?? {};
    const observation = { id: row.id, seq: row.seq, createdAt: row.createdAt };
    const isNewerThan = (previous?: TranscriptOrderFields) => (
        !previous || compareTranscriptMessagesOldestFirst(observation, previous) > 0
    );

    const isReset = usage === null;
    const hasTotals = asRecord(usage)?.context_only !== true;
    const reportedContext = usage ? readContextUsedTokensFromUsage(usage) : null;
    const reportedWindow = usage ? readContextWindowTokensFromUsage(usage) : null;
    const inputTokens = usage?.input_tokens ?? 0;
    const cacheCreation = usage?.cache_creation_input_tokens ?? 0;
    const cacheRead = usage?.cache_read_input_tokens ?? 0;
    const canDeriveContext = hasTotals && reportedWindow === null && usage?.context_usage_scope !== 'turn_aggregate';
    const usedTokens = reportedContext ?? (canDeriveContext ? inputTokens + cacheCreation + cacheRead : null);

    // Keep provider observations authoritative and order them by the provider's
    // observation time. A historical snapshot cannot cross a context reset.
    const incomingSnapshot = usage ? readContextSnapshotFromUsage(usage) : null;
    const previousProvider = previousUsage?.contextSnapshot.source !== 'derived_estimate'
        ? previousUsage?.contextSnapshot ?? null
        : null;
    const acceptProvider = incomingSnapshot !== null
        && isNewerThan(observations.reset)
        && (!previousProvider || incomingSnapshot.observedAtMs > previousProvider.observedAtMs
            || (incomingSnapshot.observedAtMs === previousProvider.observedAtMs && isNewerThan(observations.provider)));
    const clearProvider = isReset && isNewerThan(observations.provider);
    const providerSnapshot = acceptProvider ? incomingSnapshot : clearProvider ? null : previousProvider;
    const windowTokens = (acceptProvider ? incomingSnapshot.windowTokens : null) ?? reportedWindow;

    // History pages may arrive newest first. A partial record only advances
    // the fields it actually supplies.
    const updateReset = isReset && isNewerThan(observations.reset);
    const updateTotals = hasTotals && isNewerThan(observations.totals);
    const updateContext = usedTokens !== null && isNewerThan(observations.contextSize);
    const updateWindow = (isReset || windowTokens !== null) && isNewerThan(observations.contextWindow);
    if (!updateReset && !updateTotals && !updateContext && !updateWindow && !acceptProvider) return;

    const contextSizeObservation = updateContext ? { ...observation, usedTokens } : observations.contextSize;
    const contextWindowObservation = updateWindow ? { ...observation, windowTokens } : observations.contextWindow;
    const contextWindowTokens = contextWindowObservation?.windowTokens ?? null;
    const contextSnapshot = providerSnapshot ?? buildDerivedContextSnapshot({
        usedTokens: contextSizeObservation?.usedTokens ?? 0,
        windowTokens: contextWindowTokens,
        observedAtMs: Math.max(contextSizeObservation?.createdAt ?? 0, contextWindowObservation?.createdAt ?? 0),
    });
    const effectiveWindow = contextSnapshot.windowTokens ?? contextWindowTokens;
    const updatedObservations = {
        totals: updateTotals ? observation : observations.totals,
        contextSize: contextSizeObservation,
        contextWindow: contextWindowObservation,
        provider: acceptProvider ? observation : clearProvider ? undefined : observations.provider,
        reset: updateReset ? observation : observations.reset,
    };
    state.latestUsage = {
        inputTokens: updateTotals ? inputTokens : previousUsage?.inputTokens ?? 0,
        outputTokens: updateTotals ? usage?.output_tokens ?? 0 : previousUsage?.outputTokens ?? 0,
        cacheCreation: updateTotals ? cacheCreation : previousUsage?.cacheCreation ?? 0,
        cacheRead: updateTotals ? cacheRead : previousUsage?.cacheRead ?? 0,
        contextSize: contextSnapshot.usedTokens,
        ...(effectiveWindow !== null ? { contextWindowTokens: effectiveWindow } : {}),
        contextSnapshot,
        contextSnapshotStale: providerSnapshot !== null && !acceptProvider && previousUsage?.contextSnapshotStale === true,
        timestamp: Math.max(
            updatedObservations.totals?.createdAt ?? -Infinity,
            updatedObservations.contextSize?.createdAt ?? -Infinity,
            updatedObservations.contextWindow?.createdAt ?? -Infinity,
            updatedObservations.provider?.createdAt ?? -Infinity,
        ),
    };
    state.latestUsageObservations = updatedObservations;
}


/**
 * Projects one committed sidechain's rows through the same conversion a
 * tool-call parent uses for its `children`.
 *
 * A direct-start Run has no parent tool marker in the transcript, so its
 * committed rows are reachable only by sidechain id. Reading them here keeps
 * one conversion: a surface without the marker renders exactly the rows the
 * marker branch would have rendered, rather than a second projection of the
 * same store.
 */
export function projectSidechainMessages(
    state: ReducerState,
    sidechainId: string,
): readonly Message[] {
    const rows = state.sidechains.get(sidechainId);
    if (!rows || rows.length === 0) return [];
    const projected: Message[] = [];
    for (const row of rows) {
        const message = convertReducerMessageToMessage(row, state);
        if (message) projected.push(message);
    }
    return projected;
}

/** Reads the already-loaded tool that owns a sidechain detail destination. */
export function projectSidechainToolMessage(state: ReducerState, messageId: string): Message | null {
    const row = state.messages.get(messageId);
    if (!row?.tool?.id || state.sidechainToolIdToMessageId.get(row.tool.id) !== messageId) return null;
    return convertReducerMessageToMessage(row, state);
}
