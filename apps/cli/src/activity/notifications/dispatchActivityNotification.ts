import {
  buildCompletionNotificationSummaryV1,
  readNotificationReadyQuickPrompts,
  resolveMachineProfileV1,
  resolveNotificationChannelsV1FromAccountSettings,
  type AccountSettings,
  type MachineProfileV1,
  type NotificationReadyQuickPromptV1,
} from '@happier-dev/protocol';

import { logger } from '@/ui/logger';
import { readSettings } from '@/persistence';
import type { ActivityNotificationEvent } from './activityNotificationEvent';
import {
  sendExpoPushActivityNotificationAsync,
  type ExpoPushActivityNotificationSender,
} from './sendExpoPushActivityNotification';
import { sendWebhookActivityNotificationAsync } from './sendWebhookActivityNotification';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { readCompletionWorkingTreeStats } from './readCompletionWorkingTreeStats';

function isTopicEnabled(channel: {
  enabled: boolean;
  topics: {
    ready: boolean;
    permissionRequest: boolean;
    userActionRequest: boolean;
    connectedServiceAccountSwitch?: boolean;
    connectedServiceQuotaBlocked?: boolean;
    connectedServiceQuotaRecovered?: boolean;
  };
}, topic: ActivityNotificationEvent['topic']): boolean {
  if (channel.enabled !== true) return false;
  if (topic === 'ready') return channel.topics.ready === true;
  if (topic === 'permission_request') return channel.topics.permissionRequest === true;
  if (topic === 'user_action_request') return channel.topics.userActionRequest === true;
  if (topic === 'connected_service_account_switch') return channel.topics.connectedServiceAccountSwitch === true;
  if (topic === 'connected_service_credential_health') return channel.topics.connectedServiceAccountSwitch === true;
  if (topic === 'connected_service_quota_blocked') return channel.topics.connectedServiceQuotaBlocked === true;
  if (topic === 'connected_service_quota_recovered') return channel.topics.connectedServiceQuotaRecovered === true;
  return false;
}

const recentDispatchesByKey = new Map<string, number>();
const DEFAULT_NOTIFICATION_DEDUPE_WINDOW_MS = 60_000;
const DEFAULT_NOTIFICATION_DEDUPE_MAX_ENTRIES = 1_000;

function readQuickPromptsFromMachineProfile(
  profile: Pick<MachineProfileV1, 'completionQuickPrompts'>,
): readonly NotificationReadyQuickPromptV1[] {
  return readNotificationReadyQuickPrompts(
    profile.completionQuickPrompts.map((prompt) => ({ label: prompt, prompt })),
  );
}

async function resolveLocalMachineNotificationContext(
  settings: AccountSettings | null | undefined,
): Promise<Readonly<{ machineId: string | null; machineProfile: MachineProfileV1 }>> {
  let machineId: string | null = null;
  try {
    const localSettings = await readSettings();
    machineId = typeof localSettings.machineId === 'string' ? localSettings.machineId.trim() || null : null;
  } catch {
    machineId = null;
  }
  return {
    machineId,
    machineProfile: resolveMachineProfileV1(settings?.machineProfilesV1, machineId),
  };
}

/**
 * Ready notifications carry the three-line completion summary. The daemon
 * already holds the turn text and can cheaply ask the SCM backend for
 * working-tree totals, so no extra model call is needed and the notification
 * stays correct while offline.
 */
async function enrichReadyNotificationEvent(
  event: ActivityNotificationEvent,
  machineProfile: MachineProfileV1,
): Promise<ActivityNotificationEvent> {
  if (event.topic !== 'ready') return event;
  const quickPrompts = readNotificationReadyQuickPrompts(
    event.quickPrompts ?? readQuickPromptsFromMachineProfile(machineProfile),
  );
  const workingTreeStats = !event.completionSummary && event.workingDirectory
    ? await readCompletionWorkingTreeStats(event.workingDirectory)
    : null;
  const completionSummary = event.completionSummary ?? buildCompletionNotificationSummaryV1({
    assistantText: event.assistantPreviewText,
    filesChanged: workingTreeStats?.filesChanged ?? null,
    linesAdded: workingTreeStats?.linesAdded ?? null,
    linesRemoved: workingTreeStats?.linesRemoved ?? null,
    nextAction: quickPrompts[0] ?? null,
  });
  if (event.completionSummary && event.quickPrompts) {
    return event;
  }
  return {
    ...event,
    quickPrompts,
    completionSummary,
  };
}


function notificationDedupeKey(event: ActivityNotificationEvent): string | null {
  if (event.topic === 'connected_service_account_switch') {
    return [
      event.topic,
      event.sessionId,
      event.serviceId,
      event.groupId,
      event.fromProfileId ?? '',
      event.toProfileId ?? '',
      event.reason,
      event.limitCategory ?? '',
      event.providerLimitId ?? '',
    ].join('\0');
  }
  if (event.topic === 'connected_service_quota_blocked' || event.topic === 'connected_service_quota_recovered') {
    return [
      event.topic,
      event.serviceId,
      event.groupId ?? '',
      event.profileId ?? '',
      event.nativeAuth === true ? 'native' : '',
      event.sessionId,
      event.issueFingerprint,
    ].join('\0');
  }
  if (event.topic === 'connected_service_credential_health') {
    return [
      event.topic,
      event.sessionId,
      event.serviceId,
      event.profileId,
      event.status,
      event.reason ?? '',
      event.providerErrorCode ?? '',
    ].join('\0');
  }
  return null;
}

