import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readWorkspaceWriteRefusalReasonV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ToolCall } from '../../messages/messageTypes.js';
import { asRecord } from '../../tools/normalization/normalize/_shared.js';
import { isApprovedToolResultPlaceholder } from '../helpers/applyToolResultUpdateToReducerMessage.js';
import { normalizeTranscriptSeq } from '../../messages/transcriptOrdering.js';
import { drainAndApplyOrphanToolResultsToMessage } from '../helpers/drainAndApplyOrphanToolResultsToMessage.js';
import { insertSidechainMessageInChronology } from '../helpers/sidechainChronology.js';
import { indexSidechainRow, readTranscriptIndex } from '../helpers/transcriptIndex.js';
import { setSidechainThinkingMergeCursor, setThinkingMergeCursor } from '../helpers/mergeCursors.js';
import type { ReducerMessage, ReducerState } from '../reducer.js';
import type { TracedMessage } from '../reducerTracer.js';
import { markSidechainParentsChanged, resolveSidechainToolMessage } from './toolResults.js';

type ToolPermission = NonNullable<ToolCall['permission']>;

export function matchesPermissionTurn(row: Readonly<{ meta?: ReducerMessage['meta'] }> | undefined,
    toolCallId: string, turnId: string | undefined): boolean {
    if (!row) return false;
    if (row.meta?.runtimeTurnId === turnId) return true;
    // A replayed native tool is addressed by its occurrence in place of a host turn.
    return row.meta?.source === 'runtime'
        && (row.meta.runtimeEventKind === 'tool-call' || row.meta.runtimeEventKind === 'tool-result')
        && row.meta.runtimeTurnId === toolCallId;
}

function linkedRootToolKey(toolCallId: string, turnId: string): string {
    return JSON.stringify([toolCallId, turnId]);
}

function findLinkedRootToolRowId(state: ReducerState, toolCallId: string, turnId: string | null | undefined): string | undefined {
    const id = turnId ? state.linkedRootToolRows?.get(linkedRootToolKey(toolCallId, turnId)) : undefined;
    // A nested call can adopt a root approval and move it into a sidechain.
    return id && !state.transcriptMetadataIndex?.sidechainByMessageId.has(id) ? id : undefined;
}

export function resolveRootToolCallRowId(state: ReducerState, call: TracedMessage, toolCallId: string): string | undefined {
    const scoped = findLinkedRootToolRowId(state, toolCallId, call.meta?.runtimeTurnId);
    if (scoped) return scoped;

    const id = state.toolIdToMessageId.get(toolCallId);
    const candidate = id ? state.messages.get(id) : undefined;
    const permission = candidate?.tool?.permission;
    return permission?.toolCallId && permission.turnId && !matchesPermissionTurn(call, toolCallId, permission.turnId)
        ? undefined : id;
}

/** A nested command uses its permission offer until the real call gives it a home. */
export function findRootCommandApproval(state: ReducerState, call: TracedMessage, tool: Readonly<{id: string; name: string}>): ReducerMessage | undefined {
    if (tool.name !== 'Bash') return;
    const messageId = state.toolIdToMessageId.get(tool.id);
    const message = messageId ? state.messages.get(messageId) : undefined;
    const permission = message?.tool?.permission;
    if (message?.realID !== null || !permission || message.tool?.name !== 'Bash') return;
    if (!permission.toolCallId) return permission.id === tool.id ? message : undefined;
    if (permission.toolCallId === tool.id && matchesPermissionTurn(call, tool.id, permission.turnId)) return message;
}
type TranscriptPermission = Omit<ToolPermission, 'id'>;

