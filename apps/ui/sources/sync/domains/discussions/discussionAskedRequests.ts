import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';

import { readAskedAnswer, readAskedRequest, type AskedRequest } from '@/components/questions/askSomebody/askedRequest';

const openedRequests = new WeakMap<DiscussionMessageContentV1, Map<string, AskedRequest | null>>();

export function isOwnDiscussionPost(message: DiscussionOpenedMessageV1, accountId: string): boolean {
    return message.authorAccountId === accountId && message.producerV1 === null;
}

export function readOpenedAskedRequest(message: DiscussionOpenedMessageV1, accountId: string): AskedRequest | null {
    if (!message.content || isOwnDiscussionPost(message, accountId)) return null;
    let requests = openedRequests.get(message.content);
    if (!requests) {
        requests = new Map();
        openedRequests.set(message.content, requests);
    }
    const cached = requests.get(accountId);
    if (cached !== undefined) return cached;
    const request = readAskedRequest(message.content, accountId);
    requests.set(accountId, request);
    return request;
}

/** The questions of a request this person already answered, each on its own; null once a reply answers all of them. */
export function answeredAskedQuestions(messages: readonly DiscussionOpenedMessageV1[], request: Pick<DiscussionOpenedMessageV1, 'id'>, accountId: string): ReadonlySet<number> | null {
    const answered = new Set<number>();
    for (const message of messages) {
        if (!isOwnDiscussionPost(message, accountId) || message.replyTarget?.kind !== 'message' || message.replyTarget.messageId !== request.id) continue;
        const { index } = readAskedAnswer(message.content);
        if (index === null) return null;
        answered.add(index);
    }
    return answered;
}

export function discussionAskedReplies(messages: readonly DiscussionOpenedMessageV1[], accountId: string) {
    const quoted = new Map<string, number>();
    let unquoted = 0;
    for (const message of messages) {
        if (!isOwnDiscussionPost(message, accountId)) continue;
        const target = message.replyTarget;
        if (target?.kind === 'message') quoted.set(target.messageId, Math.max(quoted.get(target.messageId) ?? 0, message.seq));
        else unquoted = Math.max(unquoted, message.seq);
    }
    return (request: DiscussionOpenedMessageV1) => {
        if (unquoted > request.seq) return true;
        if ((quoted.get(request.id) ?? 0) <= request.seq) return false;
        const count = readOpenedAskedRequest(request, accountId)?.questions.length ?? 1;
        if (count === 1) return true;
        // Several questions are answered one by one; the request waits for the last of them.
        const answered = answeredAskedQuestions(messages, request, accountId);
        return answered === null || Array.from({ length: count }, (_, index) => index).every(index => answered.has(index));
    };
}
