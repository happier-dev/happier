import { projectReviewRoundReviewerOutcomeV1, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewRoundRunRead } from './useReviewQuestionRuns';

type Round = ReviewArtifactV1['rounds'][number];

export function readRunningDirectReviewRun(round: Round | undefined) {
    if (round?.state !== 'running' || round.runs.length !== 1 || round.reviewerIds.length !== 1) return undefined;
    const run = round.runs[0];
    return run?.kind === 'execution' ? run : undefined;
}

/** Present a known terminal Run while its encrypted Review write is unavailable. */
export function projectDirectReviewRoundEnd(
    round: Round | undefined,
    reads: ReadonlyMap<string, ReviewRoundRunRead>,
): Round | undefined {
    if (!round) return undefined;
    const reference = readRunningDirectReviewRun(round);
    const read = reference && reads.get(reference.runId);
    if (!read || read.unavailableReason || !read.run || read.run.status === 'running' || read.run.lifecycle?.state === 'recovering') return round;
    const { run } = read;
    const finishedAt = run.finishedAtMs ?? null;
    // A Run only succeeds once its findings are stored; its reviewer row reads the Run itself.
    if (run.status === 'succeeded') return { ...round, state: 'completed', finishedAt, ...(typeof run.summary === 'string' && run.summary ? { summary: run.summary } : {}) };
    const outcome = run.status === 'cancelled' ? 'cancelled' : 'failed';
    const reviewerId = round.reviewerIds[0]!;
    return { ...round, state: outcome, finishedAt,
        reviewerOutcomes: [projectReviewRoundReviewerOutcomeV1(reviewerId, round, { outcome, reviewerOutcomes: [{
            key: reviewerId, runId: run.runId, outcome, startedAt: run.startedAtMs, finishedAt: run.finishedAtMs,
            ...(run.error ? { errorCode: run.error.code, ...(run.error.message?.trim() ? { error: run.error.message } : {}),
                failureCause: run.error.failureCause, runtimeIssueV1: run.error.runtimeIssueV1 } : {}),
        }] })],
    };
}
