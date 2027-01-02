import { createHash } from 'node:crypto';

import { CONTINUATION_LOCAL_ID_PREFIX, readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';

import { runtimeFailureDiagnosticLocalId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildRuntimeAuthSignInReportId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

/** The runner's report and the chooser both refer to the same diagnostic Turn. */
export function buildTurnSignInReportId(turnId: string): `runtime-auth-report:sign-in:${string}` {
  return buildRuntimeAuthSignInReportId(runtimeFailureDiagnosticLocalId(turnId));
}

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
