import * as React from 'react';
import { REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewBeforeAfterReadV1Schema } from '@happier-dev/protocol/reviews/reviewBeforeAfterV1';
import { ReviewTryItComparisonLinkV1Schema } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowRunFile } from '@/sync/ops/actions/readWorkflowRunFile';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { TryItCompare } from '../tryIt/useReviewTryItComparison';

/** Reads a round's comparisons with the app before its change; whoever may change the Review can also start one, where the round's code stands. */
export function useReviewCompare(input: Readonly<{
  lifetime: ServerAccountScopeLifetime | null; reviewId: string | null; round: ReviewArtifactV1['rounds'][number] | null; canEdit: boolean;
}>) {
  const { canEdit, lifetime, reviewId } = input;
  const roundOrdinal = input.round?.ordinal ?? null;
  const machineId = input.round?.comparisonCapture?.target.machineId;
  const cwd = input.round?.comparisonCapture?.input.cwd;
  const { approval, execute } = useMountedActionExecution(lifetime?.scope, { accountLifetime: lifetime });
  // An approval belongs to the round it was asked for.
  const [askedFor, setAskedFor] = React.useState<number | null>(null);
  const compare = React.useMemo((): TryItCompare | null => {
    if (!lifetime || reviewId === null || roundOrdinal === null) return null;
    const failed = (cause: unknown) => ({ ok: false as const, message: resolveActionExecutionErrorMessage(cause, t('common.requestFailed')) });
    return {
      read: async (reviewerId, signal) => {
        try {
          const result = await execute(REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1, { reviewId, roundOrdinal, reviewerId }, { signal });
          return result.ok ? { ok: true, value: ReviewBeforeAfterReadV1Schema.parse(result.result) } : failed(result);
        } catch (error) { return failed(error); }
      },
      start: !canEdit || !machineId || !cwd ? null : async (reviewerId, baseUrl) => {
        setAskedFor(roundOrdinal);
        try {
          const result = await execute(REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, { reviewId, roundOrdinal, reviewerId, baseUrl, machineId, cwd },
            { externalActionTarget: { kind: 'machine', machineId } });
          return result.ok ? { ok: true, link: ReviewTryItComparisonLinkV1Schema.parse(result.result) } : failed(result);
        } catch (error) { return failed(error); }
      },
      readFilm: (runId, reference, signal) => readWorkflowRunFile({ scope: lifetime.scope, runId, reference, signal }),
    };
  }, [canEdit, cwd, execute, lifetime, machineId, reviewId, roundOrdinal]);
  return { compare, approval: askedFor === roundOrdinal && approval.approvalPending ? approval.approvalId : null };
}
