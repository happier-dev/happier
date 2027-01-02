import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { reviewRowFact } from '@/components/reviews/list/reviewRowFact';
import { reviewSubjectIcon } from '@/components/reviews/list/reviewSubjectLabel';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import { selectActiveServerAccountScopeForServer, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import type { ReturnedReviewReference } from './returnedResult';
import type { ReturnedResultsItem } from './ReturnedResults';
import { describeResultReview } from './resultAcceptance';
import type { ReturnedResultRow } from './useReturnedResults';
import { readRoundReviewers, useListedDocuments, useReviewedDocuments, useWaitingDocumentReviews, type DocumentReviewOutcome } from './useReviewedDocuments';

/** One finished round of a Review: what a person comes back to, and where it opens. */
export type FinishedReviewRound = Readonly<{
    key: string;
    reference: ReturnedReviewReference;
    /** What `reference.fact` says, in its parts; the fact also names the reviewers. */
    kind: string;
    /** Null while the Review has one round. */
    round: string | null;
    outcome: string | null;
    ordinal: number;
    state: 'completed' | 'partial';
    subject?: NonNullable<OpenedReviewListRow['rounds']>[number]['subject'];
    at: number;
    /** The conversation whose work was reviewed. */
    sessionId: string | null;
    route: ReturnType<typeof reviewViewRoute>;
}>;

/** A Review that needs this person: an answer asked of them, or findings to decide. */
export type WaitingReview = Readonly<{
    key: string;
    icon: ReturnedReviewReference['icon'];
    title: string;
    /** What it asks. The mark shows the kind, `label` says it; its round is on its page. */
    facts: readonly string[];
    label: string;
    at: number;
    route: ReturnType<typeof reviewViewRoute>;
}>;

/** One Run that reviews: the Review's own title, and whether its round is still open. */
export type ReviewRun = Readonly<{ title: string | null; open: boolean }>;

/** The Reviews of one place, parted once: what waits for this person, and the rounds that came back. */
export type PlacedReviews = Readonly<{
    waiting: readonly WaitingReview[];
    /** Waiting Reviews on the Home’s attention page, including those not shown here. */
    waitingCount: number;
    rounds: readonly FinishedReviewRound[];
    /** How the returned edition of each newest document was reviewed. */
    outcomes: ReadonlyMap<string, DocumentReviewOutcome>;
    /** The Runs of these Reviews' newest rounds: what each reviews, and whether its round still waits for its end. */
    runs: ReadonlyMap<string, ReviewRun>;
    /** False until the Home said which Reviews there are: one of them may be asking. */
    known: boolean;
    loading: boolean;
    failed: boolean;
    retry: () => void;
}>;

const NO_ROWS: readonly OpenedReviewListRow[] = Object.freeze([]);
const NO_REQUEST = Object.freeze({ limit: 1 });

type CameBackItem = ReturnedResultsItem & Required<Pick<ReturnedResultsItem, 'cameBack'>>;
type CameBackReview = CameBackItem & Readonly<{ /** The document it reviewed. */ documentId?: string }>;

/** What was returned and the Reviews of the same place, as one list: the newest first. A Review stands in its document's row while that row is here. */
export function newestCameBack(results: readonly CameBackItem[], reviews: readonly CameBackReview[], limit: number): readonly CameBackItem[] {
    if (reviews.length === 0) return results;
    const listed = new Set(results.map(({ key }) => key));
    for (;;) {
        const shown = [...results.filter(({ key }) => listed.has(key)), ...reviews.filter(({ documentId }) => documentId === undefined || !listed.has(documentId))]
            .sort((left, right) => right.cameBack.at - left.cameBack.at).slice(0, limit);
        const left = [...listed].filter(key => !shown.some(item => item.key === key));
        if (left.length === 0) return shown;
        for (const key of left) listed.delete(key);
    }
}

/** How a returned document's Reviews stand, a line of its row for each, with who reviews it. */
export function describeCameBackReview(row: ReturnedResultRow, review: DocumentReviewOutcome | undefined): readonly string[] | undefined {
    return review && [review, review.stillRunning].flatMap(one => {
        if (!one) return [];
        const outcome = describeResultReview(row, one);
        const reviewers = one.outcome === null ? null : one.reviewers;
        // A narrow row breaks inside the outcome, so the reviewers never stand alone behind a dot.
        return [outcome && reviewers ? `${outcome}\u00a0·\u00a0${reviewers}` : joinHappierFacts(outcome, reviewers)].filter(Boolean);
    });
}

/** The returned document whose row says how this round came out: the one that read the returned edition. Another edition's round stands for itself. */
export function returnedDocumentOf(rows: readonly ReturnedResultRow[], { subject }: FinishedReviewRound): string | undefined {
    return subject && rows.find(row => row.key === subject.artifactId && row.returnedVersion === subject.bodyVersion)?.key;
}

const readKind = () => t('detailsSurface.review.title');
const readRoundWord = (row: OpenedReviewListRow, ordinal: number) => row.currentRoundOrdinal > 1
    ? t('reviewWalkthrough.detail.round', { round: ordinal }) : null;

/** One round of a Review as something that came back. The list has the outcome of the newest round alone. */
function describeReviewRound(row: OpenedReviewListRow, ordinal: number): Readonly<{ reference: ReturnedReviewReference; kind: string; round: string | null; outcome: string | null }> {
    const kind = readKind();
    const round = readRoundWord(row, ordinal);
    const outcome = ordinal === row.currentRoundOrdinal ? reviewRowFact(row)?.label ?? null : null;
    return { kind, round, outcome, reference: { kind: 'review', icon: reviewSubjectIcon(row), title: row.openedTitle || kind,
        fact: joinHappierFacts(row.openedTitle ? kind : null, round, outcome, readRoundReviewers(row, ordinal)) } };
}

/** A Review as it stands now. */
export const readReviewReference = (row: OpenedReviewListRow) => describeReviewRound(row, row.currentRoundOrdinal).reference;

/** The finished rounds of one Review, newest first. In Overviews an owed answer takes precedence over the newest round. */
export function readFinishedRounds(row: OpenedReviewListRow, serverId: string, surface: 'overview' | 'allResults'): FinishedReviewRound[] {
    // A Review this device can't open says only how its newest round stands.
    const rounds: readonly Pick<NonNullable<OpenedReviewListRow['rounds']>[number], 'ordinal' | 'state' | 'finishedAt' | 'subject'>[] = row.rounds ?? [{ ordinal: row.currentRoundOrdinal, state: row.state, finishedAt: row.finishedAt }];
    const skipCurrent = surface === 'overview' && (row.needsYou.needsYou || row.needsYou.waitingForRequiredPerson === true);
    return rounds.flatMap(({ ordinal, state, finishedAt, subject }) => {
        if ((state !== 'completed' && state !== 'partial') || finishedAt === null) return [];
        if (skipCurrent && ordinal === row.currentRoundOrdinal) return [];
        return [{
            key: `review:${row.reviewId}:${ordinal}`,
            ...describeReviewRound(row, ordinal),
            ordinal,
            state,
            ...(subject ? { subject } : {}),
            at: finishedAt,
            sessionId: row.sourceSessionId ?? null,
            route: reviewViewRoute(row.reviewId, { serverId, roundOrdinal: ordinal }),
        }];
    }).sort((left, right) => right.at - left.at);
}

function readWaitingReview(row: OpenedReviewListRow, serverId: string): WaitingReview {
    const kind = readKind();
    const asks = reviewRowFact(row)?.label;
    return {
        key: `review:${row.reviewId}`,
        icon: reviewSubjectIcon(row),
        title: row.openedTitle || kind,
        facts: asks ? [asks] : [],
        label: joinHappierFacts(row.openedTitle, kind, asks),
        at: row.updatedAt,
        route: reviewViewRoute(row.reviewId, { serverId }),
    };
}

type PlacedReviewsOptions = Readonly<{ results: readonly ReturnedResultRow[]; enabled: boolean; limit: number }>;

type ReviewConversationSelection = Pick<ReviewListRequestV1, 'sourceSessionId' | 'sourceSessionIds'>;

function isReviewReadPending({ items, error }: ReturnType<typeof useReviewList>): boolean {
    return items === null && error === null;
}

function isReviewReadFailed({ error }: ReturnType<typeof useReviewList>): boolean {
    return error !== null && error.kind !== 'unsupported';
}

/** Read the newest work and the work that waits together, then open the few rows the overview can show. */
function usePlacedReviews(serverId: string, placeId: string, conversations: ReviewConversationSelection | null, { results, enabled, limit }: PlacedReviewsOptions): PlacedReviews {
    const lifetime = useActiveServerAccountScopeLifetime();
    const scope = selectActiveServerAccountScopeForServer(lifetime?.scope ?? null, serverId);
    const selected = conversations !== null;
    const reads = enabled && selected;
    const selection = { ...conversations, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 };
    const newest = useReviewList(selection, { scope, enabled: reads });
    const attention = useReviewList({ ...selection, scope: 'needsYou' }, { scope, enabled: reads });
    const waiting = React.useMemo(() => attention.items?.filter(row => row.needsYou.needsYou) ?? NO_ROWS, [attention.items]);
    const ids = React.useMemo(() => {
        if (!selected || newest.items === null || attention.items === null) return [];
        const waitingIds = new Set(waiting.slice(0, limit).map(row => row.reviewId));
        const others = newest.items.filter(row => !row.needsYou.needsYou && !waitingIds.has(row.reviewId));
        return [...waitingIds, ...others.slice(0, limit).map(row => row.reviewId)];
    }, [attention.items, limit, newest.items, selected, waiting]);
    const shows = ids.length > 0;
    const opened = useReviewList(shows ? { reviewIds: ids, limit: ids.length, includeRoundEvidence: true } : NO_REQUEST, { scope, enabled: reads && shows });
    const rows = shows ? opened.items ?? NO_ROWS : NO_ROWS;
    const placed = React.useMemo(() => ({
        waiting: rows.filter(row => row.needsYou.needsYou).map(row => readWaitingReview(row, serverId)),
        rounds: rows.flatMap(row => readFinishedRounds(row, serverId, 'overview')).sort((left, right) => right.at - left.at),
    }), [rows, serverId]);
    const listsPending = isReviewReadPending(newest) || isReviewReadPending(attention);
    const listsFailed = isReviewReadFailed(newest) || isReviewReadFailed(attention);
    const pending = listsPending || (shows && isReviewReadPending(opened));
    const failed = selected && (listsFailed || (shows && isReviewReadFailed(opened)));
    const waitingCount = selected ? waiting.length : 0;
    // When the conversations change, keep one answer until the replacement rows are open.
    const [held, setHeld] = React.useState<Readonly<{
        lifetime: ActiveServerAccountScopeLifetime;
        placeId: string;
        placed: typeof placed;
        waitingCount: number;
    }> | null>(null);
    const samePlace = held && held.lifetime === lifetime && held.placeId === placeId ? held : null;
    const previous = scope && selected && pending && !failed ? samePlace : null;
    if (scope && lifetime && selected && !pending && !failed) {
        if (samePlace?.placed !== placed || samePlace.waitingCount !== waitingCount) {
            setHeld({ lifetime, placeId, placed, waitingCount });
        }
    } else if (held && !previous) {
        setHeld(null);
    }
    const reviewedDocuments = useListedDocuments(React.useMemo(() => results.slice(0, limit), [limit, results]));
    const reviewed = useReviewedDocuments({ scope, documents: reviewedDocuments, enabled });
    // A Review started on a document's page names no conversation, yet its question belongs where the document came back.
    const ofDocuments = useWaitingDocumentReviews({ scope, documents: useListedDocuments(results), enabled });
    const shown = previous?.placed ?? placed;
    const waitsHere = React.useMemo(() => {
        const named = new Set(waiting.map(row => `review:${row.reviewId}`));
        for (const { key } of shown.waiting) named.add(key);
        const others = ofDocuments.rows.map(row => readWaitingReview(row, serverId)).filter(({ key }) => !named.has(key));
        return { count: others.length, rows: others.length === 0 ? shown.waiting
            : [...shown.waiting, ...others].sort((left, right) => right.at - left.at).slice(0, limit) };
    }, [limit, ofDocuments.rows, serverId, shown.waiting, waiting]);
    const runs = React.useMemo(() => new Map([...rows, ...reviewed.rows, ...ofDocuments.rows].flatMap(row =>
        (row.rounds?.find(({ ordinal }) => ordinal === row.currentRoundOrdinal)?.runs ?? []).map(({ runId }): [string, ReviewRun] =>
            [runId, { title: row.openedTitle || null, open: row.state === 'running' }]))), [ofDocuments.rows, reviewed.rows, rows]);
    const { refresh: refreshNewest } = newest;
    const { refresh: refreshAttention } = attention;
    const { refresh: refreshOpened } = opened;
    const { refresh: refreshReviewed } = reviewed;
    const { refresh: refreshOfDocuments } = ofDocuments;
    return {
        rounds: shown.rounds,
        waiting: waitsHere.rows,
        waitingCount: (previous?.waitingCount ?? waitingCount) + waitsHere.count,
        outcomes: reviewed.outcomes,
        runs,
        known: (!selected || previous !== null || (!listsPending && !listsFailed)) && !ofDocuments.loading && !ofDocuments.failed,
        loading: (reads && scope !== null && pending && previous === null) || ofDocuments.loading,
        failed: failed || reviewed.failed || ofDocuments.failed,
        retry: React.useCallback(() => {
            void refreshNewest();
            void refreshAttention();
            void refreshOpened();
            refreshReviewed();
            void refreshOfDocuments();
        }, [refreshAttention, refreshNewest, refreshOfDocuments, refreshOpened, refreshReviewed]),
    };
}

/** The Reviews of one conversation's work. */
export function useSessionReviews({ serverId, sessionId }: SessionAddress, options: PlacedReviewsOptions): PlacedReviews {
    return usePlacedReviews(serverId, sessionId, { sourceSessionId: sessionId }, options);
}

/** The Reviews of a Project's conversations. */
export function useProjectReviews({ serverId, projectKey, sessionIds, ...options }: Readonly<{ serverId: string; projectKey: string; sessionIds: string[] }> & PlacedReviewsOptions): PlacedReviews {
    return usePlacedReviews(serverId, projectKey, sessionIds.length > 0 ? { sourceSessionIds: sessionIds } : null, options);
}
