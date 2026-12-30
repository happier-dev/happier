import type { Message } from "./messageTypes.js";
import type { ReducerState } from "../reducer/reducer.js";
import { ReducerMessageIdMap } from "../reducer/helpers/messageIdMap.js";

type RouteLookupState = Pick<ReducerState, 'toolIdToMessageId' | 'sidechainToolIdToMessageId' | 'messageIds' | 'localIds' | 'transcriptMetadataIndex'>;

function normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function readNonBlankOpaqueString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export type StableSessionMessageRouteRef = Readonly<{
    kind: 'tool' | 'server' | 'local';
    value: string;
}>;

export function parseStableSessionMessageRouteId(routeMessageId: string | null | undefined): StableSessionMessageRouteRef | null {
    if (typeof routeMessageId === 'string' && routeMessageId.startsWith('local:')) {
        const value = readNonBlankOpaqueString(routeMessageId.slice('local:'.length));
        return value ? { kind: 'local', value } : null;
    }
    const normalizedRouteMessageId = normalizeNonEmptyString(routeMessageId);
    if (!normalizedRouteMessageId) return null;
    return parseStableRouteRef(normalizedRouteMessageId);
}

function parseStableRouteRef(routeMessageId: string): StableSessionMessageRouteRef | null {
    if (routeMessageId.startsWith('tool:')) {
        const value = normalizeNonEmptyString(routeMessageId.slice('tool:'.length));
        return value ? { kind: 'tool', value } : null;
    }
    if (routeMessageId.startsWith('server:')) {
        const value = normalizeNonEmptyString(routeMessageId.slice('server:'.length));
        return value ? { kind: 'server', value } : null;
    }
    return null;
}

export function isStableSessionMessageRouteId(routeMessageId: string | null | undefined): boolean {
    return parseStableSessionMessageRouteId(routeMessageId) !== null;
}

function readStableServerMessageId(message: Message): string | null {
    const maybeRealId = (message as Message & { realID?: unknown }).realID;
    return normalizeNonEmptyString(maybeRealId);
}

function readStableLocalMessageId(message: Message): string | null {
    return 'localId' in message ? readNonBlankOpaqueString(message.localId) : null;
}

function findOriginalMessageIdForInternalId(reducerState: RouteLookupState | null | undefined, internalMessageId: string): string | null {
    if (!reducerState?.messageIds) return null;
    // Reducers from createReducer keep the inverse; a hand-built Map (fixtures) is scanned.
    if (reducerState.messageIds instanceof ReducerMessageIdMap) {
        return normalizeNonEmptyString(reducerState.messageIds.originOf(internalMessageId));
    }
    for (const [originalId, mappedInternalId] of reducerState.messageIds.entries()) {
        if (mappedInternalId === internalMessageId) {
            return normalizeNonEmptyString(originalId);
        }
    }
    return null;
}

export function buildToolCallMessageRouteId(params: Readonly<{
    toolId?: string | null;
    fallbackMessageId?: string | null;
}>): string | null {
    if (typeof params.fallbackMessageId === 'string') {
        const stableFallbackRef = parseStableSessionMessageRouteId(params.fallbackMessageId);
        if (stableFallbackRef?.kind === 'local') return `local:${stableFallbackRef.value}`;
    }
    const stableFallbackMessageId = normalizeNonEmptyString(params.fallbackMessageId);
    if (isStableSessionMessageRouteId(stableFallbackMessageId)) {
        return stableFallbackMessageId;
    }
    const toolId = normalizeNonEmptyString(params.toolId);
    if (toolId) return `tool:${toolId}`;
    return stableFallbackMessageId;
}

export function buildMessageRouteId(message: Message): string {
    const stableServerMessageId = readStableServerMessageId(message);
    const stableLocalMessageId = readStableLocalMessageId(message);
    if (message.kind === 'tool-call') {
        return buildToolCallMessageRouteId({
            toolId: typeof message.tool.id === 'string' ? message.tool.id : null,
            fallbackMessageId:
                stableServerMessageId
                    ? `server:${stableServerMessageId}`
                    : stableLocalMessageId
                        ? `local:${stableLocalMessageId}`
                        : message.id,
        }) ?? (stableServerMessageId ? `server:${stableServerMessageId}` : stableLocalMessageId ? `local:${stableLocalMessageId}` : message.id);
    }
    return stableServerMessageId ? `server:${stableServerMessageId}` : stableLocalMessageId ? `local:${stableLocalMessageId}` : message.id;
}

