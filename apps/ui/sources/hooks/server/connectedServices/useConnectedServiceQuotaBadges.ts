import * as React from 'react';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { computeConnectedServiceQuotaSummaryBadges } from '@/sync/domains/connectedServices/connectedServiceQuotaBadges';
import {
  resolveConnectedServiceQuotaProfilePreference,
  type ConnectedServiceQuotaProfileRefInput,
} from '@/sync/domains/connectedServices/connectedServiceQuotaProfileRefs';
import { useSettingsValues } from '@/sync/store/settingsReadHooks';

import {
  useConnectedServiceQuotaSnapshots,
  type ConnectedServiceQuotaSnapshotsFetchPolicy,
} from './useConnectedServiceQuotaSnapshots';

type UseConnectedServiceQuotaBadgesOptions = Readonly<{
  fetchPolicy?: ConnectedServiceQuotaSnapshotsFetchPolicy;
}>;

const DEFAULT_QUOTA_BADGE_LIMIT = 3;
const EMPTY_QUOTA_SNAPSHOTS: Readonly<Record<string, never>> = Object.freeze({});

export function useConnectedServiceQuotaBadges(
  profiles: ReadonlyArray<ConnectedServiceQuotaProfileRefInput>,
  options: UseConnectedServiceQuotaBadgesOptions = {},
): Record<string, Array<{ meterId: string; text: string }>> {
  return useConnectedServiceQuotaBadgeState(profiles, options).badgesByKey;
}

/** Choosers consume the same snapshot read as their badges, including pool-member limits. */
export function useConnectedServiceQuotaBadgeState(
  profiles: ReadonlyArray<ConnectedServiceQuotaProfileRefInput>,
  options: UseConnectedServiceQuotaBadgesOptions = {},
) {
  const settings = useSettingsValues([
      'connectedServicesQuotaPinnedMeterIdsByKey',
      'connectedServicesQuotaSummaryStrategyByKey',
  ]);
  const quotasEnabled = useFeatureEnabled('connectedServices.quotas');

  const pinnedByKey = settings.connectedServicesQuotaPinnedMeterIdsByKey;
  const strategyByKey = settings.connectedServicesQuotaSummaryStrategyByKey;

  const fetchPolicy = options.fetchPolicy ?? 'poll';
  // The snapshots hook is the single normalizer for these refs: badges read the
  // keys it already resolved rather than normalizing the same input again.
  const { profiles: normalizedProfiles, snapshotsByKey, errorsByKey, usageRecordIdsByKey } =
    useConnectedServiceQuotaSnapshots(profiles, { fetchPolicy });

  const badgesByKey = React.useMemo(() => {
    const badgesByKey: Record<string, Array<{ meterId: string; text: string }>> = {};
    if (!quotasEnabled) return badgesByKey;

    for (const profile of normalizedProfiles) {
      const key = profile.key;
      const snapshot = snapshotsByKey[key] ?? null;
      if (fetchPolicy === 'cache_only' && !snapshot) {
        badgesByKey[key] = [];
        continue;
      }

      const pinnedMeterIds = resolveConnectedServiceQuotaProfilePreference(profile, pinnedByKey) ?? [];
      const effectiveMeterIds = pinnedMeterIds.length > 0
        ? pinnedMeterIds
        : (snapshot?.meters ?? []).map((meter) => meter.meterId);
      if (effectiveMeterIds.length === 0) {
        badgesByKey[key] = [];
        continue;
      }

      const strategy = resolveConnectedServiceQuotaProfilePreference(profile, strategyByKey) ?? 'primary';
      const badges = computeConnectedServiceQuotaSummaryBadges({
        snapshot,
        pinnedMeterIds: effectiveMeterIds,
        strategy,
      });
      badgesByKey[key] = pinnedMeterIds.length > 0
        ? badges
        : badges.slice(0, DEFAULT_QUOTA_BADGE_LIMIT);
    }

    return badgesByKey;
  }, [
    fetchPolicy,
    normalizedProfiles,
    pinnedByKey,
    quotasEnabled,
    snapshotsByKey,
    strategyByKey,
  ]);
  return { badgesByKey, snapshotsByKey: quotasEnabled ? snapshotsByKey : EMPTY_QUOTA_SNAPSHOTS,
    usageRecordIdsByKey: quotasEnabled ? usageRecordIdsByKey : EMPTY_QUOTA_SNAPSHOTS,
    errorsByKey: quotasEnabled ? errorsByKey : EMPTY_QUOTA_SNAPSHOTS };
}
