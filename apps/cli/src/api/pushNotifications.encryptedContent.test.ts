import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import axios from 'axios';

import { PUSH_NOTIFICATION_CATEGORY_IDS, type LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';
import { openLiveActivityContentStateV1 } from '@happier-dev/protocol/activity/live/liveActivityEncryptedContent';
import { HAPPIER_FOCUS_LIVE_ACTIVITY_NAME } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { ACCOUNT_NOTICE_DATA_KEY_PURPOSE, deriveDataKeySelfWrappingKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1, openEncryptedPushContentV1 } from '@happier-dev/protocol/push/encryptedPushContentV1';
import { PushNotificationClient } from './pushNotifications';
import { protectLiveActivityRequest, protectPushContent, type PushContentKeys } from './pushContentProtection';
import { sendAgentRequestPushNotificationAsync } from '@/settings/notifications/permissionRequestPush';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { notificationSettingsFixture as accountSettingsParse, notificationCatalogFixture } from '@/notifications/activity/activityNotification.testkit';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

// A fixed switched-on setup: encrypted notifications ship with PQC activation.
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn(), infoFile: vi.fn() } }));

// Only Expo's network boundary is replaced; content building, protection and message assembly are real.
const sent = vi.hoisted(() => vi.fn(async (chunk: unknown[]) => chunk.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({
  __esModule: true,
  Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: unknown[]) { return [messages]; }
    sendPushNotificationsAsync = sent;
    async getPushNotificationReceiptsAsync() { return {}; }
  },
}));

const accountId = 'push-encryption-account';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const contentRoot = Uint8Array.from({ length: 32 }, (_, index) => 200 - index);

let requestCounter = 0;
it('shortens a large clear preview before handing it to the push sender', async () => {
  const command = 'cat > sample.txt <<\'END\'\n' + 'sample "🙂"\\line\n'.repeat(25_000) + 'END';
  const data = { sessionId: 's_large', requestId: 'request-large', accountId, registrationId: 'test-registration' };
  const result = await protectPushContent({
    title: 'Permission request',
    body: `Run command: ${command}`,
    data,
    keys: {},
    encryptedContentOnly: false,
    previewBehavior: 'include_preview',
    originalPresentation: { categoryId: PUSH_NOTIFICATION_CATEGORY_IDS.permissionRequestV1 },
    presentationFacts: () => ({}),
  });
  expect(result.title).toBe('Permission request');
  expect(result.data).toEqual(data);
  expect(result.body.startsWith("Run command: cat > sample.txt <<'END'")).toBe(true);
  expect(result.body.endsWith('…')).toBe(true);
  expect(result.body.isWellFormed()).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4096);
});

async function sendPermissionRequest(keys: PushContentKeys | undefined, encryptedContentOnly: boolean) {
  const requestId = `request-${++requestCounter}`;
  const sessionId = `s_${requestCounter}`;
  const settings = accountSettingsParse({
    notificationsSettingsV1: { requestIncludeMessageText: true },
    attentionDeliveryPolicyV1: {
      privacy: { encryptedContentOnly },
      channels: { expo_push: { events: { permission_request: { previewBehavior: 'include_preview' } } } },
    },
  });
  setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey({ token, encryption: null }), settings,
    settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
  const pushSender = new PushNotificationClient(token, keys ?? {}, 'https://owner-home.example.test');
  await sendAgentRequestPushNotificationAsync({
    pushSender, settings, sessionId, sessionTitle: 'Fix the login bug', requestId,
    toolName: 'Bash', toolDetails: 'rm -rf build', kind: 'permission',
  });
  expect(sent).toHaveBeenCalledTimes(1);
  return (sent.mock.calls[0]![0] as Array<Record<string, any>>)[0]!;
}

