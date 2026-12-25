import * as React from 'react';
import type { DiscussionOpenedMessageV1, DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';

import type { DiscussionRepository, DiscussionRepositoryListSnapshot, DiscussionRepositoryThreadSnapshot } from '@/sync/ops/discussions/discussionRepository';

/** One public link's Discussion: every guest comment on it, and the answers. */
export type DocGuestReview = Readonly<{
    summary: DiscussionOpenedSummaryV1;
    messages: readonly DiscussionOpenedMessageV1[];
}>;

export type DocGuestReviewsRead = Readonly<{
    /** `ready` once every comment of every link is here, so a count of them is a fact. */
    status: 'loading' | 'ready' | 'unavailable';
    reviews: readonly DocGuestReview[];
}>;

const NONE: DocGuestReviewsRead = Object.freeze({ status: 'ready', reviews: Object.freeze([]) });
const subscribeNothing = () => () => {};

function threadStatus(thread: DiscussionRepositoryThreadSnapshot | undefined): DocGuestReviewsRead['status'] {
    if (thread?.status === 'error' || thread?.status === 'offline' || thread?.status === 'revoked') return 'unavailable';
    // A thread already read stays read while it refreshes.
    return thread && !thread.hasMoreOlder && (thread.oldestHistorySeq !== undefined || thread.status === 'ready' || thread.status === 'locked')
        ? 'ready' : 'loading';
}

function projectReviews(query: DiscussionRepositoryListSnapshot,
    threads: readonly (DiscussionRepositoryThreadSnapshot | undefined)[]): DocGuestReviewsRead {
    const statuses = threads.map(threadStatus);
    if (query.status === 'idle' || query.status === 'loading') statuses.push('loading');
    else if (query.status !== 'ready' && query.status !== 'locked') statuses.push('unavailable');
    return {
        status: statuses.includes('unavailable') ? 'unavailable' : statuses.includes('loading') ? 'loading' : 'ready',
        reviews: query.items.map((row, index) => ({ summary: threads[index]?.summary ?? row, messages: threads[index]?.messages ?? [] })),
    };
}

/**
 * What guests wrote through a Doc's public links, for the person who made those links: the same Discussions and
 * messages the Discussion page reads, kept current by the shared repository. `null` reads nothing.
 */
export function useDocGuestReviews(repository: DiscussionRepository | null, artifactId: string | null): DocGuestReviewsRead {
    const source = React.useMemo(() => {
        if (!repository || !artifactId) return { read: () => NONE, subscribe: subscribeNothing };
        let query: DiscussionRepositoryListSnapshot | null = null;
        let threads: readonly (DiscussionRepositoryThreadSnapshot | undefined)[] = [];
        let value = NONE;
        const read = () => {
            const nextQuery = repository.getListSnapshot({ publicReviewArtifactId: artifactId }).lists.active;
            const byId = repository.getSnapshot().threads;
            if (query === nextQuery && nextQuery.items.every((row, index) => byId[row.id] === threads[index])) return value;
            query = nextQuery;
            threads = nextQuery.items.map(row => byId[row.id]);
            value = projectReviews(query, threads);
            return value;
        };
        return { read, subscribe: repository.subscribe };
    }, [artifactId, repository]);
    const value = React.useSyncExternalStore(source.subscribe, source.read, source.read);

    React.useEffect(() => {
        if (!repository || !artifactId) return;
        const controller = new AbortController();
        const release = repository.mount({ publicReviewArtifactId: artifactId });
        // The repository publishes settled failures; effect retirement is expected cancellation.
        void repository.refreshList('active', controller.signal, { publicReviewArtifactId: artifactId }, { complete: true }).catch(() => {});
        return () => { controller.abort(); release(); };
    }, [artifactId, repository]);

    const reviewIds = JSON.stringify(value.reviews.map(review => review.summary.id));
    React.useEffect(() => {
        if (!repository) return;
        const releases = (JSON.parse(reviewIds) as string[]).map(discussionId => {
            const release = repository.mount({ discussionId });
            const initialSummary = source.read().reviews.find(review => review.summary.id === discussionId)?.summary;
            void repository.refreshDiscussion(discussionId, undefined, { initialSummary });
            return release;
        });
        return () => { for (const release of releases) release(); };
    }, [repository, reviewIds, source]);

    // A comment stands beside its own passage, so the whole history is read, not its last page.
    React.useEffect(() => {
        if (!repository) return;
        for (const { summary } of value.reviews) {
            const thread = repository.getSnapshot().threads[summary.id];
            if (thread?.hasMoreOlder && (thread.status === 'ready' || thread.status === 'locked')) void repository.loadOlderMessages(summary.id);
        }
    }, [repository, value]);
    return value;
}
