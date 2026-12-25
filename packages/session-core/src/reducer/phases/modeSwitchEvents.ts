import type { TracedMessage } from "../reducerTracer.js";
import type { ReducerMessage, ReducerState } from "../reducer.js";
import { setThinkingMergeCursor } from "../helpers/mergeCursors.js";
import { normalizeTranscriptSeq } from "../../messages/transcriptOrdering.js";

type TracedEvent = Extract<TracedMessage, { role: 'event' }>;

/** A person stopped this answer. Its row says so where the answer is: in the Session, or in its Run. */
export function isUserStoppedAnswer(msg: TracedEvent): boolean {
    return msg.content.type === 'task-lifecycle' && msg.content.event === 'turn_cancelled' && msg.content.cause === 'user';
}

export function createEventRow(id: string, msg: TracedEvent): ReducerMessage {
    return {
        id,
        realID: msg.id,
        seq: normalizeTranscriptSeq(msg.seq),
        localId: msg.localId ?? null,
        role: 'agent',
        createdAt: msg.createdAt,
        event: msg.content,
        tool: null,
        text: null,
        meta: msg.meta,
    };
}

export function runModeSwitchEventsPhase(params: Readonly<{
    state: ReducerState;
    nonSidechainMessages: TracedMessage[];
    changed: Set<string>;
    allocateId: () => string;
}>): void {
    const { state, nonSidechainMessages, changed, allocateId } = params;

    //
    // Phase 5: Process mode-switch messages
    //

    for (let msg of nonSidechainMessages) {
        if (msg.role === 'event') {
            if (state.messageIds.has(msg.id)) {
                continue;
            }
            state.messageIds.set(msg.id, msg.id);

            if (msg.content.type === 'task-lifecycle' && !isUserStoppedAnswer(msg)) continue;

            let mid = allocateId();
            state.messages.set(mid, createEventRow(mid, msg));
            setThinkingMergeCursor(state, null, 'event-message');
            changed.add(mid);
        }
    }
}
