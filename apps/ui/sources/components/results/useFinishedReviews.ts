import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { reviewRowFact } from '@/components/reviews/list/reviewRowFact';
import { reviewSubjectIcon } from '@/components/reviews/list/reviewSubjectLabel';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import type { ReturnedReviewReference } from './returnedResult';
import type { ReturnedResultsItem } from './ReturnedResults';

/** One finished round of a Review: what a person comes back to, and where it opens. */
export type FinishedReviewRound = Readonly<{
    key: string;
    reference: ReturnedReviewReference;
    /** What `reference.fact` says, in its parts. */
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

/** The Reviews of one place, parted once: what waits for this person, and the rounds that came back. */
export type PlacedReviews = Readonly<{
    waiting: readonly WaitingReview[];
    /** All that wait, also those not shown here. */
    waitingCount: number;
    rounds: readonly FinishedReviewRound[];
    /** False until the Home said which Reviews there are: one of them may be asking. */
    known: boolean;
    loading: boolean;
    failed: boolean;
    retry: () => void;
}>;

const NO_ROWS: readonly OpenedReviewListRow[] = Object.freeze([]);
const NO_REQUEST = Object.freeze({ limit: 1 });

type CameBackItem = ReturnedResultsItem & Required<Pick<ReturnedResultsItem, 'cameBack'>>;

/** What was returned and the Reviews of the same place, as one list: the newest first. */
export function newestCameBack(results: readonly CameBackItem[], reviews: readonly CameBackItem[], limit: number): readonly CameBackItem[] {
    if (reviews.length === 0) return results;
    return [...results, ...reviews].sort((left, right) => right.cameBack.at - left.cameBack.at).slice(0, limit);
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
        fact: joinHappierFacts(row.openedTitle ? kind : null, round, outcome) } };
}

/** A Review as it stands now. */
export const readReviewReference = (row: OpenedReviewListRow) => describeReviewRound(row, row.currentRoundOrdinal).reference;

/** The finished rounds of one Review, newest first. While somebody's answer is owed, the newest round isn't back yet. */
export function readFinishedRounds(row: OpenedReviewListRow, serverId: string): FinishedReviewRound[] {
    // A Review this device can't open says only how its newest round stands.
    const rounds: NonNullable<OpenedReviewListRow['rounds']> = row.rounds ?? [{ ordinal: row.currentRoundOrdinal, state: row.state, finishedAt: row.finishedAt }];
    const answerOwed = row.needsYou.needsYou || row.needsYou.waitingForRequiredPerson === true;
    return rounds.flatMap(({ ordinal, state, finishedAt, subject }) => {
        if ((state !== 'completed' && state !== 'partial') || finishedAt === null) return [];
        const current = ordinal === row.currentRoundOrdinal;
        if (current && answerOwed) return [];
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

type PlacedReviewsOptions = Readonly<{ enabled: boolean; limit: number }>;

/** The newest Reviews' own facts say what waits and what is over; only the few that are shown are opened. */
function usePlacedReviews(serverId: string, sourceSessionId: string | undefined, belongs: ((sessionId: string) => boolean) | undefined,
    { enabled, limit }: PlacedReviewsOptions): PlacedReviews {
    const scope = useActiveServerAccountScope(serverId);
    const { items, status, error, refresh } = useReviewList({ limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1,
        ...(sourceSessionId === undefined ? {} : { sourceSessionId }) }, { scope, enabled });
    const here = React.useMemo(() => !belongs ? items ?? NO_ROWS
        : items?.filter(row => row.sourceSessionId && belongs(row.sourceSessionId)) ?? NO_ROWS, [belongs, items]);
    const ids = React.useMemo(() => {
        const waits = here.filter(row => row.needsYou.needsYou);
        const others = here.filter(row => !row.needsYou.needsYou);
        return [...waits.slice(0, limit), ...others.slice(0, limit)].map(row => row.reviewId);
    }, [here, limit]);
    const shows = ids.length > 0;
    const opened = useReviewList(shows ? { reviewIds: ids, limit: ids.length, includeRoundEvidence: true } : NO_REQUEST, { scope, enabled: enabled && shows });
    const rows = shows ? opened.items ?? NO_ROWS : NO_ROWS;
    const placed = React.useMemo(() => ({
        waiting: rows.filter(row => row.needsYou.needsYou).map(row => readWaitingReview(row, serverId)),
        rounds: rows.flatMap(row => readFinishedRounds(row, serverId)).sort((left, right) => right.at - left.at),
    }), [rows, serverId]);
    const waitingCount = React.useMemo(() => here.reduce((count, row) => count + Number(row.needsYou.needsYou), 0), [here]);
    // A Home without Reviews has none to miss.
    const unsupported = error?.kind === 'unsupported';
    const readAgain = opened.refresh;
    return {
        ...placed,
        waitingCount,
        known: unsupported || (items !== null && error === null),
        loading: status === 'loading' || (shows && opened.status === 'loading'),
        failed: (error !== null && !unsupported) || (shows && opened.error !== null && opened.error.kind !== 'unsupported'),
        retry: React.useCallback(() => { void refresh(); void readAgain(); }, [readAgain, refresh]),
    };
}

/** The Reviews of one conversation's work. */
export function useSessionReviews({ serverId, sessionId }: SessionAddress, options: PlacedReviewsOptions): PlacedReviews {
    return usePlacedReviews(serverId, sessionId, undefined, options);
}

/** The Reviews of a Project's conversations. The Home doesn't know which conversations a Project holds: the caller does. */
export function useProjectReviews({ serverId, belongs, ...options }: Readonly<{ serverId: string; belongs: (sessionId: string) => boolean }> & PlacedReviewsOptions): PlacedReviews {
    return usePlacedReviews(serverId, undefined, belongs, options);
}
