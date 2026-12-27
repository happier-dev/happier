import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ToolCall } from '../../messages/messageTypes.js';
import { normalizeTranscriptSeq } from '../../messages/transcriptOrdering.js';
import { drainAndApplyOrphanToolResultsToMessage } from '../helpers/drainAndApplyOrphanToolResultsToMessage.js';
import { setThinkingMergeCursor } from '../helpers/mergeCursors.js';
import type { ReducerState } from '../reducer.js';
import type { TracedMessage } from '../reducerTracer.js';
import { markSidechainParentsChanged, resolveSidechainToolMessage } from './toolResults.js';

type ToolPermission = NonNullable<ToolCall['permission']>;
type TranscriptPermission = Omit<ToolPermission, 'id'>;

export type LinkedPermission = Readonly<{
    toolCallId: string;
    sidechainId?: string;
    permission: ToolPermission;
    name: string;
    input: unknown;
    createdAt: number;
    seq?: number;
}>;

function applyLinkedPermission(
    state: ReducerState,
    link: LinkedPermission,
    changed: Set<string>,
    allocateId: () => string,
    fromAgentState: boolean,
): void {
    const { toolCallId, sidechainId, createdAt } = link;
    const permission = { ...link.permission, toolCallId };
    const turnId = permission.turnId;
    const child = sidechainId
        ? resolveSidechainToolMessage(state, namespaceSidechainCallId({ sidechainId, toolCallId }), sidechainId)
        : null;
    const messageId = sidechainId ? child?.messageId : state.toolIdToMessageId.get(toolCallId);
    const message = messageId ? state.messages.get(messageId) : undefined;
    if (message?.tool && (sidechainId || (turnId && message.meta?.runtimeTurnId === turnId))) {
        const { id, ...details } = permission;
        const current = message.tool.permission;
        // The Agent's state carries richer answer and actor data than the transcript.
        if (fromAgentState && current?.id === id && current.status === permission.status) {
            const next = { ...current, ...permission };
            if (!sameStrictJsonValue(current, next)) {
                message.tool.permission = next;
                changed.add(message.id);
            }
        } else if (applyTranscriptPermission(message.tool, details, { toolId: id, createdAt, hasCall: message.realID !== null })) {
            changed.add(message.id);
        }
        if (child && changed.has(message.id)) markSidechainParentsChanged(state, child.sidechainId, changed);
        return;
    }
    if (sidechainId || !turnId || message || permission.status !== 'pending') return;

    // A Session can offer approval before publishing the call. Reserve that call's row in its turn.
    const id = allocateId();
    state.messages.set(id, {
        id,
        realID: null,
        seq: normalizeTranscriptSeq(link.seq),
        localId: null,
        role: 'agent',
        createdAt,
        text: null,
        tool: {
            id: toolCallId,
            name: link.name,
            state: 'running',
            input: link.input,
            createdAt,
            startedAt: null,
            completedAt: null,
            description: null,
            permission,
        },
        meta: { runtimeTurnId: turnId },
        event: null,
    });
    state.toolIdToMessageId.set(toolCallId, id);
    setThinkingMergeCursor(state, null, 'transcript-permission');
    changed.add(id);
    drainAndApplyOrphanToolResultsToMessage({ state, toolUseId: toolCallId, messageId: id, changed });
}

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
    linkedPermissions?: readonly LinkedPermission[];
    changed: Set<string>;
    allocateId: () => string;
}>): void {
    const { state, nonSidechainMessages, changed, allocateId } = params;
    for (const link of params.linkedPermissions ?? []) applyLinkedPermission(state, link, changed, allocateId, true);
    for (const msg of nonSidechainMessages) {
        if (msg.role !== 'agent') continue;
        for (const c of msg.content) {
            if (c.type !== 'tool-call' || !c.permission) continue;
            if (c.permission.toolCallId && c.permission.turnId) {
                applyLinkedPermission(state, {
                    toolCallId: c.permission.toolCallId,
                    permission: { id: c.id, ...c.permission },
                    name: c.name, input: c.input, createdAt: msg.createdAt, seq: msg.seq,
                }, changed, allocateId, false);
                continue;
            }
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
