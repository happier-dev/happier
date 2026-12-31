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
    at: number;
    /** The conversation whose work was reviewed. */
    sessionId: string | null;
    route: ReturnType<typeof reviewViewRoute>;
}>;

type FinishedReviews = Readonly<{ rounds: readonly FinishedReviewRound[]; loading: boolean; failed: boolean; retry: () => void }>;

const NO_ROUNDS: readonly FinishedReviewRound[] = Object.freeze([]);
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_REQUEST = Object.freeze({ limit: 1 });

type CameBackItem = ReturnedResultsItem & Required<Pick<ReturnedResultsItem, 'cameBack'>>;

/** What was returned and the Reviews of the same place, as one list: the newest first. */
export function newestCameBack(results: readonly CameBackItem[], reviews: readonly CameBackItem[], limit: number): readonly CameBackItem[] {
    if (reviews.length === 0) return results;
    return [...results, ...reviews].sort((left, right) => right.cameBack.at - left.cameBack.at).slice(0, limit);
}

function readFinishedRounds(row: OpenedReviewListRow, serverId: string): FinishedReviewRound[] {
    // A Review this device can't open says only how its newest round stands.
    const rounds = row.rounds ?? [{ ordinal: row.currentRoundOrdinal, state: row.state, finishedAt: row.finishedAt }];
    const kind = t('detailsSurface.review.title');
    // Only people's answers are open and nothing was found: Needs you asks for them, nothing came back yet.
    const unanswered = row.counts.total === 0 && (row.needsYou.requestedVerdict || row.needsYou.waitingForRequiredPerson === true);
    return rounds.flatMap(({ ordinal, state, finishedAt }) => {
        if ((state !== 'completed' && state !== 'partial') || finishedAt === null) return [];
        const current = ordinal === row.currentRoundOrdinal;
        if (current && unanswered) return [];
        const outcome = current ? reviewRowFact(row)?.label : null;
        return [{
            key: `review:${row.reviewId}:${ordinal}`,
            reference: { kind: 'review' as const, icon: reviewSubjectIcon(row), title: row.openedTitle || kind,
                fact: joinHappierFacts(row.openedTitle ? kind : null,
                    row.currentRoundOrdinal > 1 ? t('reviewWalkthrough.detail.round', { round: ordinal }) : null, outcome) },
            at: finishedAt,
            sessionId: row.sourceSessionId ?? null,
            route: reviewViewRoute(row.reviewId, { serverId, roundOrdinal: ordinal }),
        }];
    });
}

function useFinishedRounds(serverId: string, list: ReturnType<typeof useReviewList>): FinishedReviews {
    const { items, error, status, refresh } = list;
    const rounds = React.useMemo(() => items?.length
        ? items.flatMap(row => readFinishedRounds(row, serverId)).sort((left, right) => right.at - left.at) : NO_ROUNDS, [items, serverId]);
    const retry = React.useCallback(() => { void refresh(); }, [refresh]);
    // A Home without Reviews has none to miss.
    return { rounds, loading: status === 'loading', failed: error !== null && error.kind !== 'unsupported', retry };
}

/** The finished Reviews of one conversation's work. */
export function useSessionFinishedReviews({ serverId, sessionId }: SessionAddress, { enabled, limit }: Readonly<{ enabled: boolean; limit: number }>): FinishedReviews {
    const scope = useActiveServerAccountScope(serverId);
    const list = useReviewList({ sourceSessionId: sessionId, limit, includeRoundEvidence: true }, { scope, enabled });
    return useFinishedRounds(serverId, list);
}

/**
 * The finished Reviews of a Project's conversations. The Home doesn't know which conversations a Project holds: the
 * newest Reviews' own facts say it here, and only the few that are shown are opened.
 */
export function useProjectFinishedReviews({ serverId, belongs, enabled, limit }: Readonly<{
    serverId: string;
    belongs: (sessionId: string) => boolean;
    enabled: boolean;
    limit: number;
}>): FinishedReviews {
    const scope = useActiveServerAccountScope(serverId);
    const newest = useReviewList({ limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 }, { scope, enabled });
    const ids = React.useMemo(() => newest.items?.filter(({ sourceSessionId }) => sourceSessionId && belongs(sourceSessionId))
        .slice(0, limit).map(({ reviewId }) => reviewId) ?? NO_IDS, [belongs, limit, newest.items]);
    const list = useReviewList(ids.length > 0 ? { reviewIds: [...ids], limit, includeRoundEvidence: true } : NO_REQUEST,
        { scope, enabled: enabled && ids.length > 0 });
    const opened = useFinishedRounds(serverId, list);
    const { refresh, status, error } = newest;
    const { retry } = opened;
    return {
        rounds: ids.length > 0 ? opened.rounds : NO_ROUNDS,
        loading: status === 'loading' || (ids.length > 0 && opened.loading),
        failed: (error !== null && error.kind !== 'unsupported') || (ids.length > 0 && opened.failed),
        retry: React.useCallback(() => { void refresh(); retry(); }, [refresh, retry]),
    };
}
