import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import type { AgentState } from '@/api/types';
import * as pinnedHttp from '@/network/pinnedHttp';
import { createNotificationAccountSnapshotFixture } from '@/testkit/notificationAccountSnapshot';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { type LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';
import { notificationSettingsSnapshotFixture as accountSettingsParse } from '@/notifications/activity/activityNotification.testkit';
import { logger } from '@/ui/logger';
import {
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { applyAccountSettingsV2Update } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

import {
  sendPermissionRequestPushNotificationAsync,
  sendPermissionRequestPushNotificationForActiveAccount,
} from './permissionRequestPush';

const fetchSessionNotificationContext = async (sessionId: string) => createSessionNotificationContextFixture(sessionId);

describe('sendPermissionRequestPushNotificationAsync', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('does not send when permissionRequest pushes are disabled', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: false },
    });

    await sendPermissionRequestPushNotificationAsync({
      pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], sendToAllDevicesAsync },
      sessionId: 's1',
      sessionTitle: 'Fix prod issue',
      agentDisplayName: 'Claude',
      permissionId: 'p1',
      toolName: 'Read',
      settings,
    });

    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('does not send when the unified attention policy disables Expo push permission requests', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: {
          expo_push: {
            events: {
              permission_request: { enabled: false },
            },
          },
        },
      },
    });

    await sendPermissionRequestPushNotificationAsync({
      pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], sendToAllDevicesAsync },
      sessionId: 's1',
      sessionTitle: 'Fix prod issue',
      agentDisplayName: 'Claude',
      permissionId: 'p1',
      toolName: 'Read',
      settings,
    });

    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('sends when enabled', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true },
    });

    await sendPermissionRequestPushNotificationAsync({
      pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], sendToAllDevicesAsync },
      sessionId: 's1',
      sessionTitle: 'Fix prod issue',
      agentDisplayName: 'Claude',
      permissionId: 'p1',
      toolName: 'Read',
      settings,
    });

    expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1);
    // A push shows on a locked phone: without a chosen preview it names neither the Session's title nor the tool.
    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
      'Session s1',
      'Claude asks for permission',
      expect.objectContaining({ sessionId: 's1', requestId: 'p1' }),
      expect.objectContaining({ sound: 'happier_urgent.wav', priority: 'high', androidSoundId: 'urgent' }),
    );
  });

  it('notifies for an actual safe-yolo permission request instead of predicting Auto approval', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    accountSettingsParse({
      notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true },
    });

    sendPermissionRequestPushNotificationForActiveAccount({
      pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], sendToAllDevicesAsync },
      sessionId: 's-auto',
      permissionId: 'p-auto',
      toolName: 'Read',
      permissionMode: 'safe-yolo',
    });

    await vi.waitFor(() => expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1));
  });

  it('forwards permission requests to the Live Activity remote sender', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => true as const);
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: {
          expo_push: { enabled: false },
        },
        liveActivityRemoteUpdates: {
          enabled: true,
          preferredMode: 'direct_apns',
        },
      },
    });

    await expect(sendPermissionRequestPushNotificationAsync({
      pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
        serverId: 'server-a',
        sendToAllDevicesAsync,
        sendLiveActivityRemoteUpdateAsync,
      },
      sessionId: 's1',
      permissionId: 'p1',
      toolName: 'Bash',
      settings,
      toolInput: { command: 'git status --short && echo secret-token' },
    })).resolves.toBe(true);

    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(sendLiveActivityRemoteUpdateAsync).toHaveBeenCalledTimes(1);
    const request = sendLiveActivityRemoteUpdateAsync.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      transportMode: 'direct_apns',
      activityKey: {
        serverId: 'server-a',
        sessionId: 's1',
        activityName: 'HappierFocusLiveActivity',
      },
      contentState: {
        attentionState: 'permission_required',
      },
    });
    // The command appears only for a person who chose to see previews.
    expect(JSON.stringify(request)).not.toContain('secret-token');
  });

  it('redacts non-Axios push errors before logging', async () => {
    const settings = accountSettingsParse({
      notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true },
    });
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const sendToAllDevicesAsync = async () => {
      throw new Error(
        'request failed for https://alice:SUPER_SECRET_PASSWORD@push.example.test/v1/send?token=secret Authorization: Bearer PUSH_SECRET',
      );
    };

    try {
      await expect(
        sendPermissionRequestPushNotificationAsync({
          pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], sendToAllDevicesAsync },
          sessionId: 's1',
          permissionId: 'p1',
          toolName: 'Read',
          settings,
        }),
      ).resolves.toBe(false);

      const [, logged] = debugSpy.mock.calls.find(([message]) =>
        message === '[activityNotifications] Failed to dispatch outbound notification'
      ) ?? [];
      expect(logged).toEqual(expect.objectContaining({
        name: 'Error',
        message: 'request failed for https://push.example.test/v1/send Authorization=[redacted]',
      }));
      expect(JSON.stringify(logged)).not.toContain('SUPER_SECRET_PASSWORD');
      expect(JSON.stringify(logged)).not.toContain('token=secret');
      expect(JSON.stringify(logged)).not.toContain('PUSH_SECRET');
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('delivers webhook requests during quiet hours when Expo push is suppressed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-03T12:00:00.000Z'));
    const requests: pinnedHttp.PinnedHttpStreamRequest[] = [];
    vi.spyOn(pinnedHttp, 'openPinnedHttpStream').mockImplementation(async (request) => {
      requests.push(request);
      return { status: 202, headers: {}, contentLength: 0, read: async () => null, cancel: () => {} };
    });
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        quietHours: {
          enabled: true,
          timezone: 'UTC',
          windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }],
        },
      },
      notificationChannelsV1: [
        {
          v: 1,
          id: 'webhook-primary',
          kind: 'webhook',
          enabled: true,
          url: 'https://93.184.216.34/happier',
          topics: {
            ready: false,
            permissionRequest: true,
            userActionRequest: false,
          },
          signingSecret: {
            _isSecretValue: true,
            value: 'webhook-secret',
          },
        },
      ],
    });

    await expect(sendPermissionRequestPushNotificationAsync({
      pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], sendToAllDevicesAsync },
      sessionId: 's1',
      permissionId: 'p1',
      toolName: 'Read',
      settings,
    })).resolves.toBe(true);

    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it.each(['before request', 'before completion'] as const)(
    'delivers and clears permission notifications after an unrelated Settings update %s',
    async (saveTiming) => {
      vi.useFakeTimers();
      const sendWebhook = vi.spyOn(pinnedHttp, 'openPinnedHttpStream').mockResolvedValue({
        status: 202, headers: {}, contentLength: 0, read: async () => null, cancel: () => {},
      });
      const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => true as const);
      const credentials = { token: 'permission-notification-account', encryption: null };
      const scopeKey = resolveAccountSettingsScopeKey(credentials);
      const preferences = {
        attentionDeliveryPolicyV1: {
          v: 1,
          channels: { expo_push: { enabled: false }, webhook: { enabled: true } },
          liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' },
        },
      };
      const launch = createNotificationAccountSnapshotFixture({
        scopeKey,
        settings: accountSettingsParse(preferences),
        rawSettings: preferences,
        channels: [{
          v: 1, id: 'permission-hook', kind: 'webhook', enabled: true,
          url: 'https://93.184.216.34/happier', signingSecretRef: null,
          topics: { permissionRequest: true },
        }],
      });
      setActiveAccountSettingsSnapshot(launch);
      const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
      const isCurrent = () => getActiveAccountSettingsSnapshotLifetimeToken() === lifetime
        && getActiveAccountSettingsSnapshot()?.scopeKey === scopeKey;
      const operation = createInvocationSavedSecretOperationContextV1({
        credentials, snapshot: launch, serverHttpBaseUrl: 'https://permission-notification.test',
        readSourceSnapshot: () => isCurrent() ? getActiveAccountSettingsSnapshot() : null,
        isCurrent: async () => isCurrent(),
      });
      const saveUnrelatedSettings = async () => {
        await applyAccountSettingsV2Update({
          credentials, expectedAccountEncryptionMode: 'plain',
          update: { version: 2, content: { t: 'plain', v: { ...preferences, themePreference: 'dark' } } },
        });
        expect(getActiveAccountSettingsSnapshot()).toMatchObject({
          settingsVersion: 2, settings: { themePreference: 'dark' }, notificationChannelCatalog: { status: 'ready' },
        });
        expect(isCurrent()).toBe(true);
      };
      const turnStartedAtMs = Date.now();
      let state: AgentState = { requests: {}, completedRequests: {} };
      const saveState = (update: (state: AgentState) => AgentState) => { state = update(state); };
      const options = {
        session: {
          sessionId: 'live-settings-permissions',
          getAgentStateSnapshot: () => state,
          updateAgentState: saveState,
          updateAgentStateRequestSettlement: async (update: (state: AgentState) => AgentState) => saveState(update),
          getActiveTurnStartedAtMs: () => turnStartedAtMs,
        },
        logPrefix: '[test]',
        pushSender: {
          fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
          serverId: 'server-a', sendToAllDevicesAsync: async () => true, sendLiveActivityRemoteUpdateAsync,
        },
        getAccountSettings: () => launch.settings,
        readNotificationAccountOperation: () => operation,
      };
      const store = new AgentStateRequestStore(options);
      try {
        if (saveTiming === 'before request') await saveUnrelatedSettings();
        await store.publishRequestAndWait({
          requestId: 'permission-1', toolName: 'Write', toolInput: {}, createdAt: Date.now(),
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(sendWebhook).toHaveBeenCalledOnce();
        expect(sendLiveActivityRemoteUpdateAsync).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ contentState: expect.objectContaining({ attentionState: 'permission_required' }) }),
          expect.anything(),
        );

        if (saveTiming === 'before completion') await saveUnrelatedSettings();
        expect(await store.completeRequest({ requestId: 'permission-1', status: 'denied', decision: 'denied' })).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(sendWebhook).toHaveBeenCalledOnce();
        expect(sendLiveActivityRemoteUpdateAsync).toHaveBeenCalledTimes(2);
        expect(sendLiveActivityRemoteUpdateAsync.mock.calls[1]?.[0]).toMatchObject({
          activityKey: sendLiveActivityRemoteUpdateAsync.mock.calls[0]?.[0].activityKey,
          contentState: { ask: null, previewText: null, turnStartedAtMs, work: { bucket: 'working', tone: 'neutral' } },
        });
      } finally {
        store.dispose();
      }
    },
  );

  it('does not throw when push sender throws', async () => {
    const settings = accountSettingsParse({
      notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true },
    });

    const sendToAllDevicesAsync = async () => {
      throw new Error('push down');
    };

    await expect(
      sendPermissionRequestPushNotificationAsync({
        pushSender: { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], sendToAllDevicesAsync },
        sessionId: 's1',
        permissionId: 'p1',
        toolName: 'Read',
        settings,
      }),
    ).resolves.toBe(false);
  });
});
