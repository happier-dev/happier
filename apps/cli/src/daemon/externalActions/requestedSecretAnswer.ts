import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ConfidentialActionInputReviewV1Schema, PrivateActionInputContinuationV1Schema, type PrivateActionInputContinuationV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { RequestedSecretAnswerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

/**
 * A guest's App sends the value beside their signed decision. The value names nothing: the decided request, read from
 * the guest's own Home, says what it is for. The continuation owner then checks who asked and claims the request once.
 */
export async function projectRequestedSecretAnswer(args: Readonly<{
  answer: RequestedSecretAnswerV1;
  decision: unknown;
  accountEncryptionMode: 'plain' | 'e2ee';
  readRequest(artifactId: string): Promise<unknown>;
}>): Promise<PrivateActionInputContinuationV1 | ActionExecuteFailure> {
  const stale: ActionExecuteFailure = { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
  const { artifactId, decision } = readRecord(args.decision);
  if (typeof artifactId !== 'string' || decision !== 'approve') return { ...stale, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  const stored = StoredApprovalRequestSchema.safeParse(await args.readRequest(artifactId));
  if (!stored.success || stored.data.v !== 2 || stored.data.actionId !== SECRET_REQUEST_ACTION_ID_V1) return stale;
  const { executionOriginV1: origin, actionArgs, preview } = stored.data;
  const review = ConfidentialActionInputReviewV1Schema.safeParse(readRecord(readRecord(preview).confidentialInputs));
  const continuation = PrivateActionInputContinuationV1Schema.safeParse({ v: 1, kind: 'action_inputs', actionId: SECRET_REQUEST_ACTION_ID_V1,
    artifactId, requestId: origin.requestId, request: actionArgs, serverId: origin.serverIdentityId ?? origin.serverId, machineId: origin.machineId,
    accountEncryptionMode: args.accountEncryptionMode,
    choices: (review.success ? review.data.paths : []).map(path => ({ path, choice: { kind: 'once', value: args.answer.value } })) });
  return continuation.success && continuation.data.choices.length === 1 ? continuation.data : stale;
}
