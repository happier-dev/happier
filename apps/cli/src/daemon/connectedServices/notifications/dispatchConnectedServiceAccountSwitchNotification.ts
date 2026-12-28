import type {
  AccountSettings,
  ConnectedAccountServiceKey,
} from '@happier-dev/protocol';
import { isConnectedServiceQuotaCreditMeter } from '@happier-dev/protocol/connect/connectedServiceQuotaLimitSelection';

import { dispatchActivityNotificationAsync } from '@/notifications/activity/dispatchActivityNotification';
import type { ActivityNotificationEvent } from '@/notifications/activity/activityNotificationEvent';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { ExpoPushActivityNotificationSender } from '@/notifications/activity/sendExpoPushActivityNotification';
import type { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import type { ProviderAccountUsageStore } from '../accountUsage/store';
import { isBackgroundConnectedServiceSwitchReason } from '../connectedServiceSwitchEventVisibility';
import {
  loadConnectedServiceNotificationProfilesById,
  resolveConnectedServiceNotificationDisplayName,
  resolveConnectedServiceNotificationProfileLabel,
  type ConnectedServiceNotificationAccountReader,
} from './connectedServiceNotificationLabels';

type ConnectedServiceAccountSwitchNotificationSource = Readonly<{
  sessionId: string;
  sessionTitle?: string | null;
  serviceId: ConnectedAccountServiceKey;
  groupId: string;
  fromProfileId: string | null;
  toProfileId: string | null;
  reason: string;
  limitCategory?: string | null;
  retryAfterMs?: number | null;
  quotaScope?: string | null;
  providerLimitId?: string | null;
  action?: Readonly<{ kind: 'open_url'; url: string }> | null;
}>;

function clampUsagePercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function resolveUsagePercent(input: Readonly<{
  accountUsageStore: Pick<ProviderAccountUsageStore, 'resolveBySource'>;
  runtimeQuotaSnapshots: ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore;
  serviceId: ConnectedAccountServiceKey;
  groupId: string;
  profileId: string | null;
}>): number | null {
  if (!input.profileId) return null;
  const published = input.accountUsageStore.resolveBySource({
    serviceId: input.serviceId,
    profileId: input.profileId,
    bindingKind: 'profile',
  });
  const runtime = input.runtimeQuotaSnapshots.getSnapshot({
    serviceId: input.serviceId,
    groupId: input.groupId,
    profileId: input.profileId,
  });
  // The running Agent often sees a limit fill up after the last published reading.
  const snapshot = published && runtime
    ? (runtime.fetchedAt > published.fetchedAtMs ? runtime : published)
    : published ?? runtime;
  if (!snapshot) return null;
  let maxUtilization = -Infinity;
  let minRemaining = Infinity;
  for (const meter of snapshot.meters) {
    if (isConnectedServiceQuotaCreditMeter(meter)) continue;
    const util = meter.utilizationPct;
    if (typeof util === 'number' && Number.isFinite(util) && util > maxUtilization) {
      maxUtilization = util;
    }
    const rem = meter.remainingPct;
    if (typeof rem === 'number' && Number.isFinite(rem) && rem < minRemaining) {
      minRemaining = rem;
    }
  }
  if (maxUtilization !== -Infinity) return clampUsagePercent(maxUtilization);
  if (minRemaining === Infinity) return null;
  return clampUsagePercent(100 - minRemaining);
}

export async function dispatchConnectedServiceAccountSwitchNotificationAsync(params: Readonly<{
  settings: AccountSettings | null | undefined;
  /** The person the Session belongs to, when that isn't this computer's Account: their channels, read as them. */
  operationContext?: SavedSecretOperationContextV1;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  expoPushSender?: ExpoPushActivityNotificationSender | null;
  accountUsageStore: Pick<ProviderAccountUsageStore, 'resolveBySource'>;
  runtimeQuotaSnapshots: ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore;
  listQualifiedConnectedAccounts: ConnectedServiceNotificationAccountReader;
  source: ConnectedServiceAccountSwitchNotificationSource;
  nowMs?: () => number;
  dedupeWindowMs?: number;
}>): Promise<void> {
  if (isBackgroundConnectedServiceSwitchReason(params.source.reason)) return;
  // Manual switches were performed by the user — a push about their own action is noise.
  // The transcript event still commits (the visibility policy above owns full silence).
  if (params.source.reason === 'manual') return;

  const serviceDisplayName = resolveConnectedServiceNotificationDisplayName(params.source.serviceId);
  const baseEvent: Extract<ActivityNotificationEvent, { topic: 'connected_service_account_switch' }> = {
    topic: 'connected_service_account_switch',
    sessionId: params.source.sessionId,
    sessionTitle: params.source.sessionTitle ?? null,
    serviceId: params.source.serviceId,
    serviceDisplayName,
    groupId: params.source.groupId,
    fromProfileId: params.source.fromProfileId,
    toProfileId: params.source.toProfileId,
    fromUsagePercent: resolveUsagePercent({
      accountUsageStore: params.accountUsageStore,
      runtimeQuotaSnapshots: params.runtimeQuotaSnapshots,
      serviceId: params.source.serviceId,
      groupId: params.source.groupId,
      profileId: params.source.fromProfileId,
    }),
    toUsagePercent: resolveUsagePercent({
      accountUsageStore: params.accountUsageStore,
      runtimeQuotaSnapshots: params.runtimeQuotaSnapshots,
      serviceId: params.source.serviceId,
      groupId: params.source.groupId,
      profileId: params.source.toProfileId,
    }),
    reason: params.source.reason,
    limitCategory: params.source.limitCategory ?? null,
    retryAfterMs: params.source.retryAfterMs ?? null,
    quotaScope: params.source.quotaScope ?? null,
    providerLimitId: params.source.providerLimitId ?? null,
    action: params.source.action ?? null,
  };
  await dispatchActivityNotificationAsync({
    settings: params.settings,
    operationContext: params.operationContext,
    settingsSecretsReadKeys: params.settingsSecretsReadKeys,
    expoPushSender: params.expoPushSender,
    event: baseEvent,
    prepareEventContent: async () => {
      const profilesById = await loadConnectedServiceNotificationProfilesById({
        serviceId: params.source.serviceId,
        profileIds: [params.source.fromProfileId, params.source.toProfileId],
        listQualifiedConnectedAccounts: params.listQualifiedConnectedAccounts,
      });
      return {
        ...baseEvent,
        fromProfileLabel: resolveConnectedServiceNotificationProfileLabel(profilesById, params.source.fromProfileId, serviceDisplayName ?? 'Provider'),
        toProfileLabel: resolveConnectedServiceNotificationProfileLabel(profilesById, params.source.toProfileId, serviceDisplayName ?? 'Provider'),
      };
    },
    nowMs: params.nowMs,
    dedupeWindowMs: params.dedupeWindowMs,
  });
}
