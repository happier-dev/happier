import { once } from 'node:events';
import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import type { WorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { AUTH_TOKEN_KIND_AUTHORITIES, createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { compilePluginJsonSchema } from '@happier-dev/plugin-sdk/manifest';
import { randomBytes } from 'node:crypto';
import { EmailTransportsContributionProtocolV1, EmailTransportSubmitRawInputV1Schema } from '@happier-dev/email-transports-protocol/v1';
import { preparePluginAccountCollectionContractV1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1, type ReportsBoardDigestInputV1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { createCliNotificationActionDeps } from '@/session/actions/cliActionDeps/notifications';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createStablePluginNotificationsOwner } from '@/plugins/runtime/invocation/services/notifications';
import { notificationCatalogFixture, notificationSettingsFixture } from '@/notifications/activity/activityNotification.testkit';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createHttpCollectionBoundary } from '@/plugins/runtime/context/accountPluginDataStorage.testkit';
import { loadBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { createMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { readStoredCredentials } from '@/persistence';
import { CHANNEL_STATE_COLLECTION } from '../../../../../packages/plugins/channels/src/collections';
import { createCurrentConversationConnectionFixture } from '../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture';
import { CHANNELS_PLUGIN } from '../../../../../packages/plugins/channels/src/manifest';
import { emailPlugin } from '../../../../../packages/plugins/channel-email/src/plugin';
import { createCliReportBoardDigestAction } from './createReportBoardDigestAction';

vi.mock('@/api/client/credentialAxios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
const expoPush = vi.hoisted(() => ({ send: vi.fn() }));
// Expo is the outward phone-push boundary; the notification policy above it stays real.
vi.mock('expo-server-sdk', () => ({ Expo: class {
  chunkPushNotifications(messages: unknown[]) { return [messages]; }
  sendPushNotificationsAsync(messages: unknown[]) { return expoPush.send(messages); }
  static isExpoPushToken() { return true; }
} }));
vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: vi.fn(async () => null),
}));

const definition = WidgetDefinitionV1Schema.parse({
  v: 1, id: 'sales-definition', name: 'Sales', sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
  inputs: { fields: [] }, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  provenance: { source: { kind: 'authored' } },
  body: { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Revenue',
    data: { kind: 'resource', resource: { pluginId: 'acme.sales', localId: 'summary' },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: { type: 'object', properties: { total: { type: 'number' } }, required: ['total'], additionalProperties: false } },
    value: { path: ['total'], type: 'number' },
  } } },
});

const board = WorkBoardV1Schema.parse({
  id: 'revenue', name: 'Revenue', source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false,
  widgets: [{ kind: 'widget', ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } }, instanceId: 'sales' },
    instance: { v: 1, id: 'sales', definition: { kind: 'inline', definition }, bindings: {} }, size: 'medium' }],
});

function workBoardAccessFixture(value: typeof board, isShared = false) {
  return {
    board: value,
    revision: { headerVersion: 4, bodyVersion: 7 },
    canEdit: !isShared,
    isShared,
    othersCanWrite: false,
  } satisfies NonNullable<Awaited<ReturnType<WorkBoardArtifactPortV1['readBoardAccess']>>>;
}

