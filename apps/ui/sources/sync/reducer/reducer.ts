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

import { Message, ToolCall, type PeerMessageSender } from "../domains/messages/messageTypes";
import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2';
import { AgentEvent, NormalizedMessage, UsageData } from "../typesRaw";
import { createTracer, traceMessages, TracerState } from "./reducerTracer";
import { AgentState } from "../domains/state/storageTypes";
import { MessageMeta } from "../domains/messages/messageMetaTypes";
import { compareToolCalls } from "../../utils/tools/toolComparison";
import { runMessageToEventConversion } from "./phases/messageToEventConversion";
import { runAgentStatePermissionsPhase } from "./phases/agentStatePermissions";
import { runUserAndTextPhase } from "./phases/userAndText";
import { runToolCallsPhase } from "./phases/toolCalls";
import { runToolResultsPhase, resolveSidechainParentMessageId } from "./phases/toolResults";
import { runSidechainsPhase } from "./phases/sidechains";
import { runModeSwitchEventsPhase } from "./phases/modeSwitchEvents";
import { equalOptionalStringArrays } from "./helpers/arrays";
import { coerceStreamingToolResultChunk, mergeExistingStdStreamsIntoFinalResultIfMissing, mergeStreamingChunkIntoResult } from "./helpers/streamingToolResult";
import type { OrphanToolResultBucket } from "./helpers/orphanToolResults";
import { isDebugFlagEnabled } from "./helpers/debugFlags";
import { markRunningToolsUnavailable } from "./helpers/markRunningToolsUnavailable";
import { compareIncomingTranscriptRowsOldestFirst, compareTranscriptMessagesOldestFirst, normalizeTranscriptSeq, type TranscriptOrderFields } from "../domains/messages/transcriptOrdering";
import {
    applyTranscriptObservationMetadata,
    type TranscriptObservationMetadata,
} from "../domains/messages/transcriptObservationProvenance";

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
    peer?: PeerMessageSender;
    event: AgentEvent | null;
    tool: ToolCall | null;
    meta?: MessageMeta;
} & TranscriptObservationMetadata;

type StoredPermission = {
    tool: string;
    arguments: any;
    createdAt: number;
    completedAt?: number;
    status: 'pending' | 'approved' | 'denied' | 'canceled';
    reason?: string;
    mode?: string;
    allowedTools?: string[];
    // Backward-compatible field name used by some clients/agents.
    allowTools?: string[];
    suggestions?: unknown;
    decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
};

export type ReducerState = {
    toolIdToMessageId: Map<string, string>; // toolId/permissionId -> messageId (since they're the same now)
    sidechainToolIdToMessageId: Map<string, string>; // toolId -> sidechain messageId (for dual tracking)
    permissions: Map<string, StoredPermission>; // Store permission details by ID for quick lookup
    orphanToolResults: Map<string, OrphanToolResultBucket>; // Buffer tool results that arrive before their tool call
    localIds: Map<string, string>;
    messageIds: Map<string, string>; // originalId -> internalId
    messages: Map<string, ReducerMessage>;
    sidechains: Map<string, ReducerMessage[]>;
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
    latestTodos?: {
        todos: Array<{
            content: string;
            status: 'pending' | 'in_progress' | 'completed';
            priority: 'high' | 'medium' | 'low';
            id: string;
        }>;
        timestamp: number;
    };
    latestUsage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        contextSizeIsReported: boolean;
        contextWindowTokens?: number;
        timestamp: number;
    };
    latestUsageObservations?: {
        totals?: TranscriptOrderFields;
        contextSize?: TranscriptOrderFields;
        contextWindow?: TranscriptOrderFields;
    };
};

export function createReducer(): ReducerState {
    return {
        toolIdToMessageId: new Map(),
        sidechainToolIdToMessageId: new Map(),
        permissions: new Map(),
        orphanToolResults: new Map(),
        messages: new Map(),
        localIds: new Map(),
        messageIds: new Map(),
        sidechains: new Map(),
        tracerState: createTracer(),
        streamMergeCursor: null,
        thinkingMergeCursor: null,
        thinkingSegmentKeyToMessageId: new Map(),
        sidechainThinkingMergeCursors: new Map(),
    };
}

const ENABLE_LOGGING = false;

