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
  const built = buildActivityNotificationContent(params.event, {
    readyIncludeMessageText: params.channel.readyIncludeMessageText !== false,
    requestIncludeMessageText: params.channel.requestIncludeMessageText !== false,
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