describe('createCliReportBoardDigestAction', () => {
  it('offers the connected Email channel and sends the selected board digest to its SMTP transport', async () => {
    const accountId = 'digest-owner';
    const machineId = 'digest-machine';
    const serverIdentityId = 'srv_digest_home';
    const serverHttpBaseUrl = 'https://digest-home.example';
    const makeCredentials = (sub: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub,
      provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } })).toString('base64url')}.fixture`, encryption: null });
    const credentials = makeCredentials(accountId);
    const requesterId = 'digest-requester';
    const requesterCredentials = makeCredentials(requesterId);
    const settings = notificationSettingsFixture({ notificationsSettingsV1: { pushEnabled: false } });
    const scopeKey = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials));
    const collection = createHttpCollectionBoundary(CHANNEL_STATE_COLLECTION.indexes, 'plain');
    const requesterCollection = createHttpCollectionBoundary(CHANNEL_STATE_COLLECTION.indexes, 'plain');
    const mailbox = 'report@example.com';
    const endpoint = { kind: 'direct', audience: 'direct', id: mailbox } as const;
    const transportId = 'test.email-digest-smtp';
    const ops = EmailTransportsContributionProtocolV1.operations;
    const sent: ReturnType<typeof EmailTransportSubmitRawInputV1Schema.parse>[] = [];
    const transport = definePlugin({ id: transportId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, actions: {
      submit: { surfaces: ops.submitRaw.declaration.surfaces, dangerLevel: ops.submitRaw.declaration.dangerLevel,
        inputSchema: ops.submitRaw.declaration.input.schema.jsonSchema,
        resultSchema: ops.submitRaw.declaration.resultSchema.jsonSchema, title: 'Submit fixture SMTP mail', run(input) {
          const submission = EmailTransportSubmitRawInputV1Schema.parse(input);
          sent.push(submission);
          return { kind: 'delivered', providerMessageIds: [submission.messageId] };
        } },
      poll: { surfaces: ops.listSince.declaration.surfaces, dangerLevel: ops.listSince.declaration.dangerLevel,
        inputSchema: ops.listSince.declaration.input.schema.jsonSchema,
        resultSchema: ops.listSince.declaration.resultSchema.jsonSchema, title: 'Poll fixture IMAP inbox',
        run: () => ({ kind: 'batch', refs: [], checkpointAfterBatch: {} }) },
      fetch: { surfaces: ops.fetchRaw.declaration.surfaces, dangerLevel: ops.fetchRaw.declaration.dangerLevel,
        inputSchema: ops.fetchRaw.declaration.input.schema.jsonSchema,
        resultSchema: ops.fetchRaw.declaration.resultSchema.jsonSchema, title: 'Fetch fixture IMAP mail',
        run: () => { throw new Error('Empty fixture inbox'); } },
      test: { surfaces: ops.connectionTest.declaration.surfaces, dangerLevel: ops.connectionTest.declaration.dangerLevel,
        inputSchema: ops.connectionTest.declaration.input.schema.jsonSchema,
        resultSchema: ops.connectionTest.declaration.resultSchema.jsonSchema, title: 'Test fixture mailbox',
        run: () => ({ kind: 'ready', mailbox }) },
    }, contributesTo: { [emailPlugin.manifest.id]: { transports: { synthetic: EmailTransportsContributionProtocolV1.contribute({ operations: {
      submitRaw: ops.submitRaw.bind('submit'), listSince: ops.listSince.bind('poll'), fetchRaw: ops.fetchRaw.bind('fetch'),
      connectionTest: ops.connectionTest.bind('test'),
    } }) } } } });
    const connection = createCurrentConversationConnectionFixture({ connectionId: 'email-connection', authority: {
      providerPluginId: emailPlugin.manifest.id, providerContributionSelection: { contributionId: 'email-provider' },
      providerSetupInput: {}, credentialRef: null, providerConnectionKey: `email:${mailbox}`,
      providerConfig: { mailbox, transport: { pluginId: transportId, contributionId: 'synthetic' }, transportConfig: {},
        trustStrategy: { kind: 'authenticationResults', authservId: 'mx.example.com' } },
      routingIdentityKey: 'd'.repeat(43), integrationPrincipal: { id: mailbox }, authorityEpoch: 1,
      transportOrigin: { serverIdentityId, machineId },
    } });
    const contribution = projectPluginAccountCollectionDeclaration(CHANNEL_STATE_COLLECTION.id, CHANNEL_STATE_COLLECTION);
    const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: CHANNELS_PLUGIN.manifest.id, contribution });
    const row = encodePluginCollectionLogicalValueV1({ contract, value: connection, encryptionMode: 'plain', material: null,
      isValidLogicalValue: compilePluginJsonSchema(contract.schema), writePolicy: null, randomBytes });
    if (row.status !== 'encoded') throw new Error(`Unable to seed the connected mailbox: ${row.reason}`);
    const seedConnection = (boundary: typeof collection) => boundary.http.post(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, JSON.stringify({
      pluginId: contract.pluginId, collectionId: contract.collectionId, operations: [{ kind: 'put', rowId: row.rowId,
        expectedRevision: 'absent', expectedAbsenceEpoch: 0, content: row.content, projection: row.projection }],
      writerContext: { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest },
    }));
    await seedConnection(collection);

    setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey, notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
    const pluginIds = [CHANNELS_PLUGIN.manifest.id, emailPlugin.manifest.id, transportId];
    vi.mocked(readStoredCredentials).mockResolvedValue(credentials);
    let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
      const runtime = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: transport.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
          instantiateCommittedModule: () => ({ activate: transport.activate }) }],
        async resolveContributes(happyHomeDir) {
          const locators = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.filter(locator => pluginIds.includes(locator.pluginId));
          const { loadedPlugins, admittedGraph } = loadBundledPluginLocatorResult(locators);
          const bundled = projectLoadedPluginContributes({
            loadResult: { loadedPlugins, diagnosticsByPluginId: {} }, provenance: 'first_party', admittedGraph,
          });
          const installed = await resolvePluginContributes({ happyHomeDir, pluginIds: [transportId], referenceGraph: admittedGraph });
          return createMergedContributionRegistry(installed, bundled);
        },
        runtimeOptions: { pluginIds,
          resolveCurrentMachineId: () => machineId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId }),
          accountStorageDependencies: { http: { get: collection.http.get, post(url, body, { headers }) {
            if (headers && typeof headers === 'object' && 'Authorization' in headers
              && headers.Authorization === `Bearer ${requesterCredentials.token}`) return requesterCollection.http.post(url, body);
            return collection.http.post(url, body);
          } }, readCredentials: async () => credentials,
            resolveBaseUrl: () => serverHttpBaseUrl, isCurrentAccount: () => true, resolveAccountScopeKey: () => scopeKey,
            resolveAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) },
        },
      }));
      fixture = runtime;
      const channelId = `${emailPlugin.manifest.id}/alerts`;
      const reportsBoardDigest = createCliReportBoardDigestAction({ accountId, serverHttpBaseUrl,
        boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture({ ...board, widgets: [] }) },
        widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create: async () => ({ artifactId: 'email-report' }) },
        resolveAuthorizationHeaders: async () => ({}), acquirePluginRuntimeRegistryLease: () => runtime.controller.acquireRuntimeRegistry() });
      vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
      const notification = createCliNotificationActionDeps({ credentials, serverHttpBaseUrl,
        resolvePluginNotifications: () => runtime.registry.pluginNotifications }, null);
      const executor = createActionExecutor({ reportsBoardDigest, ...notification } as ActionExecutorDeps);
      const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        presentUserConfirmation: { actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1 } };
      await expect(executor.execute('action.options.resolve', { actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, fieldPath: 'channels' }, context))
        .resolves.toMatchObject({ ok: true, result: { options: expect.arrayContaining([expect.objectContaining({ value: channelId, label: 'Email' })]) } });
      const destination = { connectionId: connection.id, endpoint, newThread: { recipients: [mailbox], subject: 'Board digest' } };
      await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', channelDestinations: [{ channelId, destination }] }, context))
        .resolves.toMatchObject({ ok: true, result: { artifactId: 'email-report', attemptedChannels: 1, deliveredChannels: 1 } });
      expect(sent).toEqual([expect.objectContaining({ envelope: { from: mailbox, to: [mailbox] } })]);

      await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const accountEncryptionCurrentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: accountEncryptionCurrentness });
        const actionCaller = { kind: 'session' as const, sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 };
        const installationId = 'digest-installation';
        const target = { kind: 'machine' as const, machineId };
        const isCurrent = async () => true;
        const requesterSnapshot = { source: 'network' as const, settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
          scopeKey: resolveAccountSettingsScopeKey(requesterCredentials),
          notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog };
        const notifyRequester = async (requestId: string, message: string) => {
          const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-root', binding: {
            serverIdentityId, accountId: requesterId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
            accountEncryptionMode: 'plain', machineId, installationId, actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, requestId,
            requestEnvelopeDigest: 'A'.repeat(43), target,
          } });
          const projected = await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId,
            bootstrap: { credentials: requesterCredentials, serverHttpBaseUrl, isCurrent,
              attribution: { serverId: serverIdentityId, accountId: requesterId, machineId, installationId } },
          });
          if (!projected) throw new Error('Expected admitted requester custody');
          const requesterAuthorization = rebindRequesterAccountActionContext(projected, projected, {
            authorization: projected, credentials: requesterCredentials, serverHttpBaseUrl, isCurrent,
            savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials: requesterCredentials,
              snapshot: requesterSnapshot, serverHttpBaseUrl, isCurrent }),
            accountSettingsContext: { ...requesterSnapshot, whenRefreshed: null },
            accountEncryptionCurrentness,
            resolveEncryption: async () => null, refreshAccountSettings: isCurrent,
            subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
          });
          return await notification.notificationsNotifyMe!({ message, channelDestinations: [{ channelId, destination }] }, {
            surface: 'agent', authority: 'account_automation', actionCaller, actionRequestId: requestId,
            serverId: serverIdentityId, serverIdentityId, externalActionTarget: target, externalActionExecutionAuthorization: requesterAuthorization,
          });
        };
        await expect(notifyRequester('foreign-connection', 'Requester notification'))
          .resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable' });
        expect(requesterCollection.capturedReadPaths).toContain(PLUGIN_COLLECTION_GET_HTTP_PATH_V1);
        expect(sent).toHaveLength(1);
        await seedConnection(requesterCollection);
        await expect(notifyRequester('owned-connection', 'Requester connected notification'))
          .resolves.toMatchObject({ attemptedChannels: 1, deliveredChannels: 1 });
        expect(sent).toHaveLength(2);
        expect(sent[1]?.envelope).toEqual({ from: mailbox, to: [mailbox] });
      });
    } finally {
      try {
        await fixture?.dispose();
      } finally {
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(readStoredCredentials).mockReset();
        resetActiveAccountSettingsSnapshotForTests();
      }
    }
  });

  it('reports an explicit email digest as undelivered when the email destination was not selected', async () => {
    const credentials = { token: 'digest-account-token', encryption: null };
    const serverHttpBaseUrl = 'https://home.example';
    const settings = notificationSettingsFixture({});
    setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials)),
      notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
    const send = vi.fn(async (request: Readonly<{ deliveryId: string; channelId: string; destination?: unknown }>) =>
      ({ deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted' as const, evidence: 'provider' as const }));
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.email',
        definition: { id: 'digest', kind: 'plugin', title: 'Email', defaultEnabled: true,
          metadata: { destinationSetup: { pluginId: 'acme.email', localId: 'setup' } } } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true, send }),
    });
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
    const reportsBoardDigest = createCliReportBoardDigestAction({ accountId: 'owner', serverHttpBaseUrl,
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture({ ...board, widgets: [] }) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create: async () => ({ artifactId: 'digest-artifact' }) },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer fixture' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: {}, release: async () => {} })) as never });
    const notification = createCliNotificationActionDeps({ credentials, serverHttpBaseUrl,
      resolvePluginNotifications: () => pluginNotifications }, null);
    const executor = createActionExecutor({ reportsBoardDigest, ...notification } as ActionExecutorDeps);
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      presentUserConfirmation: { actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1 } };
    try {
      await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', channels: [] }, context))
        .resolves.toMatchObject({ ok: true, result: { artifactId: 'digest-artifact', attemptedChannels: 0, deliveredChannels: 0 } });
      await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', channels: ['acme.email/digest'] }, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
          details: { attemptedChannels: 0, deliveredChannels: 0 } });
      expect(send).not.toHaveBeenCalled();
      const destination = {
        connectionId: 'email-connection',
        endpoint: { kind: 'direct', audience: 'direct', id: 'mailbox@example.com' },
        newThread: { recipients: ['recipient@example.com'], subject: 'Board digest' },
      };
      const channelDestinations = [{ channelId: 'acme.email/digest', destination }];
      await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', channels: [], channelDestinations }, context))
        .resolves.toMatchObject({ ok: true, result: { artifactId: 'digest-artifact', attemptedChannels: 1, deliveredChannels: 1 } });
      await expect(executor.execute('notifications.notify_me', { message: 'Finished', channelDestinations }, {
        ...context, presentUserConfirmation: { actionId: 'notifications.notify_me' },
      })).resolves.toMatchObject({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
      expect(send.mock.calls.map(([request]) => request.destination)).toEqual([destination, destination]);
    } finally {
      vi.mocked(axios.post).mockReset();
      resetActiveAccountSettingsSnapshotForTests();
    }
  });

  it('delivers a digest with its message, HTML and pictures under default settings, and only a status to a phone', async () => {
    const credentials = { token: 'digest-account-token', encryption: null };
    const received: { channelId: string; content: { title: string; body: string } }[] = [];
    const receiver = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.writeHead(202); response.end();
    });
    receiver.listen(0, '127.0.0.1'); await once(receiver, 'listening');
    const address = receiver.address();
    if (!address || typeof address === 'string') throw new Error('Loopback receiver unavailable');
    const serverHttpBaseUrl = 'https://home.example';
    let settingsVersion = 0;
    const useSettings = (raw: Readonly<Record<string, unknown>>) => setActiveAccountSettingsSnapshot({ source: 'network',
      settings: notificationSettingsFixture(raw), settingsVersion: ++settingsVersion, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials)),
      notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'builtin:expo_push', kind: 'expo_push', topics: {} }),
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'webhook:board', kind: 'webhook', topics: {},
          url: `http://127.0.0.1:${address.port}/digest`, signingSecretRef: null }),
      ] } });
    const sendPlugin = vi.fn(async (request: Readonly<{ deliveryId: string; channelId: string; body?: string; html?: string; attachments?: readonly unknown[] }>) =>
      ({ deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted' as const, evidence: 'provider' as const }));
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.chat',
        definition: { id: 'room', kind: 'plugin', title: 'Room', defaultEnabled: true } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true, send: sendPlugin }),
    });
    vi.mocked(axios.get).mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/v1/push-tokens')
      ? { tokens: [{ id: 'phone', token: 'ExponentPushToken[test]', createdAt: 1, updatedAt: 1 }] }
      : url.endsWith('/v1/account/encryption/currentness') ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) : { badgeCount: 0 } }));
    vi.mocked(axios.post).mockImplementation(async () => ({ status: 200, data: { html: '<p>Revenue</p><img src="cid:chart">',
      attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }] } }));
    expoPush.send.mockResolvedValue([{ status: 'ok', id: 'push-ticket' }]);
    const reportsBoardDigest = createCliReportBoardDigestAction({ accountId: 'owner', serverHttpBaseUrl,
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture({ ...board, widgets: [] }) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create: async () => ({ artifactId: 'digest-artifact' }) },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer fixture' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: {}, release: async () => {} })) as never });
    const executor = createActionExecutor({ reportsBoardDigest, ...createCliNotificationActionDeps({ credentials, serverHttpBaseUrl,
      resolvePluginNotifications: () => pluginNotifications }, null) } as ActionExecutorDeps);
    const run = (actionId: typeof REPORTS_BOARD_DIGEST_ACTION_ID_V1 | typeof NOTIFICATION_NOTIFY_ME_ACTION_ID, input: unknown) =>
      executor.execute(actionId, input, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        presentUserConfirmation: { actionId } });
    const channels = ['webhook:board', 'acme.chat/room', 'builtin:expo_push'];
    const digest = { boardId: 'revenue', message: 'Monday numbers', channels };
    try {
      useSettings({});
      await expect(run(REPORTS_BOARD_DIGEST_ACTION_ID_V1, digest)).resolves.toMatchObject({ ok: true, result: { deliveredChannels: 3 } });
      expect(received).toEqual([expect.objectContaining({ channelId: 'webhook:board', content: { title: 'Revenue digest', body: 'Monday numbers' } })]);
      expect(sendPlugin.mock.lastCall?.[0]).toMatchObject({ title: 'Revenue digest', body: 'Monday numbers',
        html: '<p>Revenue</p><img src="cid:chart">',
        attachments: [expect.objectContaining({ filename: 'chart.png', bytes: new Uint8Array([1, 2, 3]) })] });
      expect(expoPush.send).toHaveBeenCalledOnce();
      expect(JSON.stringify(expoPush.send.mock.calls)).not.toMatch(/Monday numbers|Revenue/);

      // An agent's own message arrives the same way, and an Account that chose to hide content keeps hiding it.
      await expect(run(NOTIFICATION_NOTIFY_ME_ACTION_ID, { message: 'Agent words', channels: ['webhook:board'] })).resolves.toMatchObject({ ok: true });
      useSettings({ attentionDeliveryPolicyV1: { v: 1, events: { notify_me: { previewBehavior: 'status_only' } } } });
      await expect(run(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { ...digest, channels: ['webhook:board', 'acme.chat/room'] }))
        .resolves.toMatchObject({ ok: true, result: { deliveredChannels: 2 } });
      expect(received.slice(1).map(entry => entry.content.body)).toEqual(['Agent words', '']);
      expect(sendPlugin.mock.lastCall?.[0]).toMatchObject({ body: '' });
      expect(sendPlugin.mock.lastCall?.[0].html).toBeUndefined();
    } finally {
      receiver.close(); await once(receiver, 'close');
      vi.mocked(axios.get).mockReset();
      vi.mocked(axios.post).mockReset();
      expoPush.send.mockReset();
      resetActiveAccountSettingsSnapshotForTests();
    }
  });

  it('uses the admitted requester for an installed BI document Resource and report write', async () => {
    const installedBoard = WorkBoardV1Schema.parse({ ...board, widgets: [{ kind: 'widget', ref: board.widgets![0]!.ref,
      instance: { v: 1, id: 'sales', definition: { kind: 'installed', surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' } },
        bindings: { artifactId: { kind: 'value', value: 'saved-query' } } }, size: 'medium' }] });
    const readUiResource = vi.fn(async () => ({ kind: 'json', contentType: 'application/json', digest: 'document',
      bytes: new TextEncoder().encode(JSON.stringify({ version: 1, root: { kind: 'metric', label: 'Revenue',
        data: { kind: 'value', value: 42 }, value: { path: [], type: 'number' } } })) }));
    const create = vi.fn(async () => ({ artifactId: 'requester-report' }));
    const readInstalledWidget = vi.fn(async () => ({ title: 'Analytics view', availability: 'available' as const,
      inputs: { fields: [{ path: 'artifactId', title: 'Saved view', widget: 'text' as const, required: true }] },
      inputSchema: { type: 'object' as const, properties: { artifactId: { type: 'string' as const } }, required: ['artifactId'], additionalProperties: false },
      documentSource: { kind: 'resource' as const, resourceId: 'view-document' } }));
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
    const requesterHost = { accountId: 'member', serverHttpBaseUrl: 'https://member-home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(installedBoard, true) },
      widgetDefinitionArtifacts: { get: async () => null }, readInstalledWidget, artifactStore: { readCreateMode: async () => 'plain' as const, create },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer member' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource }, release: async () => {} })) as never };
    const action = createCliReportBoardDigestAction({ ...requesterHost,
      accountId: 'installed-owner', readInstalledWidget: async () => { throw new Error('installed Account must not resolve the requester widget'); },
      resolveRequesterHost: () => requesterHost });
    const context = { surface: 'agent', authority: 'account_automation', actionRequestId: 'installed-digest',
      externalActionExecutionAuthorization: { binding: { accountId: 'member' } } } as ActionExecutorContext;
    await expect(action({ boardId: 'revenue', discloseSnapshotToHomeForRender: true } as ReportsBoardDigestInputV1, context))
      .resolves.toMatchObject({ artifactId: 'requester-report' });
    expect(readInstalledWidget).toHaveBeenCalledWith(expect.objectContaining({ surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' } }), context);
    expect(readUiResource).toHaveBeenCalledWith(expect.objectContaining({ requesterAccountId: 'member',
      callerPluginId: ANALYTICS_VIEWS_PLUGIN_ID, resourceId: 'view-document', context: expect.objectContaining({ launchInput: { artifactId: 'saved-query' } }) }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('Analytics view') }));
  });

  it('keeps the original failed paid View receipt out of the Board snapshot', async () => {
    const { analyticsViewDocumentResource } = await import('../../../../../packages/plugins/analytics-views/src/viewWidget');
    const { ANALYTICS_VIEW_DOCUMENT_ID } = await import('@happier-dev/plugin-sdk/resources');
    const originalReceipt = { id: 'bigquery:accepted-job', observedAt: 1, cursor: 'original-private-cursor' };
    const sourceBillingOperand = {
      operation: 'statement.run', mode: 'read', savedQuery: { ownerAccountId: 'member', rowId: 'query', revision: 1 },
      parameters: [{ type: 'text', value: 'private-bound-value' }],
    };
    const readAction = vi.fn(async () => ({ ok: true as const, result: { ok: false, status: 'failed',
      code: 'database_engine_error', cost: { billingPending: originalReceipt }, sourceBillingOperand } }));
    const installedBoard = WorkBoardV1Schema.parse({ ...board, widgets: [{ kind: 'widget', ref: board.widgets![0]!.ref,
      instance: { v: 1, id: 'sales', definition: { kind: 'installed', surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' } },
        bindings: { artifactId: { kind: 'value', value: 'saved-query' } } }, size: 'medium' }] });
    const readUiResource = vi.fn(async ({ context }: { context: Parameters<typeof analyticsViewDocumentResource.runtime.read>[0]['context'] }) => {
      const body = await analyticsViewDocumentResource.runtime.read({
        context, readAction, signal: new AbortController().signal,
        // Resource demand is unused. The admitted Action is the external Machine boundary.
        resources: {} as Parameters<typeof analyticsViewDocumentResource.runtime.read>[0]['resources'],
        observeAction: async () => { throw new Error('A digest only reads the resource'); },
      });
      return { kind: 'json', contentType: 'application/json', digest: 'document',
        bytes: typeof body === 'string' ? new TextEncoder().encode(body) : body };
    });
    const create = vi.fn(async (_input: unknown) => ({ artifactId: 'requester-report' }));
    const readInstalledWidget = vi.fn(async () => ({ title: 'Analytics view', availability: 'available' as const,
      inputs: { fields: [{ path: 'artifactId', title: 'Saved view', widget: 'text' as const, required: true }] },
      inputSchema: { type: 'object' as const, properties: { artifactId: { type: 'string' as const } }, required: ['artifactId'], additionalProperties: false },
      documentSource: { kind: 'resource' as const, resourceId: ANALYTICS_VIEW_DOCUMENT_ID } }));
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
    const requesterHost = { accountId: 'member', serverHttpBaseUrl: 'https://member-home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(installedBoard, true) },
      widgetDefinitionArtifacts: { get: async () => null }, readInstalledWidget, artifactStore: { readCreateMode: async () => 'plain' as const, create },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer member' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource }, release: async () => {} })) as never };
    const action = createCliReportBoardDigestAction({ ...requesterHost,
      accountId: 'installed-owner', readInstalledWidget: async () => { throw new Error('installed Account must not resolve the requester widget'); },
      resolveRequesterHost: () => requesterHost });
    const context = { surface: 'agent', authority: 'account_automation', actionRequestId: 'paid-digest',
      externalActionExecutionAuthorization: { binding: { accountId: 'member' } } } as ActionExecutorContext;
    await expect(action({ boardId: 'revenue', discloseSnapshotToHomeForRender: true } as ReportsBoardDigestInputV1, context))
      .resolves.toMatchObject({ artifactId: 'requester-report' });
    expect(readAction).toHaveBeenCalledOnce();
    await expect(readUiResource.mock.results[0]?.value).rejects.toMatchObject({
      code: 'database_engine_error', details: { ok: false, status: 'failed', code: 'database_engine_error' },
    });
    await expect(readUiResource.mock.results[0]?.value).rejects.not.toMatchObject({
      details: { cost: expect.anything() },
    });
    await expect(readUiResource.mock.results[0]?.value).rejects.not.toMatchObject({
      details: { sourceBillingOperand: expect.anything() },
    });
    expect(create).toHaveBeenCalledOnce();
    const snapshot = create.mock.calls[0];
    expect(JSON.stringify(snapshot)).toContain('database_engine_error');
    expect(JSON.stringify(snapshot)).not.toContain('private-bound-value');
    expect(JSON.stringify(snapshot)).not.toContain('original-private-cursor');
  });

  it('captures once from the authoritative Plugin runtime, persists one snapshot, and requests the authenticated HTML renderer', async () => {
    const release = vi.fn(async () => {});
    const readUiResource = vi.fn(async () => ({
      kind: 'json', contentType: 'application/json', digest: 'resource-digest', bytes: new TextEncoder().encode('{"total":42}'),
    }));
    const create = vi.fn(async () => ({ artifactId: 'report-artifact' }));
    const resolveAuthorizationHeaders = vi.fn(async () => ({ Authorization: 'Bearer requester' }));
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: {
      html: '<p>Revenue</p><img src="cid:chart">',
      attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }],
    } });
    const action = createCliReportBoardDigestAction({
      accountId: 'owner', serverHttpBaseUrl: 'https://home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(board) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create }, resolveAuthorizationHeaders,
      // The plugin runtime and its resource reader are the external Machine boundary under test.
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource }, release })) as never,
    });

    await expect(action({ boardId: 'revenue', channels: ['acme.email/digest'], message: 'Monday numbers', discloseSnapshotToHomeForRender: true } as ReportsBoardDigestInputV1, {
      surface: 'agent', actionRequestId: 'digest-request', authority: 'account_automation',
    })).resolves.toEqual({ artifactId: 'report-artifact', notification: {
      title: 'Revenue digest', message: 'Monday numbers', channels: ['acme.email/digest'],
      html: '<p>Revenue</p><img src="cid:chart">',
      attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }],
    } });
    expect(readUiResource).toHaveBeenCalledWith(expect.objectContaining({
      requesterAccountId: 'owner', callerPluginId: 'acme.sales', expectedCallerOccurrenceId: 'occurrence-1', resourceId: 'summary',
      requesterContext: expect.objectContaining({ agentCaller: true, authority: 'account_automation' }),
      context: expect.objectContaining({ kind: 'surface', mountInstanceKey: expect.stringMatching(/^reports\.board\.digest:/), launchInput: {} }),
    }));
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      creationSource: 'reports.board.digest/digest-request', header: expect.objectContaining({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }),
      body: expect.stringContaining('"revision":{"headerVersion":4,"bodyVersion":7}'),
    }));
    expect(axios.post).toHaveBeenCalledWith('https://home.example/v1/reports/board-digest/render', expect.objectContaining({ artifactId: 'report-artifact',
      oneTimeSnapshot: expect.objectContaining({ consent: 'machine_discloses_snapshot_for_one_time_home_render', snapshot: expect.objectContaining({ v: 1 }) }) }),
      expect.objectContaining({ headers: { Authorization: 'Bearer requester' } }));
    expect(release).toHaveBeenCalledOnce();
  });

  it('uses the admitted requester host and refuses Boards visible only to the installed Account', async () => {
    const release = vi.fn(async () => {});
    const boardAccess = workBoardAccessFixture(board, true);
    const installedRead = vi.fn(async () => workBoardAccessFixture(board));
    const requesterBoardRead = vi.fn<() => Promise<typeof boardAccess | null>>().mockResolvedValue(boardAccess);
    const requesterRead = vi.fn(async () => ({
      kind: 'json', contentType: 'application/json', digest: 'requester-resource-digest', bytes: new TextEncoder().encode('{"total":42}'),
    }));
    const installedCreate = vi.fn(async () => { throw new Error('installed Account must not persist the requester report'); });
    const requesterCreate = vi.fn(async () => ({ artifactId: 'requester-report-artifact' }));
    const resolveRequesterHost = vi.fn();
    const requesterHost = {
      accountId: 'member', serverHttpBaseUrl: 'https://member-home.example',
      boardArtifacts: { readBoardAccess: requesterBoardRead },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create: requesterCreate },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer member' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource: requesterRead }, release })) as never,
    };
    resolveRequesterHost.mockReturnValue(requesterHost);
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
    const action = createCliReportBoardDigestAction({
      accountId: 'installed-owner', serverHttpBaseUrl: 'https://installed-home.example',
      boardArtifacts: { readBoardAccess: installedRead }, widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create: installedCreate },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer installed' }),
      resolveRequesterHost,
    });
    // The authorization is a host-private Action boundary; only its presence selects requester custody here.
    const context = {
      surface: 'agent', authority: 'account_automation', actionRequestId: 'cross-person-digest',
      externalActionExecutionAuthorization: { binding: { accountId: 'member' } },
    } as ActionExecutorContext;

    await expect(action({ boardId: 'revenue', discloseSnapshotToHomeForRender: true } as ReportsBoardDigestInputV1, context)).resolves.toMatchObject({ artifactId: 'requester-report-artifact' });
    expect(resolveRequesterHost).toHaveBeenCalledWith(context);
    expect(installedRead).not.toHaveBeenCalled();
    expect(installedCreate).not.toHaveBeenCalled();
    expect(requesterRead).toHaveBeenCalledWith(expect.objectContaining({ requesterAccountId: 'member' }));
    expect(requesterCreate).toHaveBeenCalledOnce();
    expect(axios.post).toHaveBeenCalledWith('https://member-home.example/v1/reports/board-digest/render', expect.anything(), expect.anything());
    expect(release).toHaveBeenCalledOnce();

    const rendersBeforeRefusal = vi.mocked(axios.post).mock.calls.length;
    requesterBoardRead.mockResolvedValueOnce(null);
    await expect(action({ boardId: 'revenue', discloseSnapshotToHomeForRender: true }, {
      ...context, actionRequestId: 'inaccessible-board-digest',
    })).resolves.toMatchObject({ ok: false, errorCode: 'board_not_found' });
    expect(installedRead).not.toHaveBeenCalled();
    expect(requesterRead).toHaveBeenCalledOnce();
    expect(requesterCreate).toHaveBeenCalledOnce();
    expect(axios.post).toHaveBeenCalledTimes(rendersBeforeRefusal);
  });

  it.each([
    { mode: 'e2ee', errorCode: 'report_render_disclosure_required' },
    { mode: 'unknown', errorCode: 'account_encryption_mode_unavailable' },
  ] as const)('refuses before any Widget read when a $mode Account cannot store or render the digest', async ({ mode, errorCode }) => {
    const post = vi.mocked(axios.post);
    post.mockClear();
    const readUiResource = vi.fn(async () => ({
      kind: 'json', contentType: 'application/json', digest: 'resource-digest', bytes: new TextEncoder().encode('{"total":42}'),
    }));
    const create = vi.fn(async () => ({ artifactId: 'report-artifact' }));
    const requesterHost = {
      accountId: 'member', serverHttpBaseUrl: 'https://member-home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(board) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { create, readCreateMode: async () => mode },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer member' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource },
        release: async () => {} })) as never,
    };
    // The requester's Account decides, not the plain Account this Machine is installed for.
    const action = createCliReportBoardDigestAction({ ...requesterHost, accountId: 'installed-owner',
      artifactStore: { create, readCreateMode: async () => 'plain' as const }, resolveRequesterHost: () => requesterHost });
    const context = { surface: 'agent', authority: 'account_automation',
      externalActionExecutionAuthorization: { binding: { accountId: 'member' } } } as ActionExecutorContext;
    const refusal = { ok: false, errorCode, error: errorCode };
    await expect(action({ boardId: 'revenue' }, context)).resolves.toEqual(refusal);
    await expect(action.quote!({ boardId: 'revenue' }, context, {})).resolves.toEqual(refusal);
    expect(readUiResource).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('preserves the typed E2EE render refusal when releasing the retired runtime fails', async () => {
    const post = vi.mocked(axios.post);
    const release = vi.fn(async () => { throw new Error('plugin runtime disposal failed'); });
    const readUiResource = vi.fn(async () => ({
      kind: 'json', contentType: 'application/json', digest: 'resource-digest', bytes: new TextEncoder().encode('{"total":42}'),
    }));
    const create = vi.fn(async () => ({ artifactId: 'report-artifact' }));
    post.mockResolvedValueOnce({ status: 409, data: { error: 'report_render_disclosure_required' } });
    const action = createCliReportBoardDigestAction({
      accountId: 'owner', serverHttpBaseUrl: 'https://home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(board) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer owner' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource }, release })) as never,
    });

    await expect(action({ boardId: 'revenue' } as ReportsBoardDigestInputV1, {
      surface: 'agent', authority: 'account_automation',
    })).resolves.toEqual({ ok: false, errorCode: 'report_render_disclosure_required', error: 'report_render_disclosure_required' });
    expect(readUiResource).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith('https://home.example/v1/reports/board-digest/render', { artifactId: 'report-artifact' }, expect.any(Object));
    expect(release).toHaveBeenCalledOnce();
  });
});
