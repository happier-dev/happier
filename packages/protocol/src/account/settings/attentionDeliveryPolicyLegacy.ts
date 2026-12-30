import {
  AttentionDeliveryEventIdSchema,
  AttentionDeliveryPolicyV1Schema,
  DEFAULT_ATTENTION_DELIVERY_POLICY_V1,
  type AttentionDeliveryEventId,
  type AttentionDeliveryPolicyV1,
} from './attentionDeliveryPolicy.js';

type LegacyNotificationsSettings = {
  pushEnabled?: boolean;
  mutePhoneWhenComputerFocused?: boolean;
  ready?: boolean;
  readyIncludeMessageText?: boolean;
  requestIncludeMessageText?: boolean;
  permissionRequest?: boolean;
  userActionRequest?: boolean;
  connectedServiceAccountSwitch?: boolean;
  connectedServiceQuotaBlocked?: boolean;
  connectedServiceQuotaRecovered?: boolean;
  foregroundBehavior?: 'full' | 'silent' | 'off';
};

function eventEnabledFromLegacySettings(
  settings: Readonly<LegacyNotificationsSettings>,
  eventId: AttentionDeliveryEventId,
): boolean {
  if (eventId === 'ready') return settings.ready !== false;
  if (eventId === 'permission_request') return settings.permissionRequest !== false;
  if (eventId === 'user_action_request') return settings.userActionRequest !== false;
  if (eventId === 'connected_service_account_switch') return settings.connectedServiceAccountSwitch !== false;
  if (eventId === 'connected_service_quota_blocked') return settings.connectedServiceQuotaBlocked !== false;
  if (eventId === 'connected_service_quota_recovered') return settings.connectedServiceQuotaRecovered !== false;
  return true;
}

export function deriveAttentionDeliveryPolicyFromLegacySettings(params: {
  notificationsSettings: Readonly<LegacyNotificationsSettings>;
}): AttentionDeliveryPolicyV1 {
  const notificationsSettings = params.notificationsSettings;
  const policy = {
    ...DEFAULT_ATTENTION_DELIVERY_POLICY_V1,
    foregroundBehavior: notificationsSettings.foregroundBehavior ?? 'full',
    ...(notificationsSettings.mutePhoneWhenComputerFocused === true ? { mutePhoneWhenComputerFocused: true } : {}),
  };

  const events = { ...policy.events };
  for (const id of AttentionDeliveryEventIdSchema.options) {
    events[id] = {
      ...events[id],
      enabled: eventEnabledFromLegacySettings(notificationsSettings, id),
    };
  }

  const channels = { ...policy.channels };
  channels.expo_push = {
    ...channels.expo_push,
    enabled: notificationsSettings.pushEnabled !== false,
    previewBehavior: notificationsSettings.readyIncludeMessageText === true ? 'include_preview' : 'status_only',
    events: {
      ...channels.expo_push.events,
      ready: { ...channels.expo_push.events.ready, enabled: notificationsSettings.ready !== false },
      permission_request: {
        ...channels.expo_push.events.permission_request,
        enabled: notificationsSettings.permissionRequest !== false,
        previewBehavior: notificationsSettings.requestIncludeMessageText === true ? 'include_preview' : 'status_only',
      },
      user_action_request: {
        ...channels.expo_push.events.user_action_request,
        enabled: notificationsSettings.userActionRequest !== false,
        previewBehavior: notificationsSettings.requestIncludeMessageText === true ? 'include_preview' : 'status_only',
      },
      connected_service_account_switch: {
        ...channels.expo_push.events.connected_service_account_switch,
        enabled: notificationsSettings.connectedServiceAccountSwitch !== false,
      },
      connected_service_quota_blocked: {
        ...channels.expo_push.events.connected_service_quota_blocked,
        enabled: notificationsSettings.connectedServiceQuotaBlocked !== false,
      },
      connected_service_quota_recovered: {
        ...channels.expo_push.events.connected_service_quota_recovered,
        enabled: notificationsSettings.connectedServiceQuotaRecovered !== false,
      },
    },
  };

  // Preferences describe global intent; each endpoint keeps its own choices in the channel list.
  return AttentionDeliveryPolicyV1Schema.parse({ ...policy, events, channels });
}
