import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '../../account/settings/notificationChannels.js';
import { createWebhookNotificationChannelRecord, NotificationChannelCatalogRecordV1Schema, NotificationChannelRecordV1Schema,
  WebhookNotificationChannelRecordV1Schema, type NotificationChannelRecordV1 } from '../../account/settings/notificationChannelRecordV1.js';
import { NotificationConfigurationActionInputSchemas, type NotificationChannelConfigurationPatch } from '../notificationConfigurationActionFamily.js';
import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS, type AccountNotificationConfigurationActionId } from '../notificationConfigurationActionIds.js';
import { editsAccountNotificationPreferences } from './notificationPreferenceMutations.js';

export function findBuiltinNotificationChannel(channels: readonly NotificationChannelRecordV1[]) {
  return channels.find((row): row is Extract<NotificationChannelRecordV1, { kind: 'expo_push' }> =>
    row.kind === 'expo_push' && row.id === BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID);
}

function patchChannel(channel: NotificationChannelRecordV1, patch: NotificationChannelConfigurationPatch): NotificationChannelRecordV1 {
  const { topics, ...properties } = patch;
  return NotificationChannelRecordV1Schema.parse({ ...channel,
    ...Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined)),
    topics: { ...channel.topics, ...Object.fromEntries(Object.entries(topics ?? {}).filter(([, value]) => value !== undefined)) },
  });
}

/** Prepare the same catalog edit for the app and for an admitted headless requester. */
export function prepareAccountNotificationChannelAction(actionId: AccountNotificationConfigurationActionId, input: unknown,
  channels: readonly NotificationChannelRecordV1[], newId: () => string) {
  if (actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.listWebhooks) {
    const items = channels.flatMap(channel => {
      if (channel.kind !== 'webhook') return [];
      const { connectedServiceUsage: _usage, machines: _machines, ...topics } = channel.topics;
      return [{ channelId: channel.id, url: channel.url, enabled: channel.enabled,
        signingSecretConfigured: channel.signingSecretRef !== null, topics,
        readyIncludeMessageText: channel.readyIncludeMessageText, requestIncludeMessageText: channel.requestIncludeMessageText }];
    });
    return { kind: 'list' as const, items };
  }
  if (actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush) {
    const builtin = findBuiltinNotificationChannel(channels);
    if (!builtin) return { kind: 'refused' as const, code: 'notification_channel_not_found' };
    const { patch } = NotificationConfigurationActionInputSchemas[actionId].parse(input);
    return { kind: 'write' as const, channelId: builtin.id,
      record: NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: channels.map(row => row === builtin ? patchChannel(row, patch) : row) }),
      preferences: editsAccountNotificationPreferences(patch) ? patch : undefined };
  }
  if (actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.addWebhook) {
    const { url } = NotificationConfigurationActionInputSchemas[actionId].parse(input);
    const added = createWebhookNotificationChannelRecord({ url, newId });
    return { kind: 'write' as const, channelId: added.id, record: { v: 1 as const, channels: [...channels, added] } };
  }
  const target = actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateWebhook
    ? { actionId, value: NotificationConfigurationActionInputSchemas[actionId].parse(input) }
    : actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.setWebhookSigningSecret
      ? { actionId, value: NotificationConfigurationActionInputSchemas[actionId].parse(input) }
      : { actionId, value: NotificationConfigurationActionInputSchemas[actionId].parse(input) };
  const { channelId } = target.value;
  const channel = channels.find(row => row.id === channelId && row.kind === 'webhook');
  if (!channel || channel.kind !== 'webhook') return { kind: 'refused' as const, code: 'notification_webhook_not_found' };
  if (target.actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.setWebhookSigningSecret) {
    return { kind: 'signing-secret' as const, channelId, secret: target.value.secret,
      attach: (ref: string) => ({ v: 1 as const, channels: channels.map(row => row === channel ? { ...channel, signingSecretRef: ref } : row) }) };
  }
  let edited: NotificationChannelRecordV1 | null = null;
  if (target.actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateWebhook) {
    const { url, ...patch } = target.value.patch;
    edited = WebhookNotificationChannelRecordV1Schema.parse({ ...patchChannel(channel, patch), url: url ?? channel.url });
  } else if (target.actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.clearWebhookSigningSecret) {
    edited = { ...channel, signingSecretRef: null };
  }
  return { kind: 'write' as const, channelId, record: { v: 1 as const, channels: edited
    ? channels.map(row => row === channel ? edited : row) : channels.filter(row => row !== channel) } };
}
