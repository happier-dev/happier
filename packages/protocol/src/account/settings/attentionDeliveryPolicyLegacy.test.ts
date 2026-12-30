import { describe, expect, it, vi } from 'vitest';

import {
  accountSettingsParse,
  BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID,
} from './accountSettings.js';
import { AttentionDeliveryPolicyV1Schema } from './attentionDeliveryPolicy.js';
import { deriveAttentionDeliveryPolicyFromLegacySettings } from './attentionDeliveryPolicyLegacy.js';

describe('attentionDeliveryPolicyV1 legacy backfill', () => {
  it('parses the assembled policy once', () => {
    const parse = vi.spyOn(AttentionDeliveryPolicyV1Schema, 'parse');
    try {
      const result = deriveAttentionDeliveryPolicyFromLegacySettings({
        notificationsSettings: { ready: false, foregroundBehavior: 'silent', mutePhoneWhenComputerFocused: true },
      });
      expect(result).toMatchObject({ foregroundBehavior: 'silent', mutePhoneWhenComputerFocused: true,
        events: { ready: { enabled: false } } });
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }
  });

  it('derives finite attention intent without endpoint membership', () => {
    const parsed = accountSettingsParse({
      notificationsSettingsV1: {
        pushEnabled: false,
        ready: false,
        permissionRequest: true,
        userActionRequest: false,
        requestIncludeMessageText: false,
        foregroundBehavior: 'silent',
      },
    });

    expect(parsed.attentionDeliveryPolicyV1.channels.webhook)
      .toEqual(AttentionDeliveryPolicyV1Schema.parse({}).channels.webhook);
    expect(parsed.attentionDeliveryPolicyV1.channels.expo_push).toMatchObject({
      enabled: false,
      events: {
        ready: { enabled: false },
        permission_request: { enabled: true, previewBehavior: 'status_only' },
        user_action_request: { enabled: false, previewBehavior: 'status_only' },
      },
    });
    expect(parsed.attentionDeliveryPolicyV1.events.ready.enabled).toBe(false);
    expect(parsed.attentionDeliveryPolicyV1.foregroundBehavior).toBe('silent');
  });

  it('keeps retained disabled endpoint guards out of finite attention intent', () => {
    const parsed = accountSettingsParse({
      notificationsSettingsV1: {
        pushEnabled: true,
        ready: true,
        permissionRequest: true,
        readyIncludeMessageText: true,
        requestIncludeMessageText: true,
      },
      notificationChannelsV1: [{
        v: 1,
        id: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID,
        kind: 'expo_push',
        enabled: false,
        topics: { ready: false, permissionRequest: false, userActionRequest: false },
        readyIncludeMessageText: false,
        requestIncludeMessageText: false,
      }],
    });

    expect(parsed.attentionDeliveryPolicyV1.channels.expo_push).toMatchObject({
      enabled: true,
      previewBehavior: 'include_preview',
      events: {
        ready: { enabled: true },
        permission_request: { enabled: true, previewBehavior: 'include_preview' },
      },
    });
    expect(parsed.attentionDeliveryPolicyV1.channels.webhook)
      .toEqual(AttentionDeliveryPolicyV1Schema.parse({}).channels.webhook);
  });

  it.each([false, true])('maps request preview opt-in %s independently from ready previews', (requestIncludeMessageText) => {
    const parsed = accountSettingsParse({ notificationsSettingsV1: { readyIncludeMessageText: true, requestIncludeMessageText } });
    const channel = parsed.attentionDeliveryPolicyV1.channels.expo_push;
    expect(channel.events.permission_request.previewBehavior).toBe(requestIncludeMessageText ? 'include_preview' : 'status_only');
    expect(channel.events.user_action_request.previewBehavior).toBe(requestIncludeMessageText ? 'include_preview' : 'status_only');
    expect(channel.previewBehavior).toBe('include_preview');
    expect(channel.events.permission_request.enabled).toBe(true);
  });

  it('backfills expo push policy from legacy notificationsSettingsV1', () => {
    const parsed = accountSettingsParse({
      notificationsSettingsV1: {
        v: 1,
        pushEnabled: false,
        ready: false,
        readyIncludeMessageText: false,
        permissionRequest: true,
        userActionRequest: false,
        foregroundBehavior: 'silent',
      },
    });

    expect(parsed.attentionDeliveryPolicyV1.channels.expo_push).toMatchObject({
      enabled: false,
      previewBehavior: 'status_only',
      events: {
        ready: { enabled: false },
        permission_request: { enabled: true },
        user_action_request: { enabled: false },
      },
    });
    expect(parsed.attentionDeliveryPolicyV1.foregroundBehavior).toBe('silent');
  });

  it('falls back to legacy notification settings when an explicit policy is malformed', () => {
    const parsed = accountSettingsParse({
      notificationsSettingsV1: {
        v: 1,
        pushEnabled: false,
        ready: false,
        readyIncludeMessageText: false,
        permissionRequest: true,
        userActionRequest: false,
        foregroundBehavior: 'silent',
      },
      attentionDeliveryPolicyV1: 'malformed-policy',
    });

    expect(parsed.attentionDeliveryPolicyV1.channels.expo_push).toMatchObject({
      enabled: false,
      previewBehavior: 'status_only',
      events: {
        ready: { enabled: false },
        permission_request: { enabled: true },
        user_action_request: { enabled: false },
      },
    });
    expect(parsed.attentionDeliveryPolicyV1.foregroundBehavior).toBe('silent');
  });

  it('parses legacy camelCase topic ids inside explicit attention policy event maps', () => {
    const parsed = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        events: {
          permissionRequest: { enabled: false },
          userActionRequest: { enabled: false },
        },
        channels: {
          local_notification: {
            events: {
              permissionRequest: { enabled: true },
              userActionRequest: { enabled: false },
            },
          },
        },
      },
    });

    expect(parsed.attentionDeliveryPolicyV1.events.permission_request.enabled).toBe(false);
    expect(parsed.attentionDeliveryPolicyV1.events.user_action_request.enabled).toBe(false);
    expect(parsed.attentionDeliveryPolicyV1.channels.local_notification.events).toMatchObject({
      permission_request: { enabled: true },
      user_action_request: { enabled: false },
    });
  });
});
