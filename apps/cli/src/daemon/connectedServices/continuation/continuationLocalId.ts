import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

export function usageLimitContinuationAttemptId(recovery: Pick<SessionUsageLimitRecoveryV1,
  'runtimeAuthRecoveryAttemptId' | 'issueFingerprint' | 'armedAtMs'>): string {
  return recovery.runtimeAuthRecoveryAttemptId ?? JSON.stringify([recovery.issueFingerprint, recovery.armedAtMs]);
}

export { createContinuationLocalId, isContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';

/** Native recovery follows the Home turn when both Home and the provider name it. */
export function resolveUsageLimitContinuationOriginId(
  homeTurnId: string | null | undefined,
  providerTurnId: string | undefined,
  fallback: string | null,
): string | null {
  return homeTurnId ?? providerTurnId ?? fallback;
}
