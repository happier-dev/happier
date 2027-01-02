import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListRequestV1, type ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { isArtifactTextDocument } from '@/components/artifacts/artifactBrowserModel';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { reviewRowFact } from '@/components/reviews/list/reviewRowFact';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import { projectReviewRoundReviewers, reviewRosterOf } from '@/components/reviews/reviewRoundReviewers';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { ReturnedResultRow } from './useReturnedResults';

/** How the newest Review round of a listed document's returned edition stands: how it came out, or that it runs, failed or was stopped. */
export type DocumentReviewOutcome = Readonly<{
    bodyVersion: number;
    outcome: string | null;
    /** Who reviews or reviewed it, by name. */
    reviewers: string | null;
    at: number;
    reviewAddress: ReviewRoundEvidenceAddressV1;
    /** Another Review of this edition that still runs. */
    stillRunning?: DocumentReviewOutcome;
}>;

/** The text documents of a list of results, by id. */
export type ListedDocuments = ReadonlyMap<string, Readonly<{ createdAt: number; returnedVersion: number }>>;

type OpenedRound = NonNullable<OpenedReviewListRow['rounds']>[number];
type DocumentRound = Readonly<{
    row: OpenedReviewListRow;
    round: OpenedRound;
    bodyVersion: number;
    at: number;
    reviewAddress: ReviewRoundEvidenceAddressV1;
}>;

type ReviewsUntil = ReturnType<typeof useReviewList> & Readonly<{ reads: boolean; failed: boolean; loading: boolean }>;

const NO_ROWS: readonly OpenedReviewListRow[] = Object.freeze([]);
const NO_OUTCOMES: ReadonlyMap<string, DocumentReviewOutcome> = new Map();
const NO_ADDRESSES: readonly ReviewRoundEvidenceAddressV1[] = Object.freeze([]);
/** The Home can't tell which document a Review is about, so it can only be asked for all of them. */
const DOCUMENTS: ReviewListRequestV1 = { includeRoundEvidence: true, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, subjectKind: 'document' };
const WAITING_DOCUMENTS: ReviewListRequestV1 = { ...DOCUMENTS, scope: 'needsYou' };
const NO_ADDRESSED_REVIEWS: ReviewListRequestV1 = { limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 };

/** When the last of these Reviews changed: no unread one is newer. */
export const lastReviewChange = (items: readonly OpenedReviewListRow[]) => items.at(-1)?.updatedAt ?? 0;

const isFinished = ({ state, finishedAt }: Pick<OpenedRound, 'state' | 'finishedAt'>) => (state === 'completed' || state === 'partial') && finishedAt !== null;

/** Who reviews a round, by the names its page gives them. One without a recorded name is left out, and of a finished round one that failed. */
export function readRoundReviewers(row: OpenedReviewListRow, ordinal: number): string | null {
    const round = row.rounds?.find(round => round.ordinal === ordinal);
    if (!row.rounds || !round) return null;
    const names = projectReviewRoundReviewers(round, undefined, reviewRosterOf(row.rounds)).flatMap(({ named, name, outcome }) =>
        named && !(isFinished(round) && (outcome === 'failed' || outcome === 'cancelled')) ? [name] : []);
    return names.length > 0 ? formatAgentNameListFolded(names) : null;
}

