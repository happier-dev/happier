import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { AutomationSourceSelectorIdV1Schema, PluginJsonValueV2Schema, PluginNotificationChannelContributionV2Schema } from '@happier-dev/protocol';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { x25519 } from '@noble/curves/ed25519';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } from '@happier-dev/database-protocol';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/socketRpc';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readArtifactMutationKind, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { PushNotificationClient } from '@/api/pushNotifications';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createSavedHealthChecksHost } from '@/deployments/healthChecks/savedHealthChecks';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createCliHealthCheckSourceReader } from '@/session/actions/workflowTriggers';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { registerDaemonCommittedServiceHealthDeliveryRpcHandler } from './committedServiceHealthDelivery';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createEphemeralPluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createStablePluginNotificationsOwner } from '@/plugins/runtime/invocation/services/notifications';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PLUGIN_MANIFEST as slackManifest, activate as activateSlack } from '@happier-dev/plugins-channel-slack';
import { PLUGIN_MANIFEST as discordManifest, activate as activateDiscord } from '@happier-dev/plugins-channel-discord';
import { PLUGIN_MANIFEST as telegramManifest, activate as activateTelegram } from '@happier-dev/plugins-channel-telegram';
import { PLUGIN_MANIFEST as emailManifest } from '@happier-dev/plugins-channel-email';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import {
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1, CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1,
  ConversationNotificationDestinationSetupResultV1Schema,
} from '@happier-dev/channels-protocol';
import type { NotificationSendRequest } from '@happier-dev/plugin-sdk/notifications';
import { createEmailTransportFixture, connection as emailConnection } from '../../../../../packages/plugins/channel-email/testkit/emailTransportFixture';
import { parseEmail } from '../../../../../packages/plugins/channel-email/src/email/parse';

type Provider = 'Discord' | 'Telegram' | 'Email';
type HostHttpRequest = Parameters<PluginInvocationContext['services']['http']['request']>[0];

/** The Action service of a sending chat plugin: Channels answers with the connection, the plugin's own delivery runs for real. */
function routeChatPluginActions(options: Readonly<{
  kit: Awaited<ReturnType<typeof createPluginTestkit>>;
  connection: Readonly<{ connectionId: string }>;
  context: () => PluginInvocationContext;
}>) {
  return { execute: async (action: Readonly<{ pluginId: string; localId: string }>, input: unknown) => {
    if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
      return { [options.connection.connectionId]: options.connection };
    }
    const context = options.context();
    const deliver = options.kit.registration('actions', CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1);
    if (action.pluginId !== context.plugin.id || action.localId !== CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1 || !deliver) {
      throw new Error(`Unexpected Action ${action.pluginId}/${action.localId}`);
    }
    return deliver(StrictJsonValueSchema.parse(input), { ...context, caller: { kind: 'plugin', pluginId: context.plugin.id, contribution: context.contribution,
      occurrenceId: 'chat-plugin', sourceCustody: { kind: 'development', registeredRootId: 'chat-plugin' } } });
  } };
}

