import type { DiscussionOpenedMessageV1, DiscussionReadInputV1, DiscussionReadResultV1 } from './actions.js';
import type { DiscussionMessagesResponseV1 } from './api.js';
import type { DiscussionMessageContentV1 } from './content.js';
import type { WorkflowListReadingV1 } from '../workflows/workflowReadingV1.js';
import { readAskedAnswer, readAskedRequest, type AskedRequest } from './askedRequest.js';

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
        if (!message.content || !isOwnDiscussionPost(message, accountId) || message.replyTarget?.kind !== 'message' || message.replyTarget.messageId !== request.id) continue;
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
        if (!message.content || !isOwnDiscussionPost(message, accountId)) continue;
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

/** Read the rest of an unbounded requested list at the first page's head. The caller owns transport and opening. */
export async function collectDiscussionAskedRequestPagesV1(
    first: DiscussionMessagesResponseV1,
    input: Pick<DiscussionReadInputV1, 'discussionId' | 'beforeSeq' | 'afterSeq' | 'throughSeq' | 'messageId' | 'localId' | 'limit'>,
    readOlderPage: (selection: Readonly<{ discussionId: string; beforeSeq: number; throughSeq: number }>) => Promise<DiscussionMessagesResponseV1>,
): Promise<DiscussionMessagesResponseV1 | null> {
    if (!first.hasMoreOlder || input.beforeSeq !== undefined || input.afterSeq !== undefined || input.throughSeq !== undefined
        || input.messageId !== undefined || input.localId !== undefined || input.limit !== undefined) return first;
    const pages = [first.messages];
    let page = first;
    while (page.hasMoreOlder) {
        const beforeSeq = page.messages[0]?.seq;
        if (beforeSeq === undefined || beforeSeq > first.messageSeq) return null;
        page = await readOlderPage({ discussionId: input.discussionId, beforeSeq, throughSeq: first.messageSeq });
        if (page.messageSeq !== first.messageSeq || page.messages.some(row => row.discussionId !== input.discussionId || row.seq >= beforeSeq)) return null;
        pages.push(page.messages);
    }
    return { ...first, messages: pages.reverse().flat(), hasMoreOlder: false };
}

/** The opened Discussion messages supply both the request membership and its person's existing answer semantics. */
export function projectDiscussionAskedRequestsV1(
    result: DiscussionReadResultV1,
    accountId: string,
    input: Pick<DiscussionReadInputV1, 'beforeSeq' | 'afterSeq' | 'throughSeq' | 'messageId' | 'localId'>
        & { askedRequestFields: NonNullable<DiscussionReadInputV1['askedRequestFields']> },
): WorkflowListReadingV1 {
    const fields = input.askedRequestFields;
    const coversReplies = input.beforeSeq === undefined && input.afterSeq === undefined && input.throughSeq === undefined
        && input.messageId === undefined && input.localId === undefined && !result.incomplete;
    const complete = coversReplies && !result.hasMoreOlder;
    const hasAnswer = discussionAskedReplies(result.messages, accountId);
    return {
        kind: 'list',
        subject: JSON.stringify([result.serverId, result.discussionId, accountId, [...fields].sort()]),
        complete,
        rows: result.messages.flatMap(message => {
            const request = readOpenedAskedRequest(message, accountId);
            if (!request) return [];
            const values: Record<(typeof fields)[number], string | number> = {
                question: request.questions.map(question => question.question).join('\n'),
                authorAccountId: message.authorAccountId ?? '',
                createdAt: message.createdAt,
            };
            return [{
                id: message.id,
                fields: Object.fromEntries(fields.map(field => [field, values[field]])),
                answered: hasAnswer(message) ? true : coversReplies ? false : null,
            }];
        }),
    };
}
