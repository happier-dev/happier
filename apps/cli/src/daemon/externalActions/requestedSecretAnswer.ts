import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ConfidentialActionInputReviewV1Schema, PrivateActionInputContinuationV1Schema, PrivateSecretContinuationV1Schema, type PrivateConfidentialContinuationV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';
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
  presentRequesterAccountId?: string;
  readRequest(artifactId: string): Promise<unknown>;
}>): Promise<PrivateConfidentialContinuationV1 | ActionExecuteFailure> {
  const stale: ActionExecuteFailure = { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
  const { artifactId, decision } = readRecord(args.decision);
  if (typeof artifactId !== 'string' || decision !== 'approve') return { ...stale, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  const stored = StoredApprovalRequestSchema.safeParse(await args.readRequest(artifactId));
  if (!stored.success || stored.data.v !== 2) return stale;
  const { executionOriginV1: origin, actionId, actionArgs, preview, status } = stored.data;
  if ('kind' in args.answer) {
    const { answer } = args;
    if (actionId !== BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 || status !== 'open'
      || !args.presentRequesterAccountId || args.presentRequesterAccountId !== origin.accountId
      || answer.artifactId !== artifactId || answer.requestId !== origin.requestId
      || answer.request.machineId !== origin.machineId
      || !sameStrictJsonValue(answer.request, actionArgs)) return stale;
    return PrivateSecretContinuationV1Schema.safeParse({
      v: 1, actionId, artifactId, requestId: origin.requestId, request: actionArgs,
      accountEncryptionMode: args.accountEncryptionMode, choice: { kind: 'once', value: answer.value }, submit: false,
    }).data ?? stale;
  }
  if (actionId !== SECRET_REQUEST_ACTION_ID_V1) return stale;
  const { value } = args.answer;
  const review = ConfidentialActionInputReviewV1Schema.safeParse(readRecord(readRecord(preview).confidentialInputs));
  const continuation = PrivateActionInputContinuationV1Schema.safeParse({ v: 1, kind: 'action_inputs', actionId: SECRET_REQUEST_ACTION_ID_V1,
    artifactId, requestId: origin.requestId, request: actionArgs, serverId: origin.serverIdentityId ?? origin.serverId, machineId: origin.machineId,
    accountEncryptionMode: args.accountEncryptionMode,
    choices: (review.success ? review.data.paths : []).map(path => ({ path, choice: { kind: 'once', value } })) });
  return continuation.success && continuation.data.choices.length === 1 ? continuation.data : stale;
}
