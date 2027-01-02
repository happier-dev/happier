export const NOTIFICATION_NOTIFY_ME_ACTION_ID = 'notifications.notify_me' as const;
export const SAVED_HEALTH_ALERT_TEST_ACTION_ID = 'notifications.test' as const;
export const WEBHOOK_NOTIFICATION_TEST_ACTION_ID = 'notifications.webhooks.test' as const;
export const ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS = {
  listWebhooks: 'notifications.webhooks.list',
  addWebhook: 'notifications.webhooks.add',
  updateWebhook: 'notifications.webhooks.update',
  removeWebhook: 'notifications.webhooks.remove',
  setWebhookSigningSecret: 'notifications.webhooks.signingSecret.set',
  clearWebhookSigningSecret: 'notifications.webhooks.signingSecret.clear',
  updateExpoPush: 'notifications.expoPush.update',
} as const;
export const NOTIFICATION_SOUND_PREVIEW_ACTION_ID = 'notifications.sounds.preview' as const;
export const NOTIFICATION_CONFIGURATION_ACTION_IDS = [
  SAVED_HEALTH_ALERT_TEST_ACTION_ID,
  ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.listWebhooks, ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.addWebhook, ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateWebhook,
  ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.removeWebhook, ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.setWebhookSigningSecret, ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.clearWebhookSigningSecret,
  WEBHOOK_NOTIFICATION_TEST_ACTION_ID,
  ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush,
  NOTIFICATION_SOUND_PREVIEW_ACTION_ID,
  'notifications.push.test',
  'notifications.desktop.permission.read', 'notifications.desktop.permission.request',
  'notifications.push.tokens.list', 'notifications.push.tokens.remove',
  'notifications.push.permission.read', 'notifications.push.permission.request', 'notifications.push.register',
] as const;
export type NotificationConfigurationActionId = typeof NOTIFICATION_CONFIGURATION_ACTION_IDS[number];
const accountNotificationConfigurationActionIds = Object.values(ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS);
export type AccountNotificationConfigurationActionId = typeof accountNotificationConfigurationActionIds[number];
export function isAccountNotificationConfigurationActionId(value: NotificationConfigurationActionId): value is AccountNotificationConfigurationActionId {
  return (accountNotificationConfigurationActionIds as readonly NotificationConfigurationActionId[]).includes(value);
}
export function isNotificationPermissionRequestActionId(value: NotificationConfigurationActionId): boolean {
  return value === 'notifications.desktop.permission.request' || value === 'notifications.push.permission.request';
}
export function isNotificationConfigurationActionId(value: string): value is NotificationConfigurationActionId {
  return (NOTIFICATION_CONFIGURATION_ACTION_IDS as readonly string[]).includes(value);
}
