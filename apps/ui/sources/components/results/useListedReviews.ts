import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { reviewRowFact } from '@/components/reviews/list/reviewRowFact';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

import { readFinishedRounds, type FinishedReviewRound } from './useFinishedReviews';
import type { ReturnedResultRow } from './useReturnedResults';
import { lastReviewChange, useListedDocuments, useReviewedDocuments, useReviewsUntil, type DocumentReviewOutcome } from './useReviewedDocuments';

/** One Review as a row of its own. */
export type ListedReview = FinishedReviewRound & Readonly<{ serverId: string }>;

export type { DocumentReviewOutcome };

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

/** The Reviews of these conversations' work, and how the listed documents were reviewed. */
export function useListedReviews({ serverId, sessionIds, results, enabled }: Readonly<{
    serverId: string;
    sessionIds: readonly string[];
    results: readonly ReturnedResultRow[];
    enabled: boolean;
}>): ListedReviews {
    const scope = useActiveServerAccountScope(serverId);
    const byConversation = React.useMemo((): ReviewListRequestV1 => ({ ...PAGE, sourceSessionIds: [...sessionIds].sort() }), [sessionIds]);
    const documents = useListedDocuments(results);

    const toRows = React.useCallback((items: readonly OpenedReviewListRow[]) => items.flatMap(row => {
        if (row.subjectKind === 'document' && !row.rounds) return [];
        const newest = readFinishedRounds(row, serverId, 'allResults')[0];
        return newest && !(newest.subject && documents.has(newest.subject.artifactId)) ? [{ row, round: newest }] : [];
    }), [documents, serverId]);
    // Conversations that join ask anew. What was read stays until that answer reaches as far.
    const [held, setHeld] = React.useState<Readonly<{
        scope: ServerAccountScope | null;
        items: readonly OpenedReviewListRow[] | null;
        cursor: string | null;
    }>>({ scope, items: null, cursor: null });
    const read = held.scope === scope ? held.items?.length ?? 0 : 0;
    const here = useReviewsUntil(byConversation, scope, enabled && sessionIds.length > 0,
        items => items.length >= read && toRows(items).some(({ round }) => round.at >= lastReviewChange(items)));

    const items = (held.scope === scope ? held.items : null) ?? here.items ?? NO_ROWS;
    const cursor = held.scope === scope && held.items ? held.cursor : here.cursor;

    const selected = React.useMemo(() => toRows(items), [items, toRows]);
    const beside = React.useMemo(() => selected.flatMap(({ row, round }) => row.subjectKind !== 'document' && round.ordinal !== row.currentRoundOrdinal
        ? [{ reviewId: row.reviewId, roundOrdinal: round.ordinal }] : []), [selected]);
    const { outcomes, byId, failed, refresh: refreshDocuments } = useReviewedDocuments({ scope, documents, enabled, beside, ready: !here.loading });
    const rounds = React.useMemo(() => selected.map(({ row, round }) => {
        const facts = byId.get(row.reviewId)?.addressedRoundFacts?.find(fact => fact.roundOrdinal === round.ordinal);
        const outcome = facts ? reviewRowFact(row, false, { facts, state: round.state })?.label ?? round.outcome : round.outcome;
        return { ...round, outcome, serverId };
    }), [byId, selected, serverId]);
    const replaceRows = held.scope !== scope || (!here.loading && (held.items !== here.items || held.cursor !== here.cursor)
        && (here.items !== null || here.error !== null));
    if (replaceRows) setHeld({ scope, items: here.items, cursor: here.cursor });

    const { loadMore, refresh } = here;
    const busy = here.loading || here.status === 'loading_more';
    return {
        rounds,
        outcomes,
        more: React.useMemo(() => cursor === null ? null : { after: lastReviewChange(items), load: () => { void loadMore(); }, busy }, [busy, cursor, items, loadMore]),
        loading: here.loading,
        failed: here.failed || failed,
        retry: React.useCallback(() => { void refresh(); refreshDocuments(); }, [refresh, refreshDocuments]),
    };
}
