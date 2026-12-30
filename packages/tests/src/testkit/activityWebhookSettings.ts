import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS as notificationActions } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { NotificationConfigurationActionOutputSchemas } from '@happier-dev/protocol/actions/notificationConfigurationActionFamily';

import type { startProjectDaemonFixture } from './daemon/projectDaemon';

type ProjectPerson = Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;

export async function saveActivityWebhook(person: ProjectPerson, url: string, userActionRequest: boolean) {
  await person.withPersonActionClient(async execute => {
    const disabledPush = await execute(notificationActions.updateExpoPush, { patch: { enabled: false } });
    if (!disabledPush.ok) throw new Error(`Could not disable Expo push for the fixture: ${disabledPush.errorCode}`);
    const added = await execute(notificationActions.addWebhook, { url });
    if (!added.ok) throw new Error(`Could not add the test webhook: ${added.errorCode}`);
    const { channelId } = NotificationConfigurationActionOutputSchemas[notificationActions.addWebhook].parse(added.result);
    const updated = await execute(notificationActions.updateWebhook, {
      channelId,
      patch: {
        topics: { ready: true, permissionRequest: false, userActionRequest },
        requestIncludeMessageText: false,
      },
    });
    if (!updated.ok) throw new Error(`Could not choose test webhook topics: ${updated.errorCode}`);
  });
}

export function buildCanonicalWebhookAccountSettings(params: Readonly<{
  webhookUrl: string;
  readyEventEnabled?: boolean;
  webhookQuietHoursBehavior?: 'deliver' | 'silent' | 'suppress';
}>): unknown {
  const readyEnabled = params.readyEventEnabled !== false;
  return {
    schemaVersion: 2,
    notificationsSettingsV1: {
      v: 1,
      pushEnabled: false,
      ready: true,
      readyIncludeMessageText: true,
      permissionRequest: true,
      userActionRequest: true,
      foregroundBehavior: 'full',
    },
    notificationChannelsV1: [
      {
        v: 1,
        id: 'webhook-primary',
        kind: 'webhook',
        enabled: true,
        url: params.webhookUrl,
        signingSecret: null,
        topics: {
          ready: true,
          permissionRequest: false,
          userActionRequest: false,
        },
        readyIncludeMessageText: false,
      },
    ],
    attentionDeliveryPolicyV1: {
      v: 1,
      events: {
        ready: { enabled: readyEnabled },
      },
      channels: {
        expo_push: { enabled: false },
        webhook: {
          enabled: true,
          quietHoursBehavior: params.webhookQuietHoursBehavior ?? 'deliver',
          events: {
            ready: { enabled: readyEnabled },
          },
        },
      },
      quietHours: {
        enabled: true,
        timezone: 'UTC',
        windows: [
          {
            startLocalTime: '22:00',
            endLocalTime: '07:00',
          },
        ],
      },
    },
  };
}
