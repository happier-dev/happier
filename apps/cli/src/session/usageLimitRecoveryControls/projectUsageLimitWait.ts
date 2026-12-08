import { isDeepStrictEqual } from 'node:util';

import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import {
  SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY,
  SessionUsageLimitRecoveryV1Schema,
  type SessionUsageLimitWaitStateV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { hasSameUsageLimitRecoveryIdentity, isPendingUsageLimitRecoveryStatus } from './mergeUsageLimitRecoveryIntent';

const recoverySchema = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema);

export function projectUsageLimitWait(value: unknown): SessionUsageLimitWaitStateV1 | undefined {
  if (value == null) return { status: 'cleared', dueAtMs: null };
  const recovery = recoverySchema.safeParse(value);
  if (!recovery.success) return undefined;
  return !recovery.data.runtimeAuthRecoveryAttemptId && isPendingUsageLimitRecoveryStatus(recovery.data.status)
    ? { status: 'armed', dueAtMs: recovery.data.nextCheckAtMs } : { status: 'cleared', dueAtMs: null };
}

/** A tuple write publishes only the scheduling facts from the CAS attempt that actually won. */
export function projectUsageLimitWaitChange(previous: Record<string, unknown>, next: Record<string, unknown>) {
  const priorValue = previous[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
  const nextValue = next[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
  if (isDeepStrictEqual(priorValue, nextValue)) return undefined;
  const before = projectUsageLimitWait(priorValue);
  const after = projectUsageLimitWait(nextValue);
  if (!after || !isDeepStrictEqual(before, after)) return after;
  if (after.status === 'cleared') return undefined;
  const previousIntent = recoverySchema.safeParse(priorValue);
  const nextIntent = recoverySchema.safeParse(nextValue);
  if (!previousIntent.success || !nextIntent.success) return after;
  if (!hasSameUsageLimitRecoveryIdentity(previousIntent.data, nextIntent.data)
    || !isDeepStrictEqual(previousIntent.data.selectedAuth, nextIntent.data.selectedAuth)) return after;
  return undefined;
}
