import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import type { DiscussionTextMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import { readOpenedAskedRequest as openAskedRequest } from '@happier-dev/protocol/discussions/askedRequests';

import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

export { answeredAskedQuestions, discussionAskedReplies, isOwnDiscussionPost } from '@happier-dev/protocol/discussions/askedRequests';

const ANSWERED = ':\n';

/**
 * The reply in which whoever gave a question away says what they answered themself: "Answered:\nBlue". It is cut into
 * three texts, which the composer never writes: the Home shows a message's local id to its author alone.
 */
export const writeGiverAnswer = (answered: string, words: string): DiscussionTextMessageContentV1 =>
    ({ v: 1, parts: [answered, ANSWERED, words.trim() || '–'].map(text => ({ t: 'text' as const, text: text.normalize('NFC') })) });

/** What the giver answered, or null for every other message. */
export function readGiverAnswer({ content, replyTarget, producerV1 }: DiscussionOpenedMessageV1): string | null {
    if (!content || 'kind' in content || replyTarget?.kind !== 'message' || producerV1 !== null || content.parts.length !== 3) return null;
    const [answered, between, words] = content.parts;
    return answered?.t === 'text' && between?.t === 'text' && between.text === ANSWERED && words?.t === 'text' ? words.text : null;
}

export function readOpenedAskedRequest(message: DiscussionOpenedMessageV1, accountId: string) {
    const request = openAskedRequest(message, accountId);
    if (!request?.given) return request;
    return { ...request, given: { ...request.given, serverId: resolveServerProfileScopeIdForIdentifier(request.given.serverId) } };
}
