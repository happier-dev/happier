import type { ToolCall } from "../../messages/messageTypes.js";
import type { TracedMessage } from "../reducerTracer.js";
import type { ReducerMessage, ReducerState } from "../reducer.js";
import { getSidechainThinkingMergeCursor, setSidechainThinkingMergeCursor } from "../helpers/mergeCursors.js";
import { applyToolResultUpdateToReducerMessage } from "../helpers/applyToolResultUpdateToReducerMessage.js";
import { normalizeThinkingChunk, unwrapThinkingText } from "../helpers/thinkingText.js";
import { readStreamSegmentMetaV1 } from "../helpers/streamSegmentMeta.js";
import { upsertStreamSegmentSnapshotMessage } from "../helpers/upsertStreamSegmentSnapshotMessage.js";
import { restoreSubagentToolFromSyntheticInterruption } from "../helpers/subagentInterruption.js";
import { isTranscriptRowStrictlyOlder, normalizeTranscriptSeq } from "../../messages/transcriptOrdering.js";
import { drainAndApplyOrphanToolResultsToMessage } from "../helpers/drainAndApplyOrphanToolResultsToMessage.js";
import { createEventRow, isVisibleTurnCancellation } from "./modeSwitchEvents.js";
import { toToolResultUpdate, markSidechainParentsChanged, resolveSidechainParentMessageId, resolveSidechainPermissionMirror, resolveSidechainToolMessage } from "./toolResults.js";
import { readTranscriptIndex } from "../helpers/transcriptIndex.js";
import { readRuntimeFullToolSnapshotKind, updatesAppliedToolCall } from "../helpers/runtimeToolSnapshot.js";
import { canExtendSidechainMessage, findSidechainMergeTarget, insertSidechainMessageInChronology, moveSidechainMessageToItsPlace } from "../helpers/sidechainChronology.js";

