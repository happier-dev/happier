import type {
  AccountSettings,
} from '@happier-dev/protocol';

import { dispatchActivityNotificationAsync } from '@/notifications/activity/dispatchActivityNotification';
import type { ActivityNotificationEvent } from '@/notifications/activity/activityNotificationEvent';
import type { ExpoPushActivityNotificationSender } from '@/notifications/activity/sendExpoPushActivityNotification';
import {
  loadConnectedServiceNotificationProfilesById,
  resolveConnectedServiceNotificationDisplayName,
  resolveConnectedServiceNotificationProfileLabel,
  type ConnectedServiceNotificationAccountReader,
} from './connectedServiceNotificationLabels';

export type ConnectedServiceCredentialHealthNotificationSource = Readonly<{
  sessionId?: string;
  sessionTitle?: string | null;
  serviceId: string;
  profileId: string;
  status: 'reconnect_required' | 'refresh_failed_retryable';
  reason?: string | null;
  providerStatus?: number | null;
  providerErrorCode?: string | null;
  action?: Readonly<{ kind: 'open_url'; url: string }> | null;
}>;

export async function dispatchConnectedServiceCredentialHealthNotificationAsync(params: Readonly<{
  settings: AccountSettings | null | undefined;
  signal?: AbortSignal;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  expoPushSender?: ExpoPushActivityNotificationSender | null;
  listQualifiedConnectedAccounts: ConnectedServiceNotificationAccountReader;
  source: ConnectedServiceCredentialHealthNotificationSource;
  nowMs?: () => number;
  dedupeWindowMs?: number;
}> & Pick<Parameters<typeof dispatchActivityNotificationAsync>[0], 'operationContext' | 'secretSources'>): Promise<void> {
  const serviceDisplayName = resolveConnectedServiceNotificationDisplayName(params.source.serviceId);
  const event: Extract<ActivityNotificationEvent, { topic: 'connected_service_credential_health' }> = {
    topic: 'connected_service_credential_health',
    ...(params.source.sessionId ? { sessionId: params.source.sessionId } : {}),
    sessionTitle: params.source.sessionTitle ?? null,
    serviceId: params.source.serviceId,
    serviceDisplayName,
    profileId: params.source.profileId,
    status: params.source.status,
    reason: params.source.reason ?? null,
    providerStatus: params.source.providerStatus ?? null,
    providerErrorCode: params.source.providerErrorCode ?? null,
    action: params.source.action ?? null,
  };
  await dispatchActivityNotificationAsync({
    signal: params.signal,
    settings: params.settings,
    operationContext: params.operationContext,
    secretSources: params.secretSources,
    settingsSecretsReadKeys: params.settingsSecretsReadKeys,
    expoPushSender: params.expoPushSender,
    event,
    prepareEventContent: async () => {
      const profilesById = await loadConnectedServiceNotificationProfilesById({
        signal: params.signal,
        serviceId: params.source.serviceId,
        profileIds: [params.source.profileId],
        listQualifiedConnectedAccounts: params.listQualifiedConnectedAccounts,
      });
      return { ...event, profileLabel: resolveConnectedServiceNotificationProfileLabel(
        profilesById, params.source.profileId, serviceDisplayName ?? 'Provider',
      ) };
    },
    nowMs: params.nowMs,
    dedupeWindowMs: params.dedupeWindowMs,
  });
}

/**
 * One notification for the account, however many Sessions use it. It names the Session only when that is the
 * only one; otherwise the account leads and the tap opens the first of them, if there is one.
 */
export async function dispatchConnectedServiceCredentialHealthNotificationForTargetsAsync(params: Readonly<
  Omit<Parameters<typeof dispatchConnectedServiceCredentialHealthNotificationAsync>[0], 'source'> & {
    source: Omit<ConnectedServiceCredentialHealthNotificationSource, 'sessionId' | 'sessionTitle'>;
    targets: readonly Readonly<{ sessionId: string; sessionTitle?: string | null }>[];
  }
>): Promise<void> {
  const target = params.targets[0];
  await dispatchConnectedServiceCredentialHealthNotificationAsync({
    ...params,
    source: { ...params.source, sessionId: target?.sessionId, sessionTitle: params.targets.length === 1 ? target?.sessionTitle : null },
  });
}
