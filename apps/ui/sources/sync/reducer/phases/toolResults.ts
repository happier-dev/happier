import type { TracedMessage } from '../reducerTracer';
import type { ReducerState } from '../reducer';
import { readToolResultProgressOffset } from '../helpers/streamingToolResult';
import { applyToolResultUpdateToReducerMessage } from '../helpers/applyToolResultUpdateToReducerMessage';
import { bufferOrphanToolResult } from '../helpers/orphanToolResults';
import type { ToolResultUpdate } from '../helpers/toolResultUpdateTypes';
import { selectToolResultSessionMediaMeta } from '@/sync/domains/sessionMedia/sessionMediaMessageMeta';
import type { NormalizedMessage } from '@/sync/typesRaw/normalize';

type NormalizedToolResult = Extract<Extract<NormalizedMessage, { role: 'agent' }>['content'][number], { type: 'tool-result' }>;

export function toToolResultUpdate(c: NormalizedToolResult): ToolResultUpdate {
    return {
        tool_use_id: c.tool_use_id,
        content: c.content,
        is_error: c.is_error,
        ...(c.subagentModelId ? { subagentModelId: c.subagentModelId } : {}),
        ...(c.permissions ? { permissions: c.permissions } : {}),
    };
}

/** AgentState creates permission-only mirrors with no transcript call identity. */
export function resolveSidechainPermissionMirror(state: ReducerState, toolUseId: string): string | null {
    const messageId = state.toolIdToMessageId.get(toolUseId);
    const message = messageId ? state.messages.get(messageId) : null;
    return message?.realID == null && message?.tool?.permission ? messageId ?? null : null;
}

/** Transcript descendants belong to the nested call rather than its permission mirror. */
export function resolveSidechainParentMessageId(state: ReducerState, sidechainId: string): string | null {
    return state.sidechainToolIdToMessageId.get(sidechainId)
        ?? state.toolIdToMessageId.get(sidechainId)
        ?? null;
}

/** Explicit scope selects its child; an unscoped result requires one current sidechain owner. */
export function resolveSidechainToolMessage(state: ReducerState, toolUseId: string, explicitSidechainId?: string): Readonly<{ messageId: string; sidechainId: string }> | null {
    const candidate = state.sidechainToolIdToMessageId.get(toolUseId);
    if (!candidate && !explicitSidechainId) return null;
    let owner: string | null = null;
    let ownerSidechainId: string | null = null;
    for (const [sidechainId, sidechain] of state.sidechains) {
        if (explicitSidechainId && sidechainId !== explicitSidechainId) continue;
        for (const message of sidechain) {
            if (message.tool?.id !== toolUseId) continue;
            if (owner && owner !== message.id) return null;
            owner = message.id;
            ownerSidechainId = sidechainId;
        }
    }
    return owner && ownerSidechainId ? { messageId: owner, sidechainId: ownerSidechainId } : null;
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
                    const resultMeta = selectToolResultSessionMediaMeta(msg, c.tool_use_id);
                    // Find the message containing this tool
                    const mainMessageId = state.toolIdToMessageId.get(c.tool_use_id);
                    const sidechain = mainMessageId ? null : resolveSidechainToolMessage(state, c.tool_use_id);
                    const messageId = mainMessageId ?? sidechain?.messageId;
                    if (!messageId) {
                        const toolResult = toToolResultUpdate(c);
                        const offset = readToolResultProgressOffset(msg);
                        // Orphans with equal timestamps drain in lexical key order, progress before completion.
                        const phase = offset === null ? 'final' : String(offset).padStart(String(Number.MAX_SAFE_INTEGER).length, '0');
                        bufferOrphanToolResult({
                            state,
                            toolUseId: c.tool_use_id,
                            result: {
                                key: `${msg.id}:${contentIndex}:${phase}`,
                                createdAt: msg.createdAt,
                                meta: resultMeta,
                                toolResult,
                            },
                        });
                        continue;
                    }

                    let message = state.messages.get(messageId);
                    if (!message || !message.tool) {
                        continue;
                    }
                    const toolResult = toToolResultUpdate(c);
                    applyToolResultUpdateToReducerMessage({
                        message,
                        messageId,
                        toolResult,
                        resultCreatedAt: msg.createdAt,
                        meta: resultMeta,
                        changed,
                    });
                }
            }
        }
    }
}
