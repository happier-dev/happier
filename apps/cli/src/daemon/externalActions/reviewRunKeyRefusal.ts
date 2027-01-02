import { REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readReviewRunRequestV1, ReviewRoundBindingV1Schema, takeNamedReviewV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';

import type { RpcLocalActionContext } from '@/api/rpc/types';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';

const refuse = (errorCode: string, error = errorCode): ActionExecuteFailure => ({ ok: false, errorCode, error, effectAttempted: false });

/**
 * The signed request names the Run, and this computer's retained Run names the Review. Encrypted requests must also
 * carry the matching key. Plain and encrypted direct CLI continuations use the same local authorization.
 */
export async function readGuestReviewRunAdmission(actionId: string, input: unknown,
  authorization: ExternalActionExecutionAuthorizationV1 | undefined,
  directCli?: Readonly<{ invocation: ExternalActionRequesterInvocationV1; receivingFullMachine: boolean }>): Promise<
    Readonly<{ refusal?: ActionExecuteFailure; round?: NonNullable<RpcLocalActionContext['admittedReviewRound']> }>
  > {
  const requester = readRequesterAccountActionContext(authorization);
  const binding = requester?.authorization.binding;
  if (!requester || !binding || !('custodianAccountId' in binding) || binding.accountId === binding.custodianAccountId) return {};
  const request = readReviewRunRequestV1(actionId, input);
  const { sessionId } = readRecord(input);
  const directCliRound = directCli?.receivingFullMachine === true && binding.restrictedTarget !== true
    && !binding.sessionActionOrigin && !binding.sessionActionSource && !binding.workflowActionOrigin
    && 'authentication' in binding && (binding.authentication.kind === 'terminal' || binding.authentication.kind === 'account')
    && directCli.invocation.caller.kind === 'host' && directCli.invocation.surface === 'cli'
    && directCli.invocation.authority === 'present_user' && !directCli.invocation.reviewedParent
    && actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && request?.kind === 'new_round' && typeof sessionId === 'string';
  const encrypted = binding.accountEncryptionMode === 'e2ee';
  if (!encrypted && !directCliRound) return {};

  const comparison = actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1;
  if (comparison && requester.reviewRunKey) return { refusal: refuse('review_key_mismatch') };
  const key = comparison ? requester.credentials.heldWorkflowRun?.birth.reviewKey : requester.reviewRunKey;
  if (!request) return key ? { refusal: refuse('review_key_mismatch') } : {};
  if (encrypted && !key) return request.kind === 'follow_up' ? {} : { refusal: refuse('requester_account_material_unavailable') };
  if (request.kind === 'start') return request.discussionId === key?.discussionId ? {} : { refusal: refuse('review_key_mismatch') };

  const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
  let run: Awaited<ReturnType<typeof readRetainedExecutionRunRecord>> = null;
  if (request.runId) {
    try {
      run = await readRetainedExecutionRunRecord(request.runId);
    } catch (error) {
      const typed = !encrypted && parseActionExecuteFailure(error);
      if (typed) return { refusal: typed };
    }
  }
  const round = ReviewRoundBindingV1Schema.safeParse(readRecord(run?.state.intentInput).reviewRound);
  if (!run || !round.success || run.requesterWorkAttributionV1?.accountId !== binding.accountId
    || directCliRound && (run.state.intent !== 'review' || run.state.runId !== request.runId || run.state.sessionId !== sessionId)) {
    return { refusal: refuse('review_record_unavailable', 'This computer no longer has its record of this Review. Start a new Review.') };
  }
  const named = directCliRound ? takeNamedReviewV1(actionId, input).reviewDiscussionId : undefined;
  if ((key && key.discussionId !== round.data.reviewId) || (named && named !== round.data.reviewId)) {
    return { refusal: refuse(encrypted ? 'review_key_mismatch' : 'review_record_unavailable') };
  }
  return directCliRound ? { round: { sessionId, accountId: binding.accountId,
    runId: run.state.runId, reviewId: round.data.reviewId } } : {};
}
