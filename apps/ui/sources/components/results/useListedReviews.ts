import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { isArtifactTextDocument } from '@/components/artifacts/artifactBrowserModel';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

import { readFinishedRounds, type FinishedReviewRound } from './useFinishedReviews';
import type { ReturnedResultRow } from './useReturnedResults';

/** One Review as a row of its own. */
export type ListedReview = FinishedReviewRound & Readonly<{ serverId: string }>;

/** How the newest reviewed version of a listed document came out. */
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
        .map(({ key, artifact }) => [key, artifact.createdAt])), [results]);
    const oldestDocument = React.useMemo(() => Math.min(...documents.values()), [documents]);

    const toRows = React.useCallback((items: readonly OpenedReviewListRow[]) => items.flatMap(row => {
        const newest = readFinishedRounds(row, serverId)[0];
        return newest && !(newest.subject && documents.has(newest.subject.artifactId)) ? [{ ...newest, serverId }] : [];
    }), [documents, serverId]);
    const here = useReviewsUntil(byConversation, scope, enabled && sessionIds.length > 0,
        items => toRows(items).some(round => round.at >= lastChange(items)));
    // No Review of a document is older than the document.
    const ofDocuments = useReviewsUntil(DOCUMENTS, scope, enabled && documents.size > 0, items => lastChange(items) < oldestDocument);

    // A conversation that joins the project asks anew; what was read stays until the answer.
    const [held, setHeld] = React.useState({ scope, items: here.items });
    if (held.scope !== scope || (held.items !== here.items && (here.items !== null || here.error !== null))) setHeld({ scope, items: here.items });
    const items = here.items ?? (held.scope === scope && here.error === null ? held.items : null) ?? NO_ROWS;

    const rounds = React.useMemo(() => toRows(items), [items, toRows]);
    const outcomes = React.useMemo(() => {
        const newest = new Map<string, DocumentReviewOutcome>();
        for (const row of [...items, ...ofDocuments.items ?? NO_ROWS]) {
            const round = readFinishedRounds(row, serverId)[0];
            if (!round?.subject || round.outcome === null || !documents.has(round.subject.artifactId)) continue;
            const { artifactId, bodyVersion } = round.subject;
            const before = newest.get(artifactId);
            if (!before || bodyVersion > before.bodyVersion || (bodyVersion === before.bodyVersion && round.at > before.at)) {
                newest.set(artifactId, { bodyVersion, outcome: round.outcome, at: round.at });
            }
        }
        return newest;
    }, [documents, items, ofDocuments.items, serverId]);

    const { cursor, loadMore, refresh } = here;
    const busy = here.status === 'loading_more';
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
