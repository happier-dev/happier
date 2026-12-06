import type { Message } from '../messages/messageTypes.js';
import type { TranscriptObservationMetadata } from '../messages/transcriptObservationProvenance.js';
import type { ReducerMessage, ReducerState } from './reducer.js';

// Published snapshots follow the reducer lifetime. Without a caller-supplied `changedIds` set,
// conversion always observes mutable rows and ancestor-dependent cycle suppression before retaining.
const publishedByState = new WeakMap<ReducerState, WeakMap<ReducerMessage, Message>>();

function retainFields<T extends object>(previous: T | undefined, next: T): T {
    if (!previous) return next;
    let previousKeyCount = 0;
    for (const key in previous) {
        if (Object.hasOwn(previous, key)) previousKeyCount += 1;
    }
    let nextKeyCount = 0;
    for (const key in next) {
        if (!Object.hasOwn(next, key)) continue;
        nextKeyCount += 1;
        if (!Object.hasOwn(previous, key) || !Object.is(Reflect.get(previous, key), Reflect.get(next, key))) {
            return next;
        }
    }
    return previousKeyCount === nextKeyCount ? previous : next;
}

export function convertReducerMessageToMessage(
    row: ReducerMessage,
    state: ReducerState,
    ancestors?: ReadonlySet<string>,
    changedIds?: ReadonlySet<string>,
): Message | null {
    let published = publishedByState.get(state);
    const previous = published?.get(row);
    // During an incremental reducer pass, any row outside `changedIds` was not mutated.
    // Non-tool-call projections (text/user/event) and childless tool-calls have no ancestor
    // cycle dependence, so reusing their published snapshot avoids O(K) sidechain re-projection.
    if (changedIds && previous && !changedIds.has(row.id)) {
        if (previous.kind !== 'tool-call') {
            return previous;
        }
        if (ancestors?.has(row.id)) {
            return null;
        }
        if (previous.children.length === 0) {
            return previous;
        }
    }

    const next = projectReducerMessage(row, state, ancestors, changedIds);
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
    published.set(row, retained);
    return retained;
}

function projectReducerMessage(
    reducerMsg: ReducerMessage,
    state: ReducerState,
    ancestorMessageIds?: ReadonlySet<string>,
    changedIds?: ReadonlySet<string>,
): Message | null {
    const hasObservationMetadata =
        reducerMsg.sourceCreatedAt !== undefined
        || reducerMsg.sourceUpdatedAt !== undefined
        || reducerMsg.transcriptObservationProvenance !== undefined
        || reducerMsg.deliveryResolution !== undefined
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
        ...(reducerMsg.followDeliveryProjection !== undefined
            ? { followDeliveryProjection: reducerMsg.followDeliveryProjection }
            : {}),
        ...(reducerMsg.messageActionReference !== undefined
            ? { messageActionReference: reducerMsg.messageActionReference }
            : {}),
    } : null;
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
            ...(reducerMsg.peer && { peer: reducerMsg.peer }),
            meta: reducerMsg.meta,
            ...(reducerMsg.structuredPresentation !== undefined
                ? { structuredPresentation: reducerMsg.structuredPresentation }
                : {}),
            ...(observationMetadata ?? {}),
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
        let children = sidechainKey ? state.sidechains.get(sidechainKey) || [] : [];
        if (children.length > 0) {
            const childAncestorMessageIds = new Set(ancestorMessageIds);
            childAncestorMessageIds.add(reducerMsg.id);
            for (let child of children) {
                let childMessage = convertReducerMessageToMessage(child, state, childAncestorMessageIds, changedIds);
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
            tool: { ...reducerMsg.tool, ...(reducerMsg.tool.permission ? { permission: { ...reducerMsg.tool.permission } } : {}) },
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
