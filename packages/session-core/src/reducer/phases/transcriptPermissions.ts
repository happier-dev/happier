import type { ToolCall } from '../../messages/messageTypes.js';
import { normalizeTranscriptSeq } from '../../messages/transcriptOrdering.js';
import { drainAndApplyOrphanToolResultsToMessage } from '../helpers/drainAndApplyOrphanToolResultsToMessage.js';
import { setThinkingMergeCursor } from '../helpers/mergeCursors.js';
import type { ReducerState } from '../reducer.js';
import type { TracedMessage } from '../reducerTracer.js';
import { markSidechainParentsChanged, resolveSidechainToolMessage } from './toolResults.js';

type TranscriptPermission = Omit<NonNullable<ToolCall['permission']>, 'id'>;

/** Returns whether the row changed the tool. A fuller record from the Agent's own state is never replaced. */
function applyTranscriptPermission(tool: ToolCall, permission: TranscriptPermission, options: Readonly<{ toolId: string; createdAt: number; hasCall: boolean }>): boolean {
    if (tool.permission && tool.permission.status !== 'pending') return false;
    if (permission.status === 'pending') {
        // A call that already has its outcome is no longer waiting for anybody.
        if (tool.permission || tool.state !== 'running') return false;
        tool.permission = { id: options.toolId, ...permission };
        tool.startedAt = null;
        return true;
    }
    tool.permission = { id: options.toolId, ...tool.permission, ...permission };
    if (tool.state !== 'running') return true;
    if (permission.status !== 'approved') {
        tool.state = 'error';
        tool.completedAt = options.createdAt;
    } else if (options.hasCall) {
        tool.startedAt ??= options.createdAt;
    } else {
        // Same placeholder as an approval read from Agent state; the arriving call sets it running again.
        tool.state = 'completed';
        tool.completedAt = options.createdAt;
        tool.result = 'Approved';
    }
    return true;
}

/**
 * Permission rows say that a tool call waits for an answer, or how it was answered. They annotate the
 * call, wherever it is, and are never a call themselves. Runs after every call and result of the batch
 * is in place, so live arrival and reopening end in the same state.
 */
export function runTranscriptPermissionsPhase(params: Readonly<{
    state: ReducerState;
    nonSidechainMessages: TracedMessage[];
    changed: Set<string>;
    allocateId: () => string;
}>): void {
    const { state, nonSidechainMessages, changed, allocateId } = params;
    for (const msg of nonSidechainMessages) {
        if (msg.role !== 'agent') continue;
        for (const c of msg.content) {
            if (c.type !== 'tool-call' || !c.permission) continue;
            const rootId = state.toolIdToMessageId.get(c.id);
            const child = resolveSidechainToolMessage(state, c.id);
            for (const messageId of [rootId, child?.messageId]) {
                const message = messageId ? state.messages.get(messageId) : undefined;
                if (!messageId || !message?.tool) continue;
                const applied = applyTranscriptPermission(message.tool, c.permission, {
                    toolId: c.id,
                    createdAt: msg.createdAt,
                    hasCall: message.realID !== null,
                });
                if (!applied) continue;
                changed.add(messageId);
                if (messageId === child?.messageId) markSidechainParentsChanged(state, child.sidechainId, changed);
            }
            if (rootId || child || c.permission.status !== 'pending') continue;

            const messageId = allocateId();
            state.messages.set(messageId, {
                id: messageId,
                // No call row yet: the call takes this message over when it arrives.
                realID: null,
                seq: normalizeTranscriptSeq(msg.seq),
                localId: null,
                role: 'agent',
                createdAt: msg.createdAt,
                text: null,
                tool: {
                    id: c.id,
                    name: c.name,
                    state: 'running',
                    input: c.input,
                    createdAt: msg.createdAt,
                    startedAt: null,
                    completedAt: null,
                    description: c.description,
                    result: undefined,
                    permission: { id: c.id, ...c.permission },
                },
                event: null,
                meta: msg.meta,
            });
            state.toolIdToMessageId.set(c.id, messageId);
            state.messageIds.set(msg.id, messageId);
            setThinkingMergeCursor(state, null, 'transcript-permission');
            changed.add(messageId);
            drainAndApplyOrphanToolResultsToMessage({ state, toolUseId: c.id, messageId, changed });
        }
    }
}
