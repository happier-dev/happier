import { REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readReviewRunRequestV1, ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';

import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';

const refuse = (errorCode: string, error = errorCode): ActionExecuteFailure => ({ ok: false, errorCode, error, effectAttempted: false });

/**
 * A guest's Review request carries the key of the one Discussion it writes to. The opened request decides which one that
 * is: a start names it; a continuation names its Run, and this computer's own sealed record of that Run says which
 * Discussion it reviews. The Home's answer is never asked.
 */
export async function readReviewRunKeyRefusal(actionId: string, input: unknown,
  authorization: ExternalActionExecutionAuthorizationV1 | undefined): Promise<ActionExecuteFailure | null> {
  const requester = readRequesterAccountActionContext(authorization);
  const binding = requester?.authorization.binding;
  if (!requester || !binding || !('custodianAccountId' in binding) || binding.accountId === binding.custodianAccountId
    || binding.accountEncryptionMode !== 'e2ee') return null;
  const request = readReviewRunRequestV1(actionId, input);
  const comparison = actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1;
  if (comparison && requester.reviewRunKey) return refuse('review_key_mismatch');
  const key = comparison ? requester.credentials.heldWorkflowRun?.birth.reviewKey : requester.reviewRunKey;
  if (!request) return key ? refuse('review_key_mismatch') : null;
  if (!key) return request.kind === 'follow_up' ? null : refuse('requester_account_material_unavailable');
  if (request.kind === 'start') return request.discussionId === key.discussionId ? null : refuse('review_key_mismatch');
  const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
  const run = request.runId ? await readRetainedExecutionRunRecord(request.runId).catch(() => null) : null;
  const round = ReviewRoundBindingV1Schema.safeParse(readRecord(run?.state.intentInput).reviewRound);
  if (!run || !round.success || run.requesterWorkAttributionV1?.accountId !== binding.accountId) {
    return refuse('review_record_unavailable', 'This computer no longer has its record of this Review. Start a new Review.');
  }
  return round.data.reviewId === key.discussionId ? null : refuse('review_key_mismatch');
}
