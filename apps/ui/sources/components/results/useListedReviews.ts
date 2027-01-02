import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListRequestV1, type ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { isArtifactTextDocument } from '@/components/artifacts/artifactBrowserModel';
import { reviewRowFact } from '@/components/reviews/list/reviewRowFact';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

import { readFinishedRounds, type FinishedReviewRound } from './useFinishedReviews';
import type { ReturnedResultRow } from './useReturnedResults';

/** One Review as a row of its own. */
export type ListedReview = FinishedReviewRound & Readonly<{ serverId: string }>;

/** How the returned edition of a listed document was reviewed. */
export type DocumentReviewOutcome = Readonly<{ bodyVersion: number; outcome: string | null; at: number; reviewAddress: ReviewRoundEvidenceAddressV1 }>;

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
const NO_OUTCOMES: ReadonlyMap<string, DocumentReviewOutcome> = new Map();
const PAGE = { includeRoundEvidence: true, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 } as const;
/** The Home can't tell which document a Review is about, so it can only be asked for all of them. */
const DOCUMENTS: ReviewListRequestV1 = { ...PAGE, subjectKind: 'document' };
const NO_ADDRESSED_REVIEWS: ReviewListRequestV1 = { limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 };
type DocumentReviewAddress = ReviewRoundEvidenceAddressV1 & Readonly<{ bodyVersion: number; at: number }>;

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
        if (row.subjectKind === 'document' && !row.rounds) return [];
        const newest = readFinishedRounds(row, serverId, 'allResults')[0];
        return newest && !(newest.subject && documents.has(newest.subject.artifactId)) ? [{ row, round: newest }] : [];
    }), [documents, serverId]);
    // Conversations that join ask anew. What was read stays until that answer reaches as far.
    const [held, setHeld] = React.useState<Readonly<{
        scope: ServerAccountScope | null;
        items: readonly OpenedReviewListRow[] | null;
        cursor: string | null;
        outcomes: ReadonlyMap<string, DocumentReviewOutcome>;
    }>>({ scope, items: null, cursor: null, outcomes: NO_OUTCOMES });
    const read = held.scope === scope ? held.items?.length ?? 0 : 0;
    const here = useReviewsUntil(byConversation, scope, enabled && sessionIds.length > 0,
        items => items.length >= read && toRows(items).some(({ round }) => round.at >= lastChange(items)));
    // No Review of a document is older than the document.
    const ofDocuments = useReviewsUntil(DOCUMENTS, scope, enabled && documents.size > 0, items => lastChange(items) < oldestDocument);

    const items = (held.scope === scope ? held.items : null) ?? here.items ?? NO_ROWS;
    const cursor = held.scope === scope && held.items ? held.cursor : here.cursor;

    const selected = React.useMemo(() => toRows(items), [items, toRows]);
    const documentReviews = React.useMemo(() => {
        const newest = new Map<string, DocumentReviewAddress>();
        for (const row of ofDocuments.items ?? NO_ROWS) {
            for (const round of readFinishedRounds(row, serverId, 'allResults')) {
                if (!round.subject) continue;
                const { artifactId, bodyVersion } = round.subject;
                if (documents.get(artifactId)?.returnedVersion !== bodyVersion) continue;
                const before = newest.get(artifactId);
                if (before && before.at >= round.at) continue;
                newest.set(artifactId, { reviewId: row.reviewId, roundOrdinal: round.ordinal, bodyVersion, at: round.at });
            }
        }
        return newest;
    }, [documents, ofDocuments.items, serverId]);
    const addressedRequest = React.useMemo((): ReviewListRequestV1 => {
        const addresses = [...documentReviews.values()].map(({ reviewId, roundOrdinal }) => ({ reviewId, roundOrdinal }));
        for (const { row, round } of selected) {
            if (row.subjectKind !== 'document' && round.ordinal !== row.currentRoundOrdinal) {
                addresses.push({ reviewId: row.reviewId, roundOrdinal: round.ordinal });
            }
        }
        if (addresses.length === 0) return NO_ADDRESSED_REVIEWS;
        addresses.sort((left, right) => left.reviewId.localeCompare(right.reviewId) || left.roundOrdinal - right.roundOrdinal);
        const reviewIds = [...new Set(addresses.map(({ reviewId }) => reviewId))];
        return { reviewIds, limit: reviewIds.length, includeRoundEvidence: addresses };
    }, [documentReviews, selected]);
    const wantsAddressed = enabled && addressedRequest.includeRoundEvidence !== undefined;
    const addressed = useReviewList(addressedRequest, { scope, enabled: wantsAddressed && !ofDocuments.loading && !here.loading });
    const byId = React.useMemo(() => new Map(addressed.items?.map(row => [row.reviewId, row])), [addressed.items]);
    const rounds = React.useMemo(() => selected.map(({ row, round }) => {
        const facts = byId.get(row.reviewId)?.addressedRoundFacts?.find(fact => fact.roundOrdinal === round.ordinal);
        const outcome = facts ? reviewRowFact(row, false, { facts, state: round.state })?.label ?? round.outcome : round.outcome;
        return { ...round, outcome, serverId };
    }), [byId, selected, serverId]);
    const readOutcomes = React.useMemo(() => {
        const known = new Map<string, DocumentReviewOutcome>();
        for (const [artifactId, reviewAddress] of documentReviews) {
            const { reviewId, roundOrdinal, bodyVersion, at } = reviewAddress;
            const row = byId.get(reviewId);
            const facts = row?.addressedRoundFacts?.find(fact => fact.roundOrdinal === roundOrdinal);
            const round = row && readFinishedRounds(row, serverId, 'allResults').find(round => round.ordinal === roundOrdinal);
            if (!row || !facts || round?.subject?.artifactId !== artifactId || round.subject.bodyVersion !== bodyVersion) {
                if (addressed.items !== null && addressed.error === null) known.set(artifactId, { bodyVersion, outcome: null, at, reviewAddress });
                continue;
            }
            const outcome = reviewRowFact(row, false, { facts, state: round.state })?.label;
            if (outcome) known.set(artifactId, { bodyVersion, outcome, at: round.at, reviewAddress });
        }
        return known;
    }, [addressed.error, addressed.items, byId, documentReviews, serverId]);

    const previousOutcomes = held.scope === scope ? held.outcomes : NO_OUTCOMES;
    const awaitingEvidence = scope !== null && wantsAddressed && ofDocuments.error === null
        && addressed.items === null && addressed.error === null;
    const outcomes = React.useMemo(() => {
        if (!awaitingEvidence) return readOutcomes;
        const showing = new Map<string, DocumentReviewOutcome>();
        for (const [artifactId, address] of documentReviews) {
            const previous = previousOutcomes.get(artifactId);
            // A new evidence request can start before it has rows. Keep this edition's admitted outcome while it reads.
            if (previous?.bodyVersion === address.bodyVersion && previous.reviewAddress.reviewId === address.reviewId) {
                showing.set(artifactId, previous);
            }
        }
        return showing;
    }, [awaitingEvidence, documentReviews, previousOutcomes, readOutcomes]);
    const replaceRows = held.scope !== scope || (!here.loading && (held.items !== here.items || held.cursor !== here.cursor)
        && (here.items !== null || here.error !== null));
    const holdOutcomes = awaitingEvidence ? previousOutcomes : readOutcomes;
    if (replaceRows || held.outcomes !== holdOutcomes) {
        setHeld({ scope, items: replaceRows ? here.items : held.items, cursor: replaceRows ? here.cursor : held.cursor, outcomes: holdOutcomes });
    }

    const { loadMore, refresh } = here;
    const busy = here.loading || here.status === 'loading_more';
    const refreshDocuments = ofDocuments.refresh;
    const refreshAddressed = addressed.refresh;
    return {
        rounds,
        outcomes,
        more: React.useMemo(() => cursor === null ? null : { after: lastChange(items), load: () => { void loadMore(); }, busy }, [busy, cursor, items, loadMore]),
        loading: here.loading,
        failed: here.failed || ofDocuments.failed || (wantsAddressed && addressed.error !== null && addressed.error.kind !== 'unsupported'),
        retry: React.useCallback(() => { void refresh(); void refreshDocuments(); void refreshAddressed(); }, [refresh, refreshDocuments, refreshAddressed]),
    };
}
