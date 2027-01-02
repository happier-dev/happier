import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import {
  createActionExecutor, createWorkflowAccountRunActionOwner,
  normalizeActionsSettingsV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1, validateWorkflowDefinition,
  FeaturesResponseSchema, getWorkflowStarterExamplesV1, type ActionExecutorDeps,
} from '@happier-dev/protocol';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineRpcHandlers } from '@/api/machine/rpcHandlers';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '@/daemon/workflows/workflowCoordinator.testkit';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createStablePluginNotificationsOwner } from '@/plugins/runtime/invocation/services/notifications';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';

const boundary = vi.hoisted(() => ({ send: vi.fn(), get: vi.fn(), request: vi.fn() }));
// Expo and HTTP are genuine outward boundaries; the notification policy and
// Action host composition stay real.
vi.mock('expo-server-sdk', () => ({ Expo: class {
  chunkPushNotifications(messages: unknown[]) { return [messages]; }
  sendPushNotificationsAsync(messages: unknown[]) { return boundary.send(messages); }
  static isExpoPushToken() { return true; }
} }));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get: boundary.get, request: boundary.request } };
});

import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { createCliActionDeps } from './createCliActionDeps';
import { normalizeWorkflowActionThrownError } from './workflowActionExecutor';
import { createCliActionExecutor } from './createCliActionExecutor';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { dispatchMachineVitalsAlertNotificationAsync } from '@/daemon/vitals/alerts/dispatchMachineVitalsAlertNotification';
import { commitActiveNotificationChannelCatalog, commitActiveSavedSecretCatalog, getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogMutationV1Schema,
  NotificationChannelCatalogRecordV1Schema, NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import axios, { AxiosError } from 'axios';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { readArtifactMutationKind, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { bindAutomationWorkflowInputs } from '@/daemon/workflows/input';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { notificationSettingsFixture as accountSettingsParse, notificationCatalogFixture } from '@/notifications/activity/activityNotification.testkit';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { configuration } from '@/configuration';
import * as persistenceBoundary from '@/persistence';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { recordPresentUserApprovalV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import type { ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const accountToken = `e30.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
const systemFetch = globalThis.fetch;

function confirmedAccountInvocation(actionId: ActionId, input: unknown, accountId = 'account', machineId = 'notification-machine', directory?: string): ActionExecutorContext {
  const requestId = crypto.randomUUID();
  const target = { kind: 'machine' as const, machineId, ...(directory ? { project: { machineId, directory } } : {}) };
  const review = recordPresentUserApprovalV1({ actionId, input, requestId, requestSurface: 'ui', decidingAccountId: accountId });
  return { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId,
    serverId: 'notification-home', serverIdentityId: 'notification-home', actionRequestId: requestId, externalActionTarget: target,
    // This fixture starts at the receiving host with the Home's private admission carrier.
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted',
      binding: { accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'notification-home', actionId, requestId,
        machineId, installationId: 'notification-installation', target, requestEnvelopeDigest: 'a'.repeat(43) } }),
    presentUserConfirmation: { actionId, requestId, accountId, serverId: 'notification-home', target, inputDigest: review.inputDigest },
  };
}

function hostParams(settings = accountSettingsParse({}), workflowAction?: ActionExecutorDeps['workflowAction']) {
  if (getActiveAccountSettingsSnapshot()?.settings !== settings) {
    // This suite begins with an admitted Account row, not a Settings root
    // manufacturing membership at dispatch time.
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: accountToken }),
      notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
  }
  return {
    token: accountToken, credentials: { token: accountToken, encryption: null },
    sessionId: 'session-1', mode: 'plain' as const, ctx: null,
    actionsSettingsProvider: { getAccountSettings: () => settings,
      getActionsSettings: () => normalizeActionsSettingsV1(settings.actionsSettingsV1) },
    ...(workflowAction ? { workflowAction } : {}),
  };
}

function host(settings = accountSettingsParse({}), workflowAction?: ActionExecutorDeps['workflowAction']) {
  return createCliActionDeps(hostParams(settings, workflowAction));
}

/** A plain Home keeps Artifact mutations scoped to the token that arrived over HTTP. */
function keepNoticeArtifacts(tokens: Readonly<Record<string, string>>, refuseWrite = false) {
  const rows = new Map<string, { id: string; ownerAccountId: string } & Record<string, unknown>>();
  const get = boundary.get.getMockImplementation()!;
  const accountFor = (headers: Readonly<Record<string, unknown>> | undefined) =>
    Object.keys(tokens).find(id => headers?.Authorization === `Bearer ${tokens[id]}`);
  const rowFor = (id: string, accountId: string) => {
    const row = rows.get(id);
    return row?.ownerAccountId === accountId ? row : null;
  };
  boundary.get.mockImplementation(async (url: string, options: { headers?: Readonly<Record<string, unknown>> }) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (!pathname.startsWith('/v1/artifacts')) return get(url, options);
    const accountId = accountFor(options?.headers);
    if (!accountId) return { status: 401, data: { error: 'unauthorized' } };
    if (pathname === '/v1/artifacts') {
      return { status: 200, data: artifactListResponse(url, [...rows.values()].filter(row => row.ownerAccountId === accountId)) };
    }
    const row = rowFor(pathname.split('/')[3]!, accountId);
    return { status: row ? 200 : 404, data: row ?? { error: 'artifact_not_found' } };
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const { pathname } = new URL(url);
    const accountId = accountFor(options?.headers as Readonly<Record<string, unknown>> | undefined);
    if (!accountId) return { status: 401, data: { error: 'unauthorized' } };
    if (pathname === '/v1/artifacts/read') return artifactReadResponse(body, id => rowFor(id, accountId));
    if (pathname !== '/v1/artifacts') throw new Error(`Unexpected HTTP POST ${pathname}`);
    if (refuseWrite) return { status: 503, data: { error: 'storage_unavailable', message: 'PRIVATE_HOME_BODY' } };
    const mutation = readCarrierMutation(body);
    const id = String(mutation.id);
    if (rows.has(id)) return { status: 409, data: { error: 'conflict' } };
    const row = { ...mutation, ...readArtifactMutationKind(body, mutation), id, ownerAccountId: accountId, access: 'owner',
      publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    rows.set(id, row);
    return { status: 200, data: { ...row, created: true } };
  });
  onTestFinished(() => { post.mockRestore(); });
  return rows;
}

describe('CLI Notify me host composition', () => {
  beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    vi.clearAllMocks();
    boundary.send.mockResolvedValue([{ status: 'ok', id: 'push-ticket' }]);
    vi.stubGlobal('fetch', vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      return path === '/v1/features'
        ? Promise.resolve(Response.json(FeaturesResponseSchema.parse({ features: { workflows: { enabled: true } } })))
        : systemFetch(input, init);
    }));
    boundary.request.mockImplementation(async ({ url }: { url: string }) => {
      expect(new URL(url).pathname).toBe(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1);
      return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
    });
    boundary.get.mockImplementation(async (url: string) => ({ status: 200,
      data: new URL(url).pathname.startsWith('/v2/sessions/') ? { session: {
        ...createSessionNotificationContextFixture('session-1'), encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata()),
      } }
        : url.endsWith('/v1/account/encryption/currentness') ? createAccountEncryptionCurrentnessFixture()
        : url.endsWith('/v1/push-tokens')
          ? { tokens: [{ id: 'device-1', token: 'ExponentPushToken[test]', createdAt: 1, updatedAt: 1 }] }
          : { badgeCount: 0 } }));
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it('reports an explicit Notify failure when every attempted delivery fails', async () => {
    boundary.send.mockResolvedValue([{ status: 'error', message: 'PRIVATE_PROVIDER_BODY', details: { error: 'DeviceNotRegistered' } }]);
    const result = await host().notificationsNotifyMe?.({ message: 'PRIVATE_MESSAGE', channels: ['builtin:expo_push'] }, { surface: 'cli' });
    expect(result).toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
      details: { attemptedChannels: 1, deliveredChannels: 0 } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_');
  });

  it('requires private requester custody before a signed notification can use daemon destinations', async () => {
    const params = hostParams();
    const operations = createHostActionOperationRuntime({ machineId: 'notification-machine', resolveAccountId: async () => 'account' });
    const executor = createCliActionExecutorHarness(params, { runActionOperation: operations.runActionOperation }).executor;
    const input = { message: 'Ready', channels: ['builtin:expo_push'] };
    await expect(executor.execute('notifications.notify_me', input, { surface: 'cli', authority: 'present_user',
      presentUserConfirmation: { actionId: 'notifications.notify_me' } }))
      .resolves.toMatchObject({ ok: true, result: { deliveredChannels: 1 } });
    boundary.get.mockClear();
    boundary.send.mockClear();
    await expect(executor.execute('notifications.notify_me', { ...input, open: { kind: 'session', sessionId: 'session-1' } },
      confirmedAccountInvocation('notifications.notify_me', { ...input, open: { kind: 'session', sessionId: 'session-1' } })))
      .resolves.toMatchObject({ ok: false, errorCode: 'client_required' });
    expect(boundary.get).not.toHaveBeenCalled();
    expect(boundary.send).not.toHaveBeenCalled();
  });

  it.each(['explicit', 'default'] as const)('uses admitted requester custody for %s delivery', async destination => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const params = hostParams();
    const home = 'https://notification-requester.test';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
    const originalGet = boundary.get.getMockImplementation()!;
    boundary.get.mockImplementation(async (url: string, options: unknown) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'requester' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      return originalGet(url, options);
    });
    const rows = keepNoticeArtifacts({ account: accountToken, requester: credentials.token });
    const input = { message: 'Ready', open: { kind: 'session' as const, sessionId: 'session-1' },
      ...(destination === 'explicit' ? { channels: ['builtin:expo_push'] } : {}) };
    const context = confirmedAccountInvocation('notifications.notify_me', input, 'requester');
    const custody = await admitRequesterAccountActionContext({ authorization: context.externalActionExecutionAuthorization!,
      credentials, serverId: 'notification-home', serverIdentityId: 'notification-home', serverHttpBaseUrl: home,
      isCurrent: async () => true });
    try {
      expect(custody).not.toBeNull();
      const operation = custody!.savedSecretOperationContext;
      expect(await operation.commitNotificationChannelCatalog({ expectedSettingsVersion: 1,
        catalog: notificationCatalogFixture(accountSettingsParse({})).notificationChannelCatalog })).toBe(true);
      boundary.get.mockClear();
      const deps = createCliActionDeps(params);
      const requesterContext = { ...context, externalActionExecutionAuthorization: custody!.authorization };
      await expect(deps.notificationChannelsList?.(requesterContext)).resolves.toMatchObject({ items: [{ value: 'builtin:expo_push' }] });
      await expect(deps.notificationsNotifyMe?.(input, requesterContext)).resolves.toMatchObject({ attemptedChannels: 1, deliveredChannels: 1 });
      const reads = boundary.get.mock.calls.filter(([url]) => String(url).startsWith(home));
      expect(reads.some(([url]) => String(url).includes('/v2/sessions/'))).toBe(true);
      expect(reads.some(([url]) => String(url).endsWith('/v1/push-tokens'))).toBe(true);
      expect(reads.every(([, options]) => options.headers.Authorization === `Bearer ${credentials.token}`)).toBe(true);
      expect(boundary.get.mock.calls.every(([url]) => String(url).startsWith(home))).toBe(true);
      if (destination === 'explicit') {
        expect(rows.size).toBe(0);
      } else {
        const { artifactId } = await runWithServerHttpBaseUrl(home, async () => {
          const requesterStore = createCredentialedAccountArtifactStore(credentials);
          const inbox = await requesterStore.list();
          expect(inbox.items).toEqual([expect.objectContaining({ header: expect.objectContaining({ body: 'Ready',
            source: expect.objectContaining({ kind: 'host', topic: 'notify_me', open: input.open }),
          }) })]);
          return inbox.items[0]!;
        });
        expect(rows.get(artifactId)?.ownerAccountId).toBe('requester');
        const ownerStore = createCredentialedAccountArtifactStore({ token: accountToken, encryption: null });
        await expect(runWithServerHttpBaseUrl(home, () => ownerStore.list())).resolves.toMatchObject({ items: [] });
      }
      expect(boundary.send).toHaveBeenCalled();
    } finally { await custody?.dispose(); await channel.close(); }
  });

  it.each(['ordinary', 'native-confirmed'] as const)('tests one configured webhook with its real signature, reports refusal, and retries only when invoked again (%s)', async admission => {
    const channel = admission === 'native-confirmed' ? await createRequesterCurrentnessSocketHarness() : null;
    const custody: { current: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> } = { current: null };
    const observed: { body: Buffer; signature: string | undefined }[] = [];
    const receiver = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const signature = request.headers['x-happier-signature-256'];
      observed.push({ body: Buffer.concat(chunks), signature: typeof signature === 'string' ? signature : undefined });
      response.writeHead(observed.length === 1 ? 503 : 204); response.end();
    });
    receiver.listen(0, '127.0.0.1'); await once(receiver, 'listening');
    try {
      const address = receiver.address();
      if (!address || typeof address === 'string') throw new Error('Loopback receiver unavailable');
      const settings = accountSettingsParse({});
      hostParams(settings);
      const snapshot = getActiveAccountSettingsSnapshot();
      if (!snapshot?.scopeKey) throw new Error('Missing admitted snapshot');
      const incumbent = { scopeKey: snapshot.scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
      const secret = ' byte-exact webhook test signing\n';
      expect(commitActiveNotificationChannelCatalog({ ...incumbent,
        catalog: { status: 'ready', revision: 8, diagnostics: [], channels: [NotificationChannelRecordV1Schema.parse({
          v: 1, kind: 'webhook', id: 'test-channel', enabled: false, topics: {},
          url: `http://127.0.0.1:${address.port}/test`, signingSecretRef: 'happier:shared-secret:v1:test-signing',
        })] } })).toBe(true);
      expect(commitActiveSavedSecretCatalog({ ...incumbent, state: 'ready', resources: [{ resourceId: 'test-signing', ownerAccountId: 'account',
          displayName: 'Signing', kind: 'other', revision: 1, encryptionMode: 'plain', materialStatus: 'ready',
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'test-signing', mode: 'plain',
            content: { v: 1, name: 'Signing', kind: 'other', value: secret } }) }] })).toBe(true);
      const home = resolveServerHttpBaseUrl();
      let signingAvailable = true;
      const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId: 'test-signing',
        encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref: 'happier:shared-secret:v1:test-signing', source: 'shared_resource', relationship: 'owner',
          ownerAccountId: 'account', name: 'Signing', kind: 'other', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'test-signing', mode: 'plain',
          content: { v: 1, name: 'Signing', kind: 'other', value: secret } }) }] });
      // Account material hydration is a real HTTP boundary; the sender still uses the actual loopback socket.
      boundary.get.mockImplementation(async (url: string) => {
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account' } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        expect(url).toBe(`${home}/v1/account/saved-secrets/resources/materials`);
        return { status: 200, data: { resources: signingAvailable ? materials.resources : [] } };
      });
      const admittedSnapshot = getActiveAccountSettingsSnapshot();
      if (!admittedSnapshot) throw new Error('Missing configured snapshot');
      const operation = createInvocationSavedSecretOperationContextV1({ credentials: { token: accountToken, encryption: null },
        snapshot: admittedSnapshot, serverHttpBaseUrl: home, isCurrent: async () => true });
      const operations = createHostActionOperationRuntime({ machineId: 'notification-machine', resolveAccountId: async () => 'account' });
      const params = { ...hostParams(settings), savedSecretOperationContext: operation };
      const executor = admission === 'native-confirmed'
        ? createCliActionExecutorHarness(params, { runActionOperation: operations.runActionOperation }).executor
        : createActionExecutor(createCliActionDeps(params));
      const actionId = 'notifications.webhooks.test';
      const context = { surface: 'cli' as const, actionsSettings: normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: { [actionId]: ['cli'] } }) };
      const send = async (channelId: string) => {
        if (admission !== 'native-confirmed') return executor.execute(actionId, { channelId }, context);
        await custody.current?.dispose();
        const confirmed = confirmedAccountInvocation(actionId, { channelId });
        custody.current = await admitRequesterAccountActionContext({ authorization: confirmed.externalActionExecutionAuthorization!,
          credentials: operation.credentials, serverId: 'notification-home', serverIdentityId: 'notification-home',
          serverHttpBaseUrl: home, isCurrent: async () => true });
        expect(custody.current).not.toBeNull();
        expect(await custody.current!.savedSecretOperationContext.commitNotificationChannelCatalog({ expectedSettingsVersion: 1,
          catalog: admittedSnapshot!.notificationChannelCatalog! })).toBe(true);
        return executor.execute(actionId, { channelId }, { ...confirmed, externalActionExecutionAuthorization: custody.current!.authorization });
      };
      await expect(send('test-channel'))
        .resolves.toEqual({ ok: true, result: { status: 'refused', reason: 'http_rejected', httpStatus: 503 } });
      expect(observed).toHaveLength(1);
      await expect(send('test-channel'))
        .resolves.toEqual({ ok: true, result: { status: 'delivered' } });
      expect(observed).toHaveLength(2);
      for (const request of observed) {
        expect(request.signature).toBe(`sha256=${createHmac('sha256', secret).update(request.body).digest('hex')}`);
        const payload = JSON.parse(request.body.toString());
        expect(payload).toMatchObject({ channelId: 'test-channel', topic: 'notify_me' });
        expect(payload.session).toBeUndefined();
        expect(request.body.toString()).not.toContain(secret);
      }
      await expect(send('missing'))
        .resolves.toEqual({ ok: true, result: { status: 'refused', reason: 'channel_not_found' } });
      expect(observed).toHaveLength(2);
      expect(boundary.send).not.toHaveBeenCalled();
      signingAvailable = false;
      await expect(send('test-channel'))
        .resolves.toEqual({ ok: true, result: { status: 'refused', reason: 'signing_secret_unavailable' } });
      expect(observed).toHaveLength(2);
      signingAvailable = true;
      receiver.close(); await once(receiver, 'close');
      await expect(send('test-channel'))
        .resolves.toEqual({ ok: true, result: { status: 'unreachable', reason: 'ECONNREFUSED' } });
      expect(observed).toHaveLength(2);
    } finally {
      await custody.current?.dispose();
      await channel?.close();
      if (receiver.listening) { receiver.close(); await once(receiver, 'close'); }
    }
  });

  it('refuses unavailable channel discovery and Notify me without substituting registered push', async () => {
    const settings = accountSettingsParse({});
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 4,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: accountToken }),
      notificationChannelCatalog: { status: 'unavailable', reason: 'invalid-stored-content' } });
    // A failed read is read again; the saved channels are still unreadable.
    vi.spyOn(persistenceBoundary, 'readStoredCredentials').mockResolvedValue({ token: accountToken, encryption: null });
    const readHome = boundary.get.getMockImplementation()!;
    boundary.get.mockImplementation(async (url: string, options: unknown) => url.endsWith(NOTIFICATION_CHANNELS_ROUTE_V1)
      ? { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, channels: 'damaged' } } } } : readHome(url, options));
    const deps = host(settings);
    await expect(deps.notificationChannelsList?.({ surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'notification_channel_catalog_unavailable' });
    await expect(deps.notificationsNotifyMe?.({ message: 'ready', channels: ['builtin:expo_push'] }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'notification_channel_catalog_unavailable' });
    await expect(createActionExecutor(deps).execute('action.options.resolve', {
      actionId: 'notifications.notify_me', fieldPath: 'channels',
    }, { surface: 'cli' })).resolves.toMatchObject({ ok: false, errorCode: 'notification_channel_catalog_unavailable',
      details: { reason: 'invalid-stored-content' } });
    expect(boundary.send).not.toHaveBeenCalled();
    expect(getActiveAccountSettingsSnapshot()?.notificationChannelCatalog).toMatchObject({ status: 'unavailable' });
  });

  it('never borrows daemon notification channels for an unavailable finite requester catalog', async () => {
    const settings = accountSettingsParse({});
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 4,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: 'daemon-token' }),
      notificationChannelCatalog: { status: 'ready', revision: 9, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'builtin:expo_push', kind: 'expo_push', topics: {} }),
      ] } });
    const credentials = { token: accountToken, encryption: null };
    const requesterHome = 'https://requester-home.example';
    const operationContext = runWithServerHttpBaseUrl(requesterHome, () => createInvocationSavedSecretOperationContextV1({ credentials,
      snapshot: { settings, source: 'network', rawSettings: {}, settingsVersion: 2, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        notificationChannelCatalog: { status: 'unavailable', reason: 'forbidden' } },
      serverHttpBaseUrl: requesterHome, isCurrent: async () => true }));
    // The Home still refuses the requester when the failed read is tried again.
    const readHome = boundary.get.getMockImplementation()!;
    boundary.get.mockImplementation(async (url: string, options: unknown) => url === `${requesterHome}${NOTIFICATION_CHANNELS_ROUTE_V1}`
      ? { status: 403, data: {} } : readHome(url, options));
    const deps = createCliActionDeps({ ...hostParams(settings), savedSecretOperationContext: operationContext });
    await expect(deps.notificationChannelsList?.({ surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'notification_channel_catalog_unavailable', details: { reason: 'forbidden' } });
    await expect(deps.notificationsNotifyMe?.({ message: 'ready', channels: ['builtin:expo_push'] }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'notification_channel_catalog_unavailable', details: { reason: 'forbidden' } });
    await expect(deps.notificationConfigurationAction?.({ actionId: 'notifications.webhooks.test', input: { channelId: 'daemon-only' },
      context: { surface: 'cli' } })).resolves.toEqual({ status: 'refused', reason: 'catalog_unavailable' });
    expect(boundary.send).not.toHaveBeenCalled();
    expect(getActiveAccountSettingsSnapshot()?.notificationChannelCatalog).toMatchObject({ status: 'ready', revision: 9 });
    expect(operationContext.readSnapshot()?.notificationChannelCatalog).toMatchObject({ status: 'unavailable', reason: 'forbidden' });
  });

  it('returns the canonical Action failure when a loading finite catalog cannot admit Account material', async () => {
    const settings = accountSettingsParse({});
    const credentials = { token: accountToken, encryption: null };
    const requesterHome = 'https://requester-material-home.example';
    const operationContext = runWithServerHttpBaseUrl(requesterHome, () => createInvocationSavedSecretOperationContextV1({ credentials,
      snapshot: { settings, source: 'network', rawSettings: {}, settingsVersion: 2, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        notificationChannelCatalog: { status: 'loading' } },
      serverHttpBaseUrl: requesterHome, isCurrent: async () => true }));
    boundary.get.mockImplementation(async (url: string) => {
      expect(url).toBe(`${requesterHome}/v1/account/encryption/currentness`);
      // A malformed currentness answer is not a retryable Home outage: the Account material is not admitted.
      return { status: 200, data: {} };
    });
    const deps = createCliActionDeps({ ...hostParams(settings), savedSecretOperationContext: operationContext });
    await expect(createActionExecutor(deps).execute('action.options.resolve', {
      actionId: 'notifications.notify_me', fieldPath: 'channels',
    }, { surface: 'cli' })).resolves.toMatchObject({ ok: false, errorCode: 'notification_channel_catalog_unavailable',
      details: { reason: 'encryption-material-unavailable' } });
    expect(boundary.send).not.toHaveBeenCalled();
    expect(getActiveAccountSettingsSnapshot()?.notificationChannelCatalog).toMatchObject({ status: 'ready' });
  });

  it('refuses an uncaptured finite Home without publishing it as the global Account', async () => {
    const settings = accountSettingsParse({});
    const deps = createCliActionDeps({ token: accountToken, credentials: { token: accountToken, encryption: null },
      sessionId: 'session-1', mode: 'plain', ctx: null,
      serverHttpBaseUrl: 'https://uncaptured-requester-home.example', serverId: 'uncaptured-home',
      actionsSettingsProvider: { getAccountSettings: () => settings,
        getActionsSettings: () => normalizeActionsSettingsV1(settings.actionsSettingsV1) } });
    const result = await deps.notificationChannelsList?.({ surface: 'cli' }).catch((error: unknown) => error);
    // Admission precedes Settings transport; the response schema is irrelevant
    // when no captured Account exists for the requested Home.
    expect(boundary.get).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, errorCode: 'notification_channel_catalog_unavailable', details: { reason: 'scope-retired' } });
    expect(boundary.send).not.toHaveBeenCalled();
    expect(getActiveAccountSettingsSnapshot()).toBeNull();
  });

  it('delivers a retained Workflow channel identity to the destination webhook after settings root removal', async () => {
    const observed: { body: Buffer; signature: string | undefined }[] = [];
    const storedCredentials = vi.spyOn(persistenceBoundary, 'readStoredCredentials')
      .mockResolvedValue({ token: accountToken, encryption: null });
    const receiver = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const signature = request.headers['x-happier-signature-256'];
      observed.push({ body: Buffer.concat(chunks), signature: typeof signature === 'string' ? signature : undefined });
      response.writeHead(202); response.end();
    });
    receiver.listen(0, '127.0.0.1'); await once(receiver, 'listening');
    try {
      const address = receiver.address();
      if (!address || typeof address === 'string') throw new Error('Loopback receiver unavailable');
      const channelId = 'webhook:retained-workflow';
      const resourceId = 'retained-workflow-signing';
      const signingBytes = ' retained-signing-bytes\n';
      const definition = validateWorkflowDefinition({ version: 1,
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
        inputs: [{ name: 'notificationChannels', valueType: 'json', required: false, default: [channelId] }], blocks: ['work'],
      }).normalizedDefinition;
      if (!definition) throw new Error('Workflow fixture invalid');
      // JSON persistence and the incumbent input binder retain the author-selected id.
      const reopened = validateWorkflowDefinition(JSON.parse(JSON.stringify(definition))).normalizedDefinition;
      if (!reopened) throw new Error('Retained Workflow cannot reopen');
      const channels = bindAutomationWorkflowInputs({ definition: reopened, evidence: {} }).notificationChannels;
      if (!Array.isArray(channels) || !channels.every((id): id is string => typeof id === 'string')) throw new Error('Invalid channel selection');
      const settings = accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1,
        channels: { webhook: { enabled: true, previewBehavior: 'status_only' } } } });
      setActiveAccountSettingsSnapshot({ source: 'network', settings, rawSettings: {}, settingsVersion: 4, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: accountToken }),
        notificationChannelCatalog: { status: 'ready', revision: 8, diagnostics: [], channels: [NotificationChannelRecordV1Schema.parse({
          v: 1, kind: 'webhook', id: channelId, topics: {}, url: `http://127.0.0.1:${address.port}/notifications`,
          signingSecretRef: `happier:shared-secret:v1:${resourceId}`,
        })] }, savedSecretCatalogState: 'ready', savedSecretResources: [{ resourceId, ownerAccountId: 'account',
          displayName: 'Signing', kind: 'other', revision: 2, encryptionMode: 'plain', materialStatus: 'ready',
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: { v: 1, name: 'Signing', kind: 'other', value: signingBytes } }) }] });
      const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId,
        encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship: 'owner',
          ownerAccountId: 'account', name: 'Signing', kind: 'other', revision: 2, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
          content: { v: 1, name: 'Signing', kind: 'other', value: signingBytes } }) }] });
      boundary.get.mockImplementation(async (url: string) => {
        expect(url).toBe(`${resolveServerHttpBaseUrl()}/v1/account/saved-secrets/resources/materials`);
        return { status: 200, data: materials };
      });
      const deps = host(settings);
      await expect(deps.notificationChannelsList?.({ surface: 'cli' }))
        .resolves.toEqual({ items: [{ value: channelId, label: channelId, disabled: false }] });
      await expect(deps.notificationsNotifyMe?.({ message: 'Private Workflow content', channels }, { surface: 'cli' }))
        .resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1, reached: [{ channelId: 'webhook:retained-workflow' }] });
      expect(observed).toHaveLength(1);
      expect(JSON.parse(observed[0]!.body.toString('utf8'))).toMatchObject({ channelId, topic: 'notify_me', content: { body: '' } });
      expect(observed[0]!.signature).toBe(`sha256=${createHmac('sha256', signingBytes).update(observed[0]!.body).digest('hex')}`);
      expect(observed[0]!.body.toString('utf8')).not.toContain('Private Workflow content');
      expect(boundary.send).not.toHaveBeenCalled();
    } finally {
      storedCredentials.mockRestore();
      await new Promise<void>((resolve, reject) => receiver.close(error => error ? reject(error) : resolve()));
    }
  });

  it('dispatches through policy and suppresses a replay with the same Action request id', async () => {
    const release = publishServerHttpRuntimeOrigin('http://127.0.0.1:48189', 'iroh');
    try {
    const deps = host(accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1,
      privacy: { defaultPreviewBehavior: 'include_preview' } } }));
    await expect(deps.notificationChannelsList?.({ surface: 'cli' })).resolves.toMatchObject({ items: [
      { value: 'builtin:expo_push', disabled: false },
    ] });
    const input = { message: 'Deployment ready', title: 'Deploy', channels: ['builtin:expo_push'] };
    const context = { surface: 'cli' as const, actionRequestId: 'notification-host-replay-1' };
    await expect(deps.notificationsNotifyMe?.(input, context)).resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1, reached: [{ channelId: 'builtin:expo_push' }] });
    await expect(deps.notificationsNotifyMe?.(input, context)).resolves.toEqual({ attemptedChannels: 0, deliveredChannels: 0 });
    expect(boundary.send.mock.calls[0]?.[0]).toMatchObject([{ title: 'Deploy', body: 'Deployment ready' }]);
    expect(boundary.send.mock.calls[0]?.[0]).toMatchObject([{ data: { accountId: 'account', topic: 'notify_me' } }]);
    expect(boundary.send.mock.calls[0]?.[0]?.[0]?.data).not.toHaveProperty('serverUrl');
    expect(boundary.send).toHaveBeenCalledTimes(1);
    const tokenReads = boundary.get.mock.calls.filter(([url]) => String(url).endsWith('/v1/push-tokens'));
    expect(tokenReads.length).toBeGreaterThan(0);
    expect(tokenReads.every(([url]) => url === 'http://127.0.0.1:48189/v1/push-tokens')).toBe(true);
    } finally { release(); }
  });

  it('runs authenticated Session notifications through agent policy and refuses non-Account placement', async () => {
    const sessionId = 'c000000000000000000000001';
    const get = boundary.get.getMockImplementation()!;
    boundary.get.mockImplementation(async (url: string) => new URL(url).pathname === `/v2/sessions/${sessionId}`
      ? { status: 200, data: { session: { ...createSessionNotificationContextFixture(sessionId),
        encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata()) } } } : get(url));
    const sessionHome = { serverId: 'home', serverHttpBaseUrl: resolveServerHttpBaseUrl(), token: accountToken };
    const execute = createDaemonSessionAccountActionExecutor({ ...sessionHome,
      createExecutor: () => createCliActionExecutor({ ...hostParams(accountSettingsParse({ actionsSettingsV1: {
        v: 1, actions: { 'notifications.notify_me': { disabledSurfaces: ['agent'] } },
      } })), sessionId }) });
    const authority = { sessionId, isCurrent: async () => true };
    const witness = { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 } };
    await expect(execute({ kind: 'action.execute', requestId: 'session-notify',
      actionId: 'notifications.notify_me', input: { message: 'ready', channels: ['builtin:expo_push'] }, witness }, authority))
      .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
    await expect(execute({ kind: 'action.execute', requestId: 'foreign-placement',
      actionId: 'session.message.send', input: { sessionId, message: 'hello' }, witness }, authority))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(boundary.send).not.toHaveBeenCalled();
    const allowed = createDaemonSessionAccountActionExecutor({ ...sessionHome,
      createExecutor: () => createCliActionExecutor({ ...hostParams(), sessionId }) });
    await expect(allowed({ kind: 'action.execute', requestId: 'session-notify-allowed',
      actionId: 'notifications.notify_me', input: { message: 'ready', channels: ['builtin:expo_push'] }, witness }, authority))
      .resolves.toEqual({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1, reached: [{ channelId: 'builtin:expo_push' }] } });
    await expect(allowed({ kind: 'action.execute', requestId: 'missing-depth',
      actionId: 'workflow.trigger.add', input: {}, witness: { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1] } }, authority))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    await expect(allowed({ kind: 'action.execute', requestId: 'stale-session',
      actionId: 'notifications.notify_me', input: { message: 'ready' }, witness },
      { ...authority, isCurrent: async () => false }))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(boundary.send).toHaveBeenCalledTimes(1);
  });

  it.each(['present', 'absent'] as const)('lets a headless requester Session change the Machines notification topic on its own Home only (channel row %s)', async initialRow => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const accountId = 'notification-requester';
    const makeCredentials = (id: string) => ({
      token: `e30.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`, encryption: null,
    });
    const credentials = makeCredentials(accountId);
    const { token } = credentials;
    const home = 'https://notification-requester.test';
    const sessionId = 'c000000000000000000000001';
    const actionId = 'notifications.expoPush.update';
    const input = { patch: { topics: { machines: false } } };
    const settings = { actionsSettingsV1: { v: 1, actions: {} } };
    const installed = { ...hostParams(), credentials: makeCredentials('account') };
    const context = confirmedAccountInvocation(actionId, input, accountId);
    const proof = context.externalActionExecutionAuthorization!;
    const initial = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [
      { v: 1, kind: 'expo_push', id: 'builtin:expo_push', enabled: true, topics: { machines: true } },
    ] });
    let record = initial;
    let revision: number | 'absent' = initialRow === 'absent' ? 'absent' : 1;
    boundary.get.mockImplementation(async (url: string, options?: { headers?: { Authorization?: string } }) => {
      expect(new URL(url).origin).toBe(home);
      const path = new URL(url).pathname;
      if (options?.headers?.Authorization !== `Bearer ${token}`) return { status: 404, data: {} };
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: settings } } };
      if (path === NOTIFICATION_CHANNELS_ROUTE_V1) return { status: 200, data: revision === 'absent' ? { status: 'absent' }
        : { status: 'present', revision, content: { t: 'plain', v: record } } };
      if (path.startsWith('/v1/artifacts/')) return { status: 404, data: { error: 'Artifact not found' } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: {
        ...createSessionNotificationContextFixture(sessionId), encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata()),
      } } };
      throw new Error(`Unexpected requester Home GET ${path}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      const request = new URL(url);
      expect(request.origin).toBe(home);
      expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
      if (request.pathname === '/v1/artifacts/read') return artifactReadResponse(body, () => null);
      if (request.pathname === '/v1/artifacts') {
        const { id } = readCarrierMutation(body);
        expect(typeof id).toBe('string');
        return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
      }
      if (request.pathname !== NOTIFICATION_CHANNELS_ROUTE_V1) {
        throw new Error(`Unexpected requester Home POST ${request.pathname}`);
      }
      const mutation = NotificationChannelCatalogMutationV1Schema.parse(body);
      expect(mutation.expectedRevision).toBe(revision);
      // The topic and its phone alert are one choice: both are saved together.
      expect(mutation.settingsMutation).toMatchObject({ expectedSettingsVersion: 1, content: { t: 'plain', v: { ...settings,
        attentionDeliveryPolicyV1: { channels: { expo_push: { events: { service_health: { enabled: false } } } } } } } });
      if (mutation.content?.t !== 'plain') throw new Error('Expected the requester’s plain catalog');
      record = mutation.content.v;
      revision = revision === 'absent' ? 0 : revision + 1;
      return { status: 200, data: { status: 'updated', revision, cursor: 2, settingsVersion: 2 } };
    });
    const automationIndex = vi.spyOn(axios, 'request')
      .mockRejectedValue(new AxiosError('Connection refused', 'ECONNREFUSED'));
    let custody: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> = null;
    try {
      custody = await admitRequesterAccountActionContext({
        authorization: { ...proof, binding: { ...proof.binding, custodianAccountId: 'account' } }, credentials,
        serverId: 'notification-home', serverIdentityId: 'notification-home', serverHttpBaseUrl: home, isCurrent: async () => true,
      });
      const operation = custody?.savedSecretOperationContext;
      if (!operation) throw new Error('Requester Account operation unavailable');
      const sendToAllDevicesAsync = vi.fn(async () => true);
      const dispatchVitals = (machineId: string) => dispatchMachineVitalsAlertNotificationAsync({
        operationContext: operation,
        settings: null,
        machineId,
        guardEnabled: false,
        latest: null,
        transition: { episode: { kind: 'alert', rule: 'cpu', state: 'fired', at: 60_000 },
          since: 0, evidence: { abovePct: 80, sustainMs: 60_000, busyPct: 90 } },
        pluginNotifications: null,
        expoPushSender: { sendToAllDevicesAsync },
      });
      const makeExecutor = (owner: typeof credentials) => createDaemonSessionAccountActionExecutor({
        credentials: owner, token: owner.token, serverId: 'notification-home', serverHttpBaseUrl: home,
        machineId: 'notification-machine', readAccountEncryptionMode: async () => 'plain',
        createExecutor: (_getDepth, isCredentialCurrent) => createCliActionExecutor({ ...installed, ...owner, credentials: owner,
          sessionId, serverId: 'notification-home', serverHttpBaseUrl: home, isCredentialCurrent, ...(owner === credentials ? {
            savedSecretOperationContext: operation,
            actionsSettingsProvider: { getAccountSettings: () => accountSettingsParse(settings),
              getActionsSettings: () => normalizeActionsSettingsV1(settings.actionsSettingsV1) },
          } : {}),
        }),
      });
      const call = { kind: 'action.execute', actionId, input, requestId: 'guest-machines-topic',
        witness: { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
          agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
      } satisfies Parameters<ReturnType<typeof createDaemonSessionAccountActionExecutor>>[0];
      const authority = { sessionId, isCurrent: async () => true };
      await expect(makeExecutor(installed.credentials)(call, authority)).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(record).toEqual(initial);
      await expect(dispatchVitals(`machine-before-toggle-${initialRow}`)).resolves.toMatchObject({ deliveredChannels: 1 });
      await expect(makeExecutor(credentials)(call, authority)).resolves.toEqual({
        ok: true,
        result: { channelId: 'builtin:expo_push' },
        automationNotices: [{ code: 'action_automations_not_checked', reason: 'server_unreachable' }],
      });
      expect(automationIndex).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        method: 'GET', url: `${home}${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`,
        headers: { Authorization: `Bearer ${token}` },
      }));
      await expect(dispatchVitals(`machine-after-toggle-${initialRow}`)).resolves.toMatchObject({ attemptedChannels: 0, deliveredChannels: 0 });
      expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1);
      const readback = await boundary.get(`${home}${NOTIFICATION_CHANNELS_ROUTE_V1}`, { headers: { Authorization: `Bearer ${token}` } });
      expect(readback.data).toMatchObject({ revision: initialRow === 'absent' ? 0 : 2,
        content: { v: { channels: [{ topics: { machines: false } }] } } });
      expect(getActiveAccountSettingsSnapshot()?.notificationChannelCatalog).toEqual(notificationCatalogFixture(installed.actionsSettingsProvider.getAccountSettings()).notificationChannelCatalog);
    } finally {
      automationIndex.mockRestore();
      post.mockRestore();
      await custody?.dispose();
      await channel.close();
    }
  });

  it('composes a workflow leaf default link and deduplicates its replay through the real Run owner', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const definition = validateWorkflowDefinition({ version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: ['work'],
    }).normalizedDefinition!;
    const storage = createWorkflowRunStorageTestkit({ accountId: 'account', runId, machineId: 'machine-a', origin: { kind: 'direct' },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account', runId },
        acceptedSnapshot: { definition, startedBy: 'user', authoredDefinition: definition,
          materializedLeaves: [], frozenChildren: {}, metadata: null, workDepth: 0,
          source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
          inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct', originSessionId: 'origin-1' },
          authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
        },
      })),
    });
    const runOwner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => 'account', storage,
      // Artifact storage is an unused boundary for a retained Run read.
      definitions: { get: async () => { throw new Error('must_not_read_mutable_definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: (directory) => directory.startsWith('/') ? directory : null,
      randomBytes: () => { throw new Error('plain_account_does_not_need_keys'); },
    });
    const workflowAction: NonNullable<ActionExecutorDeps['workflowAction']> = async (args) => {
      if (args.actionId !== 'workflow.run.get' && args.actionId !== 'workflow.run.start') throw new Error('unexpected_workflow_operation');
      try { return await runOwner.execute(args); }
      catch (error) { return normalizeWorkflowActionThrownError(error); }
    };
    const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => 'account' });
    const startInput = { runId, source: { kind: 'saved' as const, definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } } };
    const { executor: confirmedExecutor } = createCliActionExecutorHarness(hostParams(accountSettingsParse({}), workflowAction),
      { runActionOperation: operations.runActionOperation });
    await expect(confirmedExecutor.execute('workflow.run.start', startInput,
      confirmedAccountInvocation('workflow.run.start', startInput, 'account', 'machine-a', '/repo')))
      .resolves.toMatchObject({ ok: true, result: { admission: 'existing', run: { id: runId } } });
    const deps = host(accountSettingsParse({}), workflowAction);
    const executor = createActionExecutor(deps);
    const input = { message: 'Panel finished', title: 'Review', channels: ['builtin:expo_push'],
      open: { kind: 'workflow_run' as const, runId } };
    const context = { surface: 'agent' as const, actionRequestId: 'notification-workflow-replay-1',
      actionCaller: { kind: 'workflowRun' as const, runId, authorization: {
        principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const,
      } } };
    await expect(executor.execute('notifications.notify_me', input, context))
      .resolves.toEqual({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1, reached: [{ channelId: 'builtin:expo_push' }] } });
    await expect(executor.execute('notifications.notify_me', input, context))
      .resolves.toEqual({ ok: true, result: { attemptedChannels: 0, deliveredChannels: 0 } });
    expect(boundary.send.mock.calls[0]?.[0]).toMatchObject([{ title: 'You have a new notification', body: '', data: { runId } }]);
    expect(boundary.send).toHaveBeenCalledTimes(1);
    await expect(deps.notificationsNotifyMe?.(input, { surface: 'cli',
      externalActionTarget: { kind: 'machine', machineId: 'another-machine' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(boundary.send).toHaveBeenCalledTimes(1);
  });

  const missingPluginDestination = () => createStablePluginNotificationsOwner({
    categories: [],
    channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
      definition: { id: 'alerts', kind: 'plugin', title: 'Alerts', configurable: true, defaultEnabled: true,
        metadata: { destinationSetup: { pluginId: 'acme.delivery', localId: 'setup' } } } }],
    activateChannel: async () => { throw new Error('Cannot send without a destination'); },
    readChannel: () => null,
  });

  it('keeps blocked-Session Runs successful without a destination and during quiet hours', async () => {
    keepNoticeArtifacts({ account: accountToken });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 1, 1, 30));
    try {
      const settings = accountSettingsParse({ attentionDeliveryPolicyV1: {
        v: 1, quietHours: { enabled: true, timezone: 'UTC', windows: [{ startLocalTime: '00:00', endLocalTime: '01:00' }] },
        events: { notify_me: { quietHoursBehavior: 'suppress' } },
      } });
      const pluginNotifications = missingPluginDestination();
      const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'notify-when-session-blocked')!;
      const definition = validateWorkflowDefinition(starter.definition).normalizedDefinition!;
      const authorization = { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } as const;
      const origin = { kind: 'direct', originSessionId: 'session-1' } as const;
      const executionTarget = { kind: 'session' } as const;
      const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
      const run = (runId: string, deliverySettings = settings) => {
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account', runId },
          acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'user',
            materializedLeaves: [], frozenChildren: {}, metadata: null, workDepth: 0,
            source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
            inputs: {}, machineId: workspace.machineId, executionTarget,
            workspaceTarget: { project: workspace }, origin, authorization },
        }));
        const runOwner = createWorkflowAccountRunActionOwner({
          resolveAccountId: async () => 'account',
          storage: createWorkflowRunStorageTestkit({ accountId: 'account', runId, machineId: workspace.machineId, origin, acceptedEnvelope }),
          definitions: { get: async () => { throw new Error('Unexpected definition read'); } },
          resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
          normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
          randomBytes: () => { throw new Error('Unexpected key generation'); },
        });
        const executor = createActionExecutor(createCliActionDeps({
          ...hostParams(deliverySettings, async args => {
            if (args.actionId !== 'workflow.run.get') throw new Error('Unexpected Workflow operation');
            try { return await runOwner.execute(args); }
            catch (error) { return normalizeWorkflowActionThrownError(error); }
          }),
          resolvePluginNotifications: () => pluginNotifications,
        }));
        return createTestWorkflowCoordinator({
          store: createInMemoryWorkflowCoordinatorStore(),
          executeStep: async () => { throw new Error('Unexpected agent step'); },
          resolveWorkspace: async () => ({ ok: true, workspace }),
          action: { executor, buildContext: async execution => buildWorkflowActionContext(execution),
            observeRun: async () => { throw new Error('Unexpected child Run'); } },
        }).run({ runId, definition, inputs: {}, executionTarget, origin, authorization });
      };

      const noDestination = await run('2ea24cbe-24ac-4ae3-a9c0-276881f41631', accountSettingsParse({
        attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: false } } },
      }));
      expect(boundary.send).not.toHaveBeenCalled();
      expect(noDestination).toMatchObject({ state: 'succeeded', finalOutput: { attemptedChannels: 0, deliveredChannels: 0,
        notReached: expect.arrayContaining([{ channelId: 'acme.delivery/alerts', reason: 'destination_required' }]),
      } });
      const activeSettings = getActiveAccountSettingsSnapshot()!;
      setActiveAccountSettingsSnapshot({ ...activeSettings, settings, settingsVersion: activeSettings.settingsVersion + 1 });
      clock.mockReturnValue(Date.UTC(2026, 0, 1, 0, 30));
      const suppressed = await run('114abf13-ccf1-4101-9c23-1d095d89c459');
      expect(boundary.send).not.toHaveBeenCalled();
      clock.mockReturnValue(Date.UTC(2026, 0, 1, 1, 30));
      await expect(run('e1723d04-db71-4272-98c4-f287ff580e68')).resolves.toMatchObject({
        state: 'succeeded', finalOutput: { attemptedChannels: 1, deliveredChannels: 1 },
      });
      expect(boundary.send).toHaveBeenCalledTimes(1);
      expect(suppressed).toMatchObject({ state: 'succeeded', finalOutput: { attemptedChannels: 0, deliveredChannels: 0,
        notReached: expect.arrayContaining([
          { channelId: 'builtin:expo_push', reason: 'quiet_hours' },
          { channelId: 'acme.delivery/alerts', reason: 'quiet_hours' },
        ]),
      } });
    } finally { clock.mockRestore(); }
  });

  it.each([
    { inboxUnavailable: false, phoneReached: false },
    { inboxUnavailable: true, phoneReached: true },
    { inboxUnavailable: true, phoneReached: false },
  ])('delivers by either default route (Inbox unavailable $inboxUnavailable, phone reached $phoneReached)', async ({ inboxUnavailable, phoneReached }) => {
    const rows = keepNoticeArtifacts({ account: accountToken }, inboxUnavailable);
    if (!phoneReached) boundary.send.mockResolvedValue([{ status: 'error', details: { error: 'DeviceNotRegistered' } }]);
    const executor = createActionExecutor(host());
    const result = await executor.execute('notifications.notify_me', { message: 'Ready' },
      { surface: 'agent', actionRequestId: `notify-either-route-${inboxUnavailable}-${phoneReached}` });
    expect(boundary.send).toHaveBeenCalledTimes(1);

    if (inboxUnavailable && !phoneReached) {
      expect(result).toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
        details: { inboxFailure: expect.anything() } });
      expect(JSON.stringify(result)).not.toContain('PRIVATE_HOME_BODY');
    } else {
      expect(result).toMatchObject({ ok: true });
    }
    expect(rows.size).toBe(inboxUnavailable ? 0 : 1);
  });

  it('restricts an explicit Inbox and phone notice to those destinations', async () => {
    const rows = keepNoticeArtifacts({ account: accountToken });
    const sendOutside = vi.fn(async (request: { deliveryId: string; channelId: string }) =>
      ({ deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted' as const, evidence: 'provider' as const }));
    const pluginNotifications = createStablePluginNotificationsOwner({
      categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'receipt', kind: 'plugin', title: 'Delivery', defaultEnabled: true } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true, send: sendOutside }),
    });
    const executor = createActionExecutor(createCliActionDeps({
      ...hostParams(), resolvePluginNotifications: () => pluginNotifications,
    }));
    await expect(executor.execute('notifications.notify_me', { message: 'Account default' },
      { surface: 'agent', actionRequestId: 'notify-account-default' })).resolves.toMatchObject({ ok: true });
    expect(sendOutside).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(1);

    const channelIds = [BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID, BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID];
    const delivered = await executor.execute('notifications.notify_me', {
      message: 'Private brief', channels: channelIds,
    }, { surface: 'agent', actionRequestId: 'notify-explicit-private' });
    expect(rows.size).toBe(2);
    expect(boundary.send).toHaveBeenCalledTimes(2);
    expect(sendOutside).toHaveBeenCalledTimes(1);
    expect(delivered).toMatchObject({ ok: true, result: {
      attemptedChannels: 2, deliveredChannels: 2,
      reached: expect.arrayContaining(channelIds.map(channelId => ({ channelId }))),
    } });
    expect(delivered).not.toHaveProperty('result.notReached');
  });

  it('keeps the original Inbox artifact when an Action request is replayed', async () => {
    const rows = keepNoticeArtifacts({ account: accountToken });
    const executor = createActionExecutor(host());
    const context = { surface: 'agent' as const, actionRequestId: 'notify-replay' };
    const execute = (message: string) => executor.execute('notifications.notify_me', { title: 'Ready', message }, context);

    await expect(execute('Original')).resolves.toMatchObject({ ok: true });
    const first = [...rows.entries()];
    expect(first).toHaveLength(1);
    await expect(execute('Replay')).resolves.toMatchObject({ ok: true });
    expect([...rows.entries()]).toEqual(first);
  });

  it('reports an unconfigured default channel and fails when that channel is selected', async () => {
    keepNoticeArtifacts({ account: accountToken });
    const executor = createActionExecutor(createCliActionDeps({
      ...hostParams(accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: false } } } })),
      resolvePluginNotifications: missingPluginDestination,
    }));
    await expect(executor.execute('notifications.notify_me', { message: 'ready' },
      { surface: 'agent', actionRequestId: 'notification-without-destination' })).resolves.toMatchObject({
      ok: true, result: { attemptedChannels: 0, deliveredChannels: 0,
        notReached: expect.arrayContaining([{ channelId: 'acme.delivery/alerts', reason: 'destination_required' }]),
      },
    });
    await expect(executor.execute('notifications.notify_me', { message: 'ready', channels: ['acme.delivery/alerts'] },
      { surface: 'agent', actionRequestId: 'notification-with-explicit-channel' })).resolves.toMatchObject({
      ok: false, errorCode: 'notification_delivery_unavailable',
      details: { notReached: expect.arrayContaining([{ channelId: 'acme.delivery/alerts', reason: 'destination_required' }]) },
    });
    expect(boundary.send).not.toHaveBeenCalled();
  });

  it('keeps a lost answer beside a refused attachment when no destination confirmed delivery', async () => {
    const channel = (id: string) => ({ provenance: 'external' as const, source: { kind: 'path' as const }, pluginId: 'acme.delivery',
      definition: { id, kind: 'plugin' as const, title: id, defaultEnabled: true } });
    const deps = createCliActionDeps({
      ...hostParams(accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: false } } } })),
      resolvePluginNotifications: () => createStablePluginNotificationsOwner({
        categories: [], channels: [channel('chat'), channel('text')], activateChannel: async () => {},
        readChannel: ref => ({ occurrenceId: ref.localId, isCurrent: () => true,
          send: async request => ref.localId === 'chat'
            ? { deliveryId: request.deliveryId, channelId: request.channelId, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown' }
            : { deliveryId: request.deliveryId, channelId: request.channelId, status: 'failed',
              code: 'notification_attachments_unsupported', retryable: false } }),
      }),
    });
    await expect(deps.notificationsNotifyMe?.({ message: 'ready', channels: ['acme.delivery/chat', 'acme.delivery/text'] }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable', details: { deliveredChannels: 0,
        notReached: [{ channelId: 'acme.delivery/chat', reason: 'plugin_notification_outcome_unknown' },
          { channelId: 'acme.delivery/text', reason: 'notification_attachments_unsupported' }] } });
  });

  it('lists configured channels and names a channel removed since authoring as not reached', async () => {
    const deps = host(accountSettingsParse({ attentionDeliveryPolicyV1: {
      v: 1, channels: { expo_push: { enabled: false }, webhook: { enabled: true } },
    }, notificationChannelsV1: [
      { kind: 'webhook', id: 'webhook:deploy', url: 'https://example.test/notify' },
    ] }));
    await expect(deps.notificationChannelsList?.({ surface: 'cli' })).resolves.toEqual({ items: [
      // Row membership cannot override the explicit finite push policy.
      { value: 'builtin:expo_push', label: 'Push notifications', disabled: true },
      { value: 'webhook:deploy', label: 'webhook:deploy', disabled: false },
    ] });
    await expect(deps.notificationsNotifyMe?.({ message: 'ready', channels: ['removed'] }, { surface: 'cli' })).resolves.toMatchObject({
      ok: false, errorCode: 'notification_delivery_unavailable',
      details: { notReached: [{ channelId: 'removed', reason: 'notification_channel_unavailable' }] },
    });
    expect(boundary.send).not.toHaveBeenCalled();
  });

  it('refuses an inaccessible session link before sending any notification', async () => {
    boundary.get.mockResolvedValue({ status: 404, data: { error: 'session_not_found' } });
    await expect(host().notificationsNotifyMe?.({ message: 'ready', open: { kind: 'session', sessionId: 'invisible-session' } },
      { surface: 'cli' })).resolves.toMatchObject({ ok: false, errorCode: 'session_not_found' });
    expect(boundary.send).not.toHaveBeenCalled();
  });

  it('reaches delivery and channel options through the canonical machine RPC registrar', async () => {
    const manager = new RpcHandlerManager({ scopePrefix: 'notification-machine', encryptionMode: 'plain' });
    registerMachineRpcHandlers({ rpcHandlerManager: manager,
      handlers: { spawnSession: async () => ({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'unused' }),
        stopSession: async () => true, requestShutdown: () => {} },
      deps: { currentMachineId: 'notification-machine', externalAction: {
        receivingCustody: testAccountActionCustody,
        machineId: 'notification-machine', currentServerId: 'notification-home',
        resolveAccountId: async () => 'notification-account',
        resolveInstallationId: () => 'notification-installation', verifyExecutionAuthorization: async () => false,
        resolveTarget: async () => ({ kind: 'machine', machineId: 'notification-machine' }),
        executor: createActionExecutor(host(accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1,
          privacy: { defaultPreviewBehavior: 'include_preview' } } }))),
      } },
    });
    await expect(manager.invokeLocal('notifications.notify_me', { message: 'RPC ready', title: 'Ready', channels: ['builtin:expo_push'] }))
      .resolves.toEqual({ attemptedChannels: 1, deliveredChannels: 1, reached: [{ channelId: 'builtin:expo_push' }] });
    await expect(manager.invokeLocal('action.options.resolve', { actionId: 'notifications.notify_me', fieldPath: 'channels' }))
      .resolves.toMatchObject({ options: [{ value: 'builtin:expo_push', label: 'Push notifications' }] });
    expect(boundary.send.mock.calls[0]?.[0]).toMatchObject([{ title: 'Ready', body: 'RPC ready' }]);
  });
});
