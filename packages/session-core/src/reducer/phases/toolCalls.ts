import type { TracedMessage } from "../reducerTracer.js";
import type { ToolCall } from "../../messages/messageTypes.js";
import { compareToolCalls } from "../../tools/toolComparison.js";
import type { ReducerState } from "../reducer.js";
import { drainAndApplyOrphanToolResultsToMessage } from "../helpers/drainAndApplyOrphanToolResultsToMessage.js";
import { isApprovedToolResultPlaceholder } from "../helpers/applyToolResultUpdateToReducerMessage.js";
import { setThinkingMergeCursor } from "../helpers/mergeCursors.js";
import { normalizeTranscriptSeq, transcriptBlockIndexFromContentIndex } from "../../messages/transcriptOrdering.js";
import { createTranscriptToolCallProjection } from "../helpers/toolCallProjection.js";
import { readRuntimeFullToolSnapshotKind } from "../helpers/runtimeToolSnapshot.js";
import { matchesPermissionTurn } from "./transcriptPermissions.js";

function applyRuntimeTerminalToolSnapshotState(tool: ToolCall, input: unknown, completedAt: number): void {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const acp = (input as Record<string, unknown>)._acp;
    if (!acp || typeof acp !== 'object' || Array.isArray(acp)) return;
    const status = (acp as Record<string, unknown>).status;
    if (status === 'completed') {
        tool.state = 'completed';
    } else if (status === 'failed' || status === 'cancelled') {
        tool.state = 'error';
    } else {
        return;
    }
    tool.completedAt = completedAt;
}

