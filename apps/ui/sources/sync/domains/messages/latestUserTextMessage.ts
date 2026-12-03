import type { Message } from './messageTypes';
import { compareTranscriptMessagesOldestFirst } from './transcriptOrdering';

/**
 * The newest committed `user-text` message in a transcript, scanning from the tail. The scan stops at
 * the first user message, so its cost is the length of the current agent turn, not the transcript.
 */
export function findLatestUserTextMessage(
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message | undefined>>,
): Message | null {
    for (let index = messageIdsOldestFirst.length - 1; index >= 0; index -= 1) {
        const message = messagesById[messageIdsOldestFirst[index]!];
        if (message?.kind === 'user-text') return message;
    }
    return null;
}

/** True when the user has sent a message after `message`: the transcript's single "answered" rule. */
export function isFollowedByUserTextMessage(message: Message, latestUserTextMessage: Message | null): boolean {
    return latestUserTextMessage !== null
        && compareTranscriptMessagesOldestFirst(message, latestUserTextMessage) < 0;
}
