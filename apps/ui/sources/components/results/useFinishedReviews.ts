import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { reviewRowFact } from '@/components/reviews/list/reviewRowFact';
import { reviewSubjectIcon } from '@/components/reviews/list/reviewSubjectLabel';
import { projectReviewRoundReviewers, reviewRosterOf } from '@/components/reviews/reviewRoundReviewers';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import { selectActiveServerAccountScopeForServer, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import type { ReturnedReviewReference } from './returnedResult';
import type { ReturnedResultsItem } from './ReturnedResults';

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

/** The Reviews of one place, parted once: what waits for this person, and the rounds that came back. */
export type PlacedReviews = Readonly<{
    waiting: readonly WaitingReview[];
    /** Waiting Reviews on the Home’s attention page, including those not shown here. */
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

/** Who reviewed a finished round, by the names its page gives them. One that failed, or has no recorded name, is left out. */
function readRoundReviewers(row: OpenedReviewListRow, ordinal: number): string | null {
    const round = row.rounds?.find(round => round.ordinal === ordinal);
    if (!row.rounds || (round?.state !== 'completed' && round?.state !== 'partial')) return null;
    const names = projectReviewRoundReviewers(round, undefined, reviewRosterOf(row.rounds)).flatMap(({ named, name, outcome }) =>
        named && outcome !== 'failed' && outcome !== 'cancelled' ? [name] : []);
    return names.length > 0 ? formatAgentNameListFolded(names) : null;
}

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

type PlacedReviewsOptions = Readonly<{ enabled: boolean; limit: number }>;

type ReviewConversationSelection = Pick<ReviewListRequestV1, 'sourceSessionId' | 'sourceSessionIds'>;

function isReviewReadPending({ items, error }: ReturnType<typeof useReviewList>): boolean {
    return items === null && error === null;
}

function isReviewReadFailed({ error }: ReturnType<typeof useReviewList>): boolean {
    return error !== null && error.kind !== 'unsupported';
}

/** Read the newest work and the work that waits together, then open the few rows the overview can show. */
function usePlacedReviews(serverId: string, placeId: string, conversations: ReviewConversationSelection | null, { enabled, limit }: PlacedReviewsOptions): PlacedReviews {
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
    const { refresh: refreshNewest } = newest;
    const { refresh: refreshAttention } = attention;
    const { refresh: refreshOpened } = opened;
    return {
        ...(previous?.placed ?? placed),
        waitingCount: previous?.waitingCount ?? waitingCount,
        known: !selected || previous !== null || (!listsPending && !listsFailed),
        loading: reads && scope !== null && pending && previous === null,
        failed,
        retry: React.useCallback(() => { void refreshNewest(); void refreshAttention(); void refreshOpened(); }, [refreshAttention, refreshNewest, refreshOpened]),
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
