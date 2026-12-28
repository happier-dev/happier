import { createReducer, reducer, type ReducerState } from '@happier-dev/session-core/reducer';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import type { AgentState } from '@happier-dev/session-core/state';
import { sortTranscriptMessagesOldestFirst, type Message } from '@happier-dev/session-core/messages';
import { sortNormalizedMessagesOldestFirst } from '@/utils/sessions/sortNormalizedMessagesOldestFirst';
import type { Metadata } from '@happier-dev/session-core/state';
import { readSharedMetadataPresentationCompletedRequests } from '@happier-dev/session-core/pending';

export function createPublicSharePresentationAgentState(
    metadata: Metadata | null,
    metadataLayoutVersion: unknown,
): AgentState {
    return {
        completedRequests: readSharedMetadataPresentationCompletedRequests(
            metadata,
            metadataLayoutVersion,
        ),
    } as AgentState;
}

export type PublicShareTranscriptFold = Readonly<{ messages: Message[]; reducerState: ReducerState }>;

/**
 * Adds one page to what the visitor already reads (`null` for the first page). As in the Session store,
 * an older page joins the running fold: rows on screen keep their ids, and with them the reader's place.
 */
export function reducePublicShareTranscript(
    previous: PublicShareTranscriptFold | null,
    page: readonly NormalizedMessage[],
    agentState: AgentState,
    mainHistoryStartLoaded = false,
): PublicShareTranscriptFold {
    const ordered = [...page];
    sortNormalizedMessagesOldestFirst(ordered);
    const reducerState = previous?.reducerState ?? createReducer();
    const messagesById = new Map(previous?.messages.map((message) => [message.id, message]));
    const update = reducer(reducerState, ordered, agentState, [], { mainHistoryStartLoaded });
    for (const id of update.removedRootMessageIds ?? []) messagesById.delete(id);
    for (const message of update.messages) {
        messagesById.set(message.id, message);
    }
    return { messages: sortTranscriptMessagesOldestFirst([...messagesById.values()]), reducerState };
}
