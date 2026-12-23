import { projectReviewRoundReviewerOutcomeV1, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewRoundRunRead } from './useReviewQuestionRuns';

type Round = ReviewArtifactV1['rounds'][number];

export function readRunningDirectReviewRun(round: Round | undefined) {
    if (round?.state !== 'running' || round.runs.length !== 1 || round.reviewerIds.length !== 1) return undefined;
    const run = round.runs[0];
    return run?.kind === 'execution' ? run : undefined;
}

/** Present a known terminal Run while its encrypted Review write is unavailable. */
export function projectDirectReviewRoundFailure(
    round: Round | undefined,
    reads: ReadonlyMap<string, ReviewRoundRunRead>,
): Round | undefined {
    if (!round) return undefined;
    const reference = readRunningDirectReviewRun(round);
    const read = reference && reads.get(reference.runId);
    if (!read || read.unavailableReason || read.run?.status !== 'failed') return round;
    const { run } = read;
    const reviewerId = round.reviewerIds[0]!;
    return { ...round, state: 'failed', finishedAt: run.finishedAtMs ?? null,
        reviewerOutcomes: [projectReviewRoundReviewerOutcomeV1(reviewerId, round, { outcome: 'failed', reviewerOutcomes: [{
            key: reviewerId, runId: run.runId, outcome: 'failed', startedAt: run.startedAtMs, finishedAt: run.finishedAtMs,
            ...(run.error ? { errorCode: run.error.code, ...(run.error.message?.trim() ? { error: run.error.message } : {}),
                failureCause: run.error.failureCause, runtimeIssueV1: run.error.runtimeIssueV1 } : {}),
        }] })],
    };
}