export function runSidechainsPhase(params: Readonly<{
    state: ReducerState;
    sidechainMessages: TracedMessage[];
    changed: Set<string>;
    allocateId: () => string;
    onChildInserted: (message: ReducerMessage, sidechainId: string) => void;
}>): boolean {
    const { state, sidechainMessages, changed, allocateId } = params;
    let stateChanged = false;

    //
    // Phase 4: Process sidechains and store them in state
    //

    // For each sidechain message, store it in the state and mark the Task as changed
    for (const msg of sidechainMessages) {
        if (!msg.sidechainId) continue;
        const sidechainId = msg.sidechainId;

        const streamSegmentMeta = readStreamSegmentMetaV1(msg.meta);
        const streamSegmentKind = streamSegmentMeta?.segmentKind ?? null;
        const streamSegmentLocalId = streamSegmentMeta?.segmentLocalId ?? msg.localId;
        const isStreamSegment = Boolean(streamSegmentKind && streamSegmentLocalId);

        // Skip if we already processed this message (durable stream segments are upserts and must be applied
        // repeatedly, and live updates of one running tool share its id).
        const updatesTool = updatesAppliedToolCall(msg);
        if (!isStreamSegment && !updatesTool && state.messageIds.has(msg.id)) continue;

        // Mark as processed
        state.messageIds.set(msg.id, msg.id);
        stateChanged = true;

        const modelId = msg.role === 'agent' ? msg.meta?.sidechainAssistantModelId : undefined;
        if (modelId && msg.role === 'agent') {
            const models = readTranscriptIndex(state).sidechainAssistantModels;
            const previous = models.get(sidechainId);
            if (!previous || !isTranscriptRowStrictlyOlder(msg, previous)) {
                models.set(sidechainId, { modelId, seq: msg.seq, createdAt: msg.createdAt });
                if (previous?.modelId !== modelId) markSidechainParentsChanged(state, sidechainId, changed);
            }
            // Native runtimes can record a model before there is transcript content to display.
            if (msg.content.length === 0 || (msg.content.length === 1
                && msg.content[0]?.type === 'text' && msg.content[0].text === '')) continue;
        }

        // Get or create the sidechain array for this Task
        const existingSidechain = state.sidechains.get(sidechainId) || [];
        const insertChild = (message: ReducerMessage) => {
            insertSidechainMessageInChronology(existingSidechain, message);
            params.onChildInserted(message, sidechainId);
            changed.add(message.id);
        };
        const moveChild = (message: ReducerMessage) => moveSidechainMessageToItsPlace(existingSidechain, message);
        const parentMessageId = resolveSidechainParentMessageId(state, sidechainId);
        const isChainTail = (messageId: string | null): boolean =>
            messageId != null && existingSidechain[existingSidechain.length - 1]?.id === messageId;

        // Pending commits real user anchors into Run sidechains. Native subagent
        // roots carry the same person-message projection as an agent prompt record.
        const userText = msg.role === 'user' ? msg.content.text
            : msg.role === 'agent' && msg.content[0]?.type === 'sidechain' ? msg.content[0].prompt
                : null;
        if (userText !== null) {
            const mid = allocateId();
            const userMsg: ReducerMessage = {
                id: mid,
                realID: msg.id,
                seq: normalizeTranscriptSeq(msg.seq),
                localId: msg.localId ?? null,
                role: 'user',
                createdAt: msg.createdAt,
                text: userText,
                tool: null,
                event: null,
                meta: msg.meta,
                ...(msg.structuredPresentation !== undefined ? { structuredPresentation: msg.structuredPresentation } : {}),
            };
            state.messages.set(mid, userMsg);
            state.messageIds.set(msg.id, mid);
            insertChild(userMsg);
            setSidechainThinkingMergeCursor(state, sidechainId, null, 'sidechain-root');
        } else if (msg.role === 'event') {
            if (isVisibleTurnCancellation(msg)) {
                const stopped = createEventRow(allocateId(), msg);
                state.messages.set(stopped.id, stopped);
                insertChild(stopped);
                setSidechainThinkingMergeCursor(state, sidechainId, null, 'sidechain-event');
            }
        } else if (msg.role === 'agent') {
            // Process agent content in sidechain
            for (const c of msg.content) {
                if (c.type === 'text') {
                    if (streamSegmentKind === 'assistant' && streamSegmentLocalId) {
                        const nextText = String(c.text ?? '');
                        const hasVisibleText = nextText.trim().length > 0;

                        const upsert = upsertStreamSegmentSnapshotMessage({
                            state,
                            allocateId,
                            localId: streamSegmentLocalId,
                            realID: msg.id,
                            createdAt: msg.createdAt,
                            seq: msg.seq,
                            isThinking: false,
                            text: nextText,
                            meta: msg.meta,
                            markChanged: (id) => changed.add(id),
                            onCreate: insertChild,
                            onPlaceChanged: moveChild,
                        });

                        if (upsert.accepted && hasVisibleText) {
                            setSidechainThinkingMergeCursor(state, sidechainId, null, 'sidechain-text-stream-segment');
                        }
                        continue;
                    }

                    const streamKey =
                        msg.meta && typeof (msg.meta as any).happierSidechainStreamKey === 'string'
                            ? String((msg.meta as any).happierSidechainStreamKey)
                            : null;

                    const last = findSidechainMergeTarget(existingSidechain, msg);
                    const textDelta = String(c.text ?? '');
                    const hasVisibleText = textDelta.trim().length > 0;

                    const canMerge =
                        streamKey &&
                        last &&
                        last.role === 'agent' &&
                        !last.isThinking &&
                        !last.peer &&
                        !c.peer &&
                        typeof last.text === 'string' &&
                        last.meta &&
                        typeof (last.meta as any).happierSidechainStreamKey === 'string' &&
                        String((last.meta as any).happierSidechainStreamKey) === streamKey;

                    if (canMerge) {
                        last.text = String(last.text ?? '') + String(c.text ?? '');
                        changed.add(last.id);
                        // Sidechain children must never be emitted as root-level transcript messages.
                        // Marking the owning Task/SubAgentRun tool-call as changed (below) is sufficient
                        // to refresh the child transcript in both the task view and the main session view.
                    } else {
                        const mid = allocateId();
                        const textMsg: ReducerMessage = {
                            id: mid,
                            realID: msg.id,
	                            seq: normalizeTranscriptSeq(msg.seq),
                            localId: msg.localId ?? null,
                            role: 'agent',
                            createdAt: msg.createdAt,
                            text: c.text,
                            isThinking: false,
                            ...(c.peer ? { peer: c.peer } : {}),
                            tool: null,
                            event: null,
                            meta: msg.meta,
                        };
                        state.messages.set(mid, textMsg);
                        insertChild(textMsg);
                    }

                    if (hasVisibleText) {
                        setSidechainThinkingMergeCursor(state, sidechainId, null, 'sidechain-text');
                    }
                } else if (c.type === 'thinking') {
                    if (streamSegmentKind === 'thinking' && streamSegmentLocalId) {
                        const nextText = typeof c.thinking === 'string' ? normalizeThinkingChunk(c.thinking) : '';
                        const hasVisibleText = nextText.trim().length > 0;
                        const upsert = upsertStreamSegmentSnapshotMessage({
                            state,
                            allocateId,
                            localId: streamSegmentLocalId,
                            realID: msg.id,
                            createdAt: msg.createdAt,
                            seq: msg.seq,
                            isThinking: true,
                            text: nextText,
                            meta: msg.meta,
                            markChanged: (id) => changed.add(id),
                            onCreate: insertChild,
                            onPlaceChanged: moveChild,
                        });

                        // A merge cursor may only point at the newest block: a re-delivered or
                        // older-page segment lands mid-array, and pointing the cursor there would
                        // make the next live chunk append into the middle of the transcript.
                        if (upsert.accepted && hasVisibleText && isChainTail(upsert.messageId)) {
                            setSidechainThinkingMergeCursor(
                                state,
                                sidechainId,
                                upsert.messageId,
                                'sidechain-thinking-stream-segment',
                            );
                        }
                        continue;
                    }

                    const chunk = typeof c.thinking === 'string' ? normalizeThinkingChunk(c.thinking) : '';
                    const hasVisibleText = chunk.trim().length > 0;
                    const hasParagraphBreak = chunk.includes('\n\n');
                    if (!hasVisibleText && !hasParagraphBreak) {
                        continue;
                    }

                    const cursorId = getSidechainThinkingMergeCursor(state, sidechainId);
                    const cursorMessage = cursorId != null ? state.messages.get(cursorId) : null;
                    if (
                        cursorMessage &&
                        canExtendSidechainMessage(msg, cursorMessage) &&
                        cursorMessage.role === 'agent' &&
                        cursorMessage.isThinking &&
                        typeof cursorMessage.text === 'string'
                    ) {
                        const merged = unwrapThinkingText(cursorMessage.text) + chunk;
                        cursorMessage.text = merged;
                        changed.add(cursorMessage.id);
                        setSidechainThinkingMergeCursor(state, sidechainId, cursorId, 'sidechain-thinking-append');
                    } else {
                        const last = findSidechainMergeTarget(existingSidechain, msg);
                        if (last && last.role === 'agent' && last.isThinking && typeof last.text === 'string') {
                            const merged = unwrapThinkingText(last.text) + chunk;
                            last.text = merged;
                            changed.add(last.id);
                            if (isChainTail(last.id)) {
                                setSidechainThinkingMergeCursor(state, sidechainId, last.id, 'sidechain-thinking-append');
                            }
                            // Sidechain children must never be emitted as root-level transcript messages.
                            // Marking the owning Task/SubAgentRun tool-call as changed (below) is sufficient
                            // to refresh the child transcript in both the task view and the main session view.
                        } else {
                            const mid = allocateId();
                            const textMsg: ReducerMessage = {
                                id: mid,
                                realID: msg.id,
	                                seq: normalizeTranscriptSeq(msg.seq),
                                localId: msg.localId ?? null,
                                role: 'agent',
                                createdAt: msg.createdAt,
                                text: chunk,
                                isThinking: true,
                                tool: null,
                                event: null,
                                meta: msg.meta,
                            };
                            state.messages.set(mid, textMsg);
                            insertChild(textMsg);
                            if (isChainTail(mid)) {
                                setSidechainThinkingMergeCursor(state, sidechainId, mid, 'sidechain-thinking-create');
                            }
                        }
                    }
                } else if (c.type === 'tool-call') {
                    // Live output and its stored call are one row, whichever arrives first.
                    const existingToolId = resolveSidechainToolMessage(state, c.id, sidechainId)?.messageId;
                    const existingTool = existingToolId !== undefined ? state.messages.get(existingToolId) : undefined;
                    const isStoredSnapshot = readRuntimeFullToolSnapshotKind(msg) === 'tool-call';
                    const adoptsApproval = existingTool?.realID === null && !!existingTool.tool?.permission?.toolCallId;
                    if (existingTool?.tool && (adoptsApproval || updatesTool || isStoredSnapshot || existingTool.seq === null)) {
                        if (adoptsApproval) {
                            existingTool.realID = msg.id;
                            existingTool.localId = msg.localId ?? null;
                            existingTool.meta = msg.meta;
                            existingTool.tool.name = c.name;
                            existingTool.tool.input = c.input;
                            existingTool.tool.description = c.description;
                            if (existingTool.tool.permission?.status === 'approved' && existingTool.tool.state === 'completed') {
                                existingTool.tool.state = 'running';
                                existingTool.tool.completedAt = null;
                                existingTool.tool.result = undefined;
                            }
                        } else if (updatesTool || isStoredSnapshot) existingTool.tool.input = c.input;
                        else existingTool.realID = msg.id;
                        const storedSeq = normalizeTranscriptSeq(msg.seq);
                        if (existingTool.seq == null && storedSeq !== null) {
                            existingTool.seq = storedSeq;
                            moveChild(existingTool);
                        }
                        changed.add(existingTool.id);
                        continue;
                    }

                    setSidechainThinkingMergeCursor(state, sidechainId, null, 'sidechain-tool-call');
                    // Check if there's already a permission message for this tool
                    const existingPermissionMessageId = state.toolIdToMessageId.get(c.id);

                    const mid = allocateId();
                    const toolCall: ToolCall = {
                        id: c.id,
                        name: c.name,
                        state: 'running' as const,
                        input: c.input,
                        createdAt: msg.createdAt,
                        startedAt: null,
                        completedAt: null,
                        description: c.description,
                        result: undefined,
                    };

                    // If there's a permission message, copy its permission info
                    if (existingPermissionMessageId != null) {
                        const permissionMessage = state.messages.get(existingPermissionMessageId);
                        if (permissionMessage?.tool?.permission) {
                            toolCall.permission = { ...permissionMessage.tool.permission };
                            // Update the permission message to show it's running
                            if (permissionMessage.tool.state !== 'completed' && permissionMessage.tool.state !== 'error') {
                                permissionMessage.tool.state = 'running';
                                permissionMessage.tool.startedAt = msg.createdAt;
                                permissionMessage.tool.description = c.description;
                                changed.add(existingPermissionMessageId);
                            }
                        }
                    }

                    const toolMsg: ReducerMessage = {
                        id: mid,
                        realID: msg.id,
	                        seq: normalizeTranscriptSeq(msg.seq),
                        localId: msg.localId ?? null,
                        role: 'agent',
                        createdAt: msg.createdAt,
                        text: null,
                        tool: toolCall,
                        event: null,
                        meta: msg.meta,
                    };
                    state.messages.set(mid, toolMsg);
                    insertChild(toolMsg);

                    // Map sidechain tool separately to avoid overwriting permission mapping
                    state.sidechainToolIdToMessageId.set(c.id, mid);
                } else if (c.type === 'tool-result') {
                    // Apply the scoped child result and its permission-only mirror.
                    const toolResult = toToolResultUpdate(c, msg);

                    // Update the sidechain tool message
                    const sidechainMessageId = resolveSidechainToolMessage(state, c.tool_use_id, sidechainId)?.messageId;
                    if (sidechainMessageId != null) {
                        const sidechainMessage = state.messages.get(sidechainMessageId);
                        if (sidechainMessage && sidechainMessage.tool) {
                            applyToolResultUpdateToReducerMessage({
                                message: sidechainMessage,
                                messageId: sidechainMessageId,
                                toolResult,
                                resultCreatedAt: msg.createdAt,
                                meta: msg.meta,
                                changed,
                            });
                        }
                    }

                    // Also update the main permission message if it exists
                    const permissionMessageId = resolveSidechainPermissionMirror(state, c.tool_use_id);
                    if (permissionMessageId != null) {
                        const permissionMessage = state.messages.get(permissionMessageId);
                        if (permissionMessage?.tool?.permission) {
                            applyToolResultUpdateToReducerMessage({
                                message: permissionMessage,
                                messageId: permissionMessageId,
                                toolResult,
                                resultCreatedAt: msg.createdAt,
                                meta: msg.meta,
                                changed,
                            });
                        }
                    }
                }
            }
        }

        // Update the sidechain in state
        state.sidechains.set(sidechainId, existingSidechain);

        // Find the Task/SubAgentRun tool message that owns this sidechain and mark it as changed.
        // Provider-agnostic contract: msg.sidechainId is the owning tool-call id. Orphan sidechains
        // remain hidden until that tool-call exists; they should never surface as root transcript rows.
        if (parentMessageId != null) {
            if (restoreSubagentToolFromSyntheticInterruption({ state, messageId: parentMessageId, sidechainId })) {
                stateChanged = true;
            }
            changed.add(parentMessageId);
        }
    }

    // Register every child in the batch before consuming unscoped outcomes, so colliding siblings
    // cannot make the first registered child look like the sole owner.
    for (const toolUseId of state.orphanToolResults.keys()) {
        if (state.toolIdToMessageId.has(toolUseId)) continue;
        const sidechain = resolveSidechainToolMessage(state, toolUseId);
        if (!sidechain) continue;
        drainAndApplyOrphanToolResultsToMessage({ state, toolUseId, messageId: sidechain.messageId, changed });
        stateChanged = true;
    }
    return stateChanged;
}