describe('PushNotificationClient encrypted notification content (PQC switched on)', () => {
  beforeEach(() => {
    sent.mockClear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_owner_home' } },
    }), { status: 200 })));
    resetActiveAccountSettingsSnapshotForTests();
    vi.spyOn(axios, 'delete').mockImplementation(vi.fn());
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).endsWith('/v2/account/session-delivery-mutes')) return { status: 200, data: { scopes: [] } };
      const sessionMatch = /\/v2\/sessions\/([^/?]+)/.exec(String(url));
      if (sessionMatch) return { status: 200, data: { session: createSessionNotificationContextFixture(sessionMatch[1]!) } };
      return { status: 200, data: { tokens: [{ id: '1', token: 'ExponentPushToken[a]' }] } };
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('shows generic text, keeps ids and actions in clear, and encrypts the content to the account-notice key', async () => {
    const message = await sendPermissionRequest({ encryption: { type: 'rotatedContent', contentRoot: new Uint8Array(contentRoot), recoveryLocator: new Uint8Array(32) } }, false);

    expect(message).toMatchObject({ title: 'Happier', body: 'A session needs permission.', mutableContent: true,
      categoryId: PUSH_NOTIFICATION_CATEGORY_IDS.permissionRequestV1 });
    expect(message.subtitle).toBeUndefined();
    expect(JSON.stringify(message)).not.toMatch(/login bug|rm -rf|Bash/);
    expect(message.data).toMatchObject({ sessionId: expect.stringMatching(/^s_/), requestId: expect.stringMatching(/^request-/), accountId });

    const { [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: sealed, serverUrl: _perToken, ...routing } = message.data;
    const opened = await openEncryptedPushContentV1({ sealed, routing,
      key: { kind: 'account_notice', selfWrappingKey: deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE) } });
    expect(opened).toMatchObject({ title: 'Fix the login bug', subtitle: 'Bash', previewBehavior: 'include_preview', data: { tool: 'Bash' } });
    expect(opened?.body).toContain('rm -rf build');
  });

  it('binds an ordinary encrypted push to the recipient Home registration before sealing', async () => {
    const dataKey = new Uint8Array(32).fill(7);
    const message = await sendPermissionRequest({ readSessionDataKey: () => new Uint8Array(dataKey) }, false);
    const { [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: sealed, ...routing } = message.data;
    const key = { kind: 'session' as const, dataKey };

    expect(await openEncryptedPushContentV1({ sealed, routing, key })).toMatchObject({ title: 'Fix the login bug' });
    expect(routing).toMatchObject({ accountId, registrationId: '1', homeServerIdentityId: 'srv_owner_home' });
    expect(await openEncryptedPushContentV1({
      sealed, routing: { ...routing, homeServerIdentityId: 'srv_other_home' }, key,
    })).toBeNull();
    expect(await openEncryptedPushContentV1({
      sealed, routing: { ...routing, registrationId: 'other-home-registration' }, key,
    })).toBeNull();
  });

  it('uses the Session data key when the sender has no content root', async () => {
    const dataKey = Uint8Array.from({ length: 32 }, () => 7);
    const message = await sendPermissionRequest({ readSessionDataKey: (sessionId) => sessionId.startsWith('s_') ? new Uint8Array(dataKey) : null }, true);

    expect(message.data[ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]).toMatchObject({ v: 1, key: 'session' });
    const { [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: sealed, serverUrl: _perToken, ...routing } = message.data;
    expect(await openEncryptedPushContentV1({ sealed, routing, key: { kind: 'session', dataKey } })).toMatchObject({ title: 'Fix the login bug' });
  });

  it('keeps content generic when a key is available but the Home identity cannot be authenticated', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    const message = await sendPermissionRequest({ readSessionDataKey: () => new Uint8Array(32).fill(7) }, false);

    expect(message).toMatchObject({ title: 'Happier', body: 'A session needs permission.' });
    expect(message.data).not.toHaveProperty(ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1);
    expect(JSON.stringify(message)).not.toContain('login bug');
  });

  it('seals a no-Session Account notice to each registered device independently', async () => {
    vi.mocked(axios.get).mockResolvedValue({ data: { tokens: [
      { id: 'a', token: 'ExponentPushToken[a]' }, { id: 'b', token: 'ExponentPushToken[b]' },
    ] } });
    const sender = new PushNotificationClient(token, { encryption: {
      type: 'rotatedContent', contentRoot: new Uint8Array(contentRoot), recoveryLocator: new Uint8Array(32),
    } }, 'https://owner-home.example.test');
    await sender.sendToAllDevicesAsync('Update complete', 'Ready to restart');
    const messages = sent.mock.calls[0]?.[0] as Array<{ data: Record<string, unknown> }>;
    expect(messages.map(({ data }) => data.registrationId)).toEqual(['a', 'b']);
    const key = { kind: 'account_notice' as const,
      selfWrappingKey: deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE) };
    for (const { data } of messages) {
      expect(data).not.toHaveProperty('sessionId');
      const sealed = data[ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1];
      expect(await openEncryptedPushContentV1({ sealed, routing: data, key })).toMatchObject({ title: 'Update complete' });
      expect(await openEncryptedPushContentV1({ sealed, routing: { ...data, registrationId: 'other' }, key })).toBeNull();
    }
  });

  it.each([
    { over: 'title', title: 'Fix "the" 🙂 login '.repeat(400), data: {}, sealed: true },
    { over: 'sealed details', title: 'Issue assigned', data: { note: 'x'.repeat(5_000) }, sealed: false },
  ])('still delivers a routable encrypted push when its $over exceeds the size limit', async ({ title, data, sealed }) => {
    const sender = new PushNotificationClient(token, { encryption: {
      type: 'rotatedContent', contentRoot: new Uint8Array(contentRoot), recoveryLocator: new Uint8Array(32),
    } }, 'https://owner-home.example.test');
    await sender.sendToAllDevicesAsync(title, 'Assigned to you', { topic: 'account_notice', artifactId: 'notice-1', ...data });

    const message = (sent.mock.calls[0]?.[0] as Array<Record<string, any>>)[0]!;
    expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThanOrEqual(4096);
    expect(message.title).toBe('Happier');
    expect(message.data.artifactId).toBe('notice-1');
    const envelope = message.data[ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1];
    expect(envelope !== undefined).toBe(sealed);
    if (!sealed) return;
    const opened = await openEncryptedPushContentV1({ sealed: envelope, routing: message.data, key: { kind: 'account_notice',
      selfWrappingKey: deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE) } });
    expect(opened?.title.startsWith('Fix "the" 🙂 login ')).toBe(true);
    expect(opened?.title.endsWith('…')).toBe(true);
    expect(opened?.title.isWellFormed()).toBe(true);
  });

  it('sends content it cannot encrypt as today by default', async () => {
    const asToday = await sendPermissionRequest(undefined, false);
    expect(asToday).toMatchObject({ title: 'Fix the login bug', subtitle: 'Bash' });
    expect(asToday.body).toContain('rm -rf build');
    expect(asToday).not.toHaveProperty('mutableContent');
  });

  it('sends that content as generic text when the Account only allows encrypted content', async () => {
    const generic = await sendPermissionRequest(undefined, true);
    expect(generic).toMatchObject({ title: 'Happier', body: 'A session needs permission.',
      categoryId: PUSH_NOTIFICATION_CATEGORY_IDS.permissionRequestV1 });
    expect(generic.subtitle).toBeUndefined();
    expect(generic.data).not.toHaveProperty(ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1);
    expect(JSON.stringify(generic)).not.toMatch(/login bug|rm -rf|Bash/);
  });
});

