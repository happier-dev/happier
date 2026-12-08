import type { MultiProviderPoolLegOutcomeV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

/** Durable recovery notices can outlive a provider installation and its projected label. */
export function connectedServicePoolServiceLabel(serviceId: string): string {
  const identity = parseQualifiedPluginContributionKey(serviceId);
  return identity ? resolveQualifiedConnectedServiceRegistryDisplayName({ entries: [] }, identity, t) : serviceId;
}

type ExclusionReason = MultiProviderPoolLegOutcomeV1['exclusionReasons'][number];

const EXCLUSION_KEYS = {
  cooldown: 'usage.board.plans.excludedCooldown',
  auth_invalid: 'usage.board.plans.excludedSignIn',
  credential_unavailable: 'usage.board.plans.excludedUnavailable',
  disabled: 'usage.board.plans.excludedOff',
  capacity_limited: 'usage.board.plans.excludedCapacity',
  quota_exhausted: 'usage.board.plans.excludedUsedUp',
  plan_unavailable: 'usage.board.plans.excludedUnavailable',
  validation_blocked: 'usage.board.plans.excludedUnavailable',
  policy_wait_until_reset: 'usage.board.plans.excludedWaitReset',
  quota_probe_deferred: 'multiProviderPools.quotaProbeDeferred',
  quota_evidence_unavailable: 'multiProviderPools.quotaEvidenceUnavailable',
  not_meaningfully_better: 'multiProviderPools.similarQuota',
  current_active: 'usage.board.plans.usedFirstInUse',
} as const satisfies Readonly<Record<ExclusionReason, Parameters<typeof t>[0]>>;

export function connectedServicePoolExclusionText(reason: ExclusionReason): string {
  return t(EXCLUSION_KEYS[reason]);
}

/** The owner reports an exact quota count and the distinct reasons for other exclusions. */
export function connectedServicePoolOutcomeText(outcome: Pick<MultiProviderPoolLegOutcomeV1, 'quotaExhaustedCount' | 'exclusionReasons'>): string {
  const causes = new Set(outcome.exclusionReasons.filter(reason => reason !== 'quota_exhausted').map(connectedServicePoolExclusionText));
  return joinList([
    ...(outcome.quotaExhaustedCount > 0 ? [t('connectedServicesPool.startUnavailableUsedUp', { count: outcome.quotaExhaustedCount })] : []),
    ...causes,
  ]);
}

type ExclusionCountKey =
  | 'connectedServicesPool.startUnavailableUsedUp'
  | 'connectedServicesPool.startUnavailableSignIn'
  | 'connectedServicesPool.startUnavailableCoolingDown'
  | 'connectedServicesPool.startUnavailableWaitingReset'
  | 'connectedServicesPool.startUnavailableOff'
  | 'connectedServicesPool.startUnavailableAtCapacity'
  | 'connectedServicesPool.startUnavailableUnusable'
  | 'connectedServicesPool.startUnavailableInUse';

const EXCLUSION_COUNT_KEYS: Readonly<Partial<Record<ExclusionReason, ExclusionCountKey>>> = {
  quota_exhausted: 'connectedServicesPool.startUnavailableUsedUp',
  cooldown: 'connectedServicesPool.startUnavailableCoolingDown',
  auth_invalid: 'connectedServicesPool.startUnavailableSignIn',
  disabled: 'connectedServicesPool.startUnavailableOff',
  capacity_limited: 'connectedServicesPool.startUnavailableAtCapacity',
  policy_wait_until_reset: 'connectedServicesPool.startUnavailableWaitingReset',
  current_active: 'connectedServicesPool.startUnavailableInUse',
};

/** Start failures carry one reason per excluded account, so retain every occurrence in the count. */
export function connectedServicePoolExclusionCountsText(reasons: readonly ExclusionReason[]): string {
  const counts = new Map<ExclusionCountKey, number>();
  for (const reason of reasons) {
    const key = EXCLUSION_COUNT_KEYS[reason] ?? 'connectedServicesPool.startUnavailableUnusable';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return joinList(Array.from(counts, ([key, count]) => t(key, { count })));
}
