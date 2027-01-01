import { applyAccountSettingsHistoryRestoreV1 } from '@happier-dev/protocol/account/settings/accountSettingsHistoryRestoreV1';
import { applyNotificationChannelPreferencePatchToRawSettings } from '@happier-dev/protocol/actions/settings/notificationPreferenceMutations';
import { prepareAccountNotificationChannelAction } from '@happier-dev/protocol/actions/settings/prepareAccountNotificationChannelAction';
import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import * as persistence from '@/persistence';
import { createHmac, randomBytes } from 'node:crypto';

import {
  deriveSettingsSecretsKeyV1,
  encryptSecretStringV1,
  LiveActivityRemoteUpdateRequestV1Schema,
  type LiveActivityRemoteUpdateRequestV1,
  decodePlainArtifactStoredContent,
  sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol';
import { readAccountNoticeArtifactV1, AccountNoticePushDataV1Schema, ServiceHealthNoticeNotificationV1Schema,
  projectAccountNoticeInboxItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { RunFollowUpdateNotificationV1Schema } from '@happier-dev/protocol/activity/webhookPayload';

import { logger } from '@/ui/logger';
import type { ExpoPushActivityNotificationSender } from './sendExpoPushActivityNotification';
import type {
  PinnedHttpStreamRequest,
  PinnedHttpStreamResponse,
} from '@/network/pinnedHttp';
import {
  dispatchActivityNotificationAsync as dispatchActivityNotification,
  listActivityNotificationChannels as listNotificationChannels,
  resolveActivityNotificationPolicyEvent,
} from './dispatchActivityNotification';
import type { ActivityNotificationEvent } from './activityNotificationEvent';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createStablePluginNotificationsOwner, type PluginNotificationSenderBinding } from '@/plugins/runtime/invocation/services/notifications';
import { createWorkflowRunReviewEntryNotificationHandler } from './dispatchWorkflowRunUpdateNotification';
import { buildMachineGuardEpisodeNotificationEvent } from './buildMachineGuardEpisodeNotification';
import type { MachineGuardActivityEntryV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import { NotificationChannelRecordV1Schema, openNotificationChannelCatalogContentV1,
  sealNotificationChannelCatalogContentV1, type NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { prepareLegacyNotificationChannelCatalogV1 } from '@happier-dev/protocol/account/settings/notificationChannelCatalogV1';
import { createSavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { createAccountArtifactStore, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createArtifactOwnerRecipientFixture, readArtifactMutationKind, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { notificationSettingsFixture as accountSettingsParse, notificationCatalogFixture } from './activityNotification.testkit';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { readAccountSessionDeliveryMutedScopes } from '@/api/sessionDeliveryMuteTransport';
import { sendAgentRequestPushNotificationAsync } from '@/settings/notifications/permissionRequestPush';
import { buildActivityNotificationContent } from './buildActivityNotificationContent';
import { deriveSessionFollowOriginalOccurrenceKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { createHttpStatusError } from '@/api/client/httpStatusError';

function dispatchActivityNotificationAsync(params: Parameters<typeof dispatchActivityNotification>[0]) {
  // The channel tests supply an unmuted HTTP-boundary result; the captured-read
  // regression below uses S2's actual transport and substitutes axios only.
  return dispatchActivityNotification({ readAccountSessionDeliveryMutedScopes: async () => [],
    ...(!params.notificationChannelCatalog && params.settings
    ? notificationCatalogFixture(params.settings, params.settingsSecretsReadKeys) : {}), ...params });
}

function listActivityNotificationChannels(params: Parameters<typeof listNotificationChannels>[0]) {
  return listNotificationChannels({ ...(!params.notificationChannelCatalog && params.settings
    ? notificationCatalogFixture(params.settings) : {}), ...params });
}

// Channel/privacy tests explicitly select interrupt delivery; Important completion
// is tested separately below through the real Follow-policy adapter.
const fetchSessionNotificationContext = async (sessionId: string) => {
  const context = createSessionNotificationContextFixture(sessionId);
  return { ...context, viewer: { ...context.viewer!, follow: { ...context.viewer!.follow,
    policy: { preset: 'everything' as const },
  } } };
};

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
    infoFile: vi.fn(),
  },
}));

describe('dispatchActivityNotificationAsync', () => {
  it('dispatches from the admitted notification policy without rebuilding unrelated Account Settings', async () => {
    let unrelatedSettingReads = 0;
    const settings = { ...accountSettingsParse({}), get themePreference() {
      unrelatedSettingReads += 1;
      return 'dark' as const;
    } };
    const sendToAllDevicesAsync = vi.fn(async () => true);
    await expect(dispatchActivityNotification({
      settings, event: { topic: 'notify_me', message: 'Ready' }, pluginNotifications: null,
      notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'push', kind: 'expo_push', enabled: true, topics: {} }),
      ] },
      expoPushSender: { sendToAllDevicesAsync }, dedupeWindowMs: 0,
    })).resolves.toMatchObject({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(unrelatedSettingReads).toBe(0);
  });

  it('prepares admitted content once across selected delivery channels', async () => {
    const event = { topic: 'connected_service_credential_health' as const, sessionId: 'lazy-health-content',
      serviceId: 'acme.example/service', profileId: 'account', status: 'reconnect_required' as const,
      profileLabel: null };
    let preparations = 0;
    const sendToAllDevicesAsync = vi.fn(async () => true);
    await dispatchActivityNotificationAsync({
      settings: accountSettingsParse({}), event, pluginNotifications: null,
      notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: ['first', 'second'].map(id =>
        NotificationChannelRecordV1Schema.parse({ v: 1, id, kind: 'expo_push', enabled: true, topics: {} })) },
      prepareEventContent: async () => { preparations += 1; return { ...event, profileLabel: 'Research' }; },
      expoPushSender: { sendToAllDevicesAsync }, dedupeWindowMs: 0,
    });
    expect(preparations).toBe(1);
    expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(2);
    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(expect.any(String), expect.any(String),
      { topic: event.topic, sessionId: event.sessionId, serviceId: event.serviceId, profileId: event.profileId, status: event.status }, expect.anything());
    expect(JSON.stringify(sendToAllDevicesAsync.mock.calls)).not.toContain('Research');
  });

  it.each([
    { topic: 'connected_service_credential_health' as const, status: 'reconnect_required' as const },
    { topic: 'connected_service_quota_recovered' as const, recoveryReason: 'automatic_quota_reset' as const, issueFingerprint: 'health-startup' },
  ])('omits an absent Session before the real plugin channel validates $topic data', async eventDetails => {
    const requests: unknown[] = [];
    const pluginNotifications = createStablePluginNotificationsOwner({
      categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'credential-health', kind: 'plugin', title: 'Credential health', defaultEnabled: true } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
        send: async request => {
          requests.push(request);
          return { deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted' as const, evidence: 'provider' as const };
        } }),
    });

    await expect(dispatchActivityNotificationAsync({
      settings: accountSettingsParse({}),
      pluginNotifications,
      channels: ['acme.delivery/credential-health'],
      event: { ...eventDetails, serviceId: 'acme.accounts/work', profileId: 'primary' },
      dedupeWindowMs: 0,
    })).resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(requests[0]).toMatchObject({ data: {
      topic: eventDetails.topic, serviceId: 'acme.accounts/work', profileId: 'primary',
    } });
    expect(requests[0]).not.toHaveProperty('data.sessionId');
  });

  it('lists vault signing references without acquisition and acquires each selected reference once per notification', async () => {
    const home = 'https://vault-notification.example';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'vault-account' })).toString('base64url')}.signature`, encryption: null };
    const reference = 'happier:shared-secret:v1:signing-key';
    const source = { kind: 'external' as const, contribution: { pluginId: 'acme.vault', localId: 'secrets' },
      account: 'vault-account', reference: 'op://vault/webhook/key' };
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'signing-key', mode: 'plain',
      content: { v: 2, name: 'Signing key', kind: 'token', source } });
    const resources = [{ resourceId: 'signing-key', ownerAccountId: 'vault-account', relationship: 'owner' as const,
      displayName: 'Signing key', kind: 'token' as const, encryptionMode: 'plain' as const, revision: 1,
      materialStatus: 'ready' as const, storedContent }];
    const channels = ['first', 'second', 'unselected'].map(id => NotificationChannelRecordV1Schema.parse({ v: 1,
      id, kind: 'webhook', enabled: true, topics: {}, url: `https://hooks.example.test/${id}`,
      signingSecretRef: id === 'unselected' ? 'happier:shared-secret:v1:unselected' : reference }));
    const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretResources: resources, savedSecretCatalogState: 'ready' as const,
      scopeKey: runWithServerHttpBaseUrl(home, () => resolveAccountSettingsScopeKey(credentials)),
      notificationChannelCatalog: { status: 'ready' as const, channels, revision: 1, diagnostics: [] } };
    let value = 'first-signing-key';
    const acquisitions: string[] = [];
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: home,
      isCurrent: async () => true,
      // Executable plugin source boundary; catalog admission and resolution stay real.
      secretSources: { list: () => [], acquire: async locator => {
        acquisitions.push(locator.reference);
        return { ok: true, value };
      }, listFields: async () => ({ ok: false, code: 'source_unavailable', repair: 'configure' }),
      store: async () => ({ ok: false, code: 'source_unavailable', repair: 'configure' }),
      verify: async () => ({ ok: false, code: 'unsupported' }) } });
    const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: resources.map(row => ({
        resourceId: row.resourceId, encryptionMode: row.encryptionMode, storedContent: row.storedContent, recipientEnvelope: null,
        entry: { ref: reference, source: 'shared_resource', relationship: 'owner', name: row.displayName, kind: row.kind,
          ownerAccountId: row.ownerAccountId, revision: row.revision, materialStatus: row.materialStatus,
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      })) } };
      if (path === '/v1/features') return { status: 200, data: { features: {}, capabilities: {} } };
      throw new Error(`Unexpected vault notification transport: ${path}`);
    });
    const signatures: string[] = [];
    try {
      await listNotificationChannels({ settings: snapshot.settings, operationContext, pluginNotifications: null });
      expect(acquisitions).toEqual([]);
      const deliver = () => dispatchActivityNotification({ settings: snapshot.settings, operationContext, pluginNotifications: null,
        channels: ['first', 'second'], event: { topic: 'notify_me', message: 'Vault notification' },
        webhookNetwork: { resolveAddresses: async () => ['93.184.216.34'], openPinnedStream: async request => {
          signatures.push(request.headers['x-happier-signature-256']!);
          expect(request.headers['x-happier-signature-256']).toBe(`sha256=${createHmac('sha256', value).update(request.body!).digest('hex')}`);
          return { status: 200, headers: {}, contentLength: 0, read: async () => null, cancel() {} };
        } } });
      await expect(deliver()).resolves.toMatchObject({ deliveredChannels: 2 });
      value = 'rotated-signing-key';
      await expect(deliver()).resolves.toMatchObject({ deliveredChannels: 2 });
      expect(acquisitions).toEqual([source.reference, source.reference]);
      expect(signatures).toHaveLength(4);
    } finally { get.mockRestore(); }
  });

  it.each(['plain', 'e2ee'] as const)('admits only committed production health openings to native push in %s mode', async mode => {
    const accountId = 'health-owner';
    const homeId = 'srv_health_notice_home';
    const accountSecret = new Uint8Array(randomBytes(32));
    const recipient = mode === 'e2ee' ? await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret }) : undefined;
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: accountSecret } };
    const rows = new Map<string, Record<string, unknown>>();
    let failCommit = true;
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        ...createAccountEncryptionCurrentnessFixture({ mode }), ...recipient,
      } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), [...rows.values()]) };
      if (path.endsWith('/access/recipients')) {
        const artifactId = path.split('/').at(-3)!;
        const row = rows.get(artifactId);
        return { status: 200, data: { artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
          dataEncryptionKey: row?.dataEncryptionKey, callerDataEncryptionKey: row?.dataEncryptionKey, recipients: [] } };
      }
      const row = rows.get(path.split('/').at(-1)!);
      return row ? { status: 200, data: row } : { status: 404, data: {} };
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, wire) => {
      if (failCommit) return { status: 403, data: { error: 'forbidden' } };
      const mutation = readCarrierMutation(wire);
      const id = typeof mutation.id === 'string' ? mutation.id : new URL(String(url)).pathname.split('/').at(-1)!;
      const previous = rows.get(id);
      const version = previous ? Number(previous.headerVersion) + 1 : 1;
      const kind = readArtifactMutationKind(wire, mutation);
      rows.set(id, { ...previous, ...mutation, id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
        kind: kind.kind ?? previous?.kind ?? null, kindHint: kind.kind === null ? previous?.kindHint ?? null : kind.kindHint,
        encryptionMode: mode, headerVersion: version, bodyVersion: version, seq: 1, createdAt: 1, updatedAt: version });
      return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });
    const store = createAccountArtifactStore({ credentials, serverIdentityId: homeId, getAccountEncryptionMode: async () => mode });
    const service = { kind: 'deployment' as const, machineId: 'machine', environmentId: 'environment',
      environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' };
    const notice = { accountId, source: { kind: 'host' as const, topic: 'service_health' as const, subject: service },
      page: { kind: 'host' as const, page: 'machine_service' as const, machine: { serverId: 'home', machineId: 'machine' }, service },
      type: 'blocked' as const, title: 'db unavailable', body: 'Native health is unhealthy', resolved: false, healthPhase: 'open' as const };
    const delivered: unknown[][] = [];
    const catalog = { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
      NotificationChannelRecordV1Schema.parse({ v: 1, id: 'health-push', kind: 'expo_push', topics: { machines: true } }),
      NotificationChannelRecordV1Schema.parse({ v: 1, id: 'unselected-webhook', kind: 'webhook', url: 'https://hooks.example.test/health',
        signingSecretRef: 'happier:shared-secret:v1:unavailable', topics: { machines: true } }),
    ] };
    const send = async (committed: Awaited<ReturnType<typeof store.writeNotice>>, controllerMachineId = 'machine',
      notificationChannelCatalog: NotificationChannelCatalogSnapshotV1 = catalog, isCurrent = async () => true,
      alerts?: { channels: { channelId: string }[]; phases: ('open' | 'recovered')[] }) => {
      const event = ServiceHealthNoticeNotificationV1Schema.safeParse(Reflect.get(committed, 'healthOpening'));
      if (!event.success) return;
      return dispatchActivityNotification({ settings: accountSettingsParse({}), event: event.data,
        notificationChannelCatalog, pluginNotifications: null, isCurrent,
        ...{ serviceHealthCommit: { receipt: committed, machineId: 'machine', controllerMachineId, ...(alerts ? { alerts } : {}) } },
        expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      });
    };
    try {
      await expect(store.writeNotice(notice)).rejects.toMatchObject({ code: 'create_failed' });
      expect(delivered).toHaveLength(0);
      failCommit = false;
      const opened = await store.writeNotice(notice);
      await expect(send(opened, 'machine', catalog, async () => true, { channels: [], phases: ['open', 'recovered'] }))
        .resolves.toMatchObject({ attemptedChannels: 0, deliveredChannels: 0 });
      expect(delivered).toHaveLength(0);
      await send(opened);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.[2]).toMatchObject({ topic: 'account_notice', accountId, artifactId: opened.artifactId });
      const row = await store.read(opened.artifactId);
      const header = row && readAccountNoticeArtifactV1(row);
      expect(header && projectAccountNoticeInboxItemV1({ header, artifactId: opened.artifactId, serverId: 'home',
        createdAt: 1, pageRoute: '/inbox' })).toMatchObject({ view: 'needs_you' });
      const writes = post.mock.calls.length;
      const equal = await store.writeNotice(notice);
      await send(equal);
      expect(post).toHaveBeenCalledTimes(writes);
      await send(await store.writeNotice({ ...notice, body: 'New native evidence' }));
      await send(await store.writeNotice({ ...notice, type: 'update', healthPhase: 'recovered', body: 'Healthy' }));
      expect(delivered).toHaveLength(1);
      const recovered = await store.read(opened.artifactId);
      expect(recovered && readAccountNoticeArtifactV1(recovered)).toMatchObject({ type: 'update', healthPhase: 'recovered' });
      expect(recovered && readAccountNoticeArtifactV1(recovered)).not.toHaveProperty('readAt');
      const reopened = await store.writeNotice(notice);
      expect(reopened.artifactId).toBe(opened.artifactId);
      await expect(send(reopened, 'other-controller', { status: 'loading' })).resolves.toMatchObject({ attemptedChannels: 0 });
      await expect(send(reopened, 'machine', { status: 'loading' }, async () => false))
        .resolves.toMatchObject({ attemptedChannels: 0 });
      await expect(send(reopened, 'machine', { ...catalog, channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'disabled-health-push', kind: 'expo_push', topics: { machines: false } }),
      ] })).resolves.toMatchObject({ attemptedChannels: 0 });
      await send(reopened);
      expect(delivered).toHaveLength(2);
    } finally { get.mockRestore(); post.mockRestore(); }
  });

  it('rejects uncommitted service health without creating a second Inbox notice', async () => {
    const service = { kind: 'deployment' as const, machineId: 'machine', environmentId: 'environment',
      environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' };
    const data = AccountNoticePushDataV1Schema.parse({ v: 1, topic: 'account_notice', accountId: 'owner', artifactId: 'committed-notice',
      serverId: 'home', source: { kind: 'host', topic: 'service_health', subject: service },
      page: { kind: 'host', page: 'machine_service', machine: { serverId: 'home', machineId: 'machine' }, service } });
    const event = { topic: 'service_health' as const, type: 'blocked' as const, title: 'db unavailable', body: 'Native health is unhealthy', data };
    const delivered: unknown[][] = [];
    const create = vi.fn();
    const input = { settings: accountSettingsParse({}), pluginNotifications: null,
      usageNoticeArtifactStore: { accountId: 'owner', store: { create } },
      notificationChannelCatalog: { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'health-push', kind: 'expo_push', topics: { machines: true } }),
      ] },
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
    };
    expect(buildActivityNotificationContent(event, { readyIncludeMessageText: true })).toMatchObject({ title: event.title, body: event.body, data });
    expect(resolveActivityNotificationPolicyEvent(event)).toBe('service_health');
    await expect(dispatchActivityNotification({ ...input, event })).resolves.toMatchObject({ attemptedChannels: 0 });
    expect(delivered).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
    await expect(dispatchActivityNotification({ ...input, event,
      notificationChannelCatalog: { ...input.notificationChannelCatalog, channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'health-off', kind: 'expo_push', topics: { machines: false } }),
      ] } })).resolves.toMatchObject({ attemptedChannels: 0 });
  });

  it.each(['accepted', 'refused', 'missing', 'http-failure'] as const)(
    'records one content-free info outcome for one Follow occurrence across all channels (push %s)', async push => {
    const settings = accountSettingsParse({ notificationChannelsV1: [{ id: 'receipt-webhook', kind: 'webhook',
      enabled: true, url: 'https://hooks.example.test/PRIVATE_ENDPOINT', topics: { ready: true } }] });
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'receipt', kind: 'plugin', title: 'PRIVATE_CHANNEL_TITLE', configurable: true, defaultEnabled: true } }],
      activateChannel: async () => {}, readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
        send: async request => ({ deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted', evidence: 'provider' }) }),
    });
    const original = { sourceSessionId: 'receipt-source', sourceTurn: { id: 'receipt-turn', status: 'completed' as const } };
    const create = vi.fn(async () => ({ artifactId: 'unwanted-notice', revision: { headerVersion: 1, bodyVersion: 1 } }));
    const result = await dispatchActivityNotificationAsync({ settings, pluginNotifications, webhookNetwork,
      fetchSessionNotificationContext: async () => ({ ...await fetchSessionNotificationContext(original.sourceSessionId),
        metadata: JSON.stringify({ name: 'PRIVATE_SOURCE_TITLE', path: '/PRIVATE_PATH' }) }),
      admittedRulePolicies: [{ preset: 'everything' }], acceptSourceFollowDelivery: async () => true,
      usageNoticeArtifactStore: { accountId: 'receipt-owner', store: { create } },
      event: { topic: 'follow_update', sessionId: original.sourceSessionId,
        follow: { sourceTurn: original.sourceTurn, event: { kind: 'finished' } } },
      ...(push === 'missing' ? {} : { expoPushSender: { sendToAllDevicesAsync: async () => {
        if (push === 'http-failure') throw createHttpStatusError(401, 'PRIVATE_RESPONSE_BODY', 'not_authenticated');
        return push === 'accepted';
      } } }),
    });
    const deliveredChannels = push === 'accepted' ? 3 : 2;
    expect(result).toEqual({ attemptedChannels: 3, deliveredChannels });
    expect(create).not.toHaveBeenCalled(); // Follow Inbox rows remain derived, never notification copies.
    const outcomes = vi.mocked(logger.infoFile).mock.calls.filter(([message]) => message === '[activityNotifications] Dispatch outcome');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.[1]).toMatchObject({ occurrenceId: deriveSessionFollowOriginalOccurrenceKeyV1(original),
      topic: 'follow_update', sourceSessionId: original.sourceSessionId, sourceTurnId: original.sourceTurn.id,
      attemptedChannels: 3, deliveredChannels, failedChannels: 3 - deliveredChannels,
      channels: expect.arrayContaining([
        { kind: 'webhook', status: 'delivered' },
        expect.objectContaining({ channelId: 'acme.delivery/receipt', kind: 'plugin', status: 'delivered' }),
        expect.objectContaining({ channelId: 'builtin:expo_push', kind: 'expo_push',
          status: push === 'accepted' ? 'delivered' : 'failed', ...(push === 'accepted' ? {} : { cause: expect.objectContaining({
            errorCode: push === 'http-failure' ? 'not_authenticated' : push === 'missing' ? 'sender_unavailable' : 'not_accepted',
          }) }) }),
      ]) });
    expect(JSON.stringify(outcomes)).not.toContain('PRIVATE_');
  });

  it.each(['notification_configuration_missing', 'notification_http_503'])('retains a plugin sender failure code (%s) in the dispatch outcome', async code => {
    const retryable = code === 'notification_http_503';
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'receipt', kind: 'plugin', title: 'Delivery', defaultEnabled: true } }],
      activateChannel: async () => {}, readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
        send: async request => ({ deliveryId: request.deliveryId, channelId: request.channelId,
          status: 'failed', code, retryable }) }),
    });
    expect(await dispatchActivityNotificationAsync({ settings: accountSettingsParse({}), pluginNotifications,
      channels: ['acme.delivery/receipt'], event: { topic: 'notify_me', message: 'PRIVATE_BODY' },
    })).toEqual({ attemptedChannels: 1, deliveredChannels: 0 });
    const outcomes = vi.mocked(logger.infoFile).mock.calls.filter(([message]) => message === '[activityNotifications] Dispatch outcome');
    expect(outcomes[0]?.[1]).toMatchObject({ channels: [{ channelId: 'acme.delivery/receipt', status: 'failed',
      cause: { errorCode: code, retryable } }] });
    expect(JSON.stringify(outcomes)).not.toContain('PRIVATE_');
  });

  it('carries Notify HTML and CID bytes through the host owner while preserving an attachment refusal', async () => {
    const sent: unknown[] = [];
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'email', kind: 'plugin', title: 'Email', defaultEnabled: true } }],
      activateChannel: async () => {}, readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
        send: async request => {
          sent.push(request);
          return { deliveryId: request.deliveryId, channelId: request.channelId,
            status: 'failed' as const, code: 'notification_attachments_unsupported', retryable: false };
        } }),
    });
    const attachment = { cid: 'board-report-chart', filename: 'board-report-chart.png', mime: 'image/png', bytes: Uint8Array.of(1, 2, 3) };

    await expect(dispatchActivityNotificationAsync({ settings: accountSettingsParse({
      attentionDeliveryPolicyV1: { privacy: { defaultPreviewBehavior: 'include_preview' } },
    }), pluginNotifications,
      channels: ['acme.delivery/email'], event: { topic: 'notify_me', message: 'Board digest',
        html: '<p>Board digest</p><img src="cid:board-report-chart">', attachments: [attachment] },
    })).rejects.toMatchObject({ code: 'notification_attachments_unsupported' });

    expect(sent).toEqual([expect.objectContaining({
      html: '<p>Board digest</p><img src="cid:board-report-chart">', attachments: [attachment],
    })]);
  });

  it('records one typed outcome when channel preparation refuses before outward delivery', async () => {
    await expect(dispatchActivityNotificationAsync({ settings: accountSettingsParse({}), pluginNotifications: null,
      notificationChannelCatalog: { status: 'loading' }, event: { topic: 'notify_me', message: 'PRIVATE_BODY' },
    })).rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable' });
    const outcomes = vi.mocked(logger.infoFile).mock.calls.filter(([message]) => message === '[activityNotifications] Dispatch outcome');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.[1]).toMatchObject({ attemptedChannels: 0, deliveredChannels: 0, failedChannels: 0,
      cause: { errorCode: 'notification_channel_catalog_unavailable' } });
    expect(JSON.stringify(outcomes)).not.toContain('PRIVATE_');
  });

  it.each(['response', 'transport'] as const)('records a webhook %s failure without its id, destination or content', async (failure) => {
    const settings = accountSettingsParse({ notificationChannelsV1: [{ id: 'webhook-hooks-example-test-private-endpoint', kind: 'webhook',
      enabled: true, url: 'https://hooks.example.test/PRIVATE_ENDPOINT' }] });
    const result = await dispatchActivityNotificationAsync({ settings, pluginNotifications: null,
      channels: ['webhook-hooks-example-test-private-endpoint'], event: { topic: 'notify_me', message: 'PRIVATE_BODY' },
      webhookNetwork: { resolveAddresses: async () => ['93.184.216.34'], openPinnedStream: async request => {
        if (failure === 'transport') {
          throw createHttpStatusError(503, `Could not send webhook-hooks-example-test-private-endpoint to ${request.url}`);
        }
        return { status: 503, headers: {}, contentLength: 0, read: async () => null, cancel() {} };
      } },
    });
    expect(result).toEqual({ attemptedChannels: 1, deliveredChannels: 0 });
    const outcomes = vi.mocked(logger.infoFile).mock.calls.filter(([message]) => message === '[activityNotifications] Dispatch outcome');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.[1]).toMatchObject({ attemptedChannels: 1, deliveredChannels: 0, failedChannels: 1,
      channels: [{ kind: 'webhook', status: 'failed',
        cause: { errorCode: 'server_error', httpStatus: 503, retryable: true } }] });
    const diagnostics = vi.mocked(logger.debug).mock.calls;
    expect(JSON.stringify([...outcomes, ...diagnostics])).not.toMatch(/hooks[.-]example[.-]test|private[-_]/i);
  });

  it.each(['ready', 'follow_update'] as const)('records a quiet Important %s completion as zero attempted channels, not as an absent receipt', async topic => {
    const ownerContext = createSessionNotificationContextFixture('quiet-receipt-source');
    // Settled top-level owner completions intentionally push under Important.
    // The admitted rule for a shared Session retains quiet completion instead.
    const context = topic === 'ready' ? ownerContext : {
      ...ownerContext,
      effectiveAccess: { ...ownerContext.effectiveAccess!, level: 'view' as const },
    };
    const event: ActivityNotificationEvent = topic === 'ready'
      ? { topic, sessionId: context.id, waitingForCommandLabel: 'PRIVATE_LABEL',
        committedLocalId: 'PRIVATE_AUTHORED_ID', committedSequence: 5 }
      : { topic, sessionId: context.id, follow: { sourceTurn: { id: 'quiet-turn', status: 'completed' }, event: { kind: 'finished' } } };
    await dispatchActivityNotificationAsync({ settings: accountSettingsParse({}), pluginNotifications: null,
      fetchSessionNotificationContext: async () => context,
      admittedRulePolicies: [{ preset: 'important' }], acceptSourceFollowDelivery: async () => true,
      expoPushSender: { sendToAllDevicesAsync: async () => { throw new Error('Quiet completion must not push'); } },
      event,
    });
    const outcomes = vi.mocked(logger.infoFile).mock.calls.filter(([message]) => message === '[activityNotifications] Dispatch outcome');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.[1]).toMatchObject({ sourceSessionId: context.id,
      ...(topic === 'ready' ? { sourceMessageSeq: 5 } : { sourceTurnId: 'quiet-turn' }),
      occurrenceId: expect.any(String), attemptedChannels: 0, deliveredChannels: 0, failedChannels: 0, channels: [] });
    expect(JSON.stringify(outcomes)).not.toContain('PRIVATE_');
  });
  it.each([
    { name: 'top-level', managed: false, offline: false, muted: false, pushes: 1, webhooks: 1 },
    { name: 'lead online', managed: true, offline: false, muted: false, pushes: 0, webhooks: 0 },
    { name: 'lead offline', managed: true, offline: true, muted: false, pushes: 0, webhooks: 1 },
    { name: 'lead offline with the worker muted', managed: true, offline: true, muted: true, pushes: 0, webhooks: 0 },
  ])('delivers settled Finished for $name', async ({ managed, offline, muted, pushes, webhooks }) => {
    const sends: unknown[][] = [];
    const context = {
      ...createSessionNotificationContextFixture('finished-source'),
      ...(managed ? { manager: { sessionId: 'its-lead' } } : {}),
      ...(offline ? { finishedPersonRoute: 'offline_manager_pass_up' as const } : {}),
    };
    const settings = accountSettingsParse({ notificationChannelsV1: [{
      v: 1, id: 'worker-finished-webhook', kind: 'webhook', enabled: true,
      url: 'https://hooks.example.test/worker-finished', topics: { ready: true },
    }] });
    await dispatchActivityNotificationAsync({
      settings, pluginNotifications: null, webhookNetwork,
      fetchSessionNotificationContext: async () => context, settledFinished: true,
      readAccountSessionDeliveryMutedScopes: async () => muted
        ? [{ kind: 'source', source: { kind: 'session', sessionId: context.id } }]
        : [],
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { sends.push(args); return true; } },
      event: { topic: 'ready', sessionId: context.id, waitingForCommandLabel: 'Agent', committedLocalId: 'finished', committedSequence: 5 },
    });
    expect(sends).toHaveLength(pushes);
    expect(webhookRequests).toHaveLength(webhooks);
  });
  it('keeps a detached Run output notification bound to its actual Machine source', () => {
    const event = RunFollowUpdateNotificationV1Schema.parse({ topic: 'follow_update', follow: {
      original: { source: { kind: 'execution_run', machineId: 'machine-output', runId: 'detached-output' },
        output: { outputRef: { kind: 'scm_diff_summary', output: 'walkthrough', comparisonId: 'comparison', resultId: 'result' },
          revision: 3, state: 'complete' } }, event: { kind: 'update_posted' } } });
    const content = buildActivityNotificationContent(event, { readyIncludeMessageText: false });
    expect(content.data).toMatchObject({ machineId: 'machine-output', executionRunId: 'detached-output', followOriginal: event.follow.original });
    expect(content.data).not.toHaveProperty('sessionId');
  });
  it.each([
    { original: { source: { kind: 'workflow_run', runId: 'followed-workflow' }, revision: 2 }, event: { kind: 'update_posted' } },
    { original: { source: { kind: 'execution_run', sessionId: 'run-session', runId: 'followed-execution' }, terminalEventId: 'terminal-1' },
      event: { kind: 'failed_or_stopped' } },
  ])('delivers $original.source.kind from its source custody without materializing an Inbox notice', async follow => {
    const event = RunFollowUpdateNotificationV1Schema.parse({ topic: 'follow_update', follow });
    const create = vi.fn(async () => ({ artifactId: 'unwanted-notice', revision: { headerVersion: 1, bodyVersion: 1 } }));
    const sent: unknown[] = [];
    let accepted = false;
    const input = { settings: accountSettingsParse({}), event, pluginNotifications: null,
      admittedRulePolicies: [{ preset: 'everything' as const }],
      usageNoticeArtifactStore: { accountId: 'owner', store: { create } },
      acceptSourceFollowDelivery: async () => { accepted = true; return true; },
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => {
        expect(accepted).toBe(true);
        sent.push(args);
        return true;
      } },
    };
    const result = await dispatchActivityNotificationAsync(input);
    expect(create).not.toHaveBeenCalled();
    expect(result).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sent).toHaveLength(1);
    // Acceptance belongs to the source Follow owner, including when no notice store exists.
    accepted = false;
    expect(await dispatchActivityNotificationAsync({ ...input, usageNoticeArtifactStore: undefined }))
      .toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(accepted).toBe(true);
    // A stale/replayed source cannot send again; mute also precedes source acceptance.
    expect(await dispatchActivityNotificationAsync({ ...input, acceptSourceFollowDelivery: async () => false }))
      .toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    accepted = false;
    expect(await dispatchActivityNotificationAsync({ ...input, readAccountSessionDeliveryMutedScopes: async () => [
      { kind: 'source', source: event.follow.original.source },
    ] })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(accepted).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
  });

  it('uses captured Account mute scopes before outward delivery, retaining unrelated sources and refusing unavailable reads', async () => {
    const source = 'muted-source';
    const home = 'https://mute-delivery.example';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    let scopes: unknown = [{ kind: 'source', source: { kind: 'session', sessionId: source } }];
    const read = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(String(url)).toBe(`${home}/v2/account/session-delivery-mutes`);
      expect(config?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
      return { status: 200, data: { scopes } };
    });
    const sent: unknown[] = [];
    const input = { settings: accountSettingsParse({}), pluginNotifications: null,
      fetchSessionNotificationContext,
      readAccountSessionDeliveryMutedScopes: () => readAccountSessionDeliveryMutedScopes({ serverHttpBaseUrl: home, accountId: 'account', token }),
      event: { topic: 'ready' as const, sessionId: source, waitingForCommandLabel: 'Agent' },
      expoPushSender: { sendToAllDevicesAsync: async () => { sent.push(source); return true; } },
    };
    try {
      expect(await dispatchActivityNotificationAsync(input)).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
      scopes = [{ kind: 'sender_session', sessionId: 'unrelated-source' }];
      expect(await dispatchActivityNotificationAsync(input)).toMatchObject({ deliveredChannels: 1 });
      scopes = null;
      expect(await dispatchActivityNotificationAsync(input)).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
      expect(sent).toHaveLength(1);
    } finally { read.mockRestore(); }
  });

  it('delivers an admitted personal rule occurrence through existing push and strict webhook boundaries', async () => {
    const context = createSessionNotificationContextFixture('shared-rule-source');
    const shared = { ...context, effectiveAccess: { ...context.effectiveAccess!, level: 'view' as const },
      viewer: { ...context.viewer!, follow: { follows: false, notificationLevel: null } } };
    const sends: unknown[][] = [];
    const settings = accountSettingsParse({ notificationChannelsV1: [{
      v: 1, id: 'rule-webhook', kind: 'webhook', enabled: true,
      url: 'https://hooks.example.test/happier', topics: { ready: true },
    }] });
    const input = { settings, pluginNotifications: null,
      fetchSessionNotificationContext: async () => shared,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { sends.push(args); return true; } },
      webhookNetwork,
      admittedRulePolicies: [{ preset: 'important' as const }],
      event: { topic: 'follow_update' as const, sessionId: shared.id, follow: { event: { kind: 'failed_or_stopped' as const },
        sourceMessage: { localId: 'failed-original', seq: 4 } } },
    };
    expect(await dispatchActivityNotificationAsync(input)).toEqual({ attemptedChannels: 2, deliveredChannels: 2 });
    expect(sends[0]?.[2]).toMatchObject({ sessionId: shared.id, activityEventLocalId: 'failed-original' });
    const payload = JSON.parse(Buffer.from(webhookRequests[0]!.body ?? new Uint8Array()).toString('utf8'));
    expect(payload).toMatchObject({ topic: 'follow_update', follow: { event: { kind: 'failed_or_stopped' },
      sourceMessage: { localId: 'failed-original', seq: 4 } }, navigation: { sessionId: shared.id } });
    expect(await dispatchActivityNotificationAsync({ ...input,
      event: { ...input.event, follow: { ...input.event.follow, event: { kind: 'finished' } } },
    })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(await dispatchActivityNotificationAsync({ ...input, admittedRulePolicies: [{ preset: 'quiet' }],
      follow: { policies: [{ preset: 'everything' }], event: input.event.follow.event },
    })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(await dispatchActivityNotificationAsync({ ...input, nowMs: () => Date.parse('2026-10-19T12:00:00Z'),
      settings: accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1,
        quietHours: { enabled: true, timezone: 'UTC', windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }] },
      } }),
    })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(await dispatchActivityNotificationAsync({ ...input, fetchSessionNotificationContext: async () => ({ ...shared,
      viewer: { ...shared.viewer, follow: { follows: false, notificationLevel: 'none' as const } },
    }) })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sends).toHaveLength(1);
  });

  it('joins an incumbent request alert and its admitted rule original into one personal delivery', async () => {
    const settings = accountSettingsParse({});
    const catalog = notificationCatalogFixture(settings);
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], notificationChannelCatalog: catalog.notificationChannelCatalog });
    const sent: unknown[][] = [];
    const sourceSessionId = 'overlapping-request-source';
    const requestId = 'same-original-request';
    const followEvent = { kind: 'needs_you', type: 'approval' } as const;
    const pushSender = {
      fetchSessionNotificationContext,
      readAccountSessionDeliveryMutedScopes: async () => [],
      sendToAllDevicesAsync: async (...args: unknown[]) => { sent.push(args); return true; },
    };
    try {
      // The admitted contribution rejoins the incumbent owner before its one
      // send. Store/IPC integration covers the real handback before this port.
      await expect(sendAgentRequestPushNotificationAsync({ pushSender, settings, sessionId: sourceSessionId,
        requestId, kind: 'permission', toolName: 'Bash', followEvent,
        admittedRulePolicies: [{ preset: 'important' }] })).resolves.toEqual({ status: 'delivered' });
      expect(sent).toHaveLength(1);
    } finally { resetActiveAccountSettingsSnapshotForTests(); }
  });

  it('leaves an accepted one-shot push with Home while preserving other channels and later requests', async () => {
    const context = await fetchSessionNotificationContext('one-shot-rule-source');
    const source = { ...context, viewer: { ...context.viewer!, follow: { ...context.viewer!.follow,
      onceDelivery: { event: 'permission_required' as const, requestId: 'accepted-question', agentStateVersion: 4 },
    } } };
    const pushes: unknown[] = [];
    const settings = accountSettingsParse({ notificationChannelsV1: [{ v: 1, id: 'once-webhook', kind: 'webhook',
      enabled: true, url: 'https://hooks.example.test/once', topics: { permissionRequest: true, ready: true } }] });
    const input = { settings, pluginNotifications: null, webhookNetwork,
      fetchSessionNotificationContext: async () => source,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { pushes.push(args); return true; } },
      admittedRulePolicies: [{ preset: 'everything' as const }],
      event: { topic: 'permission_request' as const, sessionId: source.id, requestId: 'accepted-question', toolName: 'Bash' },
    };
    expect(await dispatchActivityNotificationAsync(input)).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(pushes).toEqual([]);
    expect(webhookRequests).toHaveLength(1);
    expect(await dispatchActivityNotificationAsync({ ...input,
      event: { ...input.event, requestId: 'later-question' },
    })).toEqual({ attemptedChannels: 2, deliveredChannels: 2 });
    expect(pushes).toHaveLength(1);
    const terminalSource = { ...source, viewer: { ...source.viewer, follow: { ...source.viewer.follow,
      onceDelivery: { event: 'cancelled' as const, turnId: 'completed-turn', transcriptSeq: 7, agentStateVersion: 5 },
    } } };
    expect(await dispatchActivityNotificationAsync({ ...input,
      fetchSessionNotificationContext: async () => terminalSource,
      event: { topic: 'follow_update', sessionId: source.id, follow: { event: { kind: 'failed_or_stopped' },
        sourceMessage: { localId: 'cancelled-original', seq: 7 } } },
    })).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
  });

  it('keeps an Important completion in Inbox and sends it only for an explicit interrupt policy', async () => {
    const sent: unknown[][] = [];
    const context = createSessionNotificationContextFixture('important-completion');
    const input = {
      settings: accountSettingsParse({}), pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { sent.push(args); return true; } },
      event: { topic: 'ready' as const, sessionId: context.id, waitingForCommandLabel: 'Agent' },
    };
    expect(await dispatchActivityNotificationAsync({ ...input, fetchSessionNotificationContext: async () => context }))
      .toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sent).toEqual([]);
    const custom = { ...context, viewer: { ...context.viewer!, follow: { ...context.viewer!.follow,
      policy: { preset: 'custom' as const, events: { finished: { delivery: 'interrupt' as const } } },
    } } };
    expect(await dispatchActivityNotificationAsync({ ...input, fetchSessionNotificationContext: async () => custom }))
      .toMatchObject({ deliveredChannels: 1 });
    expect(sent).toHaveLength(1);
  });

  it.each(['current', 'retired'] as const)('prepares the captured runner Account catalog before acknowledging an idle-stop warning (%s)', async lifetime => {
    const home = 'https://runner-guard-notification.example';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'runner-guard-account' })).toString('base64url')}.signature`, encryption: null };
    const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(home, () => resolveAccountSettingsScopeKey(credentials)) };
    let current = true;
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
      serverHttpBaseUrl: home, isCurrent: async () => current });
    const channel = NotificationChannelRecordV1Schema.parse({ v: 1, id: 'runner-guard-push', kind: 'expo_push', topics: { machines: true } });
    const delivered: unknown[][] = [];
    // Home HTTP and push delivery are the only substituted system boundaries.
    const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
      const url = new URL(String(input));
      expect(url.origin).toBe(home);
      if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.pathname === '/v1/account/entity-rows/notification-channels') {
        if (lifetime === 'retired') current = false;
        return { status: 200, data: { status: 'present', revision: 1,
          content: { t: 'plain', v: { v: 1, channels: [channel] } } } };
      }
      if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (url.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (url.pathname === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
      const empty = emptyAccountSettingsHistoryCaptureResponse(url.pathname);
      if (empty) return empty;
      throw new Error(`Unexpected notification HTTP boundary: ${url.pathname}`);
    });
    try {
      const request = { settings: snapshot.settings, operationContext, pluginNotifications: null,
        event: { topic: 'guard_stop_warning' as const, machineId: 'runner-machine', sessionId: 'runner-session',
          stopAt: 360_000, rule: 'idle_sessions' as const },
        expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } } };
      if (lifetime === 'retired') {
        await expect(dispatchActivityNotification(request)).rejects.toMatchObject({
          code: 'notification_channel_catalog_unavailable', reason: 'scope-retired' });
        expect(delivered).toEqual([]);
      } else {
        await expect(dispatchActivityNotification(request)).resolves.toMatchObject({ deliveredChannels: 1 });
        expect(delivered[0]![2]).toMatchObject({ topic: 'guard_stop_warning', sessionId: 'runner-session',
          actions: { keepRunning: { input: { sessionId: 'runner-session' } } } });
        expect(operationContext.readSnapshot()?.notificationChannelCatalog?.status).toBe('ready');
      }
    } finally { get.mockRestore(); }
  });
  it.each(['daemon Account', 'captured runner Account'] as const)('delivers again after the Home was unreachable while the %s read its channels', async owner => {
    const home = 'https://catalog-recovery-notification.example';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'catalog-recovery-account' })).toString('base64url')}.signature`, encryption: null };
    const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(home, () => resolveAccountSettingsScopeKey(credentials)),
      // What a reconnect read leaves behind when the Home does not answer yet.
      notificationChannelCatalog: { status: 'unavailable' as const, reason: 'unreachable' as const } };
    const channel = NotificationChannelRecordV1Schema.parse({ v: 1, id: 'recovered-push', kind: 'expo_push', topics: { machines: true } });
    const stored = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
      const { pathname } = new URL(String(input));
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (pathname === '/v1/account/entity-rows/notification-channels') return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, channels: [channel] } } } };
      if (pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (pathname === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
      const empty = emptyAccountSettingsHistoryCaptureResponse(pathname);
      if (empty) return empty;
      throw new Error(`Unexpected notification HTTP boundary: ${pathname}`);
    });
    const delivered: unknown[][] = [];
    try {
      const operationContext = owner === 'daemon Account' ? undefined : createInvocationSavedSecretOperationContextV1({
        credentials, snapshot, serverHttpBaseUrl: home, isCurrent: async () => true });
      if (!operationContext) setActiveAccountSettingsSnapshot(snapshot);
      await expect(runWithServerHttpBaseUrl(home, () => dispatchActivityNotification({ settings: snapshot.settings,
        ...(operationContext ? { operationContext } : {}), pluginNotifications: null,
        event: { topic: 'guard_stop_warning', machineId: 'recovery-machine', sessionId: `recovery-${owner}`, stopAt: 360_000, rule: 'idle_sessions' },
        expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      }))).resolves.toMatchObject({ deliveredChannels: 1 });
      expect(delivered).toHaveLength(1);
    } finally { get.mockRestore(); stored.mockRestore(); resetActiveAccountSettingsSnapshotForTests(); }
  });
  it('delivers terminal guard warnings without a Session and keeps exact-target action inputs', async () => {
    const delivered: unknown[][] = [];
    const event = { topic: 'guard_stop_warning' as const, machineId: 'terminal-warning-machine',
      terminalId: 'terminal-1', terminalKey: 'shell-1', stopAt: 300_000, rule: 'idle_terminals' as const };
    const input = {
      settings: accountSettingsParse({}), pluginNotifications: null,
      notificationChannelCatalog: { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'terminal-warning-push', kind: 'expo_push', topics: { machines: true } }),
      ] },
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      nowMs: () => 1,
    };
    await expect(dispatchActivityNotification({ ...input, event })).resolves.toMatchObject({ deliveredChannels: 1 });
    await expect(dispatchActivityNotification({ ...input, event })).resolves.toMatchObject({ deliveredChannels: 0 });
    await expect(dispatchActivityNotification({ ...input, event: { ...event, terminalId: 'terminal-2', terminalKey: 'shell-2' } })).resolves.toMatchObject({ deliveredChannels: 1 });
    expect(delivered[0]![2]).toMatchObject({ notificationId: 'guard-stop:terminal:["terminal-warning-machine","terminal-1",300000]',
      actions: {
        keepRunning: { actionId: 'machines.guard.idleStop.keepRunning', input: { machineId: event.machineId, terminalId: 'terminal-1' } },
        stopNow: { actionId: 'machines.terminal.close', input: { machineId: event.machineId, terminalId: 'terminal-1' } },
      } });
    expect(delivered[0]![2]).not.toHaveProperty('sessionId');
    const attention = { topic: 'guard_attention' as const, machineId: event.machineId,
      sessionId: 'ceiling-session', kind: 'ceiling_near' as const };
    await expect(dispatchActivityNotification({ ...input, event: attention })).resolves.toMatchObject({ deliveredChannels: 1 });
    expect(delivered[2]![2]).toMatchObject(attention);
    await expect(dispatchActivityNotification({ ...input, event: { ...attention, kind: 'ceiling_reached' } }))
      .resolves.toMatchObject({ deliveredChannels: 1 });
  });

  it('persists machine alert and recovery in the existing Inbox and delivers recovery silently through Machines', async () => {
    const accountId = 'machine-vitals-notice-account';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    const writes: Array<{ id: string; header: unknown; body: unknown }> = [];
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => new URL(String(url)).pathname === '/v1/artifacts'
      ? { status: 200, data: [] } : { status: 404, data: { error: 'not_found' } });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, wire) => {
      const mutation = readCarrierMutation(wire);
      if (typeof mutation.id !== 'string') throw new Error('Expected Artifact identity at HTTP boundary');
      writes.push({ id: mutation.id, header: mutation.header, body: mutation.body });
      return { status: 200, data: { id: mutation.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const delivered: unknown[][] = [];
    const input = {
      settings: accountSettingsParse({}), pluginNotifications: null,
      notificationChannelCatalog: { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'resource-push', kind: 'expo_push', topics: { machines: true } }),
      ] },
      usageNoticeArtifactStore: { accountId, store: createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' }) },
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      nowMs: () => 600_000,
    };
    const notice = { topic: 'resource_limit' as const, kind: 'memory_pressure' as const, machineId: 'machine-vitals-1',
      at: 120_000, since: 0, workingSessionCount: 2, guardEnabled: false,
      evidence: { level: 'elevated' as const, sustainMs: 120_000, swapUsedBytes: 10 } };
    const event = (phase: 'started' | 'recovered') => ({ ...notice, phase }) satisfies ActivityNotificationEvent;
    try {
      await expect(dispatchActivityNotification({ ...input, event: event('started') })).resolves.toMatchObject({ deliveredChannels: 2 });
      await expect(dispatchActivityNotification({ ...input, event: event('recovered') })).resolves.toMatchObject({ deliveredChannels: 2 });
      expect(writes).toHaveLength(2);
      expect(writes[0]!.id).not.toBe(writes[1]!.id);
      expect(writes.map(wire => {
        if (typeof wire.header !== 'string' || typeof wire.body !== 'string') throw new Error('Expected stored content envelopes');
        const body = decodePlainArtifactStoredContent(wire.body);
        if (!body || typeof body !== 'object' || !('body' in body)) throw new Error('Expected Artifact body');
        return readAccountNoticeArtifactV1({ header: decodePlainArtifactStoredContent(wire.header), body: body.body })?.notice;
      })).toEqual([event('started'), event('recovered')]);
      expect(delivered[0]![2]).toMatchObject({ topic: 'resource_limit', machineId: notice.machineId,
        nextSteps: ['review_processes', 'turn_on_guard'], phase: 'started' });
      expect(delivered[1]![2]).toMatchObject({ notificationId: (delivered[0]![2] as { notificationId: string }).notificationId,
        phase: 'recovered' });
      expect(delivered[0]![2]).not.toHaveProperty('machineVitals');
      expect(delivered[1]![2]).not.toHaveProperty('machineVitals');
      expect(delivered[1]![3]).toMatchObject({ sound: null, priority: 'normal', androidSoundId: 'none' });
    } finally { post.mockRestore(); get.mockRestore(); }
  });
  it('keeps machine evidence private under status-only policy and cannot revive a disabled Machines push topic', async () => {
    const delivered: unknown[][] = [];
    const channel = NotificationChannelRecordV1Schema.parse({ v: 1, id: 'resource-privacy-push', kind: 'expo_push', topics: { machines: true } });
    const input = { settings: accountSettingsParse({ attentionDeliveryPolicyV1: { privacy: { defaultPreviewBehavior: 'status_only' } } }),
      pluginNotifications: null, notificationChannelCatalog: { status: 'ready' as const, revision: 1, diagnostics: [], channels: [channel] },
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      event: { topic: 'resource_limit' as const, kind: 'cpu_busy' as const, phase: 'recovered' as const,
        machineId: 'resource-privacy-machine', machineName: 'Private machine label', at: 120_000, since: 0,
        guardEnabled: true, evidence: { abovePct: 90, busyPct: 10, sustainMs: 120_000 } } };
    await expect(dispatchActivityNotification(input)).resolves.toMatchObject({ deliveredChannels: 1 });
    expect(delivered[0]![1]).toBe('');
    expect(delivered[0]![2]).toMatchObject({ machineId: input.event.machineId, nextSteps: ['review_processes'] });
    expect(delivered[0]![2]).not.toHaveProperty('machineVitals');
    expect(JSON.stringify(delivered)).not.toContain('Private machine label');
    await expect(dispatchActivityNotification({ ...input, notificationChannelCatalog: { ...input.notificationChannelCatalog,
      channels: [NotificationChannelRecordV1Schema.parse({ ...channel, topics: { ...channel.topics, machines: false } })] } })).resolves.toMatchObject({ deliveredChannels: 0 });
    await expect(dispatchActivityNotification({ ...input, settings: accountSettingsParse({ attentionDeliveryPolicyV1: {
      events: { resource_limit: { enabled: false } } } }) })).resolves.toMatchObject({ deliveredChannels: 0 });
    expect(delivered).toHaveLength(1);
    const builtin = NotificationChannelRecordV1Schema.parse({ ...channel, id: 'builtin:expo_push' });
    const builtinInput = { ...input, dedupeWindowMs: 0,
      notificationChannelCatalog: { ...input.notificationChannelCatalog, channels: [builtin] } };
    const settings = applyNotificationChannelPreferencePatchToRawSettings({}, { topics: { machines: false } });
    await expect(dispatchActivityNotification({ ...builtinInput, settings: accountSettingsParse(settings) }))
      .resolves.toMatchObject({ deliveredChannels: 0 });
    expect(delivered).toHaveLength(1);
  });
  it('coalesces a share-safe machine guard episode through the same Machines channel', async () => {
    const delivered: unknown[] = [];
    const sessionStop = { v: 1, id: 'private-entry', at: 1, kind: 'stopped_session', rule: 'memory_guard',
      subject: { kind: 'session', sessionId: 'private-session', title: 'private-label' },
      outcome: 'done', note: 'private-note', attribution: { kind: 'unknown' } } satisfies MachineGuardActivityEntryV1;
    const event = buildMachineGuardEpisodeNotificationEvent({ machineId: 'machine-1', episode: {
      episodeId: 'episode-1', freedBytes: 4096, outOfSteps: true,
      entries: [sessionStop, { ...sessionStop, id: 'failed', outcome: 'failed' },
        { ...sessionStop, id: 'browser', kind: 'closed_browser', subject: { kind: 'browser' } },
        { ...sessionStop, id: 'kept', kind: 'kept_running' }],
    } });
    const input = {
      settings: accountSettingsParse({}),
      notificationChannelCatalog: { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'episode-push', kind: 'expo_push', topics: { machines: true } }),
      ] },
      event,
      pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      nowMs: () => 1,
    };
    await expect(dispatchActivityNotification(input)).resolves.toMatchObject({ deliveredChannels: 1 });
    await expect(dispatchActivityNotification(input)).resolves.toMatchObject({ deliveredChannels: 0 });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toEqual(expect.arrayContaining([expect.objectContaining({
      topic: 'machine_guard_activity', machineId: 'machine-1', episodeId: 'episode-1', outOfSteps: true,
      notificationId: 'guard-episode:machine-1:episode-1',
      counts: { stoppedSessions: 1, closedBrowsers: 1, stoppedServices: 0, stoppedLeftBehind: 0 },
    })]));
    expect(JSON.stringify(delivered)).not.toContain('sessionId');
    expect(JSON.stringify(delivered)).not.toContain('private-');
  });

  it('scopes machine_guard_activity and guard_stop_warning deduplication per accountId', async () => {
    const deliveredA: unknown[][] = [];
    const deliveredB: unknown[][] = [];
    const channels = { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
      NotificationChannelRecordV1Schema.parse({ v: 1, id: 'guard-push', kind: 'expo_push', topics: { machines: true } }),
    ] };
    const activityEvent = buildMachineGuardEpisodeNotificationEvent({
      machineId: 'shared-machine-1',
      episode: {
        episodeId: 'episode-shared-1',
        freedBytes: 4096,
        outOfSteps: true,
        entries: [{
          v: 1, id: 'entry-1', at: 1, kind: 'stopped_session', rule: 'memory_guard',
          subject: { kind: 'session', sessionId: 'sess-1', title: 'sess' },
          outcome: 'done', note: 'note', attribution: { kind: 'unknown' },
        }],
      },
    });
    await expect(dispatchActivityNotification({
      accountId: 'account-a',
      settings: accountSettingsParse({}),
      notificationChannelCatalog: channels,
      event: activityEvent,
      pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { deliveredA.push(args); return true; } },
      nowMs: () => 1_000,
    })).resolves.toMatchObject({ deliveredChannels: 1 });
    await expect(dispatchActivityNotification({
      accountId: 'account-b',
      settings: accountSettingsParse({}),
      notificationChannelCatalog: channels,
      event: activityEvent,
      pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { deliveredB.push(args); return true; } },
      nowMs: () => 1_001,
    })).resolves.toMatchObject({ deliveredChannels: 1 });
    expect(deliveredA).toHaveLength(1);
    expect(deliveredB).toHaveLength(1);

    const warningEvent = {
      topic: 'guard_stop_warning' as const,
      machineId: 'shared-machine-1',
      sessionId: 'shared-session-1',
      stopAt: 300_000,
      rule: 'memory_guard' as const,
    };
    await expect(dispatchActivityNotification({
      accountId: 'account-a',
      settings: accountSettingsParse({}),
      notificationChannelCatalog: channels,
      event: warningEvent,
      pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { deliveredA.push(args); return true; } },
      nowMs: () => 1_000,
    })).resolves.toMatchObject({ deliveredChannels: 1 });
    await expect(dispatchActivityNotification({
      accountId: 'account-b',
      settings: accountSettingsParse({}),
      notificationChannelCatalog: channels,
      event: warningEvent,
      pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { deliveredB.push(args); return true; } },
      nowMs: () => 1_001,
    })).resolves.toMatchObject({ deliveredChannels: 1 });
    expect(deliveredA).toHaveLength(2);
    expect(deliveredB).toHaveLength(2);
  });

  it('keeps idle-stop warning details private while retaining the action route', async () => {
    const delivered: unknown[][] = [];
    const event = { topic: 'guard_stop_warning' as const, machineId: 'machine-1', sessionId: 'tidy-session', stopAt: 300_001,
      idleMs: 6_900_000, rule: 'idle_sessions' as const, sessionTitle: 'Tidy fixtures', machineName: 'studio-mac' };
    const input = {
      settings: accountSettingsParse({}), pluginNotifications: null, event,
      notificationChannelCatalog: { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'guard-copy-push', kind: 'expo_push', topics: { machines: true } }),
      ] },
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      nowMs: () => 1,
    };
    await expect(dispatchActivityNotification(input)).resolves.toMatchObject({ deliveredChannels: 1 });
    expect(delivered[0]![0]).toBe('Stopping a session in 5 minutes');
    expect(delivered[0]![1]).toBe('');
    expect(delivered[0]![2]).toMatchObject({ sessionId: event.sessionId, machineId: event.machineId, stopAt: event.stopAt });
    expect(JSON.stringify(delivered)).not.toContain(event.sessionTitle);
    expect(JSON.stringify(delivered)).not.toContain(event.machineName);
    expect(delivered[0]![2]).not.toHaveProperty('sessionTitle');
    expect(delivered[0]![2]).not.toHaveProperty('machineName');
  });

  it('delivers one guard warning through the shared Machines topic with a stable action identifier', async () => {
    const delivered: unknown[] = [];
    const event = { topic: 'guard_stop_warning' as const, machineId: 'machine-1', sessionId: 'guard-warning-session',
      stopAt: 300_000, rule: 'memory_guard' as const };
    const input = {
      settings: accountSettingsParse({}),
      notificationChannelCatalog: { status: 'ready' as const, revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'guard-push', kind: 'expo_push', topics: { machines: true } }),
      ] },
      event,
      pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync: async (...args: unknown[]) => { delivered.push(args); return true; } },
      nowMs: () => 1,
    };
    await expect(dispatchActivityNotification(input)).resolves.toMatchObject({ deliveredChannels: 1 });
    await expect(dispatchActivityNotification(input)).resolves.toMatchObject({ deliveredChannels: 0 });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toEqual(expect.arrayContaining([expect.objectContaining({
      topic: 'guard_stop_warning', machineId: 'machine-1', sessionId: 'guard-warning-session', stopAt: 300_000,
      notificationId: 'guard-stop:guard-warning-session:300000', categoryId: 'happier.guardStopWarning.v1',
    })]));
  });
  it('refuses the private notice write when its Account retires during the real Artifact mode read', async () => {
    let current = true;
    let started: (() => void) | undefined;
    let release: (() => void) | undefined;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const pathname = new URL(url).pathname;
      if (pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, []) };
      if (pathname.startsWith('/v1/artifacts/')) return { status: 404, data: {} };
      if (pathname !== '/v1/account/encryption') throw new Error(`Unexpected GET path: ${pathname}`);
      started?.(); await held;
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    });
    const written: unknown[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, data) => {
      const mutation = readCarrierMutation(data);
      if (typeof mutation.id !== 'string') throw new Error('Expected Artifact identity at HTTP boundary');
      written.push(mutation); return { status: 200, data: { id: mutation.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const accountId = 'retiring-notice-account';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    let drain: Promise<unknown> | undefined;
    try {
      const result = dispatchActivityNotification({ settings: accountSettingsParse({ usageQuotaNotificationsV1: { pace: true } }),
        notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [] },
        isCurrent: () => current, pluginNotifications: null, nowMs: () => 600,
        usageNoticeArtifactStore: { accountId, store: createCredentialedAccountArtifactStore(credentials) },
        event: { topic: 'connected_service_usage', kind: 'pace', serviceId: 'happier.agent.codex/openai-codex', profileId: 'work',
          issueFingerprint: 'retirement-during-artifact-mode', evidence: { recordId: 'paug_v1_account_retirement', meterId: 'weekly',
            windowStartAtMs: 0, resetAtMs: 1000, windowDurationMs: 1000, observedAtMs: 600, previousObservedAtMs: 500,
            usedFraction: 0.7, elapsedFraction: 0.6, pace: 7 / 6, projectedResetUtilizationFraction: 7 / 6,
            qualification: 'confirmed', sampleCount: 1 } } });
      const outcome = result.then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
      drain = outcome;
      const first = await Promise.race([entered.then(() => ({ entered: true as const })), outcome]);
      if (!('entered' in first)) {
        if (!first.ok) throw first.error;
        throw new Error('Notice dispatch settled before Artifact mode admission');
      }
      current = false; release?.();
      expect(await outcome).toMatchObject({ ok: false, error: { code: 'notification_channel_catalog_unavailable', reason: 'scope-retired' } });
      expect(written).toEqual([]);
    } finally { release?.(); await drain; get.mockRestore(); post.mockRestore(); }
  });
  it('dedupes usage occurrences within their captured Account, never across requester Accounts', async () => {
    const settings = accountSettingsParse({ usageQuotaNotificationsV1: { pace: true },
      attentionDeliveryPolicyV1: { channels: { badge: { enabled: false } } } });
    const notificationChannelCatalog = { status: 'ready' as const, revision: 1, diagnostics: [],
      channels: [NotificationChannelRecordV1Schema.parse({ v: 1, id: 'usage-account-dedupe', kind: 'expo_push',
        topics: { connectedServiceUsage: true } })] };
    const event = { topic: 'connected_service_usage' as const, kind: 'pace' as const, serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'same-profile', issueFingerprint: 'requester-account-dedupe-occurrence', evidence: {
        recordId: 'paug_v1_same-account', meterId: 'weekly', windowStartAtMs: 0, resetAtMs: 1000, windowDurationMs: 1000,
        observedAtMs: 600, previousObservedAtMs: 500, usedFraction: 0.7, elapsedFraction: 0.6, pace: 7 / 6,
        projectedResetUtilizationFraction: 7 / 6, qualification: 'confirmed' as const, sampleCount: 1 } };
    const delivered: string[] = [];
    const emit = (accountId: string, driftMs = 0) => dispatchActivityNotification({ settings, notificationChannelCatalog,
      pluginNotifications: null, event: driftMs ? { ...event, issueFingerprint: `clock-${driftMs}`,
        evidence: { ...event.evidence, windowStartAtMs: driftMs, resetAtMs: event.evidence.resetAtMs + driftMs } } : event, nowMs: () => 600,
      usageNoticeArtifactStore: { accountId, store: createAccountArtifactStore({
        credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null },
        getAccountEncryptionMode: async () => 'plain' }) },
      expoPushSender: { sendToAllDevicesAsync: async () => { delivered.push(accountId); return true; } } });
    await emit('usage-account-alice');
    await emit('usage-account-alice', 100);
    await emit('usage-account-bob', 100);
    expect(delivered).toEqual(['usage-account-alice', 'usage-account-bob']);
  });
  it('refuses an unsigned plugin effect when its Account retires even while its request remains current', async () => {
    const settings = accountSettingsParse({});
    const send = vi.fn(async (request: Parameters<PluginNotificationSenderBinding['send']>[0]) => ({ deliveryId: request.deliveryId, channelId: request.channelId,
      status: 'accepted' as const, evidence: 'provider' as const }));
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 4, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: 'notification-discovery-account',
      notificationChannelCatalog: { status: 'ready', revision: 9, diagnostics: [], channels: [] } });
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'digest', kind: 'plugin', title: 'Digest', configurable: true, defaultEnabled: true } }],
      activateChannel: async () => {}, readChannel: () => ({ occurrenceId: 'current',
        isCurrent: async () => { clearActiveAccountSettingsSnapshot(); return true; }, send }),
    });
    try {
      await expect(dispatchActivityNotification({ settings, pluginNotifications, isCurrent: () => true,
        event: { topic: 'notify_me', message: 'Private Account content' } }))
        .rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable', reason: 'scope-retired' });
      expect(send).not.toHaveBeenCalled();
    } finally { resetActiveAccountSettingsSnapshotForTests(); }
  });
  it('refuses an unsigned plugin effect when its Account retires during channel activation', async () => {
    const settings = accountSettingsParse({});
    const send = vi.fn(async (request: Parameters<PluginNotificationSenderBinding['send']>[0]) => ({
      deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted' as const, evidence: 'provider' as const,
    }));
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 4, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: 'notification-activation-account',
      notificationChannelCatalog: { status: 'ready', revision: 9, diagnostics: [], channels: [] } });
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'digest', kind: 'plugin', title: 'Digest', configurable: true, defaultEnabled: true } }],
      // Channel activation is an external plugin-runtime boundary; its binding
      // can remain current after the dispatching Account has retired.
      activateChannel: async () => { clearActiveAccountSettingsSnapshot(); },
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true, send }),
    });
    try {
      await expect(dispatchActivityNotification({ settings, pluginNotifications,
        event: { topic: 'notify_me', message: 'Private Account content' } }))
        .rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable', reason: 'scope-retired' });
      expect(send).not.toHaveBeenCalled();
    } finally { resetActiveAccountSettingsSnapshotForTests(); }
  });
  it('preserves typed Account retirement refusal between acknowledged push channels', async () => {
    const settings = accountSettingsParse({});
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 4, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: 'notification-between-push-channels-account',
      notificationChannelCatalog: { status: 'ready', revision: 9, diagnostics: [], channels: ['first', 'second'].map(id =>
        NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'expo_push', id, topics: {} })) } });
    // The device delivery boundary acknowledges the first channel, then retires
    // the captured Account. No internal dispatcher/currentness owner is mocked.
    const sendToAllDevicesAsync = vi.fn(async () => { clearActiveAccountSettingsSnapshot(); return true; });
    try {
      await expect(dispatchActivityNotification({ settings, pluginNotifications: null,
        event: { topic: 'notify_me', message: 'Private Account content' }, expoPushSender: { sendToAllDevicesAsync } }))
        .rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable', reason: 'scope-retired' });
      expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1);
    } finally { resetActiveAccountSettingsSnapshotForTests(); }
  });
  it('preserves typed Account retirement refusal during unsigned webhook DNS admission', async () => {
    const settings = accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, channels: { webhook: { enabled: true } } } });
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 4, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: 'notification-webhook-dns-account',
      notificationChannelCatalog: { status: 'ready', revision: 9, diagnostics: [], channels: [NotificationChannelRecordV1Schema.parse({
        v: 1, kind: 'webhook', id: 'unsigned-dns-channel', topics: {}, url: 'https://receiver.example/hook', signingSecretRef: null,
      })] } });
    // DNS and the socket are genuine boundaries; the dispatcher, destination
    // admission and captured Account lifetime guard remain real.
    const resolveAddresses = vi.fn(async () => { clearActiveAccountSettingsSnapshot(); return ['93.184.216.34']; });
    const openPinnedStream = vi.fn(async (): Promise<PinnedHttpStreamResponse> => { throw new Error('Retired Account reached socket'); });
    try {
      await expect(dispatchActivityNotification({ settings, pluginNotifications: null,
        event: { topic: 'notify_me', message: 'Private Account content' }, webhookNetwork: { resolveAddresses, openPinnedStream } }))
        .rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable', reason: 'scope-retired' });
      expect(resolveAddresses).toHaveBeenCalled();
      expect(openPinnedStream).not.toHaveBeenCalled();
    } finally { resetActiveAccountSettingsSnapshotForTests(); }
  });
  it('refuses an unavailable catalog without substituting push or an empty picker', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => true);
    const params = { settings: accountSettingsParse({}), notificationChannelCatalog: {
      status: 'unavailable' as const, reason: 'authority-not-confirmed' as const,
    }, pluginNotifications: null, expoPushSender: { sendToAllDevicesAsync } };
    await expect(dispatchActivityNotificationAsync({ ...params, event: { topic: 'notify_me', message: 'ready' } }))
      .rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable', reason: 'authority-not-confirmed' });
    await expect(listActivityNotificationChannels(params))
      .rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable' });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('preserves an authoritative empty catalog even with registered push tokens', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => true);
    const params = { settings: accountSettingsParse({ notificationsSettingsV1: { pushEnabled: true },
      attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: true } } },
      notificationChannelsV1: [{ kind: 'expo_push', id: 'builtin:expo_push' }],
    }), notificationChannelCatalog: {
      status: 'ready' as const, channels: [], revision: 3, diagnostics: [],
    }, pluginNotifications: null, expoPushSender: { sendToAllDevicesAsync },
      pushTokenReader: { fetchPushTokens: async () => [{ id: 'device', token: 'ExponentPushToken[test]', createdAt: 1, updatedAt: 1 }] } };
    await expect(dispatchActivityNotificationAsync({ ...params, event: { topic: 'notify_me', message: 'ready' } }))
      .resolves.toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    // A retained Workflow selection and enabled legacy preferences cannot
    // recreate membership in an authoritative empty destination.
    await expect(dispatchActivityNotificationAsync({ ...params, channels: ['builtin:expo_push'],
      event: { topic: 'notify_me', message: 'retained selection' } }))
      .resolves.toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    await expect(listActivityNotificationChannels(params)).resolves.toEqual([]);
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('delivers the restored built-in push choices without re-enabling a custom channel', async () => {
    const historicalRaw = applyNotificationChannelPreferencePatchToRawSettings({}, {
      enabled: true, topics: { ready: true, permissionRequest: true },
      readyIncludeMessageText: true, requestIncludeMessageText: true,
    });
    const builtin = NotificationChannelRecordV1Schema.parse({ v: 1, topics: {}, kind: 'expo_push', id: 'builtin:expo_push' });
    const webhook = NotificationChannelRecordV1Schema.parse({
      v: 1, topics: {}, kind: 'webhook', id: 'personal-hook', url: 'https://hooks.example.test/receive', signingSecretRef: null, enabled: false,
    });
    const edited = prepareAccountNotificationChannelAction(ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush,
      { patch: { enabled: false, topics: { ready: false, permissionRequest: false },
        readyIncludeMessageText: false, requestIncludeMessageText: false } }, [builtin, webhook], () => 'unused');
    if (edited.kind !== 'write' || !edited.preferences) throw new Error('Expected the settings update');
    const latestRaw = applyNotificationChannelPreferencePatchToRawSettings(historicalRaw, edited.preferences);
    const reopened = openNotificationChannelCatalogContentV1({ mode: 'plain', material: null,
      content: sealNotificationChannelCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }),
        mode: 'plain', material: null, record: edited.record }) });
    if (reopened.status !== 'opened') throw new Error('Expected a readable destination');
    const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string) => true);
    const dispatch = (raw: Record<string, unknown>, event: ActivityNotificationEvent) => dispatchActivityNotificationAsync({
      settings: accountSettingsParse(raw), notificationChannelCatalog: {
        status: 'ready', revision: 4, diagnostics: [], channels: reopened.record.channels,
      }, event, expoPushSender: { sendToAllDevicesAsync }, pluginNotifications: null, fetchSessionNotificationContext,
    });
    const ready = { topic: 'ready' as const, sessionId: 'restored-session', waitingForCommandLabel: 'Waiting for command', assistantPreviewText: 'Ready preview' };
    const request = { topic: 'permission_request' as const, sessionId: 'restored-session', toolName: 'Read',
      requestId: 'request', toolInput: { description: 'Read preview' } };
    await expect(dispatch(latestRaw, ready)).resolves.toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    await expect(dispatch(latestRaw, request)).resolves.toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    const restored = applyAccountSettingsHistoryRestoreV1(latestRaw, historicalRaw);
    if (restored.status !== 'applied') throw new Error(restored.status === 'invalid' ? restored.reason : 'Expected settings to change');
    await expect(dispatch(restored.raw, ready)).resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    await expect(dispatch(restored.raw, request)).resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync.mock.calls[0]?.[1]).toContain('Ready preview');
    expect(sendToAllDevicesAsync.mock.calls[1]?.[1]).toContain('Read');
  });

  it('keeps the built-in push off when opening released notification settings', async () => {
    const raw = { notificationsSettingsV1: { v: 1, pushEnabled: false, ready: true, permissionRequest: true,
      readyIncludeMessageText: true, requestIncludeMessageText: true },
    notificationChannelsV1: [{ v: 1, kind: 'expo_push', id: 'builtin:expo_push', enabled: false }] };
    const imported = prepareLegacyNotificationChannelCatalogV1({ accountId: 'legacy-notifications', settingsSecretsReadKeys: [], raw });
    if (imported.status !== 'ready') throw new Error('Expected a complete legacy source');
    const sendToAllDevicesAsync = vi.fn(async () => true);
    const dispatch = (settings: ReturnType<typeof accountSettingsParse>) => dispatchActivityNotificationAsync({
      settings, notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: imported.record.channels },
      pluginNotifications: null, expoPushSender: { sendToAllDevicesAsync }, fetchSessionNotificationContext,
      event: { topic: 'ready', sessionId: 'legacy-notifications-session', waitingForCommandLabel: 'Waiting for command' },
    });
    const before = accountSettingsParse(raw);
    const after = accountSettingsParse({ attentionDeliveryPolicyV1: before.attentionDeliveryPolicyV1 });
    await expect(dispatch(before)).resolves.toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    await expect(dispatch(after)).resolves.toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('changes Ready preview independently of quota preview', async () => {
    const builtin = NotificationChannelRecordV1Schema.parse({ v: 1, topics: {}, kind: 'expo_push', id: 'builtin:expo_push', readyIncludeMessageText: true });
    const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string) => true);
    const before = { attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { previewBehavior: 'include_preview' } } } };
    const after = applyNotificationChannelPreferencePatchToRawSettings(before, { readyIncludeMessageText: false });
    for (const raw of [before, after]) {
      const dispatch = (event: ActivityNotificationEvent) => dispatchActivityNotificationAsync({
        settings: accountSettingsParse(raw), notificationChannelCatalog: {
          status: 'ready', revision: 1, diagnostics: [], channels: [builtin],
        }, pluginNotifications: null, expoPushSender: { sendToAllDevicesAsync }, fetchSessionNotificationContext,
        dedupeWindowMs: 0, event,
      });
      await expect(dispatch({ topic: 'ready', sessionId: 'preview-session', waitingForCommandLabel: 'Waiting for command', assistantPreviewText: 'Ready preview' }))
        .resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
      await expect(dispatch({ topic: 'connected_service_quota_blocked', sessionId: 'preview-session',
        serviceId: 'openai-codex', serviceDisplayName: 'Provider example', issueFingerprint: 'preview-quota',
        groupId: 'main', profileId: 'primary', limitCategory: 'usage_limit' }))
        .resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    }
    const bodies = sendToAllDevicesAsync.mock.calls.map(([, body]) => body);
    expect(bodies[0]).toContain('Ready preview');
    expect(bodies[2]).not.toContain('Ready preview');
    expect(bodies[1]).toContain('Provider example');
    expect(bodies[3]).toBe(bodies[1]);
  });

  it('admits all selected signing references before delivering any channel', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => true);
    const catalog = { status: 'ready' as const, revision: 3, diagnostics: [], channels: [
      NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'expo_push', id: 'builtin:expo_push', topics: {} }),
      NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'webhook', id: 'unavailable-signer', topics: {},
        url: 'https://hooks.example.test/happier', signingSecretRef: 'happier:shared-secret:v1:missing' }),
    ] };
    await expect(dispatchActivityNotificationAsync({ settings: accountSettingsParse({ attentionDeliveryPolicyV1: {
      v: 1, channels: { webhook: { enabled: true } },
    } }), notificationChannelCatalog: catalog,
      savedSecretMaterializer: createSavedSecretMaterializerV1({ accountSettings: {}, settingsSecretsReadKeys: [], resources: [],
        resourceCatalogState: 'ready' }), expoPushSender: { sendToAllDevicesAsync }, pluginNotifications: null,
      event: { topic: 'notify_me', message: 'ready' },
    })).rejects.toMatchObject({ code: 'saved_secret_resolution_failed' });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('delivers the metric phone notification when a chosen webhook cannot sign', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => true);
    const onChannelNotReached = vi.fn();
    const settings = accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, channels: { webhook: { enabled: true } } } });
    const phone = NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'expo_push', id: 'builtin:expo_push', topics: {} });
    const webhook = NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'webhook', id: 'missing-signer',
      url: 'https://hooks.example.test/happier', signingSecretRef: 'happier:shared-secret:v1:missing', topics: {} });
    await expect(dispatchActivityNotification({
      settings, notificationChannelCatalog: { status: 'ready', revision: 1, channels: [phone, webhook], diagnostics: [] },
      savedSecretMaterializer: createSavedSecretMaterializerV1({ accountSettings: {}, settingsSecretsReadKeys: [], resources: [],
        resourceCatalogState: 'ready' }),
      expoPushSender: { sendToAllDevicesAsync }, pluginNotifications: null, onChannelNotReached,
      event: { topic: 'notify_me', message: 'A new reading' }, channels: [webhook.id, phone.id],
    }, 'continue')).resolves.toEqual({ attemptedChannels: 2, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync).toHaveBeenCalledOnce();
    expect(onChannelNotReached).toHaveBeenCalledWith(webhook.id, 'saved_secret_resolution_failed');
  });

  it('refuses partial channel inventory instead of delivering its valid neighbors', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => true);
    await expect(dispatchActivityNotificationAsync({ settings: accountSettingsParse({}), pluginNotifications: null,
      notificationChannelCatalog: { status: 'partial', revision: 3, channels: [NotificationChannelRecordV1Schema.parse({
        v: 1, kind: 'expo_push', id: 'builtin:expo_push', topics: {},
      })], diagnostics: [{ channelId: 'broken-hook', reason: 'invalid-stored-content' }] },
      expoPushSender: { sendToAllDevicesAsync }, event: { topic: 'notify_me', message: 'ready' },
    })).rejects.toMatchObject({ code: 'notification_channel_catalog_unavailable' });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });
  it('delivers each newly committed review hold in one Run without a time veto', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => true);
    const settings = accountSettingsParse({});
    const notify = createWorkflowRunReviewEntryNotificationHandler({
      getSettingsSnapshot: () => ({ settings, ...notificationCatalogFixture(settings) }),
      expoPushSender: { sendToAllDevicesAsync },
    });
    // Each callback denotes a different post-commit invocation hold; the producer
    // owns replay admission, so Activity must not conflate them by Run/update kind.
    const first = { invocationId: 'first', attempt: '0' };
    const second = { invocationId: 'second', attempt: '1' };
    await notify({ runId: 'two-review-holds', review: first });
    await notify({ runId: 'two-review-holds', review: second });
    expect(sendToAllDevicesAsync.mock.calls).toHaveLength(2);
    expect(sendToAllDevicesAsync).toHaveBeenLastCalledWith(expect.any(String), expect.any(String),
      expect.objectContaining({ runId: 'two-review-holds', updateKind: 'review_required', review: second }), expect.anything());
  });

  it('marks push unavailable until a token is registered and preserves configured webhook availability in quiet hours', async () => {
    const settings = accountSettingsParse({ notificationChannelsV1: [
      { id: 'configured-hook', kind: 'webhook', enabled: true, url: 'https://hooks.example.test/happier' },
      { id: 'disabled-hook', kind: 'webhook', enabled: false, url: 'https://hooks.example.test/happier' },
    ], attentionDeliveryPolicyV1: { v: 1,
      quietHours: { enabled: true, timezone: 'UTC', windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }] },
    } });
    expect(await listActivityNotificationChannels({ settings, pluginNotifications: null,
      pushTokenReader: { fetchPushTokens: async () => [] },
    })).toEqual([
      { value: 'builtin:expo_push', label: 'Push notifications', disabled: true },
      { value: 'configured-hook', label: 'configured-hook', disabled: false },
      { value: 'disabled-hook', label: 'disabled-hook', disabled: true },
    ]);
    expect((await listActivityNotificationChannels({ settings, pluginNotifications: null,
      pushTokenReader: { fetchPushTokens: async () => [{ id: 'device', token: 'ExponentPushToken[test]', createdAt: 1, updatedAt: 1 }] },
    }))[0]).toMatchObject({ value: 'builtin:expo_push', disabled: false });
  });

  it('projects disabled Notify me policy through the same channel owner, including real plugin channels', async () => {
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'digest', kind: 'plugin', title: 'Digest', configurable: true, defaultEnabled: true } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
        send: async (request) => ({ deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted', evidence: 'provider' }) }),
    });
    const read = (enabled: boolean) => listActivityNotificationChannels({ pluginNotifications,
      settings: accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, events: { notify_me: { enabled } } } }),
      pushTokenReader: { fetchPushTokens: async () => [] },
    });
    expect((await read(false)).every((channel) => channel.disabled)).toBe(true);
    expect((await read(true)).some((channel) => channel.value !== 'builtin:expo_push' && !channel.disabled)).toBe(true);
  });

  it('restricts Notify me channels, hides the text on push only and suppresses request replays', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1 }, notificationChannelsV1: [{
      id: 'notify-hook', kind: 'webhook', enabled: true, url: 'https://hooks.example.test/happier',
    }] });
    const params = {
      settings, expoPushSender: { sendToAllDevicesAsync }, webhookNetwork,
      nowMs: () => 50_000,
      event: { topic: 'notify_me' as const, title: 'Digest', message: 'Private summary', actionRequestId: 'notify-replay-1',
        open: { kind: 'workflow_run' as const, runId: 'run-1' } },
      channels: ['builtin:expo_push'],
    };
    expect(await dispatchActivityNotificationAsync(params)).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync).toHaveBeenCalledWith('You have a new notification', '', expect.objectContaining({ runId: 'run-1' }), expect.anything());
    expect(webhookRequests).toHaveLength(0);
    expect(await dispatchActivityNotificationAsync(params)).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(await dispatchActivityNotificationAsync({ ...params, channels: ['removed-channel'], event: { ...params.event, actionRequestId: 'removed-id' } }))
      .toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(await dispatchActivityNotificationAsync({ ...params, channels: undefined, event: { ...params.event, actionRequestId: 'all-id' } }))
      .toEqual({ attemptedChannels: 2, deliveredChannels: 2 });
    const webhook = webhookRequestBody(webhookRequests[0]);
    expect(webhook.navigation).toEqual({ runId: 'run-1' });
    expect(webhook.content).toEqual({ title: 'Digest', body: 'Private summary' });
  });

  it('suppresses Notify me in quiet hours and never discloses previews under status-only policy', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const event = { topic: 'notify_me' as const, title: 'Private title', message: 'Private message' };
    expect(await dispatchActivityNotificationAsync({
      settings: accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, events: { notify_me: { enabled: false } } } }),
      event, expoPushSender: { sendToAllDevicesAsync },
    })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(await dispatchActivityNotificationAsync({
      settings: accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, privacy: { defaultPreviewBehavior: 'status_only' } } }),
      event, expoPushSender: { sendToAllDevicesAsync },
    })).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(JSON.stringify(sendToAllDevicesAsync.mock.calls)).not.toContain('Private');
    expect(await dispatchActivityNotificationAsync({
      settings: accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1,
        quietHours: { enabled: true, timezone: 'UTC', windows: [{ startLocalTime: '00:00', endLocalTime: '01:00' }] },
        events: { notify_me: { quietHoursBehavior: 'suppress' } },
      }, notificationChannelsV1: [{ id: 'quiet-hook', kind: 'webhook', enabled: true, url: 'https://hooks.example.test/happier' }] }),
      event, channels: ['quiet-hook'], webhookNetwork, nowMs: () => 50_000,
    })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(webhookRequests).toHaveLength(0);
  });

  it('activates a destination-backed plugin only when a delivery selects its destination', async () => {
    const activation = vi.fn(async () => {});
    const delivered: unknown[] = [];
    const pluginNotifications = createStablePluginNotificationsOwner({
      categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'alerts', kind: 'plugin', title: 'Alerts', configurable: true, defaultEnabled: true,
          metadata: { destinationSetup: { pluginId: 'acme.delivery', localId: 'setup' } } } }],
      activateChannel: activation,
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
        send: async request => {
          delivered.push(request.destination);
          return { deliveryId: request.deliveryId, channelId: request.channelId,
            status: 'accepted', evidence: 'provider' };
        } }),
    });
    const params = {
      settings: accountSettingsParse({ notificationChannelsV1: [] }),
      pluginNotifications,
      event: { topic: 'workflow_run_update' as const, updateKind: 'completed' as const, runId: 'destination-test-run' },
    };
    expect(await dispatchActivityNotificationAsync(params)).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(activation).not.toHaveBeenCalled();
    const destination = { connectionId: 'connection', endpoint: { kind: 'provider', externalId: 'alerts' } };
    expect(await dispatchActivityNotificationAsync({ ...params,
      channelDestinations: [{ channelId: 'acme.delivery/alerts', destination }],
    })).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(activation).toHaveBeenCalledTimes(1);
    expect(delivered).toEqual([destination]);
  });

  it('delivers a restricted plugin channel through the real owner with policy-redacted content', async () => {
    const sent: unknown[] = [];
    const pluginNotifications = createStablePluginNotificationsOwner({
      categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'digest', kind: 'plugin', title: 'Digest', configurable: true, defaultEnabled: true } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
        send: async (request) => { sent.push(request); return { deliveryId: request.deliveryId,
          channelId: request.channelId, status: 'accepted', evidence: 'provider' }; } }),
    });
    const settings = accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1,
      privacy: { defaultPreviewBehavior: 'title_only' },
    } });
    const event = { topic: 'notify_me' as const, title: 'Digest', message: 'Private body' };
    expect(await dispatchActivityNotificationAsync({ settings, event,
      channels: ['acme.delivery/digest'], pluginNotifications,
    })).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sent).toEqual([expect.objectContaining({ title: 'Digest', body: '' })]);
    expect(JSON.stringify(sent)).not.toContain('Private body');
    expect(await dispatchActivityNotificationAsync({ settings, event,
      channels: ['removed-plugin/channel'], pluginNotifications,
    })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(await dispatchActivityNotificationAsync({ settings: accountSettingsParse({
      attentionDeliveryPolicyV1: { v: 1, events: { notify_me: { enabled: false } } },
    }), event, channels: ['acme.delivery/digest'], pluginNotifications,
    })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sent).toHaveLength(1);
  });

  it.each(['expo_push', 'local_notification'] as const)(
    'applies the declared %s policy to a contributed notification channel',
    async (kind) => {
      const sent: unknown[] = [];
      const pluginNotifications = createStablePluginNotificationsOwner({
        categories: [],
        channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
          definition: { id: 'declared-channel', kind, title: 'Declared channel', configurable: true, defaultEnabled: true } }],
        activateChannel: async () => {},
        readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true,
          send: async (request) => { sent.push(request); return { deliveryId: request.deliveryId,
            channelId: request.channelId, status: 'accepted', evidence: 'provider' }; } }),
      });
      const params = { event: { topic: 'notify_me' as const, message: 'Digest', actionRequestId: `declared-${kind}` },
        channels: ['acme.delivery/declared-channel'], pluginNotifications };
      expect(await dispatchActivityNotificationAsync({ ...params, settings: accountSettingsParse({
        attentionDeliveryPolicyV1: { v: 1, channels: { [kind]: { enabled: false }, plugin: { enabled: true } } },
      }) })).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
      expect(sent).toHaveLength(0);
      expect(await dispatchActivityNotificationAsync({ ...params, settings: accountSettingsParse({
        attentionDeliveryPolicyV1: { v: 1, channels: { [kind]: { enabled: true }, plugin: { enabled: false } } },
      }) })).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
      expect(sent).toEqual([expect.objectContaining({ title: 'You have a new notification', body: '' })]);
    },
  );
  // `fetch` stays stubbed as a guard: webhook delivery must go through the
  // pinned transport, so any call here is a regression back to unpinned dispatch.
  const fetchSpy = vi.fn();
  const webhookRequests: PinnedHttpStreamRequest[] = [];
  const webhookNetwork = {
    resolveAddresses: async () => ['93.184.216.34'],
    openPinnedStream: async (request: PinnedHttpStreamRequest): Promise<PinnedHttpStreamResponse> => {
      webhookRequests.push(request);
      return Object.freeze({
        status: 202,
        headers: {},
        contentLength: 0,
        read: async () => null,
        cancel: () => undefined,
      });
    },
  };

  function webhookRequestBody(request: PinnedHttpStreamRequest | undefined): Record<string, unknown> {
    return JSON.parse(Buffer.from(request?.body ?? new Uint8Array()).toString('utf8'));
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchSpy);
    vi.mocked(logger.debug).mockReset();
    vi.mocked(logger.infoFile).mockReset();
    fetchSpy.mockReset();
    webhookRequests.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies current Session candidacy before Expo, Live Activity and webhook delivery', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => true as const);
    const allowed = await fetchSessionNotificationContext('session-candidacy');
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: { v: 1, liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' } },
      notificationChannelsV1: [{
        v: 1, id: 'candidacy-hook', kind: 'webhook', enabled: true,
        url: 'https://hooks.example.test/happier', topics: { ready: true },
      }],
    });
    const dispatch = (context: RawSessionRecord | null, readerAvailable = true) => dispatchActivityNotificationAsync({
      settings, webhookNetwork, expoPushSender: { sendToAllDevicesAsync },
      liveActivityRemoteSender: { serverId: 'home', sendLiveActivityRemoteUpdateAsync },
      fetchSessionNotificationContext: readerAvailable ? async () => context : undefined,
      event: { topic: 'ready', sessionId: allowed.id, waitingForCommandLabel: 'Agent' },
    });
    const contexts = [
      null,
      { ...allowed, id: 'another-session' },
      { ...allowed, archivedAt: 1 },
      { ...allowed, viewer: undefined },
      { ...allowed, effectiveAccess: { ...allowed.effectiveAccess, capabilities: { ...allowed.effectiveAccess.capabilities, readTranscript: false } } },
      { ...allowed, viewer: { ...allowed.viewer!, follow: { follows: false, notificationLevel: 'none' as const } } },
    ];
    for (const context of contexts) {
      expect(await dispatch(context)).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    }
    expect(await dispatch(allowed, false)).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(sendLiveActivityRemoteUpdateAsync).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(0);
    expect(await dispatch(allowed)).toEqual({ attemptedChannels: 3, deliveredChannels: 3 });
    expect(sendToAllDevicesAsync).toHaveBeenCalledOnce();
    expect(sendLiveActivityRemoteUpdateAsync).toHaveBeenCalledOnce();
    expect(webhookRequests).toHaveLength(1);
  });

  it('uses the connected-service account policy for credential health notifications', () => {
    expect(resolveActivityNotificationPolicyEvent({
      topic: 'connected_service_credential_health',
      sessionId: 'session-credential-policy',
      serviceId: 'openai-codex',
      profileId: 'work',
      status: 'reconnect_required',
    })).toBe('connected_service_account_switch');
  });

  it('requires both an opt-in preview policy and permission request text for webhook details', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: { privacy: { surfaces: { webhook: 'include_preview' } } },
      notificationChannelsV1: [true, false, undefined].map((include, index) => ({
        v: 1, id: `hook-${index}`, kind: 'webhook', enabled: true,
        url: 'https://hooks.example.test/happier', requestIncludeMessageText: include,
        topics: { permissionRequest: true },
      })),
    });
    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], settings, webhookNetwork, expoPushSender: { sendToAllDevicesAsync }, event: {
      topic: 'permission_request', sessionId: 's1', requestId: 'p1', toolName: 'Bash',
      toolInput: { command: 'git diff -- apps/cli/src/main.ts', justification: 'Review the complete patch' },
    } });
    const payloads = webhookRequests.map((request) => JSON.parse(Buffer.from(request.body ?? new Uint8Array()).toString('utf8')));
    expect(payloads).toHaveLength(3);
    expect(JSON.stringify(sendToAllDevicesAsync.mock.calls)).not.toContain('git diff');
    expect(JSON.stringify(sendToAllDevicesAsync.mock.calls)).not.toContain('Review the complete patch');
    expect(payloads[0].content.body).toContain('git diff -- apps/cli/src/main.ts');
    expect(payloads[0].request.toolDetails).toContain('Review the complete patch');
    expect(payloads[1].content.body).not.toContain('git diff');
    expect(payloads[1].request.toolDetails).toBeNull();
    expect(payloads[2].request.toolDetails).toBeNull();
    expect(payloads[2].content.body).not.toContain('git diff');
  });

  it('falls back to the builtin expo push channel when explicit channels are missing', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      notificationsSettingsV1: {
        v: 1,
        pushEnabled: true,
        ready: true,
        readyIncludeMessageText: true,
        permissionRequest: true,
        userActionRequest: true,
        foregroundBehavior: 'full',
      },
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-1',
        sessionTitle: 'Review branch',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'The branch is ready to review.',
      },
    });

    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
      'Review branch',
      'The branch is ready to review.',
      { sessionId: 'session-1' },
      expect.objectContaining({ sound: 'happier_soft.wav', priority: 'high', androidSoundId: 'soft' }),
    );
    expect(webhookRequests).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([undefined, 'session-reset'])('delivers automatic reset receipts without inventing a session (%s)', async (sessionId) => {
    const sendToAllDevicesAsync = vi.fn<ExpoPushActivityNotificationSender['sendToAllDevicesAsync']>().mockResolvedValue(true);
    const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => true as const);
    const event = {
      topic: 'connected_service_quota_recovered' as const,
      recoveryReason: 'automatic_quota_reset' as const,
      sessionId,
      serviceId: 'acme.accounts/work',
      serviceDisplayName: 'Work account',
      groupId: 'team',
      profileId: 'primary',
      issueFingerprint: `reset-receipt-${sessionId ?? 'startup'}`,
    };
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: { expo_push: { enabled: true } },
        liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns', defaultStaleAfterSeconds: 900 },
      },
      notificationChannelsV1: [{
        v: 1, id: 'reset-webhook', kind: 'webhook', enabled: true,
        url: 'https://hooks.example.test/happier',
        topics: { ready: false, permissionRequest: false, userActionRequest: false, connectedServiceQuotaRecovered: true },
        readyIncludeMessageText: false,
      }],
    });
    const dispatch = () => dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings, event, webhookNetwork, expoPushSender: { sendToAllDevicesAsync }, nowMs: () => 100_000,
      liveActivityRemoteSender: { serverId: 'server-reset', sendLiveActivityRemoteUpdateAsync },
    });

    const result = await dispatch();
    expect(result, JSON.stringify(vi.mocked(logger.debug).mock.calls)).toEqual({ attemptedChannels: sessionId ? 3 : 2, deliveredChannels: sessionId ? 3 : 2 });
    expect(sendToAllDevicesAsync.mock.calls[0]).toEqual([
      expect.stringContaining('reset credit used'),
      'Happier automatically used a reset credit.',
      expect.objectContaining({ recoveryReason: 'automatic_quota_reset', issueFingerprint: event.issueFingerprint }),
      expect.any(Object),
    ]);
    if (sessionId) expect(sendToAllDevicesAsync.mock.calls[0]?.[2]).toHaveProperty('sessionId', sessionId);
    else expect(sendToAllDevicesAsync.mock.calls[0]?.[2]).not.toHaveProperty('sessionId');
    expect(webhookRequestBody(webhookRequests[0])).toMatchObject({
      topic: 'connected_service_quota_recovered',
      content: { body: 'Happier automatically used a reset credit.' },
    });
    expect(webhookRequestBody(webhookRequests[0]).session).toEqual(sessionId ? { sessionId, title: null } : undefined);
    if (sessionId) {
      expect(sendLiveActivityRemoteUpdateAsync.mock.calls[0]?.[0].activityKey.sessionId).toBe(sessionId);
    } else {
      expect(sendLiveActivityRemoteUpdateAsync).not.toHaveBeenCalled();
    }
    expect(await dispatch()).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
  });

  it('dispatches connected-service account switch notifications with routing identities and private quota context omitted', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({}),
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'connected_service_account_switch',
        sessionId: 'session-switch',
        sessionTitle: 'Review branch',
        serviceId: 'openai-codex',
        serviceDisplayName: 'OpenAI',
        groupId: 'main',
        fromProfileId: 'primary',
        toProfileId: 'backup',
        fromProfileLabel: 'main@example.test',
        toProfileLabel: 'backup@example.test',
        fromUsagePercent: 100,
        toUsagePercent: 20,
        reason: 'usage_limit',
        limitCategory: 'usage_limit',
        retryAfterMs: 60_000,
        quotaScope: 'account',
        providerLimitId: 'weekly',
        action: { kind: 'open_url', url: 'https://chatgpt.com/codex/settings/usage' },
      },
    });

    expect(result).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
      'Provider account switched',
      'Happier switched provider accounts.',
      {
        topic: 'connected_service_account_switch',
        sessionId: 'session-switch',
        serviceId: 'openai-codex',
        groupId: 'main',
        fromProfileId: 'primary',
        toProfileId: 'backup',
      },
      expect.objectContaining({ sound: 'happier_soft.wav', priority: 'high', androidSoundId: 'soft' }),
    );
  });

  it('dispatches connected-service credential health notifications without raw provider details', async () => {
    const sendToAllDevicesAsync = vi.fn(async (
      _title: string,
      _body: string,
      _data: Record<string, unknown>,
      _options?: unknown,
    ) => { return true; });

    const event = {
      topic: 'connected_service_credential_health',
      sessionId: 'session-credential',
      sessionTitle: 'Investigate auth',
      serviceId: 'openai-codex',
      serviceDisplayName: 'OpenAI',
      profileId: 'work',
      profileLabel: 'work@example.test',
      status: 'reconnect_required',
      reason: JSON.stringify({
        error: 'invalid_grant',
        refresh_token: 'secret-refresh-token',
        access_token: 'secret-access-token',
        authorization: 'Bearer secret-authorization-token',
      }),
      providerStatus: 400,
      providerErrorCode: [
        "Cannot find module '/private/node_modules/provider-adapter.js'",
        'Require stack:',
        '/private/app/node_modules/@happier-dev/provider/index.js',
        'OAuth error: invalid_grant',
      ].join('\n'),
      action: {
        kind: 'open_url',
        url: 'https://provider.example.test/reconnect?access_token=secret-url-token',
      },
    } satisfies ActivityNotificationEvent;
    const dispatch = (settings: ReturnType<typeof accountSettingsParse>) => dispatchActivityNotificationAsync({
      fetchSessionNotificationContext,
      settings,
      expoPushSender: { sendToAllDevicesAsync },
      event,
      dedupeWindowMs: 0,
    });
    const routingData = {
      topic: 'connected_service_credential_health',
      sessionId: 'session-credential',
      serviceId: 'openai-codex',
      profileId: 'work',
      status: 'reconnect_required',
    };
    await expect(dispatch(accountSettingsParse({}))).resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync.mock.calls[0]?.slice(0, 3)).toEqual([
      'Provider account needs reconnect',
      'A provider account needs to be reconnected.',
      routingData,
    ]);
    await expect(dispatch(accountSettingsParse({
      attentionDeliveryPolicyV1: { privacy: { surfaces: { expo_push: 'include_preview' } } },
    }))).resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(2);
    const [title, body, data] = sendToAllDevicesAsync.mock.calls[1] ?? [];
    expect(title).toBe('Investigate auth');
    expect(body).toContain('invalid_grant');
    const delivered = JSON.stringify({ body, data });
    expect(delivered).not.toContain('secret-refresh-token');
    expect(delivered).not.toContain('secret-access-token');
    expect(delivered).not.toContain('secret-authorization-token');
    expect(delivered).not.toContain('secret-url-token');
    expect(delivered).not.toContain('node_modules');
    expect(delivered).not.toContain('Require stack');
    expect(data).toEqual({
      ...routingData,
      serviceDisplayName: 'OpenAI',
      profileLabel: 'work@example.test',
      reason: 'invalid_grant',
      providerStatus: 400,
      providerErrorCode: 'invalid_grant',
      action: { kind: 'open_url', url: 'https://provider.example.test/reconnect' },
    });
  });

  it('retires expired dedupe records across topics while retaining a configured window', async () => {
    const start = Date.now() + 120_000;
    const expoPushSender = { sendToAllDevicesAsync: async () => true };
    const settings = accountSettingsParse({});
    const switchEvent = { topic: 'connected_service_account_switch' as const,
      sessionId: 'retention-switch', serviceId: 'openai-codex', groupId: 'retention-group',
      fromProfileId: 'primary', toProfileId: 'backup', reason: 'usage_limit' };
    const notifyEvent = { topic: 'notify_me' as const, title: 'Retention test', message: 'Ready',
      actionRequestId: 'retention-notify' };
    const notify = (event: ActivityNotificationEvent, elapsedMs: number, dedupeWindowMs?: number) =>
      dispatchActivityNotificationAsync({ event, expoPushSender, settings, fetchSessionNotificationContext,
        nowMs: () => start + elapsedMs, dedupeWindowMs });

    await expect(notify(switchEvent, 0, 180_000)).resolves.toMatchObject({ deliveredChannels: 1 });
    await expect(notify(notifyEvent, 0)).resolves.toMatchObject({ deliveredChannels: 1 });
    vi.mocked(logger.infoFile).mockClear();
    await expect(notify(switchEvent, 60_000, 180_000)).resolves.toMatchObject({ attemptedChannels: 0 });
    expect(logger.infoFile).toHaveBeenCalledWith('[activityNotifications] Expired dedupe records',
      expect.objectContaining({ evicted: expect.any(Number), retained: 1 }));
    await expect(notify(switchEvent, 179_999, 180_000)).resolves.toMatchObject({ attemptedChannels: 0 });
    await expect(notify(switchEvent, 180_000, 180_000)).resolves.toMatchObject({ deliveredChannels: 1 });
  });

  it('dedupes connected-service account switch notifications inside the dedupe window', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const event = {
      topic: 'connected_service_account_switch' as const,
      sessionId: 'session-switch',
      serviceId: 'openai-codex',
      groupId: 'dedupe-main',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'usage_limit',
    };

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({}),
      expoPushSender: { sendToAllDevicesAsync },
      nowMs: () => 1_000,
      dedupeWindowMs: 60_000,
      event,
    });
    const duplicate = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({}),
      expoPushSender: { sendToAllDevicesAsync },
      nowMs: () => 2_000,
      dedupeWindowMs: 60_000,
      event,
    });

    expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1);
    expect(duplicate).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
  });

  it('does not dedupe connected-service account switches with different reasons or target profiles', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const event = {
      topic: 'connected_service_account_switch' as const,
      sessionId: 'session-switch',
      serviceId: 'openai-codex',
      serviceDisplayName: 'OpenAI',
      groupId: 'dedupe-variant',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'usage_limit',
    };

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({}),
      expoPushSender: { sendToAllDevicesAsync },
      nowMs: () => 1_000,
      dedupeWindowMs: 60_000,
      event,
    });
    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({}),
      expoPushSender: { sendToAllDevicesAsync },
      nowMs: () => 2_000,
      dedupeWindowMs: 60_000,
      event: {
        ...event,
        fromProfileId: 'backup',
        toProfileId: 'tertiary',
        reason: 'soft_threshold',
      },
    });

    expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(2);
  });

  it('suppresses disabled connected-service account switch Expo push topics', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      notificationChannelsV1: [
        {
          v: 1,
          id: 'expo-primary',
          kind: 'expo_push',
          enabled: true,
          topics: {
            ready: true,
            permissionRequest: true,
            userActionRequest: true,
            connectedServiceAccountSwitch: false,
            connectedServiceQuotaBlocked: true,
            connectedServiceQuotaRecovered: true,
          },
        },
      ],
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      dedupeWindowMs: 0,
      event: {
        topic: 'connected_service_account_switch',
        sessionId: 'session-switch-disabled',
        serviceId: 'openai-codex',
        groupId: 'main',
        fromProfileId: 'primary',
        toProfileId: 'backup',
        reason: 'usage_limit',
      },
    });

    expect(result).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('dispatches connected-service quota blocked and recovered notifications', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({}),
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'connected_service_quota_blocked',
        sessionId: 'session-quota',
        serviceId: 'openai-codex',
        serviceDisplayName: 'OpenAI',
        issueFingerprint: 'issue-1',
        groupId: 'main',
        profileId: 'primary',
        limitCategory: 'usage_limit',
      },
    });
    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({}),
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'connected_service_quota_recovered',
        sessionId: 'session-quota',
        serviceId: 'openai-codex',
        serviceDisplayName: 'OpenAI',
        issueFingerprint: 'issue-1',
        groupId: 'main',
        profileId: 'primary',
        limitCategory: 'usage_limit',
      },
    });

    expect(sendToAllDevicesAsync).toHaveBeenNthCalledWith(
      1,
      'Provider quota blocked',
      'Waiting for provider quota availability.',
      { topic: 'connected_service_quota_blocked', issueFingerprint: 'issue-1', sessionId: 'session-quota',
        serviceId: 'openai-codex', groupId: 'main', profileId: 'primary' },
      expect.objectContaining({ sound: 'happier_soft.wav', priority: 'high', androidSoundId: 'soft' }),
    );
    expect(sendToAllDevicesAsync).toHaveBeenNthCalledWith(
      2,
      'Provider quota recovered',
      'Provider quota is available again.',
      { topic: 'connected_service_quota_recovered', issueFingerprint: 'issue-1', sessionId: 'session-quota',
        serviceId: 'openai-codex', groupId: 'main', profileId: 'primary' },
      expect.objectContaining({ sound: 'happier_soft.wav', priority: 'high', androidSoundId: 'soft' }),
    );
  });

  it('suppresses Expo push delivery during account quiet hours', async () => {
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
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      nowMs: () => Date.parse('2026-05-03T12:00:00.000Z'),
      event: {
        topic: 'ready',
        sessionId: 'session-quiet',
        sessionTitle: 'Review branch',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'The branch is ready to review.',
      },
    });

    expect(result).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps webhook delivery active during account quiet hours by default', async () => {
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
          url: 'https://hooks.example.test/happier',
          signingSecret: {
            _isSecretValue: true,
            value: 'webhook-secret',
          },
          topics: {
            ready: true,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: false,
        },
      ],
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      nowMs: () => Date.parse('2026-05-03T12:00:00.000Z'),
      event: {
        topic: 'ready',
        sessionId: 'session-webhook',
        sessionTitle: 'Deploy fix',
        waitingForCommandLabel: 'Gemini',
        assistantPreviewText: 'Deployment is complete.',
      },
    });

    expect(result).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('suppresses webhook delivery during quiet hours when policy opts in', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        quietHours: {
          enabled: true,
          timezone: 'UTC',
          windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }],
        },
        channels: {
          webhook: {
            quietHoursBehavior: 'suppress',
          },
        },
      },
      notificationChannelsV1: [
        {
          v: 1,
          id: 'webhook-primary',
          kind: 'webhook',
          enabled: true,
          url: 'https://hooks.example.test/happier',
          topics: {
            ready: true,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: false,
        },
      ],
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      nowMs: () => Date.parse('2026-05-03T12:00:00.000Z'),
      event: {
        topic: 'ready',
        sessionId: 'session-webhook-quiet',
        sessionTitle: 'Deploy fix',
        waitingForCommandLabel: 'Gemini',
        assistantPreviewText: 'Deployment is complete.',
      },
    });

    expect(result).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('suppresses policy-disabled Expo push channels even when legacy channel rows are enabled', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: {
          expo_push: { enabled: false },
        },
      },
      notificationChannelsV1: [
        {
          v: 1,
          id: 'expo-enabled',
          kind: 'expo_push',
          enabled: true,
          topics: {
            ready: true,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: true,
        },
      ],
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-disabled',
        sessionTitle: 'Review branch',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'The branch is ready to review.',
      },
    });

    expect(result).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('does not let an enabled policy revive a disabled Expo push entity', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: {
          expo_push: {
            enabled: true,
            events: {
              ready: { enabled: true },
            },
          },
        },
      },
      notificationChannelsV1: [
        {
          v: 1,
          id: 'expo-stale-disabled',
          kind: 'expo_push',
          enabled: false,
          topics: {
            ready: false,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: true,
        },
      ],
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-enabled',
        sessionTitle: 'Review branch',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'The branch is ready to review.',
      },
    });

    expect(result).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it('does not let an enabled push policy manufacture absent catalog membership', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: {
          expo_push: {
            enabled: true,
            events: {
              ready: { enabled: true },
            },
          },
        },
      },
      notificationChannelsV1: [],
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-policy-only',
        sessionTitle: 'Review branch',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'The branch is ready to review.',
      },
    });

    expect(result).toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
  });

  it.each(['status_only', 'title_only', 'include_preview'] as const)(
    'preserves the %s privacy decision across rich push and webhook content',
    async (previewBehavior) => {
      const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string, _data: Record<string, unknown>) => { return true; });
      const privateTitle = 'Private acquisition plan';
      const privatePreview = 'Private release review';
      const secret = 'fixture-secret-for-redaction';
      const previewWithSecret = `${privatePreview} {"access_token":"${secret}"}`;
      const settings = accountSettingsParse({
        attentionDeliveryPolicyV1: {
          v: 1,
          privacy: { defaultPreviewBehavior: previewBehavior },
          events: {
            permission_request: { previewBehavior },
            user_action_request: { previewBehavior },
          },
        },
        notificationChannelsV1: [{
          v: 1, id: 'privacy-push', kind: 'expo_push', enabled: true,
          readyIncludeMessageText: true, requestIncludeMessageText: true,
        }, {
          v: 1, id: 'privacy-hook', kind: 'webhook', enabled: true,
          url: 'https://hooks.example.test/happier',
          topics: { ready: true, permissionRequest: true, userActionRequest: true },
          readyIncludeMessageText: true, requestIncludeMessageText: true,
        }],
      });
      const events: ActivityNotificationEvent[] = [
        { ...{ committedLocalId: 'ready-local-1', committedSequence: 42 },
          topic: 'ready', sessionId: 'privacy-session', sessionTitle: privateTitle,
          waitingForCommandLabel: 'Agent', assistantPreviewText: previewWithSecret },
        ...(['permission_request', 'user_action_request'] as const).map((topic) => ({
          topic, sessionId: 'privacy-session', sessionTitle: privateTitle,
          requestId: `${topic}-privacy`, turnId: 'original-turn', toolName: 'Bash', toolDetails: previewWithSecret,
          liveActivityRequest: { sinceMs: 180, turnStartedAtMs: null },
        })),
      ];
      for (const event of events) {
        await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [], settings, event, webhookNetwork, expoPushSender: { sendToAllDevicesAsync } });
      }
      expect(sendToAllDevicesAsync.mock.calls).toHaveLength(events.length);
      expect(sendToAllDevicesAsync.mock.calls[0]?.[2]).toMatchObject({
        activityEventLocalId: 'ready-local-1',
        activityEvent: { type: 'ready', sequenceDomain: 'session_transcript', messageSeq: 42 },
      });
      for (const [, , data] of sendToAllDevicesAsync.mock.calls.slice(1)) {
        expect(data).toMatchObject({ turnId: 'original-turn', requestCreatedAt: 180 });
      }
      expect(webhookRequests).toHaveLength(events.length);
      for (const output of [
        ...sendToAllDevicesAsync.mock.calls,
        ...webhookRequests.map(webhookRequestBody),
      ]) {
        const serialized = JSON.stringify(output);
        expect(serialized.includes(privateTitle)).toBe(previewBehavior !== 'status_only');
        expect(serialized.includes(privatePreview)).toBe(previewBehavior === 'include_preview');
        expect(serialized).not.toContain(secret);
      }
    },
  );

  it('retains a surface status-only override for connected-service Session titles', async () => {
    const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string, _data: Record<string, unknown>) => { return true; });
    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings: accountSettingsParse({ attentionDeliveryPolicyV1: {
        v: 1, privacy: { surfaces: { expo_push: 'status_only' } },
      } }),
      dedupeWindowMs: 0,
      expoPushSender: { sendToAllDevicesAsync },
      event: { topic: 'connected_service_account_switch', sessionId: 'privacy-session',
        sessionTitle: 'Private acquisition plan', serviceId: 'service', groupId: 'pool',
        fromProfileId: 'first', toProfileId: 'second', reason: 'manual' },
    });
    expect(sendToAllDevicesAsync).toHaveBeenCalled();
    expect(JSON.stringify(sendToAllDevicesAsync.mock.calls)).not.toContain('Private acquisition plan');
  });

  it.each(['status_only', 'title_only', 'include_preview'] as const)(
    'applies %s to connected-service details while retaining routing identities', async (previewBehavior) => {
      const privateLabel = 'private-account@example.test';
      const privateDiagnostic = 'private-provider-diagnostic';
      const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string, _data: Record<string, unknown>) => { return true; });
      const settings = accountSettingsParse({
        attentionDeliveryPolicyV1: { v: 1, privacy: { defaultPreviewBehavior: previewBehavior } },
        notificationChannelsV1: [{
          v: 1, id: 'service-privacy', kind: 'webhook', enabled: true,
          url: 'https://hooks.example.test/happier',
          topics: { connectedServiceAccountSwitch: true, connectedServiceQuotaRecovered: true },
        }],
      });
      const common = { sessionId: 'service-session', sessionTitle: 'Private Session', serviceId: 'service', serviceDisplayName: privateLabel };
      const events: ActivityNotificationEvent[] = [
        { ...common, topic: 'connected_service_account_switch', groupId: 'pool-id',
          fromProfileId: 'first-id', toProfileId: 'second-id', fromProfileLabel: privateLabel,
          toProfileLabel: privateLabel, fromUsagePercent: 87, reason: 'manual' },
        { ...common, topic: 'connected_service_credential_health', profileId: 'profile-id',
          profileLabel: privateLabel, status: 'reconnect_required', reason: privateDiagnostic,
          providerErrorCode: privateDiagnostic },
        { ...common, topic: 'connected_service_quota_recovered', recoveryReason: 'automatic_quota_reset',
          profileId: 'profile-id', groupId: 'pool-id', issueFingerprint: 'issue-id' },
      ];
      for (const event of events) {
        await dispatchActivityNotificationAsync({ settings, event, dedupeWindowMs: 0,
          webhookNetwork, expoPushSender: { sendToAllDevicesAsync } });
      }
      expect(sendToAllDevicesAsync.mock.calls).toHaveLength(3);
      expect(webhookRequests).toHaveLength(3);
      for (const output of [...sendToAllDevicesAsync.mock.calls, ...webhookRequests.map(webhookRequestBody)]) {
        expect(JSON.stringify(output).includes(privateLabel)).toBe(previewBehavior === 'include_preview');
        if (previewBehavior === 'status_only') expect(JSON.stringify(output)).not.toContain('Private Session');
      }
      const calls = sendToAllDevicesAsync.mock.calls;
      expect(calls[0]?.[0].includes('Private Session')).toBe(previewBehavior !== 'status_only');
      expect(calls[0]?.[2]).toMatchObject({ sessionId: 'service-session', serviceId: 'service', groupId: 'pool-id', fromProfileId: 'first-id', toProfileId: 'second-id' });
      expect(calls[1]?.[2]).toMatchObject({ profileId: 'profile-id', status: 'reconnect_required' });
      expect(JSON.stringify(calls[1]).includes(privateDiagnostic)).toBe(previewBehavior === 'include_preview');
      expect(calls[2]?.[2]).toMatchObject({ profileId: 'profile-id', groupId: 'pool-id', issueFingerprint: 'issue-id', recoveryReason: 'automatic_quota_reset' });
      expect(calls[2]?.[1]).not.toContain('profile-id');
      expect(calls[2]?.[1]).not.toContain('pool-id');
    },
  );

  it('passes resolved silent sound options to Expo push senders', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        sounds: {
          defaultSoundId: 'none',
        },
      },
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-silent',
        sessionTitle: 'Review branch',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'The branch is ready to review.',
      },
    });

    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
      'Session',
      'Session is waiting for your command',
      { sessionId: 'session-silent' },
      expect.objectContaining({ sound: null, priority: 'high', androidSoundId: 'none' }),
    );
  });

  it('maps bundled policy sounds to Expo notification filenames and Android sound channels', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        sounds: {
          defaultSoundId: 'soft',
          eventSoundIds: {
            permission_request: 'urgent',
          },
        },
      },
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'permission_request',
        sessionId: 'session-sound',
        requestId: 'request-1',
        sessionTitle: 'Review branch',
        toolName: 'Bash',
        toolDetails: 'Run git status',
      },
    });

    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ sessionId: 'session-sound', kind: 'permission' }),
      expect.objectContaining({ sound: 'happier_urgent.wav', priority: 'high', androidSoundId: 'urgent' }),
    );
  });

  it('does not pass unsupported custom sound ids to Expo push senders', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        sounds: {
          defaultSoundId: 'custom:imported-tone',
        },
      },
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'permission_request',
        sessionId: 'session-custom-sound',
        sessionTitle: 'Review branch',
        requestId: 'request-custom-sound',
        toolName: 'Bash',
        toolDetails: 'Run git status',
      },
    });

    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
      'Session session-',
      'Agent asks for permission',
      expect.objectContaining({ sessionId: 'session-custom-sound', kind: 'permission' }),
      expect.objectContaining({ sound: 'happier_urgent.wav', priority: 'high', androidSoundId: 'urgent' }),
    );
  });

  it.each([true, false])('records the Live Activity channel independently of Expo when accepted is %s', async (accepted) => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => accepted ? true as const : { errorCode: 'not_accepted', retryable: false });
    const onChannelNotReached = vi.fn();
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        liveActivityRemoteUpdates: {
          enabled: true,
          preferredMode: 'direct_apns',
          defaultStaleAfterSeconds: 900,
        },
      },
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      onChannelNotReached,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      liveActivityRemoteSender: {
        serverId: 'server-a',
        sendLiveActivityRemoteUpdateAsync,
      },
      nowMs: () => Date.parse('2026-05-04T12:00:00.000Z'),
      event: {
        topic: 'ready',
        sessionId: 'session-live',
        sessionTitle: 'Review branch',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'The branch is ready to review.',
      },
    });

    expect(result).toEqual({ attemptedChannels: 2, deliveredChannels: accepted ? 2 : 1 });
    expect(onChannelNotReached.mock.calls).toEqual(accepted ? [] : [['live_activity', 'not_accepted']]);
    expect(sendToAllDevicesAsync).toHaveBeenCalledWith(
      'Session',
      'Session is waiting for your command',
      { sessionId: 'session-live' },
      expect.objectContaining({ sound: 'happier_soft.wav', priority: 'high', androidSoundId: 'soft' }),
    );
    expect(sendLiveActivityRemoteUpdateAsync).toHaveBeenCalledTimes(1);
    const request = sendLiveActivityRemoteUpdateAsync.mock.calls[0]?.[0];
    expect(LiveActivityRemoteUpdateRequestV1Schema.safeParse(request).success).toBe(true);
    expect(request).toMatchObject({
      v: 1,
      createdAt: Date.parse('2026-05-04T12:00:00.000Z'),
      transportMode: 'direct_apns',
      event: 'update',
      activityKey: {
        serverId: 'server-a',
        sessionId: 'session-live',
        activityName: 'HappierFocusLiveActivity',
      },
      contentState: {
        version: 1,
        generatedAt: Date.parse('2026-05-04T12:00:00.000Z'),
        staleAt: Date.parse('2026-05-04T12:15:00.000Z'),
        sessionId: 'session-live',
        title: '',
        titleKey: 'liveActivity.state',
        previewText: null,
        attentionState: 'unread',
      },
    });
    expect(request).not.toHaveProperty('interruptiveAlert');
  });

  it('omits Live Activity preview text when policy allows title only', async () => {
    const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => true as const);
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: {
          expo_push: { enabled: false },
        },
        privacy: {
          defaultPreviewBehavior: 'include_preview',
          surfaces: {
            live_activity: 'title_only',
          },
        },
        liveActivityRemoteUpdates: {
          enabled: true,
          preferredMode: 'direct_apns',
        },
      },
    });

    const result = await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      liveActivityRemoteSender: {
        serverId: 'server-a',
        sendLiveActivityRemoteUpdateAsync,
      },
      nowMs: () => Date.parse('2026-05-04T12:00:00.000Z'),
      event: {
        topic: 'ready',
        sessionId: 'session-private',
        sessionTitle: 'Private project',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'secret transcript detail',
      },
    });

    expect(result).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    const request = sendLiveActivityRemoteUpdateAsync.mock.calls[0]?.[0];
    expect(request?.contentState?.previewText).toBeNull();
    expect(request?.contentState?.title).toBe('Private project');
    expect(JSON.stringify(request)).not.toContain('secret transcript detail');
  });

  it('filters title-only permission details from Live Activity state and alert intent', async () => {
    const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => true as const);
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: {
          expo_push: { enabled: false },
          live_activity: { events: { permission_request: { previewBehavior: 'title_only' } } },
        },
        privacy: {
          defaultPreviewBehavior: 'include_preview',
          surfaces: {
            live_activity: 'title_only',
          },
        },
        liveActivityRemoteUpdates: {
          enabled: true,
          preferredMode: 'direct_apns',
        },
      },
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      liveActivityRemoteSender: {
        serverId: 'server-a',
        sendLiveActivityRemoteUpdateAsync,
      },
      nowMs: () => Date.parse('2026-05-04T12:00:00.000Z'),
      event: {
        topic: 'permission_request',
        sessionId: 'session-private-permission',
        sessionTitle: 'Private project',
        requestId: 'permission-private',
        toolName: 'Bash',
        toolDetails: 'Run command containing private-token',
      },
    });

    const request = sendLiveActivityRemoteUpdateAsync.mock.calls[0]?.[0];
    expect(request?.contentState?.title).toBe('Private project');
    expect(request?.contentState?.subtitle).toBeNull();
    expect(request?.contentState?.previewText).toBeNull();
    expect(request?.contentState).toMatchObject({ statusText: null, attentionState: 'permission_required', ask: null });
    expect(request?.event === 'update' ? request.interruptiveAlert?.body : undefined).toBe('Permission required');
    expect(JSON.stringify(request)).not.toContain('Bash');
    expect(JSON.stringify(request)).not.toContain('private-token');
  });

  it('keeps quiet Live Activity freshness updates non-interruptive', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const sendLiveActivityRemoteUpdateAsync = vi.fn(async (_request: LiveActivityRemoteUpdateRequestV1) => true as const);
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: { live_activity: { events: { permission_request: { previewBehavior: 'include_preview' } } } },
        quietHours: {
          enabled: true,
          timezone: 'UTC',
          windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }],
        },
        liveActivityRemoteUpdates: {
          enabled: true,
          preferredMode: 'direct_apns',
          quietHoursBehavior: 'silent',
        },
      },
    });

    const delivery = { fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      liveActivityRemoteSender: {
        serverId: 'server-a',
        sendLiveActivityRemoteUpdateAsync,
      },
      nowMs: () => Date.parse('2026-05-04T12:00:00.000Z'),
    };
    const event = {
      topic: 'permission_request' as const,
      sessionId: 'session-quiet-live',
      sessionTitle: 'Production fix',
      requestId: 'permission-1',
      toolName: 'Bash',
      toolInput: { command: 'npm test && echo secret-token' },
    };
    const result = await dispatchActivityNotificationAsync({
      ...delivery,
      event,
    });

    expect(result).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    const request = sendLiveActivityRemoteUpdateAsync.mock.calls[0]?.[0];
    expect(request).not.toHaveProperty('interruptiveAlert');
    expect(request?.contentState?.attentionState).toBe('permission_required');
    expect(request?.contentState?.previewText).toContain('npm test && echo secret-token');

    const turnStartedAtMs = delivery.nowMs() - 500;
    const cleared = await dispatchActivityNotificationAsync({
      ...delivery,
      event: { ...event, liveActivityRequest: { cleared: true, turnStartedAtMs } },
    });
    expect(cleared).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(sendLiveActivityRemoteUpdateAsync).toHaveBeenCalledTimes(2);
    expect(sendLiveActivityRemoteUpdateAsync.mock.calls[1]?.[0]).toMatchObject({
      activityKey: request?.activityKey,
      contentState: { ask: null, previewText: null, turnStartedAtMs, work: { bucket: 'working', tone: 'neutral' } },
    });
  });

  it('dispatches only to enabled explicit channels', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: { expo_push: { enabled: true }, webhook: { enabled: true } },
        privacy: { defaultPreviewBehavior: 'status_only' },
      },
      notificationChannelsV1: [
        {
          v: 1,
          id: 'expo-disabled',
          kind: 'expo_push',
          enabled: false,
          topics: {
            ready: true,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: true,
        },
        {
          v: 1,
          id: 'webhook-primary',
          kind: 'webhook',
          enabled: true,
          url: 'https://hooks.example.test/happier',
          signingSecret: {
            _isSecretValue: true,
            value: 'webhook-secret',
          },
          topics: {
            ready: true,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: false,
        },
      ],
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-2',
        sessionTitle: 'Deploy fix',
        waitingForCommandLabel: 'Gemini',
        assistantPreviewText: 'Deployment is complete.',
      },
    });

    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(1);
    const request = webhookRequests[0];
    expect(request?.url).toBe('https://hooks.example.test/happier');
    expect(request?.method).toBe('POST');
    expect(request?.validatedAddresses).toEqual(['93.184.216.34']);
    expect(request?.headers).toMatchObject({
      'content-type': 'application/json',
      'x-happier-signature-256': expect.stringMatching(/^sha256=[a-f0-9]{64}$/),
    });
    const payload = webhookRequestBody(request);
    expect(payload.content).toEqual({
      title: 'Session',
      body: 'Session is waiting for your command',
    });
    expect(payload.session).toEqual({ sessionId: 'session-2', title: null });
    expect(JSON.stringify(payload)).not.toContain('Deployment is complete.');

    // Allowing previews globally cannot reopen this endpoint's retained
    // assistant-text restriction, while the finite policy admits its title.
    await dispatchActivityNotification({
      fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      ...notificationCatalogFixture(settings),
      settings: accountSettingsParse({ attentionDeliveryPolicyV1: {
        v: 1,
        channels: { expo_push: { enabled: true }, webhook: { enabled: true } },
        privacy: { defaultPreviewBehavior: 'include_preview' },
      } }),
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-2-preview',
        sessionTitle: 'Deploy fix',
        waitingForCommandLabel: 'Gemini',
        assistantPreviewText: 'Deployment is complete.',
      },
    });
    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(2);
    const previewAllowedPayload = webhookRequestBody(webhookRequests[1]);
    expect(previewAllowedPayload.content).toEqual({
      title: 'Deploy fix',
      body: 'Gemini is waiting for your command',
    });
    expect(previewAllowedPayload.session).toEqual({ sessionId: 'session-2-preview', title: 'Deploy fix' });
    expect(JSON.stringify(previewAllowedPayload)).not.toContain('Deployment is complete.');
  });

  it('omits request previews when the webhook explicitly disables them', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: { expo_push: { enabled: false }, webhook: { enabled: true } },
        events: { permission_request: { previewBehavior: 'include_preview' } },
        privacy: { defaultPreviewBehavior: 'include_preview' },
      },
      notificationChannelsV1: [
        {
          v: 1,
          id: 'webhook-primary',
          kind: 'webhook',
          enabled: true,
          url: 'https://hooks.example.test/happier',
          signingSecret: {
            _isSecretValue: true,
            value: 'webhook-secret',
          },
          topics: {
            ready: false,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: false,
          requestIncludeMessageText: false,
        },
      ],
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'permission_request',
        sessionId: 'session-3',
        sessionTitle: 'Fix prod issue',
        requestId: 'request-9',
        toolName: 'Bash',
        toolInput: { command: 'git status --short && echo secret-token' },
      },
    });

    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(1);
    const payload = webhookRequestBody(webhookRequests[0]);
    expect(webhookRequests[0]?.headers).toMatchObject({
      'content-type': 'application/json',
      'x-happier-signature-256': expect.stringMatching(/^sha256=[a-f0-9]{64}$/),
    });
    expect(payload.request).toMatchObject({
      requestId: 'request-9',
      kind: 'permission',
      toolName: 'Bash',
      toolDetails: null,
    });
    expect(JSON.stringify(payload)).not.toContain('secret-token');
  });

  it('decrypts encrypted webhook signing secrets when settings secret read keys are provided', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => { return true; });
    const settingsSecretsKey = deriveSettingsSecretsKeyV1(new Uint8Array(32).fill(7));
    const settings = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: { expo_push: { enabled: false }, webhook: { enabled: true } },
      },
      notificationChannelsV1: [
        {
          v: 1,
          id: 'webhook-primary',
          kind: 'webhook',
          enabled: true,
          url: 'https://hooks.example.test/happier',
          signingSecret: {
            _isSecretValue: true,
            encryptedValue: encryptSecretStringV1(
              'sealed-webhook-secret',
              settingsSecretsKey,
              (length) => new Uint8Array(length).fill(3),
            ),
          },
          topics: {
            ready: true,
            permissionRequest: true,
            userActionRequest: true,
          },
          readyIncludeMessageText: false,
        },
      ],
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      settingsSecretsReadKeys: [settingsSecretsKey],
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-4',
        sessionTitle: 'Ship release',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'Release branch is ready.',
      },
    });

    expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
    expect(webhookRequests).toHaveLength(1);
    expect(webhookRequests[0]?.headers).toMatchObject({
      'content-type': 'application/json',
      'x-happier-signature-256': expect.stringMatching(/^sha256=[a-f0-9]{64}$/),
    });
  });

  it('redacts transport error details before logging failed notification dispatches', async () => {
    const sendToAllDevicesAsync = vi.fn(async () => {
      throw {
        isAxiosError: true,
        name: 'AxiosError',
        message: 'Request failed with status code 401',
        config: {
          method: 'post',
          url: 'https://api.example.test/v1/push-tokens?token=query-secret',
          headers: { Authorization: 'Bearer authorization-secret' },
          data: { body: 'private notification body' },
        },
        response: { status: 401 },
      };
    });
    const settings = accountSettingsParse({
      notificationsSettingsV1: {
        v: 1,
        pushEnabled: true,
        ready: true,
        readyIncludeMessageText: true,
      },
    });

    await dispatchActivityNotificationAsync({ fetchSessionNotificationContext, readAccountSessionDeliveryMutedScopes: async () => [],
      settings,
      webhookNetwork,
      expoPushSender: { sendToAllDevicesAsync },
      event: {
        topic: 'ready',
        sessionId: 'session-log-redaction',
        sessionTitle: 'Private title',
        waitingForCommandLabel: 'Codex',
        assistantPreviewText: 'private notification body',
      },
    });

    expect(logger.debug).toHaveBeenCalledWith(
      '[activityNotifications] Failed to dispatch outbound notification',
      expect.objectContaining({
        name: 'AxiosError',
        status: 401,
        method: 'POST',
        url: 'https://api.example.test/v1/push-tokens',
      }),
    );
    const logged = JSON.stringify(vi.mocked(logger.debug).mock.calls);
    expect(logged).not.toContain('Authorization');
    expect(logged).not.toContain('authorization-secret');
    expect(logged).not.toContain('query-secret');
    expect(logged).not.toContain('private notification body');
  });
});
