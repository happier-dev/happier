import {
  isConnectedServiceQuotaObservationFresh,
  type ConnectedServiceQuotaMeterV1,
  type ProviderAccountUsageSnapshotV1,
  type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol';

import { isPendingUsageLimitRecoveryStatus } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { normalizeConnectedServiceAuthGroupQuotaMeter } from '../accountGroups/quotas/projection';

function usageMeters(meters: readonly ConnectedServiceQuotaMeterV1[]) {
  return meters.map(normalizeConnectedServiceAuthGroupQuotaMeter).filter((meter) =>
    meter.applicable && (meter.limitCategory === 'usage_limit' || meter.limitCategory === 'rate_limit'));
}

export function isQuotaRecoveryObservation(
  previous: ProviderAccountUsageSnapshotV1 | null,
  current: ProviderAccountUsageSnapshotV1,
): boolean {
  if (current.state !== 'loaded_data' || current.source === 'cached'
    || (previous && previous.fetchedAtMs >= current.fetchedAtMs)) return false;
  const priorMeters = usageMeters(previous?.meters ?? []);
  return usageMeters(current.meters).some((meter) => {
    if (!meter.reliable || meter.remainingPct === null || meter.remainingPct <= 0) return false;
    const prior = priorMeters.find((entry) => entry.meterId === meter.meterId);
    return !prior || !prior.reliable || prior.remainingPct === null || meter.remainingPct > prior.remainingPct;
  });
}

export function provesEarlyQuotaRecovery(input: Readonly<{
  intent: SessionUsageLimitRecoveryV1;
  meters: readonly ConnectedServiceQuotaMeterV1[];
  fetchedAtMs: number;
  staleAfterMs: number;
  nowMs: number;
  occurredAtMs: number;
  effectiveMeterId?: string;
  providerLimitId?: string;
}>): boolean {
  const { intent } = input;
  if (!isPendingUsageLimitRecoveryStatus(intent.status) || intent.resumePromptMode === 'off'
    || intent.resetAtMs === null || input.nowMs >= intent.resetAtMs
    || input.fetchedAtMs <= input.occurredAtMs
    || !isConnectedServiceQuotaObservationFresh({
      observedAtMs: input.fetchedAtMs, nowMs: input.nowMs, maxAgeMs: input.staleAfterMs,
    })) return false;

  const meters = usageMeters(input.meters);
  if (meters.some((meter) => meter.reliable && meter.remainingPct === 0)) return false;
  const matching = meters.filter((meter) =>
    (!input.effectiveMeterId || input.effectiveMeterId === meter.meterId)
    && (!input.providerLimitId || input.providerLimitId === meter.providerLimitId || input.providerLimitId === meter.meterId));
  return matching.length > 0 && matching.every((meter) => meter.reliable && (meter.remainingPct ?? 0) > 0);
}
