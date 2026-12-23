import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import { ReviewFollowUpV1Schema } from '@happier-dev/protocol/messages/structured/reviewFollowUpV1';
import { resolveEffectiveReviewFindingFollowUps } from '@happier-dev/protocol/reviews/resolveEffectiveReviewFindings';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { readRetainedReviewFindings } from './readRetainedReviewFindings';

/** Retain host publication receipts while applying full-identity finding follow-ups. */
export function readEffectiveReviewFindings(
  run: ExecutionRunState,
  runs: ReadonlyMap<string, ExecutionRunState>,
  payload = readRetainedReviewFindings(run),
): ReviewFindingsV2 | null {
  if (!payload) return null;
  const runRef = { runId: run.runId, callId: run.callId, backendId: run.backendId };
  const followUps = [...runs.values()].filter(candidate => candidate.status === 'succeeded' && candidate.sessionId === run.sessionId)
    .sort((a, b) => (a.finishedAtMs ?? a.startedAtMs) - (b.finishedAtMs ?? b.startedAtMs))
    .flatMap(candidate => {
      const parsed = candidate.structuredMeta?.kind === 'review_follow_up.v1'
        ? ReviewFollowUpV1Schema.safeParse(candidate.structuredMeta.payload) : null;
      return parsed?.success ? [parsed.data] : [];
    });
  const effective = resolveEffectiveReviewFindingFollowUps({ runRef,
    initialFindings: payload.findings, initialQuestions: payload.questions, followUps });
  return { ...payload, findings: [...effective.findings], questions: [...effective.questions] };
}
