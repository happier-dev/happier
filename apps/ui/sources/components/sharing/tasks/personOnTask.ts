import type { TaskPersonTopProps } from '@happier-dev/plugin-ui/components';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { resolveTodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { readReturnedTaskEdition } from '@/sync/ops/discussions/returnTaskEdition';

type Edition = Readonly<{ artifactId: string; bodyVersion: number; title: string }>;
export type PersonOnTask =
    | { kind: 'asked'; accountId: string }
    | { kind: 'waiting' | 'onIt' | 'mine' | 'givenBack'; accountId: string; line?: string }
    | { kind: 'working'; accountId: string; mine: boolean; line?: string }
    | { kind: 'returned'; accountId: string; words: string; edition: Edition; done: boolean };

type Facts = Pick<TaskPersonTopProps, 'state' | 'done' | 'responsible' | 'ask' | 'hasAgentClaim'>;

function words(post: DiscussionOpenedMessageV1): string {
    return post.content && 'parts' in post.content
        ? post.content.parts.flatMap(part => part.t === 'text' ? [part.text] : []).join('').trim()
        : '';
}

export function personOnTask(viewer: string, task: Facts, posts: readonly DiscussionOpenedMessageV1[]): PersonOnTask | null {
    const { responsible, ask, hasAgentClaim } = task;
    if (!ask || (ask.to === viewer && ask.answer === 'not_now')) return null;
    const state = resolveTodoStateV1(task);

    let latestReturn: DiscussionOpenedMessageV1 | undefined;
    let latestLine: DiscussionOpenedMessageV1 | undefined;
    for (const post of posts) {
        if (post.authorAccountId !== ask.to || post.createdAt < ask.at || post.producerV1) continue;
        if (readReturnedTaskEdition(post.content)) {
            if (!latestReturn || post.seq > latestReturn.seq) latestReturn = post;
        } else if (words(post) && (!latestLine || post.seq > latestLine.seq)) latestLine = post;
    }
    const edition = latestReturn && readReturnedTaskEdition(latestReturn.content);
    if (latestReturn && edition) return { kind: 'returned', accountId: ask.to, words: words(latestReturn), edition, done: state === 'completed' };
    if (state === 'completed' || state === 'canceled') return null;
    const line = latestLine && words(latestLine);
    const recipient = { accountId: ask.to, ...(line ? { line } : {}) };
    if (responsible === ask.to && state === 'started' && hasAgentClaim) return { kind: 'working', ...recipient, mine: viewer === ask.to };
    if (ask.answer === 'not_now') return { kind: 'givenBack', ...recipient };
    if (!ask.answer) return viewer === ask.to ? { kind: 'asked', accountId: ask.by } : { kind: 'waiting', ...recipient };
    if (responsible === ask.to && state === 'started') {
        return { kind: viewer === ask.to ? 'mine' : 'onIt', ...recipient };
    }
    return null;
}
