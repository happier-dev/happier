import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ToolCall } from '../../messages/messageTypes.js';
import { asRecord } from '../../tools/normalization/normalize/_shared.js';
import { normalizeTranscriptSeq } from '../../messages/transcriptOrdering.js';
import { drainAndApplyOrphanToolResultsToMessage } from '../helpers/drainAndApplyOrphanToolResultsToMessage.js';
import { insertSidechainMessageInChronology } from '../helpers/sidechainChronology.js';
import { indexSidechainRow, readTranscriptIndex } from '../helpers/transcriptIndex.js';
import { setSidechainThinkingMergeCursor, setThinkingMergeCursor } from '../helpers/mergeCursors.js';
import type { ReducerMessage, ReducerState } from '../reducer.js';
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
    completedFallback?: () => Readonly<{ createdAt: number; result: unknown }>;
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
    if (!sidechainId && !turnId) return;

    const callKey = sidechainId ? namespaceSidechainCallId({ sidechainId, toolCallId }) : toolCallId;
    const findRow = (key: string) => {
        const id = sidechainId
            ? resolveSidechainToolMessage(state, key, sidechainId)?.messageId
            : state.toolIdToMessageId.get(key);
        return id ? state.messages.get(id) : undefined;
    };
    const call = findRow(callKey);
    const requestRow = callKey === permission.id ? undefined : findRow(permission.id);
    const matchesScope = (row: ReducerMessage | undefined) => sidechainId || row?.meta?.runtimeTurnId === turnId;
    // Keep an already displayed request addressable even when a reused vendor id points elsewhere.
    const message = requestRow?.tool?.permission?.id === permission.id && matchesScope(requestRow)
        ? requestRow
        : (matchesScope(call) ? call : undefined);
    if (message?.tool) {
        const { id, ...details } = permission;
        const current = message.tool.permission;
        // The Agent's state carries richer answer and actor data than the transcript.
        if (fromAgentState && current?.id === id && current.status === permission.status) {
            const next = { ...current, ...permission };
            if (!sameStrictJsonValue(current, next)) {
                message.tool.permission = next;
                changed.add(message.id);
            }
        } else if ((!current || current.id === id)
            && applyTranscriptPermission(message.tool, details, { toolId: id, createdAt, hasCall: message.realID !== null, input: link.input })) {
            changed.add(message.id);
        }
        if (message.tool.permission?.id === id) {
            if (!sidechainId && !state.toolIdToMessageId.has(id)) state.toolIdToMessageId.set(id, message.id);
            return;
        }
        if (!fromAgentState) return;
    }

    const completed = link.completedFallback?.();
    if (permission.status !== 'pending' && !completed) return;
    // Reserve the vendor's scoped row for a later call when possible. A conflicting row
    // keeps its own identity, and this request is displayed and answered under its request id.
    const toolIds = sidechainId ? state.sidechainToolIdToMessageId : state.toolIdToMessageId;
    const projectionId = toolIds.has(callKey) ? permission.id : callKey;
    const id = allocateId();
    const messageCreatedAt = completed?.createdAt ?? createdAt;
    const row: ReducerMessage = {
        id,
        realID: null,
        seq: normalizeTranscriptSeq(link.seq),
        localId: null,
        role: 'agent',
        createdAt: messageCreatedAt,
        text: null,
        tool: {
            id: projectionId,
            name: link.name,
            state: completed ? (permission.status === 'approved' ? 'completed' : 'error') : 'running',
            input: link.input,
            createdAt: messageCreatedAt,
            startedAt: null,
            completedAt: completed ? createdAt : null,
            description: null,
            result: completed?.result,
            permission,
        },
        meta: turnId ? { runtimeTurnId: turnId } : undefined,
        event: null,
    };
    state.messages.set(id, row);
    toolIds.set(projectionId, id);
    changed.add(id);
    if (sidechainId) {
        const chain = state.sidechains.get(sidechainId) ?? [];
        insertSidechainMessageInChronology(chain, row);
        state.sidechains.set(sidechainId, chain);
        indexSidechainRow(readTranscriptIndex(state), row, sidechainId);
        setSidechainThinkingMergeCursor(state, sidechainId, null, 'sidechain-permission');
    } else {
        if (!toolIds.has(permission.id)) toolIds.set(permission.id, id);
        setThinkingMergeCursor(state, null, 'transcript-permission');
        drainAndApplyOrphanToolResultsToMessage({ state, toolUseId: projectionId, messageId: id, changed });
    }
}

/** Returns whether the row changed the tool. A fuller record from the Agent's own state is never replaced. */
function applyTranscriptPermission(tool: ToolCall, permission: TranscriptPermission, options: Readonly<{ toolId: string; createdAt: number; hasCall: boolean; input: unknown }>): boolean {
    if (tool.permission && tool.permission.status !== 'pending') return false;
    if (permission.status === 'pending') {
        // A call that already has its outcome is no longer waiting for anybody.
        if (tool.permission || tool.state !== 'running') return false;
        tool.permission = { id: options.toolId, ...permission };
        // A call can arrive before its command is known; whoever answers must see what the request asks for.
        const requested = asRecord(options.input);
        if (requested) tool.input = { ...asRecord(tool.input), ...requested };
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
 * Apply approvals after the batch's calls and results. An approval with no matching call can
 * stand on its own so its question or answer remains visible.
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
                    input: c.input,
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