describe('Live Activity remote updates with encrypted notification content (PQC switched on)', () => {
  const nowMs = Date.now();
  const contentState = {
    version: 1, generatedAt: nowMs, staleAt: nowMs + 600_000, sessionId: 's_la', title: 'Fix the login bug', subtitle: 'Bash',
    previewText: 'rm -rf build', statusText: 'Permission required', attentionState: 'permission_required',
    defaultTarget: 'happier://session/s_la', sessionTarget: 'happier://session/s_la',
    overflowCount: null, totalAttentionCount: null, allowActionButtons: false,
  } as const;
  const request = {
    v: 1, requestId: 'la-request', createdAt: nowMs, transportMode: 'direct_apns', event: 'update',
    activityKey: { serverId: 'home', sessionId: 's_la', activityName: HAPPIER_FOCUS_LIVE_ACTIVITY_NAME },
    snapshotFingerprint: 'sha256:full', contentState,
    interruptiveAlert: { title: 'Fix the login bug', body: 'rm -rf build' },
  } satisfies LiveActivityRemoteUpdateRequestV1;
  const keys = { encryption: { type: 'rotatedContent', contentRoot: new Uint8Array(contentRoot), recoveryLocator: new Uint8Array(32) } } as const;

  async function protect(encryptedContentOnly: boolean, contentKeys: PushContentKeys = keys) {
    return await protectLiveActivityRequest({
      request: encryptedContentOnly ? { ...request, transportMode: 'background_wake_best_effort' } : request,
      encryptedContentOnly,
      keys: contentKeys,
    });
  }

  it('sends the update as today by default', async () => {
    expect(await protect(false)).toEqual(request);
  });

  it('protects the full state of a wake update and leaves a generic status', async () => {
    const sent = await protect(true);
    expect(sent.transportMode).toBe('background_wake_best_effort');
    expect(JSON.stringify(sent)).not.toMatch(/login bug|rm -rf|Bash|sha256:full/);
    if (sent.event !== 'update') throw new Error('Expected an update');
    const opened = await openLiveActivityContentStateV1({ ...sent, encryptedContentStateV1: sent.encryptedContentStateV1,
      selfWrappingKey: deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE) });
    expect(opened).toEqual(contentState);
  });

  it('sends a generic wake when the sender holds no content root', async () => {
    const sent = await protect(true, {});
    expect(sent.transportMode).toBe('background_wake_best_effort');
    expect(sent).not.toHaveProperty('encryptedContentStateV1');
    expect(JSON.stringify(sent)).not.toMatch(/login bug|rm -rf|Bash/);
  });
});
