import {
  isConnectedServiceQuotaObservationFresh,
  type ConnectedServiceQuotaMeterV1,
  type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';

import { normalizeConnectedServiceAuthGroupQuotaMeter } from '../accountGroups/quotas/projection';

function usageMeters(meters: readonly ConnectedServiceQuotaMeterV1[]) {
  return meters.map(normalizeConnectedServiceAuthGroupQuotaMeter).filter((meter) =>
    meter.applicable && (meter.limitCategory === 'usage_limit' || meter.limitCategory === 'rate_limit'));
}

/** Project changed allowance evidence once, before selecting local recovery attempts. */
export function readQuotaRecoveryTrigger(
  previous: ProviderAccountUsageSnapshotV1 | null,
  current: ProviderAccountUsageSnapshotV1,
  nowMs: number,
): ((providerLimitId: string | null) => boolean) | null {
  if (current.state !== 'loaded_data' || current.source === 'cached'
    || current.accountSubject.kind !== 'providerSubject'
    || (previous && previous.fetchedAtMs >= current.fetchedAtMs)
    || !isConnectedServiceQuotaObservationFresh({
      observedAtMs: current.fetchedAtMs, nowMs, maxAgeMs: current.staleAfterMs,
    })) return null;
  const previousById = new Map(usageMeters(previous?.meters ?? []).map(meter => [meter.meterId, meter]));
  const meters = usageMeters(current.meters);
  const improved = new Set(meters.filter(meter => {
    if (!meter.reliable || meter.remainingPct === null || meter.remainingPct <= 0) return false;
    const prior = previousById.get(meter.meterId);
    return !prior || !prior.reliable || prior.remainingPct === null || meter.remainingPct > prior.remainingPct;
  }));
  if (improved.size === 0) return null;
  return (providerLimitId) => {
    const applicable = providerLimitId === null ? meters : meters.filter(meter =>
      meter.providerLimitId === providerLimitId || meter.meterId === providerLimitId);
    return applicable.some(meter => improved.has(meter))
      && applicable.every(meter => meter.reliable && (meter.remainingPct ?? 0) > 0);
  };
}