export function runToolCallsPhase(params: Readonly<{
    state: ReducerState;
    nonSidechainMessages: TracedMessage[];
    changed: Set<string>;
    allocateId: () => string;
    enableLogging: boolean;
    isPermissionRequestToolCall: (toolId: string, input: unknown) => boolean;
}>): void {
    const {
        state,
        nonSidechainMessages,
        changed,
        allocateId,
        enableLogging,
        isPermissionRequestToolCall,
    } = params;

    //
    // Phase 2: Process non-sidechain tool calls
    //

    if (enableLogging) {
        console.log(`[REDUCER] Phase 2: Processing tool calls`);
    }
    for (let msg of nonSidechainMessages) {
        if (msg.role === 'agent') {
            for (let contentIndex = 0; contentIndex < msg.content.length; contentIndex += 1) {
                const c = msg.content[contentIndex]!;
                if (c.type === 'tool-call' && !c.permission) {
                    const transcriptBlockIndex = transcriptBlockIndexFromContentIndex(contentIndex);
                    const candidateId = state.toolIdToMessageId.get(c.id);
                    const candidate = candidateId ? state.messages.get(candidateId) : undefined;
                    const linkedTurn = candidate?.tool?.permission?.toolCallId ? candidate.meta?.runtimeTurnId : undefined;
                    const existingMessageId = linkedTurn && !matchesPermissionTurn(msg, c.id, linkedTurn) ? undefined : candidateId;

                    if (existingMessageId != null) {
                        if (enableLogging) {
                            console.log(`[REDUCER] Found existing message for tool ${c.id}`);
                        }
                        // Update existing message with tool execution details
                        const message = state.messages.get(existingMessageId);
                        if (message?.tool) {
                            const takesOverPermission = message.realID === null && message.tool.permission !== undefined;
                            if (msg.meta) message.meta = { ...(message.meta ?? {}), ...msg.meta };
                            message.realID = msg.id;
                            const runtimeSnapshotKind = readRuntimeFullToolSnapshotKind(msg);
                            const incomingSeq = normalizeTranscriptSeq(msg.seq);
                            if (
                                takesOverPermission
                                || (incomingSeq !== null && (
                                    message.seq === null
                                    || (
                                        runtimeSnapshotKind === 'tool-call'
                                        && incomingSeq > message.seq
                                    )
                                ))
                            ) {
                                message.seq = incomingSeq;
                            }
                            if (message.transcriptBlockIndex == null) {
                                message.transcriptBlockIndex = transcriptBlockIndex;
                            }
                            state.messageIds.set(msg.id, existingMessageId);
                            if (!message.tool.id) {
                                message.tool.id = c.id;
                            }
                            if (typeof c.name === 'string' && c.name.length > 0 && message.tool.name !== c.name) {
                                message.tool.name = c.name;
                            }
                            message.tool.description = c.description;

                            // Merge updated tool input (ACP providers can send late-arriving titles, locations,
                            // or rawInput in subsequent tool_call updates).
                            const incomingInput = c.input;
                            if (incomingInput !== undefined) {
                                const existingInput = message.tool.input;
                                const existingObj = existingInput && typeof existingInput === 'object' && !Array.isArray(existingInput)
                                    ? (existingInput as Record<string, unknown>)
                                    : null;
                                const incomingObj = incomingInput && typeof incomingInput === 'object' && !Array.isArray(incomingInput)
                                    ? (incomingInput as Record<string, unknown>)
                                    : null;

                                const merged = runtimeSnapshotKind !== null
                                    ? incomingInput
                                    : existingObj && incomingObj
                                        ? (() => {
                                            // Preserve existing fields (permission args are authoritative), but allow
                                            // ACP metadata (_acp) to update over time.
                                            // A rewritten row holds the newest report, as it does after reopening.
                                            const base = msg.isAuthoritativeUpdate && !state.permissions.has(c.id)
                                                ? { ...existingObj, ...incomingObj }
                                                : { ...incomingObj, ...existingObj };
                                            const existingAcp = existingObj._acp && typeof existingObj._acp === 'object' && !Array.isArray(existingObj._acp)
                                                ? (existingObj._acp as Record<string, unknown>)
                                                : null;
                                            const incomingAcp = incomingObj._acp && typeof incomingObj._acp === 'object' && !Array.isArray(incomingObj._acp)
                                                ? (incomingObj._acp as Record<string, unknown>)
                                                : null;
                                            if (incomingAcp) {
                                                base._acp = { ...(existingAcp ?? {}), ...incomingAcp };
                                            }
                                            return base;
                                        })()
                                        : incomingInput;

                                const inputUnchanged = compareToolCalls(
                                    { name: c.name, arguments: existingInput },
                                    { name: c.name, arguments: merged }
                                );
                                if (!inputUnchanged) {
                                    message.tool.input = merged;
                                }
                            }

                            const isPendingPermissionRequest = isPermissionRequestToolCall(c.id, message.tool.input);
                            if (isPendingPermissionRequest) {
                                if (!message.tool.permission) {
                                    message.tool.permission = { id: c.id, status: 'pending' };
                                }
                                message.tool.startedAt = null;
                            } else if (runtimeSnapshotKind !== 'tool-progress' || message.tool.startedAt === null) {
                                message.tool.startedAt = msg.createdAt;
                            }

                            // If permission was approved and shown as completed (no tool), now it's running
                            if (isApprovedToolResultPlaceholder(message)) {
                                message.tool.state = 'running';
                                message.tool.completedAt = null;
                                message.tool.result = undefined;
                            }
                            if (runtimeSnapshotKind === 'tool-call') {
                                applyRuntimeTerminalToolSnapshotState(message.tool, message.tool.input, msg.createdAt);
                            }
                            changed.add(existingMessageId);
                        }
                    } else {
                        if (enableLogging) {
                            console.log(`[REDUCER] Creating new message for tool ${c.id}`);
                        }
                        const permission = state.permissions.get(c.id);
                        if (permission && enableLogging) {
                            console.log(`[REDUCER] Found stored permission for tool ${c.id}`);
                        }
                        const projection = createTranscriptToolCallProjection({
                            toolId: c.id,
                            sourceToolId: c.sourceToolId,
                            toolName: c.name,
                            toolInput: c.input,
                            description: c.description,
                            messageCreatedAt: msg.createdAt,
                            permission,
                            isPendingPermissionRequest: !permission && isPermissionRequestToolCall(c.id, c.input),
                        });
                        const toolCall = projection.toolCall;
                        if (readRuntimeFullToolSnapshotKind(msg) === 'tool-call') {
                            applyRuntimeTerminalToolSnapshotState(toolCall, c.input, msg.createdAt);
                        }

                        // Some providers persist pending permission requests as tool-call messages (without AgentState).
                        // Treat those tool-call inputs as pending permissions so the UI can render approval controls.
                        if (projection.pendingPermission) {
                            state.permissions.set(c.id, projection.pendingPermission);
                        }

                        let mid = allocateId();
		                        state.messages.set(mid, {
		                            id: mid,
		                            realID: msg.id,
		                            seq: normalizeTranscriptSeq(msg.seq),
		                            transcriptBlockIndex,
		                            localId: msg.localId ?? null,
		                            role: 'agent',
		                            createdAt: msg.createdAt,
		                            text: null,
		                            tool: toolCall,
	                            event: null,
	                            meta: msg.meta,
	                        });
                        state.messageIds.set(msg.id, mid);
	                        setThinkingMergeCursor(state, null, 'tool-call-phase');

                        state.toolIdToMessageId.set(c.id, mid);
                        changed.add(mid);

                        drainAndApplyOrphanToolResultsToMessage({
                            state,
                            toolUseId: c.id,
                            messageId: mid,
                            changed,
                        });
                    }
                }
            }
        }
    }
}