async function prepareHealthChannel(provider: Provider) {
  const selector = 'notifications/setup';
  const channel = 'alerts';
  const sends: Array<{ recipient: string; text: string }> = [];
  if (provider === 'Email') {
    const email = await createEmailTransportFixture();
    try {
      const setup = ConversationNotificationDestinationSetupResultV1Schema.parse(await email.invoke(selector, {
        connectionId: emailConnection.connectionId, query: 'alice@example.com',
      }));
      if (setup.kind !== 'resolved' || setup.destinations.length !== 1) throw new Error('Expected one Email destination');
      return {
        manifest: emailManifest,
        destination: setup.destinations[0]!,
        recipient: 'alice@example.com',
        send: (request: NotificationSendRequest) => email.notify(request),
        readSends: () => Promise.all(email.submissions.map(async submission => ({
          recipient: submission.envelope.to.join(','),
          text: (await parseEmail(Buffer.from(submission.mimeBase64, 'base64'), { bodyFormat: 'text' })).text,
        }))),
        dispose: () => email.dispose(),
      };
    } catch (error) {
      await email.dispose();
      throw error;
    }
  }

  const discord = provider === 'Discord';
  const manifest = discord ? discordManifest : telegramManifest;
  const kit = await createPluginTestkit({ manifest, module: { activate: discord ? activateDiscord : activateTelegram } });
  try {
    const sender = kit.registration('notificationChannels', channel);
    const setup = kit.registration('actions', selector);
    if (!sender || !setup) throw new Error('Expected a registered provider sender and destination setup');
    const recipient = discord ? '111111111111111111' : '456';
    const connection = { v: 1, connectionId: 'fixture-connection',
      providerConnectionKey: discord ? 'discord:application:application-1' : 'telegram-bot:123',
      providerConfigVersion: 1, providerConfig: discord
        ? { applicationId: 'application-1', botUserId: 'discord-bot-1' }
        : { botUsername: 'HappierBot', canReadAllGroupMessages: false },
      credentialRef: { service: { pluginId: manifest.id, localId: discord ? 'discord-bot' : 'telegram-bot' },
        accountId: discord ? 'bot:discord-bot-1' : 'bot:123' },
      authorityEpoch: 1, enabled: true, deletionState: 'none', requiresFullSharedMessageContent: false };
    const request = async ({ url, method, body }: HostHttpRequest) => {
      const pathname = new URL(url).pathname;
      const decoded = body ? JSON.parse(new TextDecoder().decode(body)) : {};
      let result: unknown;
      if (discord) {
        const match = /\/channels\/(\d+)(\/messages)?$/.exec(pathname);
        if (!match) throw new Error('Unexpected Discord HTTP operation');
        if (method === 'POST' && match[2]) {
          sends.push({ recipient: match[1]!, text: decoded.content });
          result = { id: 'message-1', channel_id: match[1] };
        } else {
          result = { id: match[1], type: 1 };
        }
      } else if (pathname.endsWith('/getChat')) {
        result = { ok: true, result: { id: Number(decoded.chat_id), type: 'private' } };
      } else if (pathname.endsWith('/sendMessage')) {
        sends.push({ recipient: String(decoded.chat_id), text: decoded.text });
        result = { ok: true, result: { message_id: 88 } };
      } else {
        throw new Error('Unexpected Telegram HTTP operation');
      }
      return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(result)) };
    };
    // These are host-service boundaries. Destination parsing, provider selection, credentials
    // use and message delivery execute the registered plugin code.
    const context: PluginInvocationContext = { plugin: { id: manifest.id, version: manifest.version }, surface: 'plugin',
      contribution: { id: channel, qualifiedId: `${manifest.id}/notificationChannels/${channel}` },
      invokedAtMs: 1, signal: new AbortController().signal, services: {
        actions: routeChatPluginActions({ kit, connection, context: () => context }),
        connectedAccounts: { materialize: async () => ({ kind: 'environment', env: discord
          ? { DISCORD_BOT_TOKEN: 'bot-token' } : { TELEGRAM_BOT_TOKEN: '123:bot-token' } }) },
        http: { request },
      },
    } as unknown as PluginInvocationContext;
    const selection = ConversationNotificationDestinationSetupResultV1Schema.parse(await setup({
      connectionId: connection.connectionId, query: recipient,
    }, context));
    if (selection.kind !== 'resolved' || selection.destinations.length !== 1) {
      throw new Error(`Expected one ${provider} destination`);
    }
    return {
      manifest, destination: selection.destinations[0]!, recipient,
      send: (notification: NotificationSendRequest, signal: AbortSignal) => sender(notification, { ...context, signal }),
      readSends: () => sends.slice(),
      dispose: () => kit.dispose(),
    };
  } catch (error) {
    await kit.dispose();
    throw error;
  }
}


afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

