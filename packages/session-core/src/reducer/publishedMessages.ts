import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { readSessionReactionWakeMetaV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { asRecord } from '../tools/normalization/normalize/_shared.js';
import type { Message, ToolCall } from '../messages/messageTypes.js';
import type { TranscriptObservationMetadata } from '../messages/transcriptObservationProvenance.js';
import type { ReducerMessage, ReducerState } from './reducer.js';
import { readTranscriptIndex } from './helpers/transcriptIndex.js';
import { readStreamSegmentMetaV1 } from './helpers/streamSegmentMeta.js';

type PublishedEntry = {
    message: Message;
    hasCycleSuppression: boolean;
    parentAncestorId: string | null;
    ancestorIds: readonly string[] | null;
};

// Published snapshots follow the reducer lifetime. Without a caller-supplied `changedIds` set,
// conversion always observes mutable rows and ancestor-dependent cycle suppression before retaining.
const publishedByState = new WeakMap<ReducerState, WeakMap<ReducerMessage, PublishedEntry>>();

function retainFields<T extends object>(previous: T | undefined, next: T): T {
    if (!previous) return next;
    const prevRecord = previous as Record<string, unknown>;
    const nextRecord = next as Record<string, unknown>;
    let previousKeyCount = 0;
    for (const key in prevRecord) {
        if (Object.hasOwn(prevRecord, key)) previousKeyCount += 1;
    }
    let nextKeyCount = 0;
    for (const key in nextRecord) {
        if (!Object.hasOwn(nextRecord, key)) continue;
        nextKeyCount += 1;
        if (!Object.hasOwn(prevRecord, key) || !Object.is(prevRecord[key], nextRecord[key])) {
            return next;
        }
    }
    return previousKeyCount === nextKeyCount ? previous : next;
}

function sameAncestors(entry: PublishedEntry, ancestors?: ReadonlySet<string>): boolean {
    const size = ancestors?.size ?? 0;
    if (size === 0) {
        return entry.parentAncestorId === null && entry.ancestorIds === null;
    }
    if (size === 1) {
        return entry.ancestorIds === null
            && entry.parentAncestorId !== null
            && ancestors!.has(entry.parentAncestorId);
    }
    if (!entry.ancestorIds || entry.ancestorIds.length !== size) return false;
    for (let i = 0; i < entry.ancestorIds.length; i += 1) {
        if (!ancestors!.has(entry.ancestorIds[i]!)) return false;
    }
    return true;
}

function captureAncestors(ancestors?: ReadonlySet<string>): Pick<PublishedEntry, 'parentAncestorId' | 'ancestorIds'> {
    const size = ancestors?.size ?? 0;
    if (size === 0) return { parentAncestorId: null, ancestorIds: null };
    if (size === 1) {
        return { parentAncestorId: ancestors!.values().next().value ?? null, ancestorIds: null };
    }
    return { parentAncestorId: null, ancestorIds: Array.from(ancestors!) };
}

export function convertReducerMessageToMessage(
    row: ReducerMessage,
    state: ReducerState,
    ancestors?: ReadonlySet<string>,
    changedIds?: ReadonlySet<string>,
): Message | null {
    let published = publishedByState.get(state);
    // The existing retraction event seals the assistant segment with an empty rewrite.
    // Keep its reducer identity for late frames, but remove it from published messages.
    if (row.role === 'agent' && row.text === '') {
        const segment = readStreamSegmentMetaV1(row.meta);
        if (segment?.segmentKind === 'assistant' && segment.segmentState === 'complete' && segment.textGeneration > 0) {
            published?.delete(row);
            return null;
        }
    }
    const previousEntry = published?.get(row);
    const previous = previousEntry?.message;
    // During an incremental reducer pass, any row outside `changedIds` was not mutated.
    // Non-tool-call projections (text/user/event), childless tool-calls, and nested tool-calls
    // without cycle suppression under identical ancestors reuse their published snapshot in O(1),
    // because reducer.ts transitively adds every ancestor of every changed sidechain child to `changedIds`.
    if (changedIds && previousEntry && previous && !changedIds.has(row.id)) {
        if (previous.kind !== 'tool-call') {
            return previous;
        }
        if (ancestors?.has(row.id)) {
            return null;
        }
        if (previous.children.length === 0 || (!previousEntry.hasCycleSuppression && sameAncestors(previousEntry, ancestors))) {
            return previous;
        }
    }

    const cycleTracker = { suppressed: false };
    const next = projectReducerMessage(row, state, ancestors, changedIds, cycleTracker);
    if (!next) return null;
    published ??= publishedByState.get(state);
    if (!published) {
        published = new WeakMap();
        publishedByState.set(state, published);
    }
    if (next.kind === 'tool-call' && previous?.kind === 'tool-call') {
        if (next.children.length === previous.children.length && next.children.every((child, index) => child === previous.children[index])) {
            next.children = previous.children;
        }
        if (next.tool.permission) next.tool.permission = retainFields(previous.tool.permission, next.tool.permission);
        next.tool = retainFields(previous.tool, next.tool);
    }
    const retained = retainFields(previous, next);
    const ancestorMeta = captureAncestors(ancestors);
    published.set(row, {
        message: retained,
        hasCycleSuppression: cycleTracker.suppressed,
        parentAncestorId: ancestorMeta.parentAncestorId,
        ancestorIds: ancestorMeta.ancestorIds,
    });
    return retained;
}

function projectQuestionForm(tool: ToolCall): unknown {
    const form = tool.permission?.status === 'pending' ? tool.permission.questionFormV1 : undefined;
    if (!form) return tool.input;
    const input = asRecord(tool.input);
    if (!input || !Array.isArray(input.questions) || input.questions.length !== form.length) return tool.input;

    return {
        ...input,
        questions: input.questions.map((field: unknown, index: number) => {
            const question = asRecord(field);
            if (!question) return field;
            const { allowCustom, required, multiple } = form[index]!;
            const selection = question.selection;
            return {
                ...question,
                allowCustom,
                required,
                ...(selection === 'single' || selection === 'multiple' ? { selection: multiple ? 'multiple' : 'single' } : {}),
                multiSelect: multiple,
                ...(Object.hasOwn(question, 'multiple') ? { multiple } : {}),
                freeform: allowCustom ? asRecord(question.freeform) ?? {} : false,
            };
        }),
    };
}

function projectReducerMessage(
    reducerMsg: ReducerMessage,
    state: ReducerState,
    ancestorMessageIds?: ReadonlySet<string>,
    changedIds?: ReadonlySet<string>,
    cycleTracker?: { suppressed: boolean },
): Message | null {
    const hasObservationMetadata =
        reducerMsg.sourceCreatedAt !== undefined
        || reducerMsg.sourceUpdatedAt !== undefined
        || reducerMsg.transcriptObservationProvenance !== undefined
        || reducerMsg.deliveryResolution !== undefined
        || reducerMsg.reactionWithdrawn === true
        || reducerMsg.notDelivered !== undefined
        || reducerMsg.followDeliveryProjection !== undefined
        || reducerMsg.messageActionReference !== undefined;
    const observationMetadata: TranscriptObservationMetadata | null = hasObservationMetadata ? {
        ...(reducerMsg.sourceCreatedAt !== undefined ? { sourceCreatedAt: reducerMsg.sourceCreatedAt } : {}),
        ...(reducerMsg.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: reducerMsg.sourceUpdatedAt } : {}),
        ...(reducerMsg.transcriptObservationProvenance !== undefined
            ? { transcriptObservationProvenance: reducerMsg.transcriptObservationProvenance }
            : {}),
        ...(reducerMsg.deliveryResolution !== undefined
            ? { deliveryResolution: reducerMsg.deliveryResolution }
            : {}),
        ...(reducerMsg.reactionWithdrawn === true ? { reactionWithdrawn: true as const } : {}),
        ...(reducerMsg.notDelivered !== undefined ? { notDelivered: reducerMsg.notDelivered } : {}),
        ...(reducerMsg.followDeliveryProjection !== undefined
            ? { followDeliveryProjection: reducerMsg.followDeliveryProjection }
            : {}),
        ...(reducerMsg.messageActionReference !== undefined
            ? { messageActionReference: reducerMsg.messageActionReference }
            : {}),
    } : null;
    if (reducerMsg.role === 'user' && reducerMsg.text !== null) {
        const admittedReactionWake = reducerMsg.reactionWakeAdmitted ? readSessionReactionWakeMetaV1(reducerMsg.meta) : null;
        const displayText = typeof reducerMsg.meta?.displayText === 'string' ? reducerMsg.meta.displayText : undefined;
        return {
            id: reducerMsg.id,
            realID: reducerMsg.realID,
            ...(typeof reducerMsg.seq === 'number' ? { seq: reducerMsg.seq } : {}),
            ...(typeof reducerMsg.transcriptBlockIndex === 'number' ? { transcriptBlockIndex: reducerMsg.transcriptBlockIndex } : {}),
            localId: reducerMsg.localId,
            createdAt: reducerMsg.createdAt,
            kind: 'user-text',
            ...(admittedReactionWake ? { admittedReactionWake } : {}),
            text: reducerMsg.text,
            ...(displayText !== undefined ? { displayText } : {}),
            meta: reducerMsg.meta,
            ...(reducerMsg.structuredPresentation !== undefined
                ? { structuredPresentation: reducerMsg.structuredPresentation }
                : {}),
            ...(observationMetadata ?? {}),
            ...(reducerMsg.accountActor !== undefined ? { accountActor: reducerMsg.accountActor } : {}),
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
            ...(reducerMsg.thinkingUpdatedAtMs === undefined ? {} : { thinkingUpdatedAtMs: reducerMsg.thinkingUpdatedAtMs }),
            ...(reducerMsg.peer && { peer: reducerMsg.peer }),
            meta: reducerMsg.meta,
            ...(reducerMsg.structuredPresentation !== undefined
                ? { structuredPresentation: reducerMsg.structuredPresentation }
                : {}),
            ...(observationMetadata ?? {}),
        };
    } else if (reducerMsg.role === 'agent' && reducerMsg.tool !== null) {
        if (ancestorMessageIds?.has(reducerMsg.id)) {
            if (cycleTracker) cycleTracker.suppressed = true;
            return null;
        }

        // Convert children recursively
        let childMessages: Message[] = [];
        const transcriptIndex = readTranscriptIndex(state);
        const toolId = typeof reducerMsg.tool.id === 'string' ? reducerMsg.tool.id.trim() : '';
        const sidechainKey = transcriptIndex.rows.get(reducerMsg.id)?.declaredSidechainId
            ?? (toolId.length > 0
                ? (!state.sidechains.has(toolId) && reducerMsg.realID ? reducerMsg.realID : toolId)
                : reducerMsg.realID);
        const subagentModelId = isGenericSubAgentToolName(reducerMsg.tool.name)
            ? (transcriptIndex.sidechainAssistantModels.get(toolId)
                ?? (sidechainKey ? transcriptIndex.sidechainAssistantModels.get(sidechainKey) : undefined))?.modelId
            : undefined;
        let children = sidechainKey ? state.sidechains.get(sidechainKey) : undefined;
        if (children && children.length > 0) {
            const published = publishedByState.get(state);
            let childAncestorMessageIds: Set<string> | undefined;
            for (let i = 0; i < children.length; i += 1) {
                const child = children[i]!;
                // Check WeakMap cache before reading any field other than `.id` on unchanged children.
                const cachedChild = changedIds ? published?.get(child) : undefined;
                if (changedIds && cachedChild && !changedIds.has(child.id)) {
                    const cachedMsg = cachedChild.message;
                    if (cachedMsg.kind !== 'tool-call') {
                        childMessages.push(cachedMsg);
                        continue;
                    }
                    if (!childAncestorMessageIds) {
                        childAncestorMessageIds = new Set(ancestorMessageIds);
                        childAncestorMessageIds.add(reducerMsg.id);
                    }
                    if (childAncestorMessageIds.has(child.id)) {
                        if (cycleTracker) cycleTracker.suppressed = true;
                        continue;
                    }
                    if (cachedMsg.children.length === 0 || (!cachedChild.hasCycleSuppression && sameAncestors(cachedChild, childAncestorMessageIds))) {
                        childMessages.push(cachedMsg);
                        continue;
                    }
                }
                let childMessage: Message | null;
                if (child.tool !== null) {
                    if (!childAncestorMessageIds) {
                        childAncestorMessageIds = new Set(ancestorMessageIds);
                        childAncestorMessageIds.add(reducerMsg.id);
                    }
                    if (childAncestorMessageIds.has(child.id)) {
                        if (cycleTracker) cycleTracker.suppressed = true;
                        continue;
                    }
                    childMessage = convertReducerMessageToMessage(child, state, childAncestorMessageIds, changedIds);
                    if (cycleTracker && !cycleTracker.suppressed && published?.get(child)?.hasCycleSuppression) {
                        cycleTracker.suppressed = true;
                    }
                } else {
                    childMessage = convertReducerMessageToMessage(child, state, undefined, changedIds);
                }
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
            tool: {
                ...reducerMsg.tool,
                input: projectQuestionForm(reducerMsg.tool),
                ...(subagentModelId ? { subagentModelId } : {}),
                ...(reducerMsg.tool.permission ? { permission: { ...reducerMsg.tool.permission } } : {}),
            },
            children: childMessages,
            meta: reducerMsg.meta,
            ...(observationMetadata ?? {}),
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
            ...(observationMetadata ?? {}),
        };
    }

    return null;
}
