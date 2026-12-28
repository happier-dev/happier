import type { TracedMessage } from '../reducerTracer.js';
import type { ReducerState } from '../reducer.js';
import { applyToolResultUpdateToReducerMessage } from '../helpers/applyToolResultUpdateToReducerMessage.js';
import { bufferOrphanToolResult } from '../helpers/orphanToolResults.js';
import type { ToolResultUpdate } from '../helpers/toolResultUpdateTypes.js';
import { readTranscriptIndex } from '../helpers/transcriptIndex.js';

export function toToolResultUpdate(c: Readonly<{
    tool_use_id: string;
    content: unknown;
    is_error: boolean;
    permissions?: ToolResultUpdate['permissions'];
}>, source: Pick<TracedMessage, 'id' | 'seq' | 'rowUpdatedAt' | 'toolOutputAvailability' | 'isAuthoritativeUpdate'>): ToolResultUpdate {
    return {
        tool_use_id: c.tool_use_id,
        content: c.content,
        is_error: c.is_error,
        ...(c.permissions ? { permissions: c.permissions } : {}),
        ...(source.seq !== undefined && source.seq > 0 ? { seq: source.seq } : {}),
        ...(source.toolOutputAvailability ? { toolOutputAvailability: source.toolOutputAvailability } : {}),
        sourceMessageId: source.id,
        ...(source.rowUpdatedAt !== undefined ? { rowUpdatedAt: source.rowUpdatedAt } : {}),
        ...(source.isAuthoritativeUpdate === true ? { isAuthoritativeUpdate: true } : {}),
    };
}

/** AgentState creates permission-only mirrors with no transcript call identity. */
export function resolveSidechainPermissionMirror(state: ReducerState, toolUseId: string): string | null {
    const messageId = state.toolIdToMessageId.get(toolUseId);
    const message = messageId ? state.messages.get(messageId) : null;
    return message?.realID == null && message?.tool?.permission ? messageId ?? null : null;
}

/** Explicit scope selects its child; an unscoped result requires one current sidechain owner. */
export function resolveSidechainToolMessage(state: ReducerState, toolUseId: string, explicitSidechainId?: string): Readonly<{ messageId: string; sidechainId: string }> | null {
    const candidate = state.sidechainToolIdToMessageId.get(toolUseId);
    if (!candidate && !explicitSidechainId) return null;
    const owners = readTranscriptIndex(state).sidechainToolsByToolId.get(toolUseId);
    if (!owners || owners.size === 0) return null;
    if (explicitSidechainId) {
        let owner: string | null = null;
        for (const [messageId, sidechainId] of owners) {
            if (sidechainId !== explicitSidechainId) continue;
            if (owner && owner !== messageId) return null;
            owner = messageId;
        }
        return owner ? { messageId: owner, sidechainId: explicitSidechainId } : null;
    }
    if (owners.size !== 1) return null;
    const entry = owners.entries().next().value;
    return entry ? { messageId: entry[0], sidechainId: entry[1] } : null;
}

/** Root rows take precedence over an unscoped sidechain call with the same ID. */
export function resolveUnscopedToolMessageId(state: ReducerState, toolUseId: string): string | undefined {
    return state.toolIdToMessageId.get(toolUseId) ?? resolveSidechainToolMessage(state, toolUseId)?.messageId;
}

/** Actual sidechain calls own descendants; permission-only root mirrors do not. */
export function resolveSidechainParentMessageId(state: ReducerState, sidechainId: string): string | null {
    return state.sidechainToolIdToMessageId.get(sidechainId)
        ?? state.toolIdToMessageId.get(sidechainId)
        ?? null;
}

export function markSidechainParentsChanged(state: ReducerState, sidechainId: string, changed: Set<string>): void {
    const parentId = resolveSidechainParentMessageId(state, sidechainId);
    if (parentId) changed.add(parentId);
    const declaringParents = readTranscriptIndex(state).parentsByDeclaredSidechainId.get(sidechainId);
    if (declaringParents) {
        for (const parent of declaringParents) changed.add(parent.id);
    }
}

export function applySidechainToolResult(
    state: ReducerState,
    source: TracedMessage,
    sidechainId: string,
    content: Extract<Extract<TracedMessage, { role: 'agent' }>['content'][number], { type: 'tool-result' }>,
    contentIndex: number,
    changed: Set<string>,
): void {
    const toolUseId = content.tool_use_id;
    const toolResult = toToolResultUpdate(content, source);
    const owner = resolveSidechainToolMessage(state, toolUseId, sidechainId);
    if (!owner) {
        bufferOrphanToolResult({
            state,
            toolUseId,
            result: {
                key: `${source.id}:${contentIndex}`,
                sidechainId,
                createdAt: source.createdAt,
                meta: source.meta,
                toolResult,
            },
        });
    }
    const mirror = resolveSidechainPermissionMirror(state, toolUseId);
    for (const messageId of [owner?.messageId, mirror]) {
        if (!messageId) continue;
        const message = state.messages.get(messageId);
        if (!message) continue;
        applyToolResultUpdateToReducerMessage({
            message, messageId, toolResult, resultCreatedAt: source.createdAt, meta: source.meta, changed,
        });
    }
}

export function runToolResultsPhase(params: Readonly<{
    state: ReducerState;
    nonSidechainMessages: TracedMessage[];
    changed: Set<string>;
}>): void {
    const { state, nonSidechainMessages, changed } = params;

    //
    // Phase 3: Process non-sidechain tool results
    //

    for (let msg of nonSidechainMessages) {
        if (msg.role === 'agent') {
            for (const [contentIndex, content] of msg.content.entries()) {
                const c = content;
                if (c.type === 'tool-result') {
                    // Find the message containing this tool
                    const messageId = resolveUnscopedToolMessageId(state, c.tool_use_id);
                    if (!messageId) {
                        const toolResult = toToolResultUpdate(c, msg);
                        bufferOrphanToolResult({
                            state,
                            toolUseId: c.tool_use_id,
                            result: {
                                key: `${msg.id}:${contentIndex}`,
                                createdAt: msg.createdAt,
                                meta: msg.meta,
                                toolResult,
                            },
                        });
                        continue;
                    }

                    let message = state.messages.get(messageId);
                    if (!message || !message.tool) {
                        continue;
                    }
                    const toolResult = toToolResultUpdate(c, msg);
                    applyToolResultUpdateToReducerMessage({
                        message,
                        messageId,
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