describe('committed service health receiver admission', () => {
  it('binds the Home identity once at receiver admission', async () => {
    const source = await readFile(new URL('./committedServiceHealthDelivery.ts', import.meta.url), 'utf8');
    expect([...source.matchAll(/\bisServerProfileHomeIdentity\(/g)]).toHaveLength(1);
    expect([...source.matchAll(/\breadAccountIdFromToken\(/g)]).toHaveLength(0);
  });
  it.each([
    { mode: 'plain', provider: 'Expo Push' },
    { mode: 'e2ee', provider: 'Slack' },
    { mode: 'e2ee', provider: 'Discord' },
    { mode: 'e2ee', provider: 'Telegram' },
    { mode: 'e2ee', provider: 'Email' },
  ] as const)('delivers the exact private $mode revision through $provider', async ({ mode, provider }) => {
    const accountId = 'health-owner';
    const homeId = 'srv_committed_health';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = { token, encryption: mode === 'plain' ? null
      : { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey),
        contentRoot: deriveAccountContentRootV2(machineKey) } };
    const currentness = await createAccountSealCurrentnessFixture(credentials, homeId);
    const baseUrl = `http://committed-health-${mode}.test`;
    const rows = new Map<string, { id: string } & Record<string, unknown>>();
    const reads: string[] = [];
    let savedSource: ReturnType<typeof AutomationDefinitionDetailSchema.parse> | null = null;
    let sourceReads = 0;
    let sourceUnavailable = false;
    let pushRegistrationUnavailable = false;
    // Only Home HTTP, installed-runtime lifetime and native push are boundary
    // substitutes; RPC admission, C1 codecs/privacy and dispatch remain real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const target = new URL(String(url));
      const path = target.pathname;
      reads.push(path);
      if (path === '/v1/push-tokens' && pushRegistrationUnavailable) throw new Error('Fixture Home unavailable');
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (target.pathname + target.search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1
        || path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), [...rows.values()]) };
      const row = rows.get(path.split('/')[3]!);
      if (row && path.endsWith('/recipients')) return { status: 200, data: {
        artifactId: row.id, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
        callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey, recipients: [],
      } };
      return row ? { status: 200, data: row } : { status: 404, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, input: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v3/automations/query') {
        sourceReads++;
        if (sourceUnavailable) throw Object.assign(new Error('Saved source unavailable'), { code: 'health_source_access_unavailable' });
        return { status: 200, data: { automations: savedSource ? [savedSource] : [], nextCursor: null } };
      }
      if (path === '/v1/artifacts/read') {
        reads.push(path);
        return artifactReadResponse(input, id => rows.get(id) ?? null);
      }
      const mutation = readCarrierMutation(input);
      const id = typeof mutation.id === 'string' ? mutation.id : path.split('/').at(-1)!;
      const previous = rows.get(id);
      const version = Number(previous?.bodyVersion ?? 0) + 1;
      const kind = readArtifactMutationKind(input, mutation);
      rows.set(id, { ...previous, ...mutation, id, ownerAccountId: accountId, access: 'owner',
        kind: kind.kind ?? previous?.kind ?? null, kindHint: kind.kind === null ? previous?.kindHint ?? null : kind.kindHint,
        publicAudience: 'none', encryptionMode: mode, headerVersion: version, bodyVersion: version,
        seq: version, createdAt: 1, updatedAt: version });
      return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });
    const realSend = PushNotificationClient.prototype.sendToAllDevicesAsync;
    const push = vi.spyOn(PushNotificationClient.prototype, 'sendToAllDevicesAsync').mockResolvedValue(true);
    let settingsVersion = 0;
    const setSettings = (settings: ReturnType<typeof accountSettingsParse>) => setActiveAccountSettingsSnapshot({
      source: 'network', settings, settingsVersion: ++settingsVersion,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'health-push', kind: 'expo_push', topics: { machines: true } }),
      ] } });
    setSettings(accountSettingsParse({}));
    const subject = { kind: 'deployment', machineId: 'source-machine', environmentId: 'environment',
      environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' } as const;
    const store = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: homeId });
    const receipt = await runWithServerHttpBaseUrl(baseUrl, () => store.writeNotice({ accountId,
      source: { kind: 'host', topic: 'service_health', subject }, page: { kind: 'host', page: 'machine_service',
        machine: { serverId: homeId, machineId: subject.machineId }, service: subject },
      title: 'db needs attention', type: 'blocked', healthPhase: 'open', resolved: false, body: 'Service health: failed.' }));
    let admissionReads = 0;
    let admitted = true;
    const runtimeCurrent = vi.fn(async () => true);
    const receiver = new RpcHandlerManager({ scopePrefix: 'controller', localMachineId: 'controller',
      encryptionMode: 'plain', logger: () => {}, authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'controller', resolveCustodianAccountId: async () => accountId,
        resolveInstallationId: () => 'installation',
        verifyMachineAdmission: async () => { admissionReads++; return admitted; },
      }) });
    registerDaemonCommittedServiceHealthDeliveryRpcHandler(receiver, {
      target: () => ({ serverId: homeId, machineId: 'controller', installationId: 'installation', custodianAccountId: accountId }),
      resolveRuntime: async () => ({ credentials, accountId, serverId: homeId, serverHttpBaseUrl: baseUrl,
        machineId: 'controller', isCurrent: runtimeCurrent }),
    });
    const invoke = (actorAccountId = accountId, revision = receipt.revision, serverId = homeId,
      alerts?: HealthCheckSourceConfigV1['alerts'], artifactId = receipt.artifactId) => receiver.handleRequest({
      method: `controller:${RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER}`,
      callerAuthority: 'account_automation', params: { machineId: 'controller', serverId, artifactId, revision,
        ...(alerts === undefined ? {} : { alerts }) },
      machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ machineId: 'controller', installationId: 'installation',
        actorAccountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode }),
    });
    const testMissingSource = () => receiver.handleRequest({
      method: `controller:${RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER}`, callerAuthority: 'account_automation',
      params: { kind: 'test', machineId: 'controller', serverId: homeId, sourceInstanceId: 'saved-source',
        channelId: 'health-push', channelIndex: 0, expectedSourceRevision: 'missing-source' },
      machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ machineId: 'controller', installationId: 'installation',
        actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode }),
    });
    expect(await testMissingSource()).toEqual({ status: 'unavailable', controllerMachineId: 'controller', channelId: 'health-push',
      reason: 'health_check_source_unconfigured' });
    expect(push).not.toHaveBeenCalled();
    sourceUnavailable = true;
    expect(await testMissingSource()).toEqual({ status: 'unavailable', controllerMachineId: 'controller', channelId: 'health-push',
      reason: 'health_source_access_unavailable' });
    sourceUnavailable = false;
    expect(await invoke(accountId, receipt.revision, homeId, { channels: [], phases: ['open'] })).toEqual({ kind: 'attempted' });
    expect(push).not.toHaveBeenCalled();
    // A failed send leaves this same opening eligible for a subsequent RPC attempt.
    if (mode === 'plain') {
      reads.length = 0;
      pushRegistrationUnavailable = true;
      vi.stubEnv('HAPPIER_PUSH_FETCH_TOKENS_FAILURE_COOLDOWN_MS', '30000');
      try {
        await push.withImplementation(realSend, async () => {
          expect(await invoke()).toEqual({ kind: 'attempted' });
          expect(await invoke()).toEqual({ kind: 'attempted' });
        });
        expect(reads.filter(path => path === '/v1/push-tokens')).toHaveLength(1);
      } finally {
        push.mockClear();
        vi.unstubAllEnvs();
        pushRegistrationUnavailable = false;
      }
    }
    admissionReads = 0;
    reads.length = 0;
    expect(await invoke()).toEqual({ kind: 'attempted' });
    expect(admissionReads).toBe(1);
    const artifactPath = `/v1/artifacts/${encodeURIComponent(receipt.artifactId)}`;
    expect(reads.filter(path => path === artifactPath)).toHaveLength(1);
    expect(reads.filter(path => path !== artifactPath && !path.startsWith('/v1/account/encryption'))).toEqual([]);
    expect(runtimeCurrent).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(1);
    // Each new request is a natural admission boundary, including denial.
    const pushes = push.mock.calls.length;
    expect(await invoke('another-person')).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(await invoke(accountId, receipt.revision, 'another-home')).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(push).toHaveBeenCalledTimes(pushes);
    const committedRevision = receipt.revision;
    if (!committedRevision) throw new Error('Committed notice revision is required');
    expect(await invoke(accountId, { ...committedRevision, bodyVersion: committedRevision.bodyVersion + 1 })).toEqual({ kind: 'suppressed' });
    expect(push).toHaveBeenCalledTimes(pushes);
    const row = rows.get(receipt.artifactId)!;
    rows.set(receipt.artifactId, { ...row, ownerAccountId: 'another-person' });
    expect(await invoke()).toEqual({ kind: 'suppressed' });
    expect(push).toHaveBeenCalledTimes(pushes);
    rows.set(receipt.artifactId, row);
    const recovery = await runWithServerHttpBaseUrl(baseUrl, () => store.writeNotice({ accountId,
      source: { kind: 'host', topic: 'service_health', subject }, page: { kind: 'host', page: 'machine_service',
        machine: { serverId: homeId, machineId: subject.machineId }, service: subject },
      title: 'db recovered', type: 'update', healthPhase: 'recovered', resolved: false, body: 'Service health: recovered.' }));
    expect(await invoke(accountId, recovery.revision)).toEqual({ kind: 'suppressed' });
    expect(push).toHaveBeenCalledTimes(pushes);
    expect(await invoke(accountId, recovery.revision, homeId, {
      channels: [{ channelId: 'health-push' }], phases: ['recovered'],
    })).toEqual({ kind: 'attempted' });
    expect(push).toHaveBeenCalledTimes(pushes + 1);
    if (mode === 'plain') {
      const eventRef = HEALTH_CHECK_EVENT_REFS_V1.failed;
      const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
      const binding = { v: 1 as const, automationId: 'saved-health', triggerId, triggerRevision: 0,
        triggerKind: 'pluginEvent' as const, eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05') };
      const save = (alerts: NonNullable<HealthCheckSourceConfigV1['alerts']>, contributed?: {
        sourceInstanceId: string; sourceConfig: HealthCheckSourceConfigV1; observerMachineId: string;
      }) => {
        savedSource = AutomationDefinitionDetailSchema.parse({ id: binding.automationId, name: 'Saved health',
          description: null, enabled: true, targetType: null, existingSessionId: null, templateVersion: 1,
          lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
          observationOnly: { kind: 'observationOnly', templateVersion: 1 }, triggers: [{ id: triggerId, revision: 0,
            enabled: true, createdAt: 1, updatedAt: 1, kind: 'pluginEvent', eventRef,
            sourceSelectorId: binding.sourceSelectorId, sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: { machineId: contributed?.observerMachineId ?? 'controller', machineInstallationId: 'installation',
              pluginId: eventRef.pluginId, materializationId: 'services' } }, sourceStatus: null, sourceCatalogStatus: null,
            triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ binding, mode: 'plain',
              definition: { v: 1, sourceInstanceId: contributed?.sourceInstanceId ?? 'saved-source',
                sourceConfig: contributed?.sourceConfig ?? { v: 1,
                subject: { kind: 'machineService', machineId: 'watched-service', serviceId: 'db' }, checks: [{ checkId: 'tcp',
                  kind: { pluginId: eventRef.pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' },
                  config: { host: 'localhost', port: 5432 }, periodMs: 60000, consecutiveFailuresBeforeAlerting: 1 }], alerts },
                displayLabel: 'Saved health', filter: null, maximumObservationAgeMs: null } })) }] });
      };
      const test = (expectedSourceRevision = `saved-health:${triggerId}:0`) => receiver.handleRequest({
        method: `controller:${RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER}`, callerAuthority: 'account_automation',
        params: { kind: 'test', machineId: 'controller', serverId: homeId, sourceInstanceId: 'saved-source',
          channelId: 'health-push', channelIndex: 0, expectedSourceRevision },
        machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ machineId: 'controller', installationId: 'installation',
          actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode }),
      });
      save({ channels: [], phases: ['open', 'recovered'] });
      expect(await test()).toEqual({ status: 'off', controllerMachineId: 'controller', channelId: 'health-push' });
      expect(push).toHaveBeenCalledTimes(pushes + 1);
      save({ channels: [{ channelId: 'health-push' }], phases: ['open', 'recovered'] });
      expect(await test('stale')).toMatchObject({ status: 'unavailable', reason: 'health_check_source_revision_changed' });
      sourceReads = 0;
      const preview = await receiver.handleRequest({
        method: `controller:${RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER}`, callerAuthority: 'account_automation',
        params: { kind: 'prepareTest', machineId: 'controller', serverId: homeId, sourceInstanceId: 'saved-source',
          channelId: 'health-push', channelIndex: 0, expectedSourceRevision: `saved-health:${triggerId}:0` },
        machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ machineId: 'controller', installationId: 'installation',
          actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode }),
      });
      expect(preview).toMatchObject({ controllerMachineId: 'controller', destination: { kind: 'expo_push', channelId: 'health-push' },
        request: { channelId: 'health-push', channelIndex: 0, expectedSourceRevision: `saved-health:${triggerId}:0` } });
      expect(preview).toHaveProperty('disclosure');
      expect(sourceReads).toBe(1);
      expect(push).toHaveBeenCalledTimes(pushes + 1);
      sourceReads = 0;
      expect(await test()).toEqual({ status: 'sent', controllerMachineId: 'controller', channelId: 'health-push' });
      expect(sourceReads).toBe(1);
      expect(push).toHaveBeenCalledTimes(pushes + 2);
      const destination = { connectionId: 'production-slack', endpoint: { kind: 'shared' as const,
        audience: 'shared' as const, id: 'deployments', label: 'Deployment alerts' } };
      const pluginId = 'example.slack';
      const pluginChannelId = `${pluginId}/alerts`;
      const emptyRuntime = await resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] });
      const pluginNotifications = createStablePluginNotificationsOwner({ categories: [], channels: [{
        provenance: 'external', source: { kind: 'path' }, pluginId,
        definition: { id: 'alerts', kind: 'plugin', title: 'Slack', defaultEnabled: true,
          metadata: { destinationSetup: { pluginId, localId: 'notification-destination-setup' } } },
      }], activateChannel: async () => { throw new Error('Preparation must not activate a sender'); }, readChannel: () => null });
      // The installed runtime lease is the process boundary. Discovery and
      // metadata are supplied by the actual stable notifications owner.
      vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry').mockImplementation(() =>
        createEphemeralPluginRuntimeRegistryLease({ ...emptyRuntime, pluginNotifications }));
      save({ channels: [{ channelId: pluginChannelId, destination }], phases: ['open', 'recovered'] });
      sourceReads = 0;
      const providerPreview = await receiver.handleRequest({
        method: `controller:${RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER}`, callerAuthority: 'account_automation',
        params: { kind: 'prepareTest', machineId: 'controller', serverId: homeId, sourceInstanceId: 'saved-source',
          channelId: pluginChannelId, channelIndex: 0, expectedSourceRevision: `saved-health:${triggerId}:0` },
        machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ machineId: 'controller', installationId: 'installation',
          actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode }),
      });
      expect(providerPreview).toMatchObject({ controllerMachineId: 'controller', destination,
        request: { channelId: pluginChannelId } });
      expect(sourceReads).toBe(1);
      expect(push).toHaveBeenCalledTimes(pushes + 2);
      const secondDestination = { ...destination, endpoint: { ...destination.endpoint,
        id: 'production-incidents', label: 'Production incidents' } };
      save({ channels: [{ channelId: pluginChannelId, destination },
        { channelId: pluginChannelId, destination: secondDestination }], phases: ['open', 'recovered'] });
      sourceReads = 0;
      const secondPreview = await receiver.handleRequest({
        method: `controller:${RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER}`, callerAuthority: 'account_automation',
        params: { kind: 'prepareTest', machineId: 'controller', serverId: homeId, sourceInstanceId: 'saved-source',
          channelId: pluginChannelId, channelIndex: 1, expectedSourceRevision: `saved-health:${triggerId}:0` },
        machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ machineId: 'controller', installationId: 'installation',
          actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode }),
      });
      expect(secondPreview).toMatchObject({ controllerMachineId: 'controller', destination: secondDestination,
        request: { channelId: pluginChannelId, channelIndex: 1 } });
      expect(sourceReads).toBe(1);
      expect(push).toHaveBeenCalledTimes(pushes + 2);
      const environment = createDeploymentEnvironmentHeaderV1({ id: 'key-flow-environment', serverId: homeId,
        controllerMachineId: 'controller', telemetryMachineId: 'collector' });
      const environmentSubject = { kind: 'environment', environmentId: environment.id } as const;
      const sourceInstanceId = createHealthCheckSourceInstanceIdV1(environmentSubject);
      const alerts = { channels: [{ channelId: 'health-push' }], phases: ['open' as const] };
      save(alerts, { sourceInstanceId, observerMachineId: 'collector', sourceConfig: {
        v: 1, subject: environmentSubject, alerts, checks: [{ checkId: 'key-flow',
          kind: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, binding: { kind: 'healthCheck' },
          config: { environmentId: environment.id, serviceName: 'billing-api', windowMs: 600_000,
            measure: { kind: 'spend', costMode: 'api_equivalent' }, threshold: { operator: 'above', value: 100 } },
          periodMs: 60000, consecutiveFailuresBeforeAlerting: 1 }],
      } });
      const environmentResult = { ok: true, environment, targetLinks: [] };
      vi.spyOn(axios, 'request').mockImplementation(async request => {
        expect(request.method).toBe('GET');
        expect(new URL(request.url!).pathname).toBe(`/v1/deployments/environments/${environment.id}`);
        return { status: 200, data: environmentResult };
      });
      const caller = { pluginId: eventRef.pluginId, machineId: 'collector', materializationId: 'services' };
      const host = createSavedHealthChecksHost({ serverId: homeId, homeServerIdentityId: homeId,
        resolveAdoptedDefinitionSet() { throw new Error('Preview must use the saved source'); },
        readObserver: () => null, openDomainArtifact: async () => null,
        async readSavedSource(id, signal) {
          const retained = await createCliHealthCheckSourceReader({ credentials, serverHttpBaseUrl: baseUrl, signal })(id);
          return retained ? { ...retained, kind: 'available' } : { kind: 'unconfigured' };
        },
      });
      const actions = { async execute(action: string) {
        expect(action).toBe('deployments.environments.get');
        return environmentResult;
      } } as unknown as ActionsService;
      const signal = new AbortController().signal;
      const setup = host.bind({ plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active',
        contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'agent',
        correlationId: 'environment-alert-test', signal, isOccurrenceCurrent: () => true,
        resolveCurrentPluginMaterializationRef: () => caller }, { actions, http: createUnavailablePluginServices().http });
      if (!setup) throw new Error('Expected the setup service');
      const configured = await setup.setup({ sourceInstanceId, sourceConfig: { v: 1, mode: 'preview', subject: environmentSubject } });
      expect(configured.destinationSelectionContext?.machineId).toBe('collector');
      if (!configured.testContext) throw new Error('Expected a saved alert Test selector');
      const { serverId, machineId, sourceInstanceId: savedId, expectedSourceRevision } = configured.testContext;
      expect(await receiver.handleRequest({
        method: `${machineId}:${RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER}`, callerAuthority: 'account_automation',
        params: { kind: 'test', serverId, machineId, sourceInstanceId: savedId, expectedSourceRevision,
          channelId: alerts.channels[0]!.channelId, channelIndex: 0 },
        machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ machineId, installationId: 'installation',
          actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode }),
      })).toEqual({ status: 'sent', controllerMachineId: 'controller', channelId: 'health-push' });
      expect(push).toHaveBeenCalledTimes(pushes + 3);
    } else if (provider === 'Slack') {
      const kit = await createPluginTestkit({ manifest: slackManifest, module: { activate: activateSlack } });
      try {
        const sender = kit.registration('notificationChannels', 'alerts');
        if (!sender) throw new Error('Slack host sender registration missing');
        const writes: unknown[] = [];
        const connection = { v: 1, connectionId: 'production-slack', providerConnectionKey: 'slack:team:T1:app:A1',
          providerConfigVersion: 1, providerConfig: { teamId: 'T1', appId: 'A1', botUserId: 'U1', botId: 'B1', label: 'Happier' },
          credentialRef: { service: { pluginId: 'happier.channel.slack', localId: 'slack-bot' }, accountId: 'slack-test' },
          authorityEpoch: 1, enabled: true, deletionState: 'none', requiresFullSharedMessageContent: false };
        // Plugin host-service RPC, credential materialization and Slack HTTP are boundaries.
        const context: PluginInvocationContext = { plugin: { id: slackManifest.id, version: '0.0.0' }, surface: 'plugin', invokedAtMs: 1,
          contribution: { id: 'alerts', qualifiedId: `${slackManifest.id}/notificationChannels/alerts` },
          signal: new AbortController().signal, services: {
            actions: routeChatPluginActions({ kit, connection, context: () => context }),
            connectedAccounts: { materialize: async () => ({ kind: 'environment', env: { SLACK_BOT_TOKEN: 'xoxb-test-bot', SLACK_APP_TOKEN: 'xapp-test-app' } }) },
            http: { request: async (request: Readonly<{ url: string; body?: Uint8Array }>) => {
              const url = new URL(request.url);
              const method = url.pathname.split('/').at(-1);
              const channel = url.searchParams.get('channel');
              const payload: unknown = request.body ? JSON.parse(new TextDecoder().decode(request.body)) : null;
              const postedChannel = payload !== null && typeof payload === 'object' && 'channel' in payload ? payload.channel : null;
              const body = method === 'auth.test' ? { ok: true, team_id: 'T1', user_id: 'U1', bot_id: 'B1' }
                : method === 'bots.info' ? { ok: true, bot: { id: 'B1', user_id: 'U1', app_id: 'A1', name: 'Happier' } }
                  : method === 'conversations.info' ? { ok: true, channel: { id: channel,
                    is_im: false, is_mpim: false, is_private: false, is_archived: false, name: channel } }
                    : method === 'chat.postMessage' ? { ok: true, channel: postedChannel, ts: '1700000000.000002' } : null;
              if (!body) throw new Error(`Unexpected Slack request ${method}`);
              if (method === 'chat.postMessage') writes.push(payload);
              return { status: 200, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
            } },
          } } as unknown as PluginInvocationContext;
        const pluginNotifications = createStablePluginNotificationsOwner({ categories: [], channels: [{
          provenance: 'external', source: { kind: 'path' }, pluginId: slackManifest.id,
          definition: { id: 'alerts', kind: 'plugin', title: 'Slack', defaultEnabled: true },
        }], activateChannel: async () => {}, readChannel: () => ({ occurrenceId: 'slack-current', isCurrent: () => true,
          send: (request, signal) => sender(request, { ...context, signal }) }) });
        const emptyRuntime = await resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] });
        vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry').mockImplementation(() =>
          createEphemeralPluginRuntimeRegistryLease({ ...emptyRuntime, pluginNotifications }));
        const secondSubject = { ...subject, serviceId: 'instance/cache', composeService: 'cache' };
        const committed = await runWithServerHttpBaseUrl(baseUrl, () => store.writeNotice({ accountId,
          source: { kind: 'host', topic: 'service_health', subject: secondSubject }, page: { kind: 'host', page: 'machine_service',
            machine: { serverId: homeId, machineId: subject.machineId }, service: secondSubject },
          title: 'cache needs attention', type: 'blocked', healthPhase: 'open', resolved: false, body: 'Service health: failed.' }));
        const channels = ['C1', 'C2'].map(id => ({ channelId: `${slackManifest.id}/alerts`,
          destination: { connectionId: connection.connectionId, endpoint: { kind: 'shared', audience: 'shared', id: `slack:T1:channel:${id}` } } }));
        expect(await invoke(accountId, committed.revision, homeId, { channels, phases: ['open'] }, committed.artifactId))
          .toEqual({ kind: 'attempted' });
        expect(writes).toMatchObject([{ channel: 'C1' }, { channel: 'C2' }]);
      } finally { await kit.dispose(); }
    } else {
      const healthChannel = await prepareHealthChannel(provider);
      try {
        expect(await healthChannel.readSends()).toEqual([]);
        const parsed = parsePluginManifest(healthChannel.manifest);
        if (!parsed.ok) throw new Error('Expected the provider manifest');
        const pluginId = parsed.manifest.id;
        const definition = PluginNotificationChannelContributionV2Schema.parse(
          parsed.manifest.contributes.notificationChannels.find(channel => channel.id === 'alerts'));
        const pluginNotifications = createStablePluginNotificationsOwner({ categories: [], channels: [{
          provenance: 'external', source: { kind: 'path' }, pluginId, definition,
        }], activateChannel: async () => {}, readChannel: () => ({ occurrenceId: 'controller-current', isCurrent: () => true,
          send: healthChannel.send }) });
        const emptyRuntime = await resolveExecutablePluginRuntimeRegistry({
          contributes: createResolvedContributionRegistry({}), pluginIds: [],
        });
        vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry').mockImplementation(() =>
          createEphemeralPluginRuntimeRegistryLease({ ...emptyRuntime, pluginNotifications }));
        const channels = [{ channelId: `${pluginId}/alerts`, destination: PluginJsonValueV2Schema.parse(healthChannel.destination) }];
        // Save a distinct check after the shared push control has recovered.
        const watched = { ...subject, serviceId: 'instance/main', composeService: 'main' };
        const commit = (phase: 'open' | 'recovered', title: string) => runWithServerHttpBaseUrl(baseUrl, () => store.writeNotice({
          accountId, source: { kind: 'host', topic: 'service_health', subject: watched },
          page: { kind: 'host', page: 'machine_service', machine: { serverId: homeId, machineId: watched.machineId }, service: watched },
          title, body: 'Health check result.', type: phase === 'open' ? 'blocked' : 'update', healthPhase: phase, resolved: false,
        }));
        const open = await commit('open', 'Main service down');
        const deliver = (item: typeof open, phases: NonNullable<HealthCheckSourceConfigV1['alerts']>['phases']) =>
          invoke(accountId, item.revision, homeId, { channels, phases }, item.artifactId);
        setSettings(accountSettingsParse({ attentionDeliveryPolicyV1: {
          channels: { plugin: { previewBehavior: 'include_preview' } },
          quietHours: { enabled: true, timezone: 'UTC', windows: [{ startLocalTime: '00:00', endLocalTime: '01:00' }] },
        } }));
        const time = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-21T00:30:00Z'));
        try {
          expect(await deliver(open, ['open'])).toEqual({ kind: 'attempted' });
          expect(await healthChannel.readSends()).toEqual([]);
        } finally { time.mockRestore(); }

        setSettings(accountSettingsParse({ attentionDeliveryPolicyV1: { channels: { plugin: { previewBehavior: 'include_preview' } } } }));
        expect(await deliver(open, ['open', 'recovered'])).toEqual({ kind: 'attempted' });
        const opening = { recipient: healthChannel.recipient, text: 'Main service down\nHealth check result.' };
        expect(await healthChannel.readSends()).toEqual([opening]);

        const cleared = await commit('recovered', 'Main service recovered');
        expect(cleared.artifactId).toBe(open.artifactId);
        expect(cleared.revision).not.toEqual(open.revision);
        expect(await deliver(cleared, ['open'])).toEqual({ kind: 'attempted' });
        expect(await healthChannel.readSends()).toEqual([opening]);
        expect(await deliver(cleared, ['open', 'recovered'])).toEqual({ kind: 'attempted' });
        expect(await healthChannel.readSends()).toEqual([
          opening, { recipient: healthChannel.recipient, text: 'Main service recovered\nHealth check result.' },
        ]);
      } finally { await healthChannel.dispose(); }
    }
    admitted = false;
    expect(await invoke()).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(push).toHaveBeenCalledTimes(pushes + (mode === 'plain' ? 3 : 1));
  });
});
