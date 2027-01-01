import { expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { AUTH_TOKEN_KIND_AUTHORITIES, createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import {
  AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, AutomationEventStoredDefinitionsReadHttpRequestV1Schema,
  AutomationEventStoredDefinitionsReadResultV1Schema,
} from '@happier-dev/protocol/automations/event';
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { compilePluginJsonSchema } from '@happier-dev/plugin-sdk/manifest';
import { randomBytes, randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_GET_ACTION_ID_V1, ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { ActionSessionAddressV1Schema } from '@happier-dev/protocol/actions/sessionAddressV1';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createWorkflowAccountRunActionOwner, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol';
import { materializeWorkflowAcceptedSnapshotV1, readMorningDigestV1, sendMorningDigestV1 } from '@happier-dev/protocol/workflows';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { HealthCheckAlertChannelV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { TELEGRAM_CHANNEL_ACTION_IDS } from '../../../../../packages/plugins/channel-telegram/src/constants';
import { morningDigest } from '../../../../../packages/protocol/src/workflows/builtins/morningDigest';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { preparePluginAccountCollectionContractV1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { createCliNotificationActionDeps } from '@/session/actions/cliActionDeps/notifications';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { notificationCatalogFixture, notificationSettingsFixture } from '@/notifications/activity/activityNotification.testkit';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createHttpCollectionBoundary } from '@/plugins/runtime/context/accountPluginDataStorage.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { readStoredCredentials } from '@/persistence';
import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { CHANNEL_STATE_COLLECTION } from '../../../../../packages/plugins/channels/src/collections';
import { createCurrentConversationConnectionFixture } from '../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture';
import { CHANNELS_PLUGIN } from '../../../../../packages/plugins/channels/src/manifest';
import { createCliReportBoardDigestAction } from './createReportBoardDigestAction';
import { REPORT_SNAPSHOT_RENDER_PATH_V1 } from '@happier-dev/protocol/reports/reportRenderV1';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';

vi.mock('@/api/client/credentialAxios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
const providerFetch = vi.hoisted(() => vi.fn<typeof fetch>());
// The chat services are the outward boundary; everything that chooses the bot account stays real.
vi.mock('@/utils/loadUndici', async importOriginal => {
  const { loadUndici } = await importOriginal<typeof import('@/utils/loadUndici')>();
  return { loadUndici: async () => ({ ...await loadUndici(), fetch: providerFetch }) };
});
// No live update channel to the Home, so its answers come over HTTP.
vi.mock('socket.io-client', () => ({ io: () => { throw new Error('No live Home channel in this test'); } }));
vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: vi.fn(async () => null),
}));

const board = WorkBoardV1Schema.parse({
  id: 'revenue', name: 'Revenue', source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false, widgets: [],
});

it('uses the selected provider credential for Telegram, Slack and Discord Digest delivery and refuses foreign or withdrawn credentials', async () => {
  const accountId = 'channel-custodian';
  const requesterId = 'other-requester';
  const machineId = 'channel-machine';
  const serverIdentityId = 'srv_channel_fixture';
  const serverHttpBaseUrl = 'https://channel-home.example';
  const makeCredentials = (sub: string) => ({
    token: `e30.${Buffer.from(JSON.stringify({ sub,
      provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } })).toString('base64url')}.fixture`,
    encryption: null,
  });
  const credentials = makeCredentials(accountId);
  const requesterCredentials = makeCredentials(requesterId);
  const settings = notificationSettingsFixture({ notificationsSettingsV1: { pushEnabled: false } });
  const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, updatedAt: 1 });
  const collection = createHttpCollectionBoundary(CHANNEL_STATE_COLLECTION.indexes, 'plain');
  const requesterCollection = createHttpCollectionBoundary(CHANNEL_STATE_COLLECTION.indexes, 'plain');
  const providerFixtures: ReadonlyArray<{
    name: string;
    contributionId: string;
    purpose: string;
    accountId: string;
    key: string;
    config: Record<string, string | boolean>;
    endpoint: { kind: string; audience: string; id: string };
    env: Record<string, string>;
  }> = [
    { name: 'telegram', contributionId: 'telegram-provider', purpose: 'telegram-bot-credential',
      accountId: 'bot:123', key: 'telegram-bot:123',
      config: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
      endpoint: { kind: 'direct', audience: 'direct', id: '456' },
      env: { TELEGRAM_BOT_TOKEN: '123:fixture-telegram-selected' } },
    { name: 'slack', contributionId: 'slack-provider', purpose: 'slack-credentials',
      accountId: 'slack-selected', key: 'slack:team:T1:app:A1',
      config: { teamId: 'T1', appId: 'A1', botUserId: 'U1', botId: 'B1', label: 'Happier' },
      endpoint: { kind: 'shared', audience: 'shared', id: 'slack:T1:channel:C1' },
      env: { SLACK_BOT_TOKEN: 'xoxb-fixture-selected', SLACK_APP_TOKEN: 'xapp-fixture-selected' } },
    { name: 'discord', contributionId: 'discord-provider', purpose: 'discord-bot-credential',
      accountId: 'discord-selected', key: 'discord:application:application-1',
      config: { applicationId: 'application-1', botUserId: 'discord-bot-1' },
      endpoint: { kind: 'shared', audience: 'shared', id: 'discord:channel:channel-1' },
      env: { DISCORD_BOT_TOKEN: 'fixture-discord-selected' } },
  ];
  const providers = providerFixtures.map(provider => {
    const pluginId = `happier.channel.${provider.name}`;
    const credentialRef = { service: { pluginId, localId: `${provider.name}-bot` }, accountId: provider.accountId };
    return { ...provider, pluginId, credentialRef, channelId: `${pluginId}/alerts`,
      destination: { connectionId: `${provider.name}-connection`, endpoint: provider.endpoint } };
  });
  const contribution = projectPluginAccountCollectionDeclaration(CHANNEL_STATE_COLLECTION.id, CHANNEL_STATE_COLLECTION);
  const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: CHANNELS_PLUGIN.manifest.id, contribution });
  for (const provider of providers) {
    const value = createCurrentConversationConnectionFixture({
      connectionId: provider.destination.connectionId,
      authority: {
        providerPluginId: provider.pluginId, providerContributionSelection: { contributionId: provider.contributionId },
        providerSetupInput: {}, credentialRef: provider.credentialRef, providerConnectionKey: provider.key,
        providerConfig: provider.config, routingIdentityKey: 'd'.repeat(43), integrationPrincipal: { id: provider.accountId },
        authorityEpoch: 1, transportOrigin: { serverIdentityId, machineId },
      },
    });
    const row = encodePluginCollectionLogicalValueV1({ contract, value, encryptionMode: 'plain', material: null,
      isValidLogicalValue: compilePluginJsonSchema(contract.schema), writePolicy: null, randomBytes });
    if (row.status !== 'encoded') throw new Error(`Fixture connection did not encode: ${row.reason}`);
    const body = JSON.stringify({ pluginId: contract.pluginId, collectionId: contract.collectionId,
      operations: [{ kind: 'put', rowId: row.rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
        content: row.content, projection: row.projection }],
      writerContext: { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest } });
    await collection.http.post(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, body);
    // The requester can see its own saved row but cannot open the Machine custodian's credential.
    if (provider.name === 'telegram') await requesterCollection.http.post(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, body);
  }
  const unexpected = async (): Promise<never> => { throw new Error('Notification must not change credential selection'); };
  const materialized: string[] = [];
  let telegramWithdrawn = false;
  const owner = createConnectedAccountPurposeBindingOwner({
    credentialOwnerAccountId: accountId,
    store: { async read() {
      return { v: 1, bindings: providers.map(provider => ({
        purpose: { consumer: { pluginId: provider.pluginId, localId: 'alerts' }, purpose: provider.purpose },
        target: { kind: 'account', account: { service: provider.credentialRef.service, accountId: 'unrelated-default' } },
      })) };
    }, update: unexpected, subscribe: () => ({ dispose() {} }) },
    selectTarget: unexpected, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
    async resolveTarget(target) {
      if (target.kind !== 'account' || (telegramWithdrawn && target.account.accountId === 'bot:123')) return null;
      return { account: target.account, displayName: 'Fixture credential' };
    },
    async materializeAccount({ account, request }) {
      const provider = providers.find(candidate => candidate.pluginId === account.service.pluginId
        && candidate.accountId === account.accountId);
      if (!provider || (telegramWithdrawn && provider.name === 'telegram')) throw new Error('Credential is unavailable');
      materialized.push(account.accountId);
      if (request.kind !== 'environment') throw new Error('Unexpected credential shape');
      return { kind: 'environment', env: Object.fromEntries(request.keys.map(key => [key, provider.env[key] ?? ''])) };
    },
  });
  const effects: { provider: string; payload: string; selectedCredential: boolean }[] = [];
  const response = (data: unknown) => Response.json(data);
  providerFetch.mockImplementation(async (url, init) => {
    const { hostname, pathname } = new URL(String(url));
    const auth = new Headers(init?.headers).get('authorization');
    const body = init?.body;
    const payload = ArrayBuffer.isView(body) ? new TextDecoder().decode(body) : String(body);
    if (hostname === 'api.telegram.org') {
      if (pathname.endsWith('/getChat')) return response({ ok: true, result: { id: 456, type: 'private' } });
      if (pathname.endsWith('/sendMessage')) {
        effects.push({ provider: 'telegram', payload, selectedCredential: pathname.includes('123:fixture-telegram-selected') });
        return response({ ok: true, result: { message_id: 88 } });
      }
    }
    if (hostname === 'slack.com') {
      if (pathname.endsWith('/auth.test')) return response({ ok: true, team_id: 'T1', user_id: 'U1', bot_id: 'B1' });
      if (pathname.endsWith('/bots.info')) return response({ ok: true, bot: { id: 'B1', user_id: 'U1', app_id: 'A1', name: 'Happier' } });
      if (pathname.endsWith('/conversations.info')) return response({ ok: true, channel: { id: 'C1', name: 'QA' } });
      if (pathname.endsWith('/chat.postMessage')) {
        effects.push({ provider: 'slack', payload, selectedCredential: auth === 'Bearer xoxb-fixture-selected' });
        return response({ ok: true, channel: 'C1', ts: '1700000000.000002' });
      }
    }
    if (hostname === 'discord.com') {
      if (pathname.endsWith('/oauth2/applications/@me')) return response({ id: 'application-1' });
      if (pathname.endsWith('/users/@me')) return response({ id: 'discord-bot-1', username: 'Happier', bot: true });
      if (pathname.endsWith('/channels/channel-1')) return response({ id: 'channel-1', type: 0, name: 'Alerts' });
      if (pathname.endsWith('/channels/channel-1/messages')) {
        effects.push({ provider: 'discord', payload, selectedCredential: auth === 'Bot fixture-discord-selected' });
        return response({ id: 'message-1', channel_id: 'channel-1' });
      }
    }
    throw new Error('Unexpected fixture provider HTTP call');
  });
  await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    const scopeKey = resolveAccountSettingsScopeKey(credentials);
    const snapshot = { source: 'network' as const, settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog };
    setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey });
    vi.mocked(readStoredCredentials).mockResolvedValue(credentials);
    await ensureLocalMachineId({ accountId, initialMachineId: machineId });
    vi.mocked(axios.get).mockImplementation(async url => {
      switch (new URL(url).pathname) {
        case '/v1/account/encryption/currentness':
          return { status: 200, data: currentness };
        case '/v1/account/profile':
          return { status: 200, data: { id: accountId } };
        case '/v2/account/settings':
          return { status: 200, data: { version: 1, content: { t: 'plain', v: settings } } };
        default:
          throw new Error('Unexpected Home GET in selected-credential fixture');
      }
    });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      const path = new URL(url).pathname;
      const availability = readBundledPluginAvailabilityHttpFixture(path, body);
      if (availability !== undefined) return { status: 200, data: availability };
      // The Home has no Automation that listens to these bots.
      if (path === AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1) {
        const { caller } = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(body);
        return { status: 200, data: AutomationEventStoredDefinitionsReadResultV1Schema.parse({ kind: 'page', revision: '1',
          definitions: [], nextCursor: null, eventDeclarationRelease: {
            release: { pluginId: caller.pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` } }) };
      }
      if (path === REPORT_SNAPSHOT_RENDER_PATH_V1) return { status: 200, data: { html: '<p>Revenue</p>', attachments: [] } };
      throw new Error('Unexpected fixture Home HTTP call');
    });
    let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    try {
      fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
        pluginIds: [CHANNELS_PLUGIN.manifest.id, ...providers.map(provider => provider.pluginId)],
        resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId }),
        connectedAccounts: owner, actionFormConnectedAccounts: owner,
        accountStorageDependencies: { http: { get: collection.http.get, post(url, body, { headers }) {
          if (headers && typeof headers === 'object' && 'Authorization' in headers
            && headers.Authorization === `Bearer ${requesterCredentials.token}`) return requesterCollection.http.post(url, body);
          return collection.http.post(url, body);
        } }, readCredentials: async () => credentials, resolveBaseUrl: () => serverHttpBaseUrl, isCurrentAccount: () => true,
          resolveAccountScopeKey: () => scopeKey, resolveAccountEncryptionCurrentness: async () => currentness },
      } });
      if (!fixture.registry.pluginNotifications) throw new Error('Notification sender runtime did not activate');
      const offered = await fixture.registry.pluginNotifications.availableHostChannels();
      expect(offered.map(channel => channel.value).sort()).toEqual(providers.map(channel => channel.channelId).sort());
      const notification = createCliNotificationActionDeps({ credentials, serverHttpBaseUrl,
        resolvePluginNotifications: () => fixture?.registry.pluginNotifications }, async request => runReader(request));
      // Store a completed Morning brief at the Home boundary and reopen it through the real Run reader.
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: morningDigest,
        context: { source: { kind: 'inline' }, inputs: { leads: [{ serverId: serverIdentityId, sessionId: 'private-lead' }] },
          machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct', originSessionId: 'private-lead' },
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
          authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true,
          resolveSessionTarget: async value => {
            const address = ActionSessionAddressV1Schema.parse(typeof value === 'string' ? { serverId: serverIdentityId, sessionId: value } : value);
            return address.serverId === serverIdentityId && address.sessionId === 'private-lead' ? { address, machineId } : null;
          },
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const runOwners = new Map<string, ReturnType<typeof createWorkflowAccountRunActionOwner>>();
      const runReader: NonNullable<ActionExecutorDeps['workflowAction']> = request => {
        const runOwner = runOwners.get(request.context.runtimeAccountId ?? '');
        if (!runOwner) throw new Error('No Home storage for this requester');
        return runOwner.execute(request);
      };
      const retainBrief = async (ownerAccountId: string, text: string) => {
        const runId = randomUUID();
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: ownerAccountId, runId },
          acceptedSnapshot: { ...accepted.snapshot, morningDigestSpan: { kind: 'first', periodMs: 86_400_000 } },
        }));
        const runStore = createWorkflowRunStorageTestkit({
          runId, accountId: ownerAccountId, machineId, origin: { kind: 'direct' }, acceptedEnvelope,
        });
        const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: ownerAccountId, runId },
          checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: randomUUID(), nextSequence: '1',
            frontier: { nextBlockOrdinal: morningDigest.blocks.length, paused: false } },
        }));
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId: ownerAccountId, runId },
          finalResult: { kind: 'happier.workflow-final-result.v1', producerInvocation: { recordId: randomUUID() },
            result: { kind: 'json', value: [{ index: 0, results: {
              recap: { view: 'recap', sessionId: 'private-lead', status: 'ready',
                recap: { source: 'synopsis', text, atMs: Date.parse(runStore.run().createdAt) } },
            } }] },
          },
        }));
        await runStore.execute({ operation: 'transition', runId, expectedRevision: runStore.run().revision,
          state: 'succeeded', custodyState: 'settled', checkpointEnvelope, resultEnvelope });
        runOwners.set(ownerAccountId, createWorkflowAccountRunActionOwner({
          storage: runStore, resolveAccountId: async () => ownerAccountId, randomBytes,
          definitions: { get: async () => null }, normalizeAbsolutePath: path => path,
          resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        }));
        return runId;
      };
      const person: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: accountId, serverId: serverIdentityId };
      const openBrief = async (runId: string, context: ActionExecutorContext) =>
        readMorningDigestV1(WorkflowRunGetResultV1Schema.parse(await runReader({
          actionId: WORKFLOW_RUN_GET_ACTION_ID_V1, input: { runId, includeUsage: false }, context,
        })), []);
      const runId = await retainBrief(accountId, 'Review the morning handoff');
      const brief = await openBrief(runId, person);
      if (!brief) throw new Error('Stored Morning brief did not reopen');
      expect(brief.changes).toMatchObject([{ recap: { text: 'Review the morning handoff' } }]);
      const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        presentUserConfirmation: { actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID } };
      const destinations = providers.map(({ channelId, destination }) => ({ channelId, destination }));
      const reportsBoardDigest = createCliReportBoardDigestAction({ accountId, serverHttpBaseUrl,
        boardArtifacts: { readBoardAccess: async () => ({ board, revision: { headerVersion: 4, bodyVersion: 7 }, canEdit: true, isShared: false, othersCanWrite: false }) },
        widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { readCreateMode: async () => 'plain' as const, create: async () => ({ artifactId: 'provider-report' }) },
        resolveAuthorizationHeaders: async () => ({}), acquirePluginRuntimeRegistryLease: () => fixture!.controller.acquireRuntimeRegistry() });
      const ownDelivery = await createActionExecutor({ reportsBoardDigest, ...notification } as ActionExecutorDeps)
        .execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', message: 'Fixture selected provider credential',
          channelDestinations: destinations }, { ...context, presentUserConfirmation: { actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1 } });

      const installationId = 'channel-installation';
      const target = { kind: 'machine' as const, machineId };
      const isCurrent = async () => true;
      const requesterSnapshot = { ...snapshot, scopeKey: resolveAccountSettingsScopeKey(requesterCredentials) };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-requester-root', binding: {
        serverIdentityId, accountId: requesterId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', machineId, installationId, actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
        requestId: 'credential-refusal', requestEnvelopeDigest: 'A'.repeat(43), target,
      } });
      const projected = await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId,
        bootstrap: { credentials: requesterCredentials, serverHttpBaseUrl, isCurrent,
          attribution: { serverId: serverIdentityId, accountId: requesterId, machineId, installationId } },
      });
      if (!projected) throw new Error('Fixture requester custody was not admitted');
      const requesterAuthorization = rebindRequesterAccountActionContext(projected, projected, {
        authorization: projected, credentials: requesterCredentials, serverHttpBaseUrl, isCurrent,
        savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials: requesterCredentials,
          snapshot: requesterSnapshot, serverHttpBaseUrl, isCurrent }),
        accountSettingsContext: { ...requesterSnapshot, whenRefreshed: null }, accountEncryptionCurrentness: currentness,
        resolveEncryption: async () => null, refreshAccountSettings: isCurrent,
        subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
      });
      const refused = await notification.notificationsNotifyMe!({ message: 'Foreign credential must stay closed',
        channelDestinations: [destinations[0]!] }, {
        surface: 'agent', authority: 'account_automation',
        actionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
        actionRequestId: 'credential-refusal', serverId: serverIdentityId, serverIdentityId, externalActionTarget: target,
        externalActionExecutionAuthorization: requesterAuthorization,
      });
      expect(ownDelivery).toMatchObject({ ok: true, result: { attemptedChannels: 3, deliveredChannels: 3 } });
      expect(refused).toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable' });
      expect(requesterCollection.capturedReadPaths).toContain(PLUGIN_COLLECTION_GET_HTTP_PATH_V1);

      telegramWithdrawn = true;
      const withdrawn = await notification.notificationsNotifyMe!({ message: 'A withdrawn credential must stay closed',
        channelDestinations: [destinations[0]!] }, context);
      expect(withdrawn).toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable' });
      // The bots' own receivers open the same accounts; no other account is ever opened.
      expect([...new Set(materialized)].sort()).toEqual(providers.map(provider => provider.accountId).sort());
      expect(effects.sort((a, b) => a.provider.localeCompare(b.provider))).toEqual(
        ['discord', 'slack', 'telegram'].map(provider => ({ provider, selectedCredential: true,
          payload: expect.stringContaining('Fixture selected provider credential') })));

      telegramWithdrawn = false;
      const telegram = providers[0]!;
      const destination = { channelId: telegram.channelId, destination: {
        connectionId: telegram.destination.connectionId, endpoint: { kind: 'shared', audience: 'shared', id: '-100456' },
      } } satisfies HealthCheckAlertChannelV1;
      const executor = createActionExecutor(notification as ActionExecutorDeps);
      const change = brief.changes[0];
      if (!change || !('recap' in change)) throw new Error('The saved brief has no recap');
      const message = change.recap.text;
      const send = (choice: HealthCheckAlertChannelV1, confirmed = true) => sendMorningDigestV1({
        brief, destination: choice, message, context: { ...person, actionRequestId: randomUUID() },
        async review(input) {
          expect(input).toMatchObject({ open: { kind: 'workflow_run', runId }, channelDestinations: [choice] });
          return confirmed;
        },
        execute: executor.execute,
      });
      await expect(send(destination, false)).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
      expect(effects).toHaveLength(3);
      await expect(send(destination)).resolves.toMatchObject({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
      expect(effects[3]).toMatchObject({ provider: 'telegram', selectedCredential: true, payload: expect.stringContaining(message) });
      expect(effects[3]?.payload).toContain('-100456');

      const rawDelivery = await executeContributedAction({ runtimeRegistry: fixture.registry,
        actionId: buildQualifiedPluginContributionKey({ pluginId: telegram.pluginId, localId: TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver }),
        input: { v: 1, ...destination.destination, providerConnectionKey: telegram.key,
          providerConfig: telegram.config, providerConfigVersion: 1, credentialRef: telegram.credentialRef,
          content: { text: message }, deliveryKey: 'brief-raw-app', linkPreviewPolicy: 'suppress' },
        context: { surface: 'ui', invocationSurface: 'ui' }, approvalContext: person,
      });
      expect(rawDelivery).toMatchObject({ matched: true, result: { ok: false, errorCode: 'plugin_action_unavailable' } });
      await expect(send({ ...destination, destination: { ...destination.destination,
        endpoint: { kind: 'direct', audience: 'direct', id: '-100456' },
      } })).resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
        details: { notReached: [{ channelId: destination.channelId, reason: 'notification_delivery_unavailable' }] } });
      await expect(send({ ...destination, destination: { ...destination.destination, connectionId: 'missing-connection' } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
          details: { notReached: [{ channelId: destination.channelId, reason: 'notification_connection_unavailable' }] } });
      const requesterPerson: ActionExecutorContext = { ...person, runtimeAccountId: requesterId,
        actionRequestId: 'credential-refusal', externalActionTarget: target };
      const requesterRunId = await retainBrief(requesterId, 'Requester morning handoff');
      const requesterBrief = await openBrief(requesterRunId, requesterPerson);
      if (!requesterBrief) throw new Error('The requester brief did not reopen');
      await expect(sendMorningDigestV1({
        brief: requesterBrief, destination, message: 'Requester morning handoff',
        context: requesterPerson, async review(input) {
          expect(input).toMatchObject({ open: { kind: 'workflow_run', runId: requesterRunId }, channelDestinations: [destination] });
          return true;
        },
        async execute(_actionId, input, context) {
          // Model Home forwarding the signed requester to the receiving machine.
          const delivery = await notification.notificationsNotifyMe!(input, {
            ...context, serverIdentityId, externalActionExecutionAuthorization: requesterAuthorization,
          });
          return isActionExecuteFailure(delivery) ? delivery : { ok: true, result: delivery };
        },
      })).resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
        details: { notReached: [{ channelId: destination.channelId, reason: 'plugin_action_form_connected_account_options_unavailable' }] } });
      await expect(openBrief(requesterRunId, requesterPerson)).resolves.toEqual(requesterBrief);

      telegramWithdrawn = true;
      await expect(send(destination)).resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
        details: { notReached: [{ channelId: destination.channelId, reason: expect.any(String) }] } });
      expect(effects).toHaveLength(4);
      await expect(openBrief(runId, person)).resolves.toEqual(brief);
    } finally {
      await fixture?.dispose();
      providerFetch.mockReset();
      vi.mocked(axios.get).mockReset();
      vi.mocked(axios.post).mockReset();
      vi.mocked(readStoredCredentials).mockReset();
      resetActiveAccountSettingsSnapshotForTests();
    }
  });
});