export type DeferredTranscriptPermission = Readonly<{ permission: ToolPermission; createdAt: number }>;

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
): boolean {
    const { toolCallId, sidechainId, createdAt } = link;
    const permission = { ...link.permission, toolCallId };
    const turnId = permission.turnId;
    if (!sidechainId && !turnId) return false;

    const callKey = sidechainId ? namespaceSidechainCallId({ sidechainId, toolCallId }) : toolCallId;
    const findRow = (key: string) => {
        const id = sidechainId
            ? resolveSidechainToolMessage(state, key, sidechainId)?.messageId
            : state.toolIdToMessageId.get(key);
        return id ? state.messages.get(id) : undefined;
    };
    const scopedId = sidechainId ? undefined : findLinkedRootToolRowId(state, toolCallId, turnId);
    const call = (scopedId ? state.messages.get(scopedId) : undefined)
        ?? findRow(callKey) ?? (sidechainId ? findRow(toolCallId) : undefined);
    const rememberRootOccurrence = (id: string) => {
        if (turnId && !sidechainId) {
            (state.linkedRootToolRows ??= new Map()).set(linkedRootToolKey(toolCallId, turnId), id);
        }
    };
    const requestRow = callKey === permission.id ? undefined : findRow(permission.id);
    const matchesScope = (row: ReducerMessage | undefined) => {
        const displayed = row?.tool?.permission;
        if (displayed?.id === permission.id && hasDifferentRequestTime(displayed, permission)) return false;
        if (sidechainId) return true;
        // A native result can replace the row's turn metadata after the request is attached.
        if (displayed?.turnId !== undefined && (displayed.id === permission.id || displayed.toolCallId === toolCallId)) {
            return displayed.turnId === turnId;
        }
        return matchesPermissionTurn(row, toolCallId, turnId);
    };
    // Keep an already displayed request addressable even when a reused vendor id points elsewhere.
    let message = requestRow?.tool?.permission?.id === permission.id && matchesScope(requestRow)
        ? requestRow
        : (matchesScope(call) ? call : undefined);
    const child = !message && !sidechainId ? resolveSidechainToolMessage(state, toolCallId) : null;
    if (child) {
        const candidate = state.messages.get(child.messageId);
        if (candidate?.tool?.name === 'Bash' && matchesScope(candidate)) message = candidate;
    }
    if (message?.tool) {
        const { id, ...details } = permission;
        const displayed = message.tool.permission;
        if (displayed && displayed.id !== id && displayed.toolCallId === toolCallId && displayed.turnId === turnId) {
            // Successive approvals for one call share its row. Older state or history must not
            // replace the current offer and its response target.
            if (permission.requestCreatedAt === undefined
                || (displayed.requestCreatedAt !== undefined && displayed.requestCreatedAt >= permission.requestCreatedAt)) return true;
            const approvedPlaceholder = message.realID === null && isApprovedToolResultPlaceholder(message);
            if (permission.status === 'pending' && message.tool.state !== 'running' && !approvedPlaceholder) return true;
            if (approvedPlaceholder) {
                message.tool.state = 'running';
                message.tool.completedAt = null;
                message.tool.result = undefined;
            }
            message.tool.permission = undefined;
        }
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
        // The Agent's state keeps an answer under the ids of the question it admitted. The call itself may carry none.
        const admitted = fromAgentState && message.tool.permission?.id === id ? asRecord(link.input) : null;
        if (admitted && Array.isArray(admitted.questions)) {
            const input = { ...asRecord(message.tool.input), ...admitted };
            if (!sameStrictJsonValue(message.tool.input, input)) {
                message.tool.input = input;
                changed.add(message.id);
            }
        }
        if (message.tool.permission?.id === id) {
            const toolIds = sidechainId || child ? state.sidechainToolIdToMessageId : state.toolIdToMessageId;
            if (!toolIds.has(id)) toolIds.set(id, message.id);
            if (child && changed.has(message.id)) markSidechainParentsChanged(state, child.sidechainId, changed);
            if (!child) rememberRootOccurrence(message.id);
            return true;
        }
        // A state update can arrive after the matching call and its outcome. Consume
        // the offer without reopening the call or creating a second approval row.
        if (permission.status === 'pending' && message.realID !== null && message.tool.state !== 'running') return true;
        if (!fromAgentState) return false;
    }

    const completed = link.completedFallback?.();
    if (permission.status !== 'pending' && !completed) return false;
    // Reserve the vendor's scoped row for a later call when possible. A conflicting row
    // keeps its own identity, and this request is displayed and answered under its request id.
    const toolIds = sidechainId ? state.sidechainToolIdToMessageId : state.toolIdToMessageId;
    const projectionId = (sidechainId ? findRow(callKey) : toolIds.has(callKey)) ? permission.id : callKey;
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
    rememberRootOccurrence(id);
    toolIds.set(projectionId, id);
    if (!toolIds.has(permission.id)) toolIds.set(permission.id, id);
    changed.add(id);
    if (sidechainId) {
        const chain = state.sidechains.get(sidechainId) ?? [];
        insertSidechainMessageInChronology(chain, row);
        state.sidechains.set(sidechainId, chain);
        indexSidechainRow(readTranscriptIndex(state), row, sidechainId);
        setSidechainThinkingMergeCursor(state, sidechainId, null, 'sidechain-permission');
    } else {
        setThinkingMergeCursor(state, null, 'transcript-permission');
        drainAndApplyOrphanToolResultsToMessage({ state, toolUseId: projectionId, messageId: id, changed });
    }
    return true;
}

