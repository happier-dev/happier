import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { ConnectedServiceQuotaMeterV1, ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import { isConnectedServiceQuotaCreditMeter, isConnectedServiceQuotaMeterApplicableToModel } from '@happier-dev/protocol/connect/connectedServiceQuotaLimitSelection';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import {
  normalizeConnectedServiceAuthGroupQuotaMeter,
  projectProviderAccountUsageSnapshotToAuthGroupRuntimeState,
} from '../accountGroups/quotas/projection';
import { connectedServiceAuthGroupSnapshotProvesQuotaUsable, readConnectedServiceQuotaMeterHeadroom } from '../accountGroups/quotas/quotaUsability';
import { projectConnectedServiceAuthGroupQuotaSnapshot } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import type {
  AccountUsageStoreForAuthGroupSwitchState,
  ConnectedServiceAuthGroupAccountUsageView,
} from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';

function allowanceMeters(meters: readonly ConnectedServiceQuotaMeterV1[]) {
  return meters.map(normalizeConnectedServiceAuthGroupQuotaMeter).filter(meter =>
    meter.applicable && (meter.limitCategory === 'usage_limit' || meter.limitCategory === 'rate_limit'));
}

/** Whether a fresh reading lets the work go on: the limit that stopped it and every limit of the whole account are free. Null: it doesn't tell, also when it leaves out the limit that stopped the work. */
export function readQuotaLimitState(
  meters: readonly ConnectedServiceQuotaMeterV1[],
  providerLimitId: string | null,
): 'ready' | 'waiting' | null {
  const isNamed = (meter: Readonly<{ meterId: string; providerLimitId?: string | null }>) => providerLimitId !== null
    && (meter.providerLimitId === providerLimitId || meter.meterId === providerLimitId);
  const hasNamed = meters.some(isNamed);
  // The model isn't known here: a limit of some models counts when it stopped the work, or when nothing named one.
  const relevant = allowanceMeters(meters.filter(meter => !isConnectedServiceQuotaCreditMeter(meter) && (isNamed(meter)
    || (isConnectedServiceQuotaMeterApplicableToModel(meter, { modelId: null, modelFamily: null })
      && !(hasNamed && meter.modelFamilies?.length)))))
    .map(meter => ({ meter, headroom: readConnectedServiceQuotaMeterHeadroom(meter) }));
  if (relevant.some(({ headroom }) => headroom === false)) return 'waiting';
  return relevant.some(({ meter, headroom }) => headroom === true && (providerLimitId === null || isNamed(meter)))
    ? 'ready' : null;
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
    if (readConnectedServiceQuotaMeterHeadroom(meter) !== true) return false;
    const prior = priorById.get(meter.meterId);
    return !prior || readConnectedServiceQuotaMeterHeadroom(prior) !== true;
  });
  if (recovered.length === 0) return null;
  return limit => limit === null || recovered.some(meter => meter.providerLimitId === limit || meter.meterId === limit);
}

/**
 * The enabled members of a pool that sign in with the observed account, when that account now has
 * quota under the limits the pool uses. A Session parked on another member can continue on them.
 */
export function listQuotaUsablePoolMembers(input: Readonly<{
  group: ConnectedServiceAuthGroupAccountUsageView;
  snapshot: ProviderAccountUsageSnapshotV1;
  accountUsageStore: AccountUsageStoreForAuthGroupSwitchState;
}>): string[] {
  const { group, snapshot } = input;
  const quotaSnapshot = projectConnectedServiceAuthGroupQuotaSnapshot(
    projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(snapshot)?.quotaSnapshot ?? null, group.policy,
  );
  if (!quotaSnapshot || !connectedServiceAuthGroupSnapshotProvesQuotaUsable(quotaSnapshot)) return [];
  const service = snapshot.accountSubject.kind === 'provisionalLocalSubject'
    ? parseQualifiedPluginContributionKey(group.serviceId) : null;
  return group.members.filter(member => member.enabled && (service
    ? snapshot.recordKey.accountSubjectId === buildQualifiedConnectedAccountLocalSubjectId({ service, accountId: member.profileId })
    : input.accountUsageStore.resolveBySource({
      serviceId: group.serviceId, profileId: member.profileId, bindingKind: 'profile',
    })?.recordId === snapshot.recordId)).map(member => member.profileId);
}
