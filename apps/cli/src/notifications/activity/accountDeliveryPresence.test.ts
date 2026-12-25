import axios from 'axios';
import { Expo } from 'expo-server-sdk';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { GetOtherAccountFollowResponseV1Schema } from '@happier-dev/protocol/sessions/follow/api';
import { PushNotificationClient } from '@/api/pushNotifications';
import { createAccountRunFollowRoutes } from '@/agent/runtime/session/follow/accountRunFollowRoutes';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import {
  resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { hydrateNotificationChannelCatalogForActiveAccount } from '@/settings/notifications/hydrateNotificationChannelCatalog';
import { createAccountDeliveryPresence, readAccountDeliveryPresence } from './accountDeliveryPresence';
import { createWorkflowRunCommittedNotificationHandler } from './dispatchWorkflowRunUpdateNotification';

it('removes empty Workflow routing, push-registration and Account mute reads until an Account wake changes presence', async () => {
  const token = 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature';
  const home = 'https://activity-presence.test';
  const requests: string[] = [];
  let follower = false;
  let tokenRegistered = false;
  const registration = { id: 'registration', token: 'ExpoPushToken[first]', createdAt: 1, updatedAt: 1 };
  const expo = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync').mockResolvedValue([{ status: 'ok', id: 'ticket' }]);
  const receipts = vi.spyOn(Expo.prototype, 'getPushNotificationReceiptsAsync').mockResolvedValue({});
  const source = { kind: 'workflow_run' as const, runId: 'workflow-run' };
  const followPath = resolveSessionFollowActionRequest('follow.get', { receiver: { kind: 'account' }, source }).path;
  const unfollowedSource = { ...source, runId: 'unfollowed-workflow-run' };
  const unfollowedPath = resolveSessionFollowActionRequest('follow.get', { receiver: { kind: 'account' }, source: unfollowedSource }).path;
  const committedUnfollow = GetOtherAccountFollowResponseV1Schema.parse({
    follow: { source: unfollowedSource, following: false, persistent: true, policy: { preset: 'quiet' } },
  });
  let unfollowCommitted = false;
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const request = new URL(String(url));
    const path = request.pathname + request.search;
    requests.push(path);
    if (path === '/v2/account/activity-delivery-presence') return { status: 200, data: {
      workflowReceivers: follower, personalSources: false, pushTokens: tokenRegistered, muteScopes: [],
      emptyNotificationChannelCatalogRevision: null,
    } };
    if (path === '/v1/push-tokens') return { status: 200, data: { tokens: tokenRegistered ? [registration] : [] } };
    if (path === '/v2/account/session-delivery-mutes') return { status: 200, data: { scopes: [] } };
    if (path === followPath) return { status: 200, data: { follow: null } };
    if (path === unfollowedPath) return { status: 200, data: unfollowCommitted ? committedUnfollow : { follow: null } };
    throw new Error(`Unexpected GET ${path}`);
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
    requests.push(new URL(String(url)).pathname);
    return { status: 204 };
  });
  const presence = createAccountDeliveryPresence({ token, serverHttpBaseUrl: home });
  const push = new PushNotificationClient(token, {}, home);
  const routes = createAccountRunFollowRoutes({ credentials: { token, encryption: null },
    serverHttpBaseUrl: home, signal: new AbortController().signal });
  const occurrence = { v: 1 as const, source };
  const pushChannel = NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'expo_push', id: 'push', enabled: true, topics: {} });
  let channels: typeof pushChannel[] = [];
  const notify = createWorkflowRunCommittedNotificationHandler({
    followSource: { token, serverHttpBaseUrl: home },
    getSettingsSnapshot: () => ({ settings: accountSettingsParse({}),
      notificationChannelCatalog: { status: 'ready', channels, revision: 1, diagnostics: [] } }),
    expoPushSender: push,
  });
  const transition = { run: { id: source.runId }, result: { state: 'failed' as const } };
  const observe = async () => {
    await routes.read(occurrence);
    await push.sendToAllDevicesAsync('Workflow', 'Completed');
    await push.readAccountSessionDeliveryMutedScopes();
    await notify(transition);
  };
  try {
    await presence.refresh();
    requests.length = 0;
    await observe();
    expect(requests).toEqual([]);
    expect(expo).not.toHaveBeenCalled();
    expect(readAccountDeliveryPresence({ token, serverHttpBaseUrl: 'https://another-home.test' })).toBeUndefined();

    follower = true;
    const refreshing = presence.refresh();
    requests.length = 0;
    await routes.read(occurrence);
    // The refresh itself may reach the Home before or after this read.
    expect(requests).toContain('/v2/follows/sources/run-occurrence-routes');
    await refreshing;
    requests.length = 0;
    await routes.read(occurrence);
    expect(requests).toEqual(['/v2/follows/sources/run-occurrence-routes']);

    tokenRegistered = true;
    await presence.refresh();
    channels = [pushChannel];
    requests.length = 0;
    await notify(transition);
    expect(expo).toHaveBeenCalledWith([expect.objectContaining({ to: registration.token })]);
    const deliveryRequests = [...requests];

    // Home commits the explicit Unfollow before the daemon processes its Account wake.
    unfollowCommitted = true;
    expect(readAccountDeliveryPresence({ token, serverHttpBaseUrl: home })).toMatchObject({ personalSources: false, pushTokens: true });
    requests.length = 0;
    expo.mockClear();
    await notify({ ...transition, run: { id: unfollowedSource.runId } });
    expect(expo).not.toHaveBeenCalled();
    expect(requests).toEqual([unfollowedPath]);
    expect(deliveryRequests).toEqual([followPath, '/v1/push-tokens']);

    follower = false;
    tokenRegistered = false;
    channels = [];
    await presence.refresh();
    presence.dispose();
    requests.length = 0;
    await observe();
    expect(requests).toEqual(['/v2/follows/sources/run-occurrence-routes', '/v1/push-tokens',
      '/v2/account/session-delivery-mutes']);
  } finally {
    presence.dispose();
    routes.dispose();
    get.mockRestore();
    post.mockRestore();
    expo.mockRestore();
    receipts.mockRestore();
  }
});

