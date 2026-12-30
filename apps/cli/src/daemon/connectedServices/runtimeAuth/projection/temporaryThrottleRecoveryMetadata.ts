import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY as key, SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import {
  hasSameUsageLimitRecoveryIdentity,
  mergeUsageLimitRecoveryIntent,
} from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import type { ConnectedServiceRecoveryScope } from '../../runtimeRegistry/target';
import { projectTemporaryThrottleRecoveryFingerprint } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';

type ThrottleProjectionIntent = Readonly<{
  issueFingerprint: string; armedAtMs: number;
  status: 'waiting' | 'checking' | 'awaiting_outcome' | 'cancelled' | 'exhausted';
  scope?: ConnectedServiceRecoveryScope;
  serviceId?: string; profileId?: string | null; groupId?: string | null;
  nextRetryAtMs: number | null; resetAtMs: number | null;
  attemptCount: number; capacityFailureCount?: number; maxAttempts: number; lastError: string | null;
  continuation: Readonly<{ resumePromptMode: SessionUsageLimitRecoveryV1['resumePromptMode'] }> | null;
}>;
export function projectTemporaryThrottleRecoveryMetadata(
  metadata: Record<string, unknown>, intent: ThrottleProjectionIntent | null,
  previous: ThrottleProjectionIntent | null,
): Record<string, unknown> {
  const parsed = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema).safeParse(metadata[key]);
  const current = parsed.success ? parsed.data : null;
  const fingerprint = (value: ThrottleProjectionIntent) => value.scope?.kind === 'run' && value.serviceId === ''
    ? value.issueFingerprint : projectTemporaryThrottleRecoveryFingerprint(value.issueFingerprint);
  if (!intent) {
    if (!previous || !current || !hasSameUsageLimitRecoveryIdentity(current, {
      issueFingerprint: fingerprint(previous), armedAtMs: previous.armedAtMs,
    })) return metadata;
    const next = { ...metadata };
    delete next[key];
    return next;
  }
  // A dated own-sign-in Run has no Connected Account service to identify.
  const ownSignInRun = intent.scope?.kind === 'run' && intent.serviceId === '';
  if (!intent.serviceId && !ownSignInRun) return metadata;
  const candidate = SessionUsageLimitRecoveryV1Schema.safeParse({
    v: 1,
    // An unbounded scheduler retains superseded work as an inactive hold,
    // not as evidence that a retry allowance was exhausted.
    status: intent.status === 'exhausted' && intent.maxAttempts === 0
      ? 'paused'
      : intent.status === 'awaiting_outcome' ? 'waiting' : intent.status,
    issueFingerprint: fingerprint(intent),
    armedAtMs: intent.armedAtMs,
    resetAtMs: ownSignInRun ? intent.resetAtMs : null,
    nextCheckAtMs: intent.status === 'waiting' ? intent.nextRetryAtMs : null,
    attemptCount: intent.attemptCount,
    maxAttempts: intent.maxAttempts,
    lastProbeError: intent.lastError,
    resumePromptMode: intent.continuation?.resumePromptMode ?? 'standard',
    selectedAuth: ownSignInRun ? { kind: 'native' } : intent.groupId
      ? { kind: 'group', serviceId: intent.serviceId, groupId: intent.groupId, profileId: intent.profileId ?? null }
      : intent.profileId
        ? { kind: 'profile', serviceId: intent.serviceId, profileId: intent.profileId }
        : { kind: 'native', serviceId: intent.serviceId },
  });
  if (!candidate.success) return metadata;
  const merged = mergeUsageLimitRecoveryIntent(current, candidate.data);
  if (!merged || JSON.stringify(merged) === JSON.stringify(current)) return metadata;
  return { ...metadata, [key]: merged };
}