function hasDifferentRequestTime(current: TranscriptPermission, incoming: TranscriptPermission): boolean {
    return current.requestCreatedAt !== undefined && incoming.requestCreatedAt !== undefined
        && current.requestCreatedAt !== incoming.requestCreatedAt;
}

/** Returns whether the row changed the tool. A fuller record from the Agent's own state is never replaced. */
function applyTranscriptPermission(tool: ToolCall, permission: TranscriptPermission, options: Readonly<{ toolId: string; createdAt: number; hasCall: boolean; input: unknown }>): boolean {
    const current = tool.permission;
    if (current && hasDifferentRequestTime(current, permission)) return false;
    if (permission.status === 'pending') {
        // The offered operands can arrive after the call completes or on an older page.
        // Recover them from the matching offer without restoring its pending state.
        if (tool.state !== 'running' || (current && current.status !== 'pending')) {
            if (current ? current.id !== options.toolId : !permission.toolCallId || !permission.turnId) return false;
            const requested = permission.nativeChoices ? asRecord(options.input) : null;
            if (!requested) return false;
            const input = { ...requested, ...asRecord(tool.input) };
            if (sameStrictJsonValue(tool.input, input)) return false;
            tool.input = input;
            return true;
        }
        if (tool.permission) {
            const { questionFormV1 } = permission;
            if (tool.permission.id !== options.toolId || !questionFormV1
                || sameStrictJsonValue(tool.permission.questionFormV1, questionFormV1)) return false;
            tool.permission = { ...tool.permission, questionFormV1 };
            return true;
        }
        tool.permission = { id: options.toolId, ...permission };
        // A call can arrive before its command is known; whoever answers must see what the request asks for.
        const requested = asRecord(options.input);
        if (requested && !permission.questionFormV1) tool.input = { ...asRecord(tool.input), ...requested };
        tool.startedAt = null;
        return true;
    }
    if (current && current.status !== 'pending') return false;
    const requestCreatedAt = permission.requestCreatedAt ?? tool.permission?.requestCreatedAt;
    tool.permission = { id: options.toolId, ...tool.permission, ...permission, requestCreatedAt };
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

export function applySidechainTranscriptPermission(
    state: ReducerState,
    sidechainId: string,
    msg: TracedMessage,
    content: Extract<Extract<TracedMessage, { role: 'agent' }>['content'][number], { type: 'tool-call' }>,
    changed: Set<string>,
    allocateId: () => string,
): boolean {
    const permission = content.permission;
    if (permission?.status !== 'denied') return false;
    const toolCallId = permission.toolCallId ?? (readWorkspaceWriteRefusalReasonV1(permission.reason) ? content.id : undefined);
    if (!toolCallId) return false;
    if (applyLinkedPermission(state, {
        sidechainId,
        toolCallId,
        permission: { id: content.id, ...permission },
        name: content.name,
        input: content.input,
        createdAt: msg.createdAt,
        seq: msg.seq,
        completedFallback: () => ({ createdAt: msg.createdAt, result: undefined }),
    }, changed, allocateId, false)) {
        markSidechainParentsChanged(state, sidechainId, changed);
    }
    return true;
}

type PermissionAnnotation = DeferredTranscriptPermission & Readonly<{
    rowId: string;
    name: string;
    input: unknown;
    description: ToolCall['description'];
    seq?: number;
    meta?: ReducerMessage['meta'];
}>;

function applyPermissionAnnotation(
    state: ReducerState,
    annotation: PermissionAnnotation,
    changed: Set<string>,
    allocateId: () => string,
): boolean {
    const { permission: { id: requestId, ...permission }, createdAt, input } = annotation;
    const storedWriteRefusal = permission.status === 'denied' && readWorkspaceWriteRefusalReasonV1(permission.reason);
    if (permission.toolCallId && permission.turnId) {
        return applyLinkedPermission(state, {
            ...annotation, toolCallId: permission.toolCallId,
            ...(storedWriteRefusal ? { completedFallback: () => ({ createdAt, result: undefined }) } : {}),
        }, changed, allocateId, false);
    }

    const sourceSeq = normalizeTranscriptSeq(annotation.seq);
    const raisedQuestionOffer = permission.status === 'pending' && permission.source === SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1;
    const rootId = state.toolIdToMessageId.get(requestId);
    const child = resolveSidechainToolMessage(state, requestId);
    let matched = false;
    const childCall = child ? state.messages.get(child.messageId) : undefined;
    const targetIds = childCall?.tool?.name === 'Bash' ? [rootId ?? child?.messageId] : [rootId, child?.messageId];
    for (const messageId of targetIds) {
        const message = messageId ? state.messages.get(messageId) : undefined;
        if (!messageId || !message?.tool) continue;
        const applied = applyTranscriptPermission(message.tool, permission, {
            toolId: requestId, createdAt, hasCall: message.realID !== null, input,
        });
        const displayed = message.tool.permission;
        const isSameRequest = displayed?.id === requestId && !hasDifferentRequestTime(displayed, permission);
        matched ||= isSameRequest;
        // A raised question's offer is its transcript source, even without a tool call.
        const receivedSource = isSameRequest && raisedQuestionOffer && message.seq == null && sourceSeq != null;
        if (receivedSource) message.seq = sourceSeq;
        if (!applied && !receivedSource) continue;
        changed.add(messageId);
        if (messageId === child?.messageId) markSidechainParentsChanged(state, child.sidechainId, changed);
    }
    if (rootId || child || (permission.status !== 'pending' && !storedWriteRefusal)) return matched;

    const messageId = allocateId();
    state.messages.set(messageId, {
        id: messageId,
        // No call row yet: the call takes this message over when it arrives.
        realID: null,
        seq: sourceSeq,
        localId: null,
        role: 'agent',
        createdAt,
        text: null,
        tool: {
            id: requestId,
            name: annotation.name,
            state: storedWriteRefusal ? 'error' : 'running',
            input,
            createdAt,
            startedAt: null,
            completedAt: storedWriteRefusal ? createdAt : null,
            description: annotation.description,
            result: undefined,
            permission: annotation.permission,
        },
        event: null,
        meta: annotation.meta,
    });
    state.toolIdToMessageId.set(requestId, messageId);
    state.messageIds.set(annotation.rowId, messageId);
    setThinkingMergeCursor(state, null, 'transcript-permission');
    changed.add(messageId);
    drainAndApplyOrphanToolResultsToMessage({ state, toolUseId: requestId, messageId, changed });
    return true;
}

function readPermissionOccurrenceKey(uuid: string, permission: ToolPermission): string | undefined {
    // The writer uses the offer's creation time in both row IDs, even when the settlement was written later.
    const suffix = permission.status === 'pending' ? ':pending' : ':settled';
    if (!uuid.startsWith(`permission-request:${permission.id}:`) || !uuid.endsWith(suffix)) return;
    const occurrence = uuid.slice(0, -suffix.length);
    const createdAt = occurrence.slice(`permission-request:${permission.id}:`.length);
    if (/^\d+$/.test(createdAt) && Number.isSafeInteger(Number(createdAt))) {
        permission.requestCreatedAt = Number(createdAt);
    }
    return permission.toolCallId && permission.turnId
        ? JSON.stringify([occurrence, permission.turnId, permission.toolCallId])
        : occurrence;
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
            const annotation: PermissionAnnotation = {
                rowId: msg.id, name: c.name, input: c.input, description: c.description,
                seq: msg.seq, meta: msg.meta, createdAt: msg.createdAt, permission: { id: c.id, ...c.permission },
            };
            const occurrence = readPermissionOccurrenceKey(c.uuid, annotation.permission);
            const matched = applyPermissionAnnotation(state, annotation, changed, allocateId);
            const pending = annotation.permission.status === 'pending';
            const deferred = state.deferredTranscriptPermissions;
            if (pending ? !matched || !deferred?.size : matched) continue;
            if (!occurrence) continue;
            if (!pending) {
                (state.deferredTranscriptPermissions ??= new Map()).set(occurrence, {
                    permission: annotation.permission, createdAt: annotation.createdAt,
                });
                continue;
            }
            const settlement = deferred?.get(occurrence);
            if (settlement && applyPermissionAnnotation(state, { ...annotation, ...settlement }, changed, allocateId)) {
                deferred?.delete(occurrence);
            }
        }
    }
}