/** One list of Reviews that reads on by itself until it holds what the page needs from it. A failed read waits for the person. */
export function useReviewsUntil(request: ReviewListRequestV1, scope: ServerAccountScope | null, enabled: boolean, enough: (items: readonly OpenedReviewListRow[]) => boolean): ReviewsUntil {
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

export function useListedDocuments(results: readonly ReturnedResultRow[]): ListedDocuments {
    return React.useMemo(() => new Map(results.filter(({ artifact }) => isArtifactTextDocument(artifact))
        .map(({ key, artifact, returnedVersion }) => [key, { createdAt: artifact.createdAt, returnedVersion }])), [results]);
}

/** The Reviews of these documents that wait for this person, wherever they were started. One this device can't open names no document. */
export function useWaitingDocumentReviews({ scope, documents, enabled }: Readonly<{ scope: ServerAccountScope | null; documents: ListedDocuments; enabled: boolean }>): Readonly<{
    rows: readonly OpenedReviewListRow[]; loading: boolean; failed: boolean; refresh: () => unknown;
}> {
    const { items, loading, failed, refresh } = useReviewsUntil(WAITING_DOCUMENTS, scope, enabled && documents.size > 0, () => false);
    const rows = React.useMemo(() => documents.size === 0 ? NO_ROWS : (items ?? NO_ROWS).filter(row => {
        const subject = row.rounds?.find(({ ordinal }) => ordinal === row.currentRoundOrdinal)?.subject;
        return row.needsYou.needsYou && subject !== undefined && documents.has(subject.artifactId);
    }), [documents, items]);
    return { rows, loading, failed, refresh };
}

function describeOutcome({ row, round, bodyVersion, at, reviewAddress }: DocumentRound, outcome: string | null): DocumentReviewOutcome {
    return { bodyVersion, outcome, reviewers: readRoundReviewers(row, round.ordinal), at, reviewAddress };
}

/** A round that isn't finished says so in its state word, unless it already asks this person. */
function describeUnfinished(read: DocumentRound): DocumentReviewOutcome {
    const { row, round } = read;
    const asks = round.ordinal === row.currentRoundOrdinal && row.needsYou.needsYou ? reviewRowFact(row)?.label : undefined;
    return describeOutcome(read, asks ?? reviewStateLabel(round.state));
}

/**
 * How the listed documents were reviewed. A Review started on a document's own page names no conversation, so the
 * documents' Reviews are a question of their own.
 */
export function useReviewedDocuments({ scope, documents, enabled, beside = NO_ADDRESSES, ready = true }: Readonly<{
    scope: ServerAccountScope | null;
    documents: ListedDocuments;
    enabled: boolean;
    /** More rounds the page needs the facts of, read in the same request once it is `ready`. */
    beside?: readonly ReviewRoundEvidenceAddressV1[];
    ready?: boolean;
}>): Readonly<{
    /** Every Review of a document read for this, opened. */
    rows: readonly OpenedReviewListRow[];
    outcomes: ReadonlyMap<string, DocumentReviewOutcome>;
    /** The addressed rounds' Reviews, by id. */
    byId: ReadonlyMap<string, OpenedReviewListRow>;
    failed: boolean;
    refresh: () => void;
}> {
    const oldestDocument = React.useMemo(() => Math.min(...Array.from(documents.values(), document => document.createdAt)), [documents]);
    // No Review of a document is older than the document.
    const ofDocuments = useReviewsUntil(DOCUMENTS, scope, enabled && documents.size > 0, items => lastReviewChange(items) < oldestDocument);
    const { reviewed, running } = React.useMemo(() => {
        const reads = (ofDocuments.items ?? NO_ROWS).flatMap((row): DocumentRound[] => {
            // Of one Review the last round on the returned edition counts.
            const round = row.rounds?.reduce<OpenedRound | null>((last, round) => round.subject && documents.get(round.subject.artifactId)?.returnedVersion === round.subject.bodyVersion
                && (last === null || round.ordinal > last.ordinal) ? round : last, null);
            return round?.subject ? [{ row, round, bodyVersion: round.subject.bodyVersion, at: round.finishedAt ?? round.startedAt,
                reviewAddress: { reviewId: row.reviewId, roundOrdinal: round.ordinal } }] : [];
        });
        const finished = new Set(reads.flatMap(({ round }) => isFinished(round) ? [round.subject!.artifactId] : []));
        const newest = new Map<string, DocumentRound>();
        const running = new Map<string, DocumentRound>();
        for (const read of reads) {
            const { artifactId } = read.round.subject!;
            // Of several Reviews the one that moved last counts, but one that somebody stopped doesn't hide what another one found.
            if (read.round.state === 'cancelled' && finished.has(artifactId)) continue;
            for (const last of read.round.state === 'running' ? [newest, running] : [newest]) {
                const before = last.get(artifactId);
                if (!before || before.at < read.at) last.set(artifactId, read);
            }
        }
        return { reviewed: newest, running };
    }, [documents, ofDocuments.items]);
    const addressedRequest = React.useMemo((): ReviewListRequestV1 => {
        const addresses = [...[...reviewed.values()].flatMap(({ round, reviewAddress }) => isFinished(round) ? [reviewAddress] : []), ...beside];
        if (addresses.length === 0) return NO_ADDRESSED_REVIEWS;
        addresses.sort((left, right) => left.reviewId.localeCompare(right.reviewId) || left.roundOrdinal - right.roundOrdinal);
        const reviewIds = [...new Set(addresses.map(({ reviewId }) => reviewId))];
        return { reviewIds, limit: reviewIds.length, includeRoundEvidence: addresses };
    }, [beside, reviewed]);
    const wantsAddressed = enabled && addressedRequest.includeRoundEvidence !== undefined;
    const addressed = useReviewList(addressedRequest, { scope, enabled: wantsAddressed && !ofDocuments.loading && ready });
    const byId = React.useMemo(() => new Map(addressed.items?.map(row => [row.reviewId, row])), [addressed.items]);
    const readOutcomes = React.useMemo(() => {
        const known = new Map<string, DocumentReviewOutcome>();
        for (const [artifactId, read] of reviewed) {
            if (!isFinished(read.round)) {
                known.set(artifactId, describeUnfinished(read));
                continue;
            }
            const { reviewId, roundOrdinal } = read.reviewAddress;
            const row = byId.get(reviewId);
            const facts = row?.addressedRoundFacts?.find(fact => fact.roundOrdinal === roundOrdinal);
            const round = row?.rounds?.find(({ ordinal }) => ordinal === roundOrdinal);
            if (!row || !facts || !round || !isFinished(round) || round.subject?.artifactId !== artifactId || round.subject.bodyVersion !== read.bodyVersion) {
                if (addressed.items !== null && addressed.error === null) known.set(artifactId, describeOutcome(read, null));
                continue;
            }
            const outcome = reviewRowFact(row, false, { facts, state: round.state })?.label;
            if (outcome) known.set(artifactId, describeOutcome({ ...read, row, round }, outcome));
        }
        return known;
    }, [addressed.error, addressed.items, byId, reviewed]);

    const [held, setHeld] = React.useState({ scope, outcomes: NO_OUTCOMES });
    const previousOutcomes = held.scope === scope ? held.outcomes : NO_OUTCOMES;
    const awaitingEvidence = scope !== null && wantsAddressed && ofDocuments.error === null
        && addressed.items === null && addressed.error === null;
    const outcomes = React.useMemo(() => {
        if (!awaitingEvidence && running.size === 0) return readOutcomes;
        const showing = new Map(readOutcomes);
        if (awaitingEvidence) for (const [artifactId, { round, bodyVersion }] of reviewed) {
            const previous = previousOutcomes.get(artifactId);
            // Keep the outcome and its own Review address together while this edition's new evidence is read.
            if (isFinished(round) && previous?.bodyVersion === bodyVersion) showing.set(artifactId, previous);
        }
        // A Review that ended doesn't hide another one that still runs. Two that run are one line.
        for (const [artifactId, read] of running) {
            const shown = showing.get(artifactId);
            const stillRunning = describeUnfinished(read);
            if (shown && shown.outcome !== stillRunning.outcome) showing.set(artifactId, { ...shown, stillRunning });
        }
        return showing;
    }, [awaitingEvidence, previousOutcomes, readOutcomes, reviewed, running]);
    const holdOutcomes = awaitingEvidence ? previousOutcomes : readOutcomes;
    if (held.scope !== scope || held.outcomes !== holdOutcomes) setHeld({ scope, outcomes: holdOutcomes });

    const refreshDocuments = ofDocuments.refresh;
    const refreshAddressed = addressed.refresh;
    return {
        rows: ofDocuments.items ?? NO_ROWS,
        outcomes,
        byId,
        failed: ofDocuments.failed || (wantsAddressed && addressed.error !== null && addressed.error.kind !== 'unsupported'),
        refresh: React.useCallback(() => { void refreshDocuments(); void refreshAddressed(); }, [refreshAddressed, refreshDocuments]),
    };
}
