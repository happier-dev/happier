import { compareTranscriptMessagesOldestFirst, type Message } from '@happier-dev/session-core/messages';

type EventMessage = Extract<Message, { kind: 'agent-event' }>;
export type TranscriptEventEmphasis = 'normal' | 'deemphasized';
export type TranscriptEventEmphasisByMessageId = Readonly<Record<string, TranscriptEventEmphasis>>;

export const EMPTY_TRANSCRIPT_EVENT_EMPHASIS: TranscriptEventEmphasisByMessageId = Object.freeze({});

function foldReadyEventEmphasis(ordered: Iterable<Message | undefined>): TranscriptEventEmphasisByMessageId {
    let emphasis: Record<string, TranscriptEventEmphasis> | undefined;
    let pending: string[] = [];
    for (const message of ordered) {
        if (message?.kind !== 'agent-event') continue;
        if (message.event.type !== 'ready') {
            pending.push(message.id);
            continue;
        }
        if (pending.length === 0) continue;
        emphasis ??= {};
        for (const id of pending) emphasis[id] = 'deemphasized';
        pending = [];
    }
    return emphasis ?? EMPTY_TRANSCRIPT_EVENT_EMPHASIS;
}

export function resolveTranscriptEventEmphasisByMessageId(input: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
    sessionActive: boolean;
}>): TranscriptEventEmphasisByMessageId {
    if (!input.sessionActive) return EMPTY_TRANSCRIPT_EVENT_EMPHASIS;
    const ordered = function* () {
        for (const id of input.messageIdsOldestFirst) yield input.messagesById[id];
    };
    return foldReadyEventEmphasis(ordered());
}

export type TranscriptEventEmphasisIndex = Readonly<{
    eventsById: ReadonlyMap<string, EventMessage>;
    emphasis: TranscriptEventEmphasisByMessageId;
}>;

export const EMPTY_TRANSCRIPT_EVENT_EMPHASIS_INDEX: TranscriptEventEmphasisIndex = {
    eventsById: new Map(),
    emphasis: EMPTY_TRANSCRIPT_EVENT_EMPHASIS,
};

/** Only event membership, order or the Ready marker can alter emphasis. */
export function applyTranscriptEventEmphasisChanges(
    previous: TranscriptEventEmphasisIndex | undefined,
    messages: Readonly<Record<string, Message>>,
    changed: readonly Message[],
): TranscriptEventEmphasisIndex {
    let events: Map<string, EventMessage> | undefined;
    if (!previous) {
        for (const row of Object.values(messages)) {
            if (row.kind === 'agent-event') (events ??= new Map()).set(row.id, row);
        }
    } else {
        for (const row of changed) {
            const before = previous.eventsById.get(row.id);
            const next = row.kind === 'agent-event' ? row : undefined;
            if (before === next || (before && next
                && (before.event.type === 'ready') === (next.event.type === 'ready')
                && compareTranscriptMessagesOldestFirst(before, next) === 0)) continue;
            events ??= new Map(previous.eventsById);
            if (next) events.set(row.id, next);
            else events.delete(row.id);
        }
    }
    if (!events) return previous ?? EMPTY_TRANSCRIPT_EVENT_EMPHASIS_INDEX;
    if (events.size === 0) return EMPTY_TRANSCRIPT_EVENT_EMPHASIS_INDEX;
    const next = foldReadyEventEmphasis([...events.values()].sort(compareTranscriptMessagesOldestFirst));
    const old = previous?.emphasis;
    const keys = Object.keys(next);
    const emphasis = old && Object.keys(old).length === keys.length && keys.every(id => old[id] === next[id]) ? old : next;
    return { eventsById: events, emphasis };
}