export type ReducerResult = {
    messages: Message[];
    todos?: Array<{
        content: string;
        status: 'pending' | 'in_progress' | 'completed';
        priority: 'high' | 'medium' | 'low';
        id: string;
    }>;
    usage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        contextSizeIsReported: boolean;
        contextWindowTokens?: number;
    };
    hasReadyEvent?: boolean;
    readyEventSeqs?: readonly number[];
    latestReadyEventSeq?: number;
    latestReadyEventAt?: number;
    reducerStateChanged?: boolean;
};

export type ReducerSessionContext = Readonly<{
    /** Paging has reached the beginning, including a final page with no renderable rows. */
    mainHistoryStartLoaded?: boolean;
    /**
     * Instant at which the CLI session process that owns this transcript was last observed
     * attached, when it is no longer attached. `null` while the process is attached (or while the
     * client has no confident evidence that it is gone).
     *
     * Transcript tool calls — including subagent sidechains — run inside that process, so once it
     * is gone none of them can still be running. This is a session-death fact, never an
     * inactivity guess: without it, no amount of elapsed time closes a row.
     */
    ownerProcessGoneSinceMs?: number | null;
}>;

export function reducer(
    state: ReducerState,
    messages: NormalizedMessage[],
    agentState?: AgentState | null,
    context?: ReducerSessionContext,
): ReducerResult {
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

    const sidechainMessageIds = new Set<string>();
    for (const chain of state.sidechains.values()) {
        for (const m of chain) sidechainMessageIds.add(m.id);
    }

    // Only allow streaming chunks to append when the *latest* main-timeline message
    // is itself appendable. Use transcript ordering (`seq`) when available to avoid
    // relying on non-monotonic timestamps (e.g. mixed clock sources during streaming).
    let lastMainMessageId: string | null = null;
    let lastMainMessageSeq: number | null = null;
    let lastMainMessageCreatedAt: number | null = null;
    let completedRequestHistoryStartAt: number | null = null;
    for (const [mid, m] of state.messages) {
        if (sidechainMessageIds.has(mid)) continue;

        const nextSeq = normalizeTranscriptSeq(m.seq);
        if ((nextSeq !== null || m.realID !== null) && Number.isFinite(m.createdAt)) {
            completedRequestHistoryStartAt = Math.min(completedRequestHistoryStartAt ?? m.createdAt, m.createdAt);
        }

        if (lastMainMessageId === null) {
            lastMainMessageId = mid;
            lastMainMessageSeq = nextSeq;
            lastMainMessageCreatedAt = m.createdAt;
            continue;
        }

        const prevSeq = lastMainMessageSeq;
        const prevCreatedAt = lastMainMessageCreatedAt;

        const shouldReplace = (() => {
            if (prevSeq !== null && nextSeq !== null) {
                if (nextSeq > prevSeq) return true;
                if (nextSeq < prevSeq) return false;
                // Tie-break: prefer later timestamps / later inserts.
                if (prevCreatedAt === null) return true;
                return m.createdAt >= prevCreatedAt;
            }
            if (prevSeq === null && nextSeq !== null) {
                return true;
            }
            if (prevSeq !== null && nextSeq === null) {
                return false;
            }
            if (prevCreatedAt === null) return true;
            return m.createdAt > prevCreatedAt || m.createdAt === prevCreatedAt;
        })();

        if (shouldReplace) {
            lastMainMessageId = mid;
            lastMainMessageSeq = nextSeq;
            lastMainMessageCreatedAt = m.createdAt;
        }
    }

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
        if (messages.length <= 1) return messages;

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

    // First, trace all messages to identify sidechains
    const tracedMessages = traceMessages(state.tracerState, orderedIncomingMessages);

    // Separate sidechain and non-sidechain messages.
    // Important: sidechain messages must never appear in the main transcript, even if sidechainId
    // isn't resolved yet (otherwise subagent tool execution leaks into the main timeline).
    let nonSidechainMessages = tracedMessages.filter(msg => !msg.sidechainId && !msg.isSidechain);
    const sidechainMessages = tracedMessages.filter(msg => msg.sidechainId);
    for (const message of nonSidechainMessages) {
        if (Number.isFinite(message.createdAt)) {
            completedRequestHistoryStartAt = Math.min(completedRequestHistoryStartAt ?? message.createdAt, message.createdAt);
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
	    nonSidechainMessages = conversion.nonSidechainMessages;
	    const incomingToolIds = conversion.incomingToolIds;
	    hasReadyEvent = hasReadyEvent || conversion.hasReadyEvent;
	    const readyAt = conversion.readyAt;
	    latestReadyEventSeq = conversion.latestReadyEventSeq;
	    latestReadyEventAt = readyAt;

	    runAgentStatePermissionsPhase({
	        state,
	        agentState,
	        incomingToolIds,
	        incomingToolResultIds: conversion.incomingToolResultIds,
	        completedRequestHistoryStartAt,
	        mainHistoryStartLoaded: context?.mainHistoryStartLoaded,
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

    const sidechainStateChanged = runSidechainsPhase({
        state,
        sidechainMessages,
        changed,
        allocateId,
    });

    runModeSwitchEventsPhase({
        state,
        nonSidechainMessages,
        changed,
        allocateId,
    });

    const incomingObservationMetadataById = new Map(
        orderedIncomingMessages.map((message) => [message.id, message] as const),
    );
    const incomingObservationMetadataByLocalId = new Map(
        orderedIncomingMessages
            .filter((message): message is typeof message & { localId: string } => typeof message.localId === 'string')
            .map((message) => [message.localId, message] as const),
    );
    const applyIncomingObservationMetadata = (message: ReducerMessage): void => {
        const source = (message.realID ? incomingObservationMetadataById.get(message.realID) : undefined)
            ?? (message.localId ? incomingObservationMetadataByLocalId.get(message.localId) : undefined);
        applyTranscriptObservationMetadata(message, source);
    };
    for (const id of changed) {
        const message = state.messages.get(id);
        if (message) applyIncomingObservationMetadata(message);
    }

    if (typeof latestReadyEventAt === 'number') {
        markRunningToolsUnavailable({
            state,
            completedAt: latestReadyEventAt,
            changed,
        });
    }

    // The process that hosted every one of these tool calls is gone. Subagent sidechains have no
    // other closing path — nothing can ever write their result — so this is the sweep that stops
    // them presenting as work in progress. It changes presentation only; no record is written.
    const ownerProcessGoneSinceMs = context?.ownerProcessGoneSinceMs;
    if (typeof ownerProcessGoneSinceMs === 'number' && Number.isFinite(ownerProcessGoneSinceMs)) {
        markRunningToolsUnavailable({
            state,
            completedAt: ownerProcessGoneSinceMs,
            changed,
            ownerProcessEnded: true,
        });
    }

    //
    // Collect changed messages (only root-level messages)
    //

    // Sidechain children should never be emitted as top-level transcript updates. They belong to
    // sidechain state only and are rendered under the owning tool-call when that tool-call exists.
    const sidechainChildIds = new Set<string>();
    const sidechainParentByChildId = new Map<string, string>();
    for (const [sidechainId, chain] of state.sidechains) {
        const parentId = resolveSidechainParentMessageId(state, sidechainId);
        for (const m of chain) {
            sidechainChildIds.add(m.id);
            if (parentId) sidechainParentByChildId.set(m.id, parentId);
            if (changed.has(m.id)) applyIncomingObservationMetadata(m);
        }
    }

    // A descendant update must republish its root before child rows are filtered out.
    // Iterating the Set also visits added parents, so this reaches every ancestor once.
    for (const id of changed) {
        const parentId = sidechainParentByChildId.get(id);
        if (parentId) changed.add(parentId);
    }

    const filteredSidechainChildIds: string[] = [];
    for (let id of changed) {
        if (sidechainChildIds.has(id)) {
            if (DEBUG_SIDECHAINS) filteredSidechainChildIds.push(id);
            continue;
        }

        let existing = state.messages.get(id);
        if (!existing) continue;

        let message = convertReducerMessageToMessage(existing, state);
        if (message) {
            newMessages.push(message);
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
        todos: state.latestTodos?.todos,
        usage: state.latestUsage ? {
            inputTokens: state.latestUsage.inputTokens,
            outputTokens: state.latestUsage.outputTokens,
            cacheCreation: state.latestUsage.cacheCreation,
            cacheRead: state.latestUsage.cacheRead,
            contextSize: state.latestUsage.contextSize,
            contextSizeIsReported: state.latestUsage.contextSizeIsReported,
            ...(typeof state.latestUsage.contextWindowTokens === 'number'
                ? { contextWindowTokens: state.latestUsage.contextWindowTokens }
                : {})
        } : undefined,
        hasReadyEvent: hasReadyEvent || undefined,
        readyEventSeqs: conversion.readyEventSeqs.length > 1 ? conversion.readyEventSeqs : undefined,
        latestReadyEventSeq: latestReadyEventSeq ?? undefined,
        latestReadyEventAt: latestReadyEventAt ?? undefined,
        reducerStateChanged: sidechainStateChanged || undefined,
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

function processUsageData(state: ReducerState, usage: UsageData, row: TranscriptOrderFields) {
    const previousUsage = state.latestUsage;
    const observations = state.latestUsageObservations ?? {};
    const observation = { id: row.id, seq: row.seq, createdAt: row.createdAt };
    const isNewerThan = (previous?: TranscriptOrderFields) => (
        !previous || compareTranscriptMessagesOldestFirst(observation, previous) > 0
    );
    const reportedWindow = readContextWindowTokensFromUsage(usage);
    const reportedContext = readContextUsedTokensFromUsage(usage);
    const hasTotals = usage.context_only !== true;
    const canDeriveContext = hasTotals && reportedWindow === null && usage.context_usage_scope !== 'turn_aggregate';

    // Transcript pages can arrive newest first. Only fields supplied by a
    // record advance their observation time.
    const updateTotals = hasTotals && isNewerThan(observations.totals);
    const updateContext = (reportedContext !== null || canDeriveContext) && isNewerThan(observations.contextSize);
    const updateWindow = reportedWindow !== null && isNewerThan(observations.contextWindow);
    if (!updateTotals && !updateContext && !updateWindow) return;

    const cacheCreation = usage.cache_creation_input_tokens ?? 0;
    const cacheRead = usage.cache_read_input_tokens ?? 0;
    const contextWindowTokens = updateWindow ? reportedWindow : previousUsage?.contextWindowTokens;
    const updatedObservations = {
        totals: updateTotals ? observation : observations.totals,
        contextSize: updateContext ? observation : observations.contextSize,
        contextWindow: updateWindow ? observation : observations.contextWindow,
    };
    state.latestUsage = {
        inputTokens: updateTotals ? usage.input_tokens : previousUsage?.inputTokens ?? 0,
        outputTokens: updateTotals ? usage.output_tokens : previousUsage?.outputTokens ?? 0,
        cacheCreation: updateTotals ? cacheCreation : previousUsage?.cacheCreation ?? 0,
        cacheRead: updateTotals ? cacheRead : previousUsage?.cacheRead ?? 0,
        contextSize: updateContext ? reportedContext ?? usage.input_tokens + cacheCreation + cacheRead : previousUsage?.contextSize ?? 0,
        contextSizeIsReported: updateContext ? reportedContext !== null : previousUsage?.contextSizeIsReported ?? false,
        ...(contextWindowTokens != null ? { contextWindowTokens } : {}),
        timestamp: Math.max(
            updatedObservations.totals?.createdAt ?? -Infinity,
            updatedObservations.contextSize?.createdAt ?? -Infinity,
            updatedObservations.contextWindow?.createdAt ?? -Infinity,
        ),
    };
    state.latestUsageObservations = updatedObservations;
}


/**
 * One sidechain's transcript, in the `Message` shape every transcript renderer already speaks.
 *
 * The reducer stores sidechains as flat `ReducerMessage` records and, until now, projected them
 * into `Message` in exactly one place: as the `children` of the tool-call that owns them. That is
 * unreachable for a sidechain NO tool call owns — an imported workflow-agent sidecar — so a details
 * host had no way to read one without re-implementing the conversion, which would be a second
 * message model for the same records.
 *
 * So the read lives here, beside both things it needs: the `sidechains` map and the one converter.
 * Returns a fresh array (empty when the sidechain is unknown), oldest first, in store order.
 */
export function readReducerSidechainMessages(
    state: ReducerState | null | undefined,
    sidechainId: string,
): Message[] {
    const normalizedSidechainId = sidechainId.trim();
    if (!state || !normalizedSidechainId) return [];
    const chain = state.sidechains.get(normalizedSidechainId);
    if (!chain || chain.length === 0) return [];

    const messages: Message[] = [];
    for (const reducerMsg of chain) {
        const message = convertReducerMessageToMessage(reducerMsg, state);
        if (message) messages.push(message);
    }
    return messages;
}

function convertReducerMessageToMessage(
    reducerMsg: ReducerMessage,
    state: ReducerState,
    ancestorMessageIds?: ReadonlySet<string>,
): Message | null {
    const observationMetadata: TranscriptObservationMetadata = {
        ...(reducerMsg.sourceCreatedAt !== undefined ? { sourceCreatedAt: reducerMsg.sourceCreatedAt } : {}),
        ...(reducerMsg.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: reducerMsg.sourceUpdatedAt } : {}),
        ...(reducerMsg.transcriptObservationProvenance !== undefined
            ? { transcriptObservationProvenance: reducerMsg.transcriptObservationProvenance }
            : {}),
        ...(reducerMsg.deliveryResolution !== undefined
            ? { deliveryResolution: reducerMsg.deliveryResolution }
            : {}),
    };
    if (reducerMsg.role === 'user' && reducerMsg.text !== null) {
        const displayText = typeof reducerMsg.meta?.displayText === 'string' ? reducerMsg.meta.displayText : undefined;
        return {
            id: reducerMsg.id,
            realID: reducerMsg.realID,
            ...(typeof reducerMsg.seq === 'number' ? { seq: reducerMsg.seq } : {}),
            ...(typeof reducerMsg.transcriptBlockIndex === 'number' ? { transcriptBlockIndex: reducerMsg.transcriptBlockIndex } : {}),
            localId: reducerMsg.localId,
            createdAt: reducerMsg.createdAt,
            kind: 'user-text',
            text: reducerMsg.text,
            ...(displayText !== undefined ? { displayText } : {}),
            meta: reducerMsg.meta,
            ...observationMetadata,
        };
    } else if (reducerMsg.role === 'agent' && reducerMsg.text !== null) {
        return {
            id: reducerMsg.id,
            realID: reducerMsg.realID,
            ...(typeof reducerMsg.seq === 'number' ? { seq: reducerMsg.seq } : {}),
            ...(typeof reducerMsg.transcriptBlockIndex === 'number' ? { transcriptBlockIndex: reducerMsg.transcriptBlockIndex } : {}),
            localId: reducerMsg.localId,
            createdAt: reducerMsg.createdAt,
            kind: 'agent-text',
            text: reducerMsg.text,
            ...(reducerMsg.isThinking && { isThinking: true }),
            ...(reducerMsg.peer && { peer: reducerMsg.peer }),
            meta: reducerMsg.meta,
            ...observationMetadata,
        };
    } else if (reducerMsg.role === 'agent' && reducerMsg.tool !== null) {
        if (ancestorMessageIds?.has(reducerMsg.id)) return null;

        // Convert children recursively
        let childMessages: Message[] = [];
        const toolId = typeof reducerMsg.tool.id === 'string' ? reducerMsg.tool.id.trim() : '';
        const sidechainKey =
            toolId.length > 0
                ? (!state.sidechains.has(toolId) && reducerMsg.realID ? reducerMsg.realID : toolId)
                : reducerMsg.realID ?? null;
        const children = sidechainKey ? state.sidechains.get(sidechainKey) || [] : [];
        let subagentModelId = reducerMsg.tool.subagentModelId;
        const isNativeSubagent = isGenericSubAgentToolName(reducerMsg.tool.name);
        if (children.length > 0) {
            const childAncestorMessageIds = new Set(ancestorMessageIds);
            childAncestorMessageIds.add(reducerMsg.id);
            for (let child of children) {
                if (isNativeSubagent && !subagentModelId) {
                    subagentModelId = firstString(child.meta?.sidechainAssistantModelId) ?? undefined;
                }
                let childMessage = convertReducerMessageToMessage(child, state, childAncestorMessageIds);
                if (childMessage) {
                    childMessages.push(childMessage);
                }
            }
        }

        return {
            id: reducerMsg.id,
            realID: reducerMsg.realID,
            ...(typeof reducerMsg.seq === 'number' ? { seq: reducerMsg.seq } : {}),
            ...(typeof reducerMsg.transcriptBlockIndex === 'number' ? { transcriptBlockIndex: reducerMsg.transcriptBlockIndex } : {}),
            localId: reducerMsg.localId,
            createdAt: reducerMsg.createdAt,
            kind: 'tool-call',
            tool: { ...reducerMsg.tool, ...(subagentModelId ? { subagentModelId } : {}) },
            children: childMessages,
            meta: reducerMsg.meta,
            ...observationMetadata,
        };
    } else if (reducerMsg.role === 'agent' && reducerMsg.event !== null) {
        return {
            id: reducerMsg.id,
            realID: reducerMsg.realID,
            ...(typeof reducerMsg.seq === 'number' ? { seq: reducerMsg.seq } : {}),
            ...(typeof reducerMsg.transcriptBlockIndex === 'number' ? { transcriptBlockIndex: reducerMsg.transcriptBlockIndex } : {}),
            localId: reducerMsg.localId,
            createdAt: reducerMsg.createdAt,
            kind: 'agent-event',
            event: reducerMsg.event,
            meta: reducerMsg.meta,
            ...observationMetadata,
        };
    }

    return null;
}
