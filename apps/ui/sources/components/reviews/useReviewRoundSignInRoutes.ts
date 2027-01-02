import { readReviewTryItStepPlacementV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { collectReviewRoundOutcomes, readWorkflowReviewExecutionPlacement } from '@happier-dev/protocol/actions/executor/review/settlement';
import { isTerminalWorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createSessionAgentSignInRoute } from '@/components/sessions/presentation/sessionAgentAuthRequiredPresentation';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkflowInlineRunInvocations } from '@/components/workflows/run/useWorkflowInlineRunControls';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { reviewerSignInRoute, type ReviewRoundReviewer } from './reviewRoundReviewers';

export function useReviewRoundSignInRoutes(
  reviewId: string,
  round: ReviewArtifactV1['rounds'][number] | undefined,
  reviewers: readonly ReviewRoundReviewer[] | undefined,
  accountLifetime: ServerAccountScopeLifetime | null,
): ReadonlyMap<string, string> {
  const presented = useLayoutPresentationActive();
  const serverId = accountLifetime?.scope.serverId;
  const signInRoutes = new Map<string, string>();
  const missing = (reviewers ?? []).filter(reviewer => {
    if (!reviewer.signInIssue || !round) return false;
    const route = reviewerSignInRoute(reviewer, round.runs, serverId);
    if (route) signInRoutes.set(reviewer.reviewerId, route);
    return !route;
  });
  const runId = presented && accountLifetime && missing.length > 0
    ? round?.runs.find(run => run.kind === 'workflow')?.runId : undefined;
  // The Review body can be shared independently. Read placement through the Workflow's own content access.
  const { byRunId } = useWorkflowInlineRunInvocations({ runIds: runId ? [runId] : [], accountLifetime, enabled: Boolean(runId) });
  const invocations = runId ? byRunId.get(runId) : undefined;
  if (!round || !invocations?.length) return signInRoutes;

  const reviewRound = { reviewId, roundOrdinal: round.ordinal };
  for (const reviewer of missing) {
    for (const { index, progress } of invocations) {
      const id = progress.invocationPath.blockId;
      if ((readReviewTryItStepPlacementV1(id)?.reviewerId ?? id) !== reviewer.reviewerId
        || index.lifecycle === 'superseded' || !isTerminalWorkflowInvocationLifecycleV1(index.lifecycle)) continue;
      const placement = readWorkflowReviewExecutionPlacement(progress);
      if (!placement || (reviewer.runId && !placement.runIds.includes(reviewer.runId))) continue;
      const { result, execution } = progress;
      const receipts = collectReviewRoundOutcomes({ reviewRound, reviewerResults: [result ?? (execution?.kind === 'action' ? execution.output : undefined)] });
      if (!receipts.some(receipt => receipt.key === reviewer.reviewerId && receipt.outcome === 'failed' && receipt.runId === reviewer.runId
        && (!reviewer.failure?.errorCode || receipt.errorCode === reviewer.failure.errorCode))) continue;
      const route = createSessionAgentSignInRoute(reviewer.signInIssue, placement.machineId, serverId);
      if (route) signInRoutes.set(reviewer.reviewerId, route);
      break;
    }
  }
  // Keep the Review's displayed reviewer order when both stored and Workflow placements are available.
  return new Map((reviewers ?? []).flatMap(({ reviewerId }) => {
    const route = signInRoutes.get(reviewerId);
    return route ? [[reviewerId, route]] : [];
  }));
}
