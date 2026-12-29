import { createHash } from 'node:crypto';

import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveWorkflowSessionInputLocalIdV2, readPressedWorkflowStepRecordId } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { CONTINUATION_LOCAL_ID_PREFIX, deriveRestrictedSessionContinuationLocalId, readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';

import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

export function usageLimitContinuationAttemptId(recovery: Pick<SessionUsageLimitRecoveryV1,
  'runtimeAuthRecoveryAttemptId' | 'issueFingerprint' | 'armedAtMs'>): string {
  return recovery.runtimeAuthRecoveryAttemptId ?? JSON.stringify([recovery.issueFingerprint, recovery.armedAtMs]);
}

export { isContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';

/** Native recovery follows the Home turn when both Home and the provider name it. */
export function resolveUsageLimitContinuationOriginId(
  homeTurnId: string | null | undefined,
  providerTurnId: string | undefined,
  fallback: string | null,
): string | null {
  return homeTurnId ?? providerTurnId ?? fallback;
}

export function createContinuationLocalId(sessionId: string, attemptId: string, interruptedOriginId: string): string {
  if (!sessionId.trim() || !attemptId.trim() || !interruptedOriginId.trim()) {
    throw new Error('connected_service_continuation_identity_invalid');
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([sessionId, attemptId, interruptedOriginId]))
    .digest('hex')
    .slice(0, 32);
  const validated = readPendingLocalId(`${CONTINUATION_LOCAL_ID_PREFIX}${digest}`);
  if (validated === null) {
    throw new Error('connected_service_continuation_local_id_invalid');
  }
  return validated;
}

/** A signed start identifies the Workflow input across every turn in its continuation chain. */
export function resolveRestrictedUsageLimitContinuationLocalId(options: Readonly<{
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'enrolledWorkflowRunStep'>;
  sessionId: string;
  inputLocalId: string;
  endedTurnId: string;
}>): string {
  const { binding, sessionId, inputLocalId, endedTurnId } = options;
  const step = binding.enrolledWorkflowRunStep;
  if (!step) return deriveRestrictedSessionContinuationLocalId(sessionId, inputLocalId, endedTurnId);
  const invocationRecordId = readPressedWorkflowStepRecordId(step.runId, step.creationKey);
  if (!invocationRecordId) throw new Error('continued_turn_input_unavailable');
  const originalLocalId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: step.runId, invocationRecordId });
  return deriveRestrictedSessionContinuationLocalId(sessionId, originalLocalId, endedTurnId);
}
