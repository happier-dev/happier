import type { Message } from "@happier-dev/session-core/messages";

type ContextCompactionLifecycleProjection = Readonly<{
    latestIndexByLifecycleId: ReadonlyMap<string, number>;
    indexByMessageId: ReadonlyMap<string, number>;
}>;

const EMPTY_INDEX_MAP: ReadonlyMap<string, number> = new Map<string, number>();

export function readContextCompactionLifecycleId(message: Message): string | null {
    if (message.kind !== 'agent-event') return null;
    if (message.event.type !== 'context-compaction') return null;

    const lifecycleId = message.event.lifecycleId;
    if (typeof lifecycleId !== 'string') return null;

    const trimmed = lifecycleId.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function resolveTranscriptMessageItemId(message: Message): string {
    const lifecycleId = readContextCompactionLifecycleId(message);
    return lifecycleId === null ? `msg:${message.id}` : `context-compaction:${lifecycleId}`;
}

/** A compaction runs while its start is the newest row: its end, or any later work, comes after it. */
export function isContextCompactionRunning(
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message | undefined>>,
): boolean {
    const newest = messagesById[messageIdsOldestFirst[messageIdsOldestFirst.length - 1] ?? ''];
    return newest?.kind === 'agent-event' && newest.event.type === 'context-compaction'
        && (newest.event.phase === 'started' || newest.event.phase === 'progress');
}

function collectContextCompactionLifecycleProjection(
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
): ContextCompactionLifecycleProjection {
    let latestIndexByLifecycleId: Map<string, number> | null = null;
    let indexByMessageId: Map<string, number> | null = null;

    for (let index = 0; index < messageIdsOldestFirst.length; index += 1) {
        const messageId = messageIdsOldestFirst[index]!;
        const message = messagesById[messageId];
        if (!message) continue;

        const lifecycleId = readContextCompactionLifecycleId(message);
        if (lifecycleId) {
            (latestIndexByLifecycleId ??= new Map()).set(lifecycleId, index);
            (indexByMessageId ??= new Map()).set(messageId, index);
        }
    }

    return {
        latestIndexByLifecycleId: latestIndexByLifecycleId ?? EMPTY_INDEX_MAP,
        indexByMessageId: indexByMessageId ?? EMPTY_INDEX_MAP,
    };
}

export function shouldHideSupersededContextCompactionMessage(
    message: Message,
    projection: ContextCompactionLifecycleProjection,
): boolean {
    const lifecycleId = readContextCompactionLifecycleId(message);
    if (lifecycleId === null) return false;

    const messageIndex = projection.indexByMessageId.get(message.id);
    const latestIndex = projection.latestIndexByLifecycleId.get(lifecycleId);
    return typeof messageIndex === 'number' && typeof latestIndex === 'number' && latestIndex > messageIndex;
}

export function filterVisibleContextCompactionLifecycleMessageIds(
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
): string[] {
    const projection = collectContextCompactionLifecycleProjection(messageIdsOldestFirst, messagesById);
    if (projection.latestIndexByLifecycleId.size === 0) {
        return messageIdsOldestFirst.slice();
    }

    return messageIdsOldestFirst.filter((messageId) => {
        const message = messagesById[messageId];
        return message ? !shouldHideSupersededContextCompactionMessage(message, projection) : true;
    });
}
