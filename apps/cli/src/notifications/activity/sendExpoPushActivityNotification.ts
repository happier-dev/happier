import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import type { AttentionPreviewBehavior, ExpoPushNotificationChannelV1 } from '@happier-dev/protocol';

import type { PushNotificationClient, PushNotificationDeliveryOptions } from '@/api/pushNotifications';
import type { ActivityNotificationEvent } from './activityNotificationEvent';
import { buildActivityNotificationContent } from './buildActivityNotificationContent';

export type ExpoPushActivityNotificationSender = Readonly<Pick<PushNotificationClient, 'sendToAllDevicesAsync'>>;

export async function sendExpoPushActivityNotificationAsync(params: Readonly<{
  channel: ExpoPushNotificationChannelV1;
  event: ActivityNotificationEvent;
  sender: ExpoPushActivityNotificationSender;
  deliveryOptions?: PushNotificationDeliveryOptions;
  previewBehavior?: AttentionPreviewBehavior;
  /** The Account's "Only send encrypted notification content" choice. */
  encryptedContentOnly?: boolean;
  nowMs?: number;
}>): Promise<boolean> {
  const builtin = params.channel.id === BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID;
  const built = buildActivityNotificationContent(params.event, {
    readyIncludeMessageText: builtin || params.channel.readyIncludeMessageText !== false,
    requestIncludeMessageText: builtin || params.channel.requestIncludeMessageText !== false,
    previewBehavior: params.previewBehavior,
    ...(params.nowMs === undefined ? {} : { nowMs: params.nowMs }),
  });
  return await params.sender.sendToAllDevicesAsync(built.title, built.body, built.data, {
    ...params.deliveryOptions,
    protection: {
      topic: params.event.topic,
      ...(params.previewBehavior ? { previewBehavior: params.previewBehavior } : {}),
      encryptedContentOnly: params.encryptedContentOnly === true,
    },
  });
}
