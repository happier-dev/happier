import { isDeepStrictEqual } from 'node:util';

import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionModelSelectionResolutionError } from '@happier-dev/protocol/providers/model-selection';
import {
  SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY,
  SessionUsageLimitRecoveryV1Schema,
  isPendingUsageLimitRecoveryStatus,
  type SessionUsageLimitWaitStateV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { isRuntimeAuthRecoveryDeferredRestartReason } from '@/daemon/connectedServices/runtimeAuth/resolveRuntimeAuthRecoveryResultDisposition';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';

import { hasSameUsageLimitRecoveryIdentity, keepsQueueAfterCancellation } from './mergeUsageLimitRecoveryIntent';

const recoverySchema = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema);

function modelSelectionChanged(previous: Record<string, unknown>, next: Record<string, unknown>): boolean {
  const target = resolveBackendTargetFromSessionMetadata(next);
  if (!target) return false;
  const targetKey = buildBackendTargetKeyV2(target);
  try {
    const before = resolveSessionModelSelectionFromMetadata(previous, targetKey);
    const after = resolveSessionModelSelectionFromMetadata(next, targetKey);
    return !isDeepStrictEqual(before?.ref, after?.ref);
  } catch (error) {
    if (error instanceof SessionModelSelectionResolutionError) return false;
    throw error;
  }
}

export function projectUsageLimitWait(value: unknown): SessionUsageLimitWaitStateV1 | undefined {
  if (value == null) return { status: 'cleared', dueAtMs: null };
  const recovery = recoverySchema.safeParse(value);
  if (!recovery.success) return undefined;
  // The committed pool move leaves the incumbent's local input hold in charge until it exits.
  // The next terminal can claim Pending with the new account while recovery awaits provider proof.
  if (recovery.data.status === 'waiting' && recovery.data.runtimeAuthRecoveryAttemptId
      && isRuntimeAuthRecoveryDeferredRestartReason(recovery.data.lastProbeError)) {
    return { status: 'cleared', dueAtMs: null };
  }
  if (keepsQueueAfterCancellation(recovery.data)) return { status: 'armed', dueAtMs: null };
  return isPendingUsageLimitRecoveryStatus(recovery.data.status)
    ? { status: 'armed', dueAtMs: recovery.data.nextCheckAtMs } : { status: 'cleared', dueAtMs: null };
}

/** A tuple write publishes only the scheduling facts from the CAS attempt that actually won. */
export function projectUsageLimitWaitChange(
  previous: Record<string, unknown>, next: Record<string, unknown>,
): SessionUsageLimitWaitStateV1 | undefined {
  const priorValue = previous[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
  const nextValue = next[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
  const previousIntent = priorValue == null ? undefined : recoverySchema.safeParse(priorValue);
  if (isDeepStrictEqual(priorValue, nextValue)) {
    return previousIntent?.success && keepsQueueAfterCancellation(previousIntent.data) && modelSelectionChanged(previous, next)
      ? { status: 'cleared', dueAtMs: null } : undefined;
  }
  const before = projectUsageLimitWait(priorValue);
  const after = projectUsageLimitWait(nextValue);
  if (!after || !isDeepStrictEqual(before, after)) return after;
  if (after.status === 'cleared') return undefined;
  const nextIntent = recoverySchema.safeParse(nextValue);
  if (!previousIntent?.success || !nextIntent.success) return after;
  if (!hasSameUsageLimitRecoveryIdentity(previousIntent.data, nextIntent.data)
    || !isDeepStrictEqual(previousIntent.data.selectedAuth, nextIntent.data.selectedAuth)) return after;
  return undefined;
}
