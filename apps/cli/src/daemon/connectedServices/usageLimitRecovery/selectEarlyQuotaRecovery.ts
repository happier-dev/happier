import {
  isConnectedServiceQuotaObservationFresh,
  type ConnectedServiceAuthGroupV1,
  type ConnectedServiceQuotaMeterV1,
  type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';

import type { ProviderAccountUsageStore } from '../accountUsage/store';
import {
  normalizeConnectedServiceAuthGroupQuotaMeter,
  projectProviderAccountUsageSnapshotToAuthGroupRuntimeState,
} from '../accountGroups/quotas/projection';
import { connectedServiceAuthGroupSnapshotProvesQuotaUsable } from '../accountGroups/quotas/quotaUsability';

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
    || (previous && previous.fetchedAtMs >= current.fetchedAtMs)
    || !isConnectedServiceQuotaObservationFresh({
      observedAtMs: current.fetchedAtMs, nowMs, maxAgeMs: current.staleAfterMs,
    })) return null;
  const previousById = new Map(usageMeters(previous?.meters ?? []).map(meter => [meter.meterId, meter]));
  const meters = usageMeters(current.meters);
  const improved = new Set(meters.filter(meter => {
    if (!meter.reliable || meter.remainingPct === null || meter.remainingPct <= 0) return false;
    const prior = previousById.get(meter.meterId);
    return !prior || !prior.reliable || prior.remainingPct === null || prior.remainingPct <= 0;
  }));
  if (improved.size === 0) return null;
  return (providerLimitId) => [...improved].some(meter =>
    providerLimitId === null || meter.providerLimitId === providerLimitId || meter.meterId === providerLimitId);
}

/**
 * The enabled members of a pool that sign in with the observed account, when that account now has
 * quota under the limits the pool uses. A session parked on another member can continue on them.
 */
export function listQuotaUsablePoolMembers(input: Readonly<{
  group: ConnectedServiceAuthGroupV1;
  snapshot: ProviderAccountUsageSnapshotV1;
  accountUsageStore: Pick<ProviderAccountUsageStore, 'resolveBySource'>;
}>): string[] {
  const { group, snapshot } = input;
  const quotaSnapshot = projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(
    snapshot, group.policy.quotaLimitSelection,
  )?.quotaSnapshot;
  if (!quotaSnapshot || !connectedServiceAuthGroupSnapshotProvesQuotaUsable(quotaSnapshot)) return [];
  return group.members.filter(member => member.enabled && input.accountUsageStore.resolveBySource({
    serviceId: group.serviceId, profileId: member.profileId, bindingKind: 'profile',
  })?.recordId === snapshot.recordId).map(member => member.profileId);
}
