import * as React from 'react';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewArtifactV1, ReviewRunReferenceV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import {
    reviewFollowUpMachineUnavailable,
    type ReviewFollowUpAvailability,
} from '@/components/sessions/reviews/findings/reviewFollowUpAvailability';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ReviewFindingsMember } from '../finding/useReviewFindingsModel';
import { reviewRoundReviewerName, type reviewRosterOf } from '../reviewRoundReviewers';
import { useReviewQuestionRuns } from './useReviewQuestionRuns';

export type FindingReviewers<Member extends ReviewFindingsMember = ReviewFindingsMember> = Readonly<{
    members: readonly Member[];
    /** The opened finding once its reviewers have answered, or couldn't be reached. */
    settledFindingId: string | null;
    /** The Session its reviewer worked in, when no reviewer has a Run of its own to ask. */
    reviewerSessionId: string | null;
    unavailableFollowUp: ReviewFollowUpAvailability | null;
}>;

/**
 * The reviewers of the opened finding, read on the computer each of them ran on. A finished round keeps their words but
 * not whether they still take questions, so only opening a finding asks for that.
 */
export function useFindingReviewers(params: Readonly<{
    finding: ReviewCommentV1 | undefined;
    round: ReviewArtifactV1['rounds'][number] | undefined;
    roster?: ReturnType<typeof reviewRosterOf>;
    accountLifetime: ServerAccountScopeLifetime | null;
    enabled: boolean;
}>): FindingReviewers {
    const { finding, round, roster } = params;
    // An unfinished round, and one without stored words, already reads the Runs it names itself.
    const appearances = React.useMemo(() => finding?.appearances?.filter(appearance => appearance.roundOrdinal === round?.ordinal
        && (round.reviewerQuestionSummaries !== undefined
            || !round.runs.some(run => run.kind === 'execution' && run.runId === appearance.runId))) ?? [], [finding?.appearances, round]);
    // A Workflow's step that opens a Session names the Workflow's own Run: that reviewer is asked in its Session.
    const inOwnSession = React.useCallback((appearance: (typeof appearances)[number]) => Boolean(appearance.sessionId)
        && round?.runs.some(run => run.kind === 'workflow' && run.runId === appearance.runId) === true, [round]);
    const reviewerSessionId = appearances.length > 0 && appearances.every(inOwnSession) ? appearances[0]?.sessionId ?? null : null;
    const runs = React.useMemo(() => appearances.flatMap((appearance): ReviewRunReferenceV1[] => appearance.machineId && !inOwnSession(appearance)
        ? [{ kind: 'execution', runId: appearance.runId, machineId: appearance.machineId,
            ...(appearance.sessionId ? { sessionId: appearance.sessionId } : {}) }] : []), [appearances, inOwnSession]);
    const enabled = params.enabled && appearances.length > 0;
    const { members: read, state, retry } = useReviewQuestionRuns({ runs, accountLifetime: params.accountLifetime, enabled });
    // The finding itself says which reviewer each Run was.
    const members = React.useMemo(() => !round || read.length === 0 ? read : read.map(member => {
        const reviewerId = appearances.find(appearance => appearance.runId === member.runId)?.reviewerId;
        return reviewerId ? { ...member, reviewerLabel: reviewRoundReviewerName(round, reviewerId, roster) } : member;
    }), [appearances, read, roster, round]);
    const settledFindingId = enabled && state.kind !== 'loading' ? finding?.id ?? null : null;
    const temporarilyUnavailable = state.kind === 'unavailable' && state.reason === 'temporarily_unavailable';
    return React.useMemo(() => ({
        members, settledFindingId, reviewerSessionId,
        unavailableFollowUp: temporarilyUnavailable ? reviewFollowUpMachineUnavailable(retry) : null,
    }), [members, reviewerSessionId, retry, settledFindingId, temporarilyUnavailable]);
}
