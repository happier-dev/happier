import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { isArtifactTextDocument } from '@/components/artifacts/artifactBrowserModel';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

import { readFinishedRounds, type FinishedReviewRound } from './useFinishedReviews';
import type { ReturnedResultRow } from './useReturnedResults';

/** One Review as a row of its own. */
export type ListedReview = FinishedReviewRound & Readonly<{ serverId: string }>;

/** How the returned edition of a listed document was reviewed. */
export type DocumentReviewOutcome = Readonly<{ bodyVersion: number; outcome: string; at: number }>;

/** The Reviews of one page of results. */
export type ListedReviews = Readonly<{
    /** Each Review once, at its newest finished round. One of a listed document has no row: its outcome stands in that document's. */
    rounds: readonly ListedReview[];
    outcomes: ReadonlyMap<string, DocumentReviewOutcome>;
    /** The rest of the Reviews; null when all are here. No unread one is newer than `after`. */
    more: Readonly<{ after: number; load: () => void; busy: boolean }> | null;
    loading: boolean;
    failed: boolean;
    retry: () => void;
}>;

const NO_ROWS: readonly OpenedReviewListRow[] = Object.freeze([]);
const PAGE = { includeRoundEvidence: true, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 } as const;
/** The Home can't tell which document a Review is about, so it can only be asked for all of them. */
const DOCUMENTS: ReviewListRequestV1 = { ...PAGE, subjectKind: 'document' };

const lastChange = (items: readonly OpenedReviewListRow[]) => items.at(-1)?.updatedAt ?? 0;

/** One list of Reviews that reads on by itself until it holds what the page needs from it. A failed read waits for the person. */
function useReviewsUntil(request: ReviewListRequestV1, scope: ServerAccountScope | null, enabled: boolean, enough: (items: readonly OpenedReviewListRow[]) => boolean) {
    const list = useReviewList(request, { scope, enabled });
    const { items, cursor, status, error, loadMore } = list;
    const reads = enabled && items !== null && cursor !== null && error === null && !enough(items);
    React.useEffect(() => {
        if (reads && status === 'ready') void loadMore();
    }, [items, loadMore, reads, status]);
    // A Home without Reviews has none to miss.
    const failed = enabled && error !== null && error.kind !== 'unsupported';
    return { ...list, reads, failed, loading: enabled && scope !== null && error === null && (items === null || reads) };
}

/**
 * The Reviews of these conversations' work, and how the listed documents were reviewed. A Review started on a
 * document's own page names no conversation, so the documents' Reviews are a second question to the same list.
 */
export function useListedReviews({ serverId, sessionIds, results, enabled }: Readonly<{
    serverId: string;
    sessionIds: readonly string[];
    results: readonly ReturnedResultRow[];
    enabled: boolean;
}>): ListedReviews {
    const scope = useActiveServerAccountScope(serverId);
    const byConversation = React.useMemo((): ReviewListRequestV1 => ({ ...PAGE, sourceSessionIds: [...sessionIds].sort() }), [sessionIds]);
    const documents = React.useMemo(() => new Map(results.filter(({ artifact }) => isArtifactTextDocument(artifact))
        .map(({ key, artifact, returnedVersion }) => [key, { createdAt: artifact.createdAt, returnedVersion }])), [results]);
    const oldestDocument = React.useMemo(() => Math.min(...Array.from(documents.values(), document => document.createdAt)), [documents]);

    const toRows = React.useCallback((items: readonly OpenedReviewListRow[]) => items.flatMap(row => {
        const newest = readFinishedRounds(row, serverId)[0];
        return newest && !(newest.subject && documents.has(newest.subject.artifactId)) ? [{ ...newest, serverId }] : [];
    }), [documents, serverId]);
    // Conversations that join ask anew. What was read stays until that answer reaches as far.
    const [held, setHeld] = React.useState<Readonly<{ scope: ServerAccountScope | null; items: readonly OpenedReviewListRow[] | null; cursor: string | null }>>({ scope, items: null, cursor: null });
    const read = held.scope === scope ? held.items?.length ?? 0 : 0;
    const here = useReviewsUntil(byConversation, scope, enabled && sessionIds.length > 0,
        items => items.length >= read && toRows(items).some(round => round.at >= lastChange(items)));
    // No Review of a document is older than the document.
    const ofDocuments = useReviewsUntil(DOCUMENTS, scope, enabled && documents.size > 0, items => lastChange(items) < oldestDocument);

    if (held.scope !== scope || (!here.loading && (held.items !== here.items || held.cursor !== here.cursor) && (here.items !== null || here.error !== null))) {
        setHeld({ scope, items: here.items, cursor: here.cursor });
    }
    const items = (held.scope === scope ? held.items : null) ?? here.items ?? NO_ROWS;
    const cursor = held.scope === scope && held.items ? held.cursor : here.cursor;

    const rounds = React.useMemo(() => toRows(items), [items, toRows]);
    const outcomes = React.useMemo(() => {
        const newest = new Map<string, DocumentReviewOutcome>();
        for (const row of [...items, ...ofDocuments.items ?? NO_ROWS]) {
            for (const round of readFinishedRounds(row, serverId)) {
                if (!round.subject) continue;
                const { artifactId, bodyVersion } = round.subject;
                if (documents.get(artifactId)?.returnedVersion !== bodyVersion) continue;
                const before = newest.get(artifactId);
                if (before && before.at >= round.at) continue;
                // The list includes detailed facts for the current round only. An earlier round still has its saved state.
                const outcome = round.ordinal === row.currentRoundOrdinal ? round.outcome : reviewStateLabel(round.state);
                if (outcome !== null) newest.set(artifactId, { bodyVersion, outcome, at: round.at });
            }
        }
        return newest;
    }, [documents, items, ofDocuments.items, serverId]);

    const { loadMore, refresh } = here;
    const busy = here.loading || here.status === 'loading_more';
    const refreshDocuments = ofDocuments.refresh;
    return {
        rounds,
        outcomes,
        more: React.useMemo(() => cursor === null ? null : { after: lastChange(items), load: () => { void loadMore(); }, busy }, [busy, cursor, items, loadMore]),
        loading: here.loading,
        failed: here.failed || ofDocuments.failed,
        retry: React.useCallback(() => { void refresh(); void refreshDocuments(); }, [refresh, refreshDocuments]),
    };
}
