import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { ConnectedServiceQuotaMeterV1, ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import { isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { normalizeConnectedServiceAuthGroupQuotaMeter } from '../accountGroups/quotas/projection';

function allowanceMeters(meters: readonly ConnectedServiceQuotaMeterV1[]) {
  return meters.map(normalizeConnectedServiceAuthGroupQuotaMeter).filter(meter =>
    meter.applicable && (meter.limitCategory === 'usage_limit' || meter.limitCategory === 'rate_limit'));
}

export function readQuotaRecoveryProviderBindings(providerId: string) {
  const { connectedAccountDescriptorsById, catalogEntriesById } = readCurrentContributionRegistry();
  const services = new Set<string>();
  for (const [key, descriptor] of connectedAccountDescriptorsById) {
    if (descriptor.definition.usageIdentity?.providerId === providerId) services.add(key);
  }
  const agents = new Set([normalizeBundledAgentRoutingId(providerId)]);
  for (const entry of Object.values(catalogEntriesById)) {
    if (entry.connectedAccountServiceIds?.some(serviceId => services.has(serviceId))) {
      agents.add(normalizeBundledAgentRoutingId(entry.id));
    }
  }
  return {
    includesService: (serviceId: string) => services.has(serviceId),
    includesAgent: (agentId: string) => agents.has(normalizeBundledAgentRoutingId(agentId)),
  };
}

/** An exhausted or unknown allowance gaining headroom can wake a check, but cannot authorize continuation. */
export function readQuotaRecoveryTrigger(
  previous: ProviderAccountUsageSnapshotV1 | null,
  snapshot: ProviderAccountUsageSnapshotV1,
  nowMs: number,
): ((providerLimitId: string | null) => boolean) | null {
  if (snapshot.state !== 'loaded_data' || snapshot.source === 'cached'
    || (previous && previous.fetchedAtMs >= snapshot.fetchedAtMs)
    || !isConnectedServiceQuotaObservationFresh({
      observedAtMs: snapshot.fetchedAtMs, nowMs, maxAgeMs: snapshot.staleAfterMs,
    })) return null;
  const priorById = new Map(allowanceMeters(previous?.meters ?? []).map(meter => [meter.meterId, meter]));
  const recovered = allowanceMeters(snapshot.meters).filter(meter => {
    if (!meter.reliable || meter.remainingPct === null || meter.remainingPct <= 0) return false;
    const prior = priorById.get(meter.meterId);
    return !prior || !prior.reliable || prior.remainingPct === null || prior.remainingPct <= 0;
  });
  if (recovered.length === 0) return null;
  return limit => limit === null || recovered.some(meter => meter.providerLimitId === limit || meter.meterId === limit);
}