export function buildSessionMessageRouteId(params: Readonly<{
    messageId: string;
    messagesById: Readonly<Record<string, Message>>;
    reducerState: RouteLookupState | null | undefined;
}>): string | null {
    const messageId = normalizeNonEmptyString(params.messageId);
    if (!messageId) return null;

    const message = params.messagesById[messageId];
    const originalMessageId = findOriginalMessageIdForInternalId(params.reducerState, messageId);
    if (originalMessageId) {
        return `server:${originalMessageId}`;
    }

    if (message) {
        const routeMessageId = buildMessageRouteId(message);
        if (routeMessageId !== messageId) {
            return routeMessageId;
        }
    }

    return message ? buildMessageRouteId(message) : messageId;
}

export function resolveMessageRouteIdForDisplay(params: Readonly<{
    message: Message;
    messagesById: Readonly<Record<string, Message>>;
    reducerState: RouteLookupState | null | undefined;
}>): string {
    const directRouteMessageId = buildMessageRouteId(params.message);
    const sessionRouteMessageId = buildSessionMessageRouteId({
        messageId: params.message.id,
        messagesById: params.messagesById,
        reducerState: params.reducerState,
    });

    if (typeof sessionRouteMessageId === 'string' && sessionRouteMessageId.startsWith('server:')) {
        return sessionRouteMessageId;
    }

    if (directRouteMessageId !== params.message.id) {
        return directRouteMessageId;
    }

    return sessionRouteMessageId ?? directRouteMessageId;
}

export function resolveSessionMessageRouteId(params: Readonly<{
    routeMessageId: string;
    messagesById: Readonly<Record<string, Message>>;
    reducerState: RouteLookupState | null | undefined;
}>): string | null {
    const parsedRouteRef = parseStableSessionMessageRouteId(params.routeMessageId);
    const routeMessageId = parsedRouteRef?.kind === 'local'
        ? `local:${parsedRouteRef.value}`
        : normalizeNonEmptyString(params.routeMessageId);
    if (!routeMessageId) return null;

    if (params.messagesById[routeMessageId]) {
        return routeMessageId;
    }

    const stableRef = parsedRouteRef ?? parseStableSessionMessageRouteId(routeMessageId);
    if (stableRef?.kind === 'tool') {
        return (
            params.reducerState?.toolIdToMessageId.get(stableRef.value)
            ?? params.reducerState?.sidechainToolIdToMessageId.get(stableRef.value)
            ?? null
        );
    }
    if (stableRef?.kind === 'server') {
        // Assistant text keeps its committed identity on the rendered row;
        // messageIds is also the reducer's processed-message/deduplication map
        // and does not index every assistant block. Reverse the same stable
        // identity used by buildMessageRouteId without changing reducer dedupe.
        const mappedId = params.reducerState?.messageIds.get(stableRef.value);
        if (mappedId && mappedId !== stableRef.value) return mappedId;
        const transcriptIndex = params.reducerState?.transcriptMetadataIndex;
        const indexedRows = transcriptIndex?.byId.get(stableRef.value);
        if (indexedRows && transcriptIndex) {
            for (const row of indexedRows) {
                if (row.tool && transcriptIndex.sidechainByMessageId.has(row.id)) return row.id;
            }
        }
        return mappedId
            ?? Object.values(params.messagesById).find(message => readStableServerMessageId(message) === stableRef.value)?.id
            ?? null;
    }
    if (stableRef?.kind === 'local') {
        return params.reducerState?.localIds.get(stableRef.value) ?? null;
    }

    return (
        params.reducerState?.toolIdToMessageId.get(routeMessageId)
        ?? params.reducerState?.sidechainToolIdToMessageId.get(routeMessageId)
        ?? params.reducerState?.localIds.get(routeMessageId)
        ?? params.reducerState?.messageIds.get(routeMessageId)
        ?? null
    );
}