function normalizeDedupeMaxEntries(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_NOTIFICATION_DEDUPE_MAX_ENTRIES;
  return Math.max(0, Math.trunc(value));
}

function pruneNotificationDedupeEntries(input: Readonly<{
  nowMs: number;
  dedupeWindowMs: number;
  maxEntries: number;
}>): void {
  if (input.dedupeWindowMs <= 0 || input.maxEntries <= 0) {
    recentDispatchesByKey.clear();
    return;
  }

  for (const [key, dispatchedAtMs] of recentDispatchesByKey) {
    if (input.nowMs - dispatchedAtMs >= input.dedupeWindowMs) {
      recentDispatchesByKey.delete(key);
    }
  }

  while (recentDispatchesByKey.size > input.maxEntries) {
    const oldestKey = recentDispatchesByKey.keys().next().value;
    if (typeof oldestKey !== 'string') break;
    recentDispatchesByKey.delete(oldestKey);
  }
}

function isSuppressedDuplicate(input: Readonly<{
  event: ActivityNotificationEvent;
  nowMs: number;
  dedupeWindowMs: number;
  maxEntries: number;
}>): boolean {
  if (input.dedupeWindowMs <= 0) return false;
  pruneNotificationDedupeEntries(input);
  const key = notificationDedupeKey(input.event);
  if (!key) return false;
  const lastDispatchedAtMs = recentDispatchesByKey.get(key);
  if (typeof lastDispatchedAtMs === 'number' && input.nowMs - lastDispatchedAtMs < input.dedupeWindowMs) {
    recentDispatchesByKey.delete(key);
    recentDispatchesByKey.set(key, lastDispatchedAtMs);
    return true;
  }
  return false;
}

function recordDeliveredNotificationForDedupe(input: Readonly<{
  event: ActivityNotificationEvent;
  nowMs: number;
  dedupeWindowMs: number;
  maxEntries: number;
}>): void {
  if (input.dedupeWindowMs <= 0) return;
  pruneNotificationDedupeEntries(input);
  const key = notificationDedupeKey(input.event);
  if (!key) return;
  recentDispatchesByKey.delete(key);
  recentDispatchesByKey.set(key, input.nowMs);
  pruneNotificationDedupeEntries(input);
}

export async function dispatchActivityNotificationAsync(params: Readonly<{
  settings: AccountSettings | null | undefined;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  event: ActivityNotificationEvent;
  expoPushSender?: ExpoPushActivityNotificationSender | null;
  nowMs?: () => number;
  dedupeWindowMs?: number;
  dedupeMaxEntries?: number;
}>): Promise<Readonly<{ attemptedChannels: number; deliveredChannels: number; suppressedChannels: number }>> {
  const channels = resolveNotificationChannelsV1FromAccountSettings(params.settings ?? null);
  const nowMs = (params.nowMs ?? (() => Date.now()))();
  const dedupeWindowMs = params.dedupeWindowMs ?? DEFAULT_NOTIFICATION_DEDUPE_WINDOW_MS;
  const dedupeMaxEntries = normalizeDedupeMaxEntries(params.dedupeMaxEntries);
  const { machineId, machineProfile } = await resolveLocalMachineNotificationContext(params.settings);
  const event = await enrichReadyNotificationEvent(params.event, machineProfile);
  const duplicateSuppressed = isSuppressedDuplicate({
    event,
    nowMs,
    dedupeWindowMs,
    maxEntries: dedupeMaxEntries,
  });
  let attemptedChannels = 0;
  let deliveredChannels = 0;
  const eligibleChannelCount = channels.filter((channel) => isTopicEnabled(channel, event.topic)).length;
  if (duplicateSuppressed && eligibleChannelCount > 0) {
    return {
      attemptedChannels: 0,
      deliveredChannels: 0,
      suppressedChannels: eligibleChannelCount,
    };
  }

  for (const channel of channels) {
    if (!isTopicEnabled(channel, event.topic)) continue;
    attemptedChannels += 1;
    try {
      if (channel.kind === 'expo_push') {
        if (!params.expoPushSender) continue;
        await sendExpoPushActivityNotificationAsync({
          channel,
          event,
          sender: params.expoPushSender,
          machineId,
          machineProfile,
          suppressIfComputerFocused: params.settings?.notificationsSettingsV1?.mutePhoneWhenComputerFocused === true
            && (event.topic === 'ready' || event.topic === 'permission_request' || event.topic === 'user_action_request'),
        });
        deliveredChannels += 1;
        continue;
      }

      await sendWebhookActivityNotificationAsync({
        channel,
        event,
        settingsSecretsReadKeys: params.settingsSecretsReadKeys,
        nowMs: () => nowMs,
        machineProfile,
      });
      deliveredChannels += 1;
    } catch (error) {
      logger.debug('[activityNotifications] Failed to dispatch outbound notification', serializeAxiosErrorForLog(error));
    }
  }

  if (deliveredChannels > 0) {
    recordDeliveredNotificationForDedupe({
      event,
      nowMs,
      dedupeWindowMs,
      maxEntries: dedupeMaxEntries,
    });
  }

  return {
    attemptedChannels,
    deliveredChannels,
    suppressedChannels: 0,
  };
}