it('reads registration routing once while the daemon observation is current and refreshes it on wake', async () => {
  const scope = { token: 'fixture', serverHttpBaseUrl: 'https://push-routing.test' };
  let registrationReads = 0;
  let registrationId = 'initial';
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(String(url)).pathname === '/v1/push-tokens') {
      registrationReads += 1;
      return { status: 200, data: { tokens: [{ id: registrationId, token: `ExpoPushToken[${registrationId}]` }] } };
    }
    return { status: 200, data: { workflowReceivers: false, personalSources: false, pushTokens: true, muteScopes: [],
      emptyNotificationChannelCatalogRevision: null } };
  });
  const expo = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync').mockResolvedValue([{ status: 'ok', id: 'ticket' }]);
  const receipts = vi.spyOn(Expo.prototype, 'getPushNotificationReceiptsAsync').mockResolvedValue({});
  const presence = createAccountDeliveryPresence(scope);
  const push = new PushNotificationClient(scope.token, {}, scope.serverHttpBaseUrl);
  try {
    await presence.refresh();
    await expect(push.sendToAllDevicesAsync('First', 'Body')).resolves.toBe(true);
    await expect(push.sendToAllDevicesAsync('Second', 'Body')).resolves.toBe(true);
    expect(registrationReads).toBe(1);

    registrationId = 'replacement';
    await presence.refresh();
    await expect(push.sendToAllDevicesAsync('After wake', 'Body')).resolves.toBe(true);
    expect(registrationReads).toBe(2);
    expect(expo).toHaveBeenLastCalledWith([expect.objectContaining({ to: 'ExpoPushToken[replacement]' })]);

    await push.sendToAllDevicesAsync('Focus-sensitive', 'Body', undefined, { suppressIfComputerFocused: true });
    expect(registrationReads).toBe(3);
  } finally {
    presence.dispose();
    receipts.mockRestore();
    expo.mockRestore();
    get.mockRestore();
  }
});

it('reads an observed empty channel catalog without the row GET and resumes row reads when a channel appears', async () => {
  const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LWNoYW5uZWxzIn0.signature', encryption: null };
  const home = 'https://activity-channels.test';
  const requests: string[] = [];
  let empty = true;
  const channel = NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'expo_push', id: 'push', enabled: true, topics: {} });
  const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(path);
    if (path === '/v2/account/activity-delivery-presence') return { status: 200, data: {
      workflowReceivers: false, personalSources: false, pushTokens: false, muteScopes: [],
      emptyNotificationChannelCatalogRevision: empty ? 2 : null,
    } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/notification-channels') return { status: 200, data: empty
      ? { status: 'deleted', revision: 2 }
      : { status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, channels: [channel] } } } };
    throw new Error(`Unexpected GET ${path}`);
  });
  const presence = createAccountDeliveryPresence({ token: credentials.token, serverHttpBaseUrl: home });
  try {
    await runWithServerHttpBaseUrl(home, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      const readCatalog = () => hydrateNotificationChannelCatalogForActiveAccount({ credentials, cleanupActiveSource: false });
      await presence.refresh();
      requests.length = 0;
      expect(await readCatalog())
        .toMatchObject({ status: 'ready', channels: [], revision: 2 });
      expect(requests).not.toContain('/v1/account/entity-rows/notification-channels');

      empty = false;
      await presence.refresh();
      requests.length = 0;
      expect(await readCatalog())
        .toMatchObject({ status: 'ready', channels: [channel], revision: 3 });
      expect(requests).toContain('/v1/account/entity-rows/notification-channels');
    });
  } finally {
    presence.dispose();
    http.mockRestore();
    resetActiveAccountSettingsSnapshotForTests();
  }
});
