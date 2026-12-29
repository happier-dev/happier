import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterAll, beforeAll, expect, it, onTestFailed } from 'vitest';

import { connectUiActionClient, readUiTargetedPluginProjection } from '@happier-tests/ui-action-client';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_MANAGEMENT_ACTION_IDS_V1,
  ConversationBindingCreateResultV1Schema, ConversationBindingResolveResultV1Schema,
  ConversationBindingReadResultV1Schema, ConversationBindingUpdateResultV1Schema,
  ConversationConnectionCreateResultV1Schema, ConversationConnectionListResultV1Schema,
  ConversationPairingCreateResultV1Schema, ConversationPairingFinalizeResultV1Schema, ConversationPairingReadResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed/presetPreparation';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { ManagedListOutputV1Schema, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { SLACK_APP_WEBHOOK_CONTRIBUTION_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { PluginTargetedContributionSelectionV1Schema } from '@happier-dev/protocol/plugins/ui/targetedContributions';
import { PluginWebhookActionHttpPathsV1, PluginWebhookEndpointEnsureResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { openWorkflowFinalResultStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { TELEGRAM_BOT_CONNECTED_ACCOUNT_ID, TELEGRAM_CHANNEL_PLUGIN_ID } from '../../../plugins/channel-telegram/src/constants';
import { buildConversationConnectionWebhookEndpointEnsureInput } from '../../../plugins/channels/src/connectionWebhookEndpoint';
import { readTelegramPairingLink } from '../../../plugins/channels/src/pairingLink';
import { CONTRIBUTION, reference } from '../../../plugins/machine-e2b/src/machine/schemas';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import { slackProviderInstallationIdV1 } from '../../../../apps/server/sources/app/plugins/webhooks/routingKind';
import { createTestAuth, type TestSigningAuth } from '../../src/testkit/auth';
import { readEnrolledProjectDaemonHome } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { startHttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { startChannelTransportBoundary } from '../../src/testkit/providers/channelTransportBoundary';
import { PREPARED_CLI_PATH, PREPARED_TEMPLATE_ID, startSandboxProviderStandIn } from '../../src/testkit/sandboxProvider';
import { waitFor } from '../../src/testkit/timing';
import { createEphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';

type Run = Readonly<{ id: string; state: string; producedSessionId?: string | null; claimedByMachineId?: string | null; errorCode?: string | null }>;
type HomeCall = <T>(path: string, method?: string, body?: unknown, headers?: Record<string, string>) => Promise<T>;

const slackApp = { id: 'A123ABC456', team: 'T123', sender: 'U123', bot: 'U234', channel: 'C123',
  route: 'wh_route_joined_wake', signingSecret: randomUUID() };
const telegram = { chatId: -100200, topic: 31, senderId: 77, botId: 123, username: 'HappierWakeBot',
  token: '123:joined-wake-fixture' };
let telegramWebhook: { url: string; secret_token: string } | undefined;

function telegramUpdate(input: Readonly<{ updateId: number; sender: number; topic: number; text: string; pairing?: boolean }>) {
  const name = `@${telegram.username}`;
  return { update_id: input.updateId, message: {
    message_id: input.updateId, date: Math.floor(Date.now() / 1000),
    from: { id: input.sender, is_bot: false, first_name: 'Sender' },
    chat: { id: telegram.chatId, type: 'supergroup', title: 'Group', is_forum: true },
    is_topic_message: true, message_thread_id: input.topic,
    text: input.pairing ? `/start${name} ${input.text}` : `${name} ${input.text}`,
    entities: [{ type: input.pairing ? 'bot_command' : 'mention', offset: 0,
      length: input.pairing ? `/start${name}`.length : name.length }],
  } };
}

function postTelegram(update: ReturnType<typeof telegramUpdate>) {
  if (!telegramWebhook) throw new Error('Telegram webhook was not registered');
  return fetch(server.baseUrl + new URL(telegramWebhook.url).pathname, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': telegramWebhook.secret_token },
    body: JSON.stringify(update) });
}


// One Home serves every journey. Building it is this file's preparation, not part of what a person waits for.
let scratch: Awaited<ReturnType<typeof createTempDirHandle>>;
let provider: Awaited<ReturnType<typeof startSandboxProviderStandIn>>;
let server: Awaited<ReturnType<typeof startServerLight>>;
let chat: Awaited<ReturnType<typeof startChannelTransportBoundary>>;
let publicHomeUrl: string;
const cleanups: Array<() => unknown> = [];
beforeAll(async () => {
  scratch = await createTempDirHandle({ prefix: 'always-on-' });
  cleanups.push(() => scratch.cleanup());
  // A cloud computer reaches the Home over HTTPS, never over the Home's own loopback.
  const host = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address;
  if (!host) throw new Error('This journey needs a non-loopback IPv4 interface');
  const tls = await createEphemeralTlsServerFixture({ additionalIpAddresses: [host] });
  cleanups.push(() => tls.cleanup());
  const homeCa = await readFile(tls.caCertificatePath, 'utf8');
  const previousCas = getCACertificates('default');
  setDefaultCACertificates([...previousCas, homeCa]);
  cleanups.push(() => setDefaultCACertificates(previousCas));
  chat = await startChannelTransportBoundary({ testDir: scratch.path, connected() {},
    respond(request) {
      if (request.host === 'api.telegram.org') {
        switch (request.path) {
          case `/bot${telegram.token}/getMe`:
            return { ok: true, result: { id: telegram.botId, is_bot: true, first_name: 'Happier', username: telegram.username } };
          case `/bot${telegram.token}/getWebhookInfo`:
            return { ok: true, result: { url: telegramWebhook?.url ?? '', pending_update_count: 0 } };
          case `/bot${telegram.token}/setWebhook`:
            telegramWebhook = JSON.parse(request.body);
            return { ok: true, result: true };
          case `/bot${telegram.token}/sendMessage`:
            return { ok: true, result: { message_id: 902 } };
          default: throw new Error(`Unexpected Telegram operation ${request.method} ${request.path}`);
        }
      }
      const url = new URL(request.path, 'https://slack.com');
      switch (url.pathname) {
        case '/api/auth.test': return { ok: true, team_id: slackApp.team, user_id: slackApp.bot, bot_id: 'B123', user: 'wake-bot' };
        case '/api/bots.info': return { ok: true, bot: { id: 'B123', user_id: slackApp.bot, app_id: slackApp.id, name: 'wake-bot' } };
        case '/api/conversations.info': return { ok: true, channel: { id: slackApp.channel, name: 'wake', is_im: false,
          is_mpim: false, is_private: false, is_archived: false } };
        case '/api/users.info': return { ok: true, user: { id: url.searchParams.get('user'), team_id: slackApp.team,
          is_bot: false, deleted: false, name: 'wake-sender' } };
        case '/api/chat.postMessage': return { ok: true, channel: slackApp.channel, ts: '1700000001.000001' };
        default: throw new Error(`Unexpected Slack operation ${request.method} ${url.pathname}`);
      }
    },
  });
  cleanups.push(() => chat.stop());
  const guestCa = join(scratch.path, 'guest-ca.pem');
  const guestCertificates = [homeCa, await readFile(chat.env.NODE_EXTRA_CA_CERTS, 'utf8')];
  await writeFile(guestCa, guestCertificates.map(certificate => certificate.trim()).join('\n') + '\n');
  provider = await startSandboxProviderStandIn(join(scratch.path, 'sandboxes'),
    { NODE_OPTIONS: chat.env.NODE_OPTIONS, NODE_EXTRA_CA_CERTS: guestCa, CURL_CA_BUNDLE: tls.caCertificatePath });
  cleanups.push(() => provider.dispose());
  const port = await reserveAvailablePort();
  const ingress = await startHttpRequestRecordingProxy({ targetBaseUrl: `http://127.0.0.1:${port}`, listenHost: host,
    tls: { key: await readFile(tls.privateKeyPath), cert: await readFile(tls.leafCertificatePath) } });
  cleanups.push(() => ingress.stop());
  publicHomeUrl = ingress.baseUrl;
  server = await startServerLight({ testDir: scratch.path, dbProvider: 'sqlite', port, extraEnv: {
    HAPPIER_CANONICAL_SERVER_URL: publicHomeUrl, HAPPIER_PUBLIC_SERVER_URL: publicHomeUrl,
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
    HAPPIER_ALWAYS_ON_SLACK_APP_ID: slackApp.id, HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: 'fixture-client',
    HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: randomUUID(), HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: 'chat:write,channels:read,users:read',
    HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: slackApp.route, HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: slackApp.signingSecret,
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    // The Home also reads its own package at its public address.
    NODE_EXTRA_CA_CERTS: tls.caCertificatePath,
    ...provider.env,
  } });
  cleanups.push(() => server.stop());
}, 2_700_000);
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); }, 120_000);

async function prepareChatBinding(input: Readonly<{
  channel: 'slack' | 'telegram';
  person: TestSigningAuth; accountId: string; homeId: string; homeDir: string; machineId: string;
  automationId: string; call: HomeCall; db: DatabaseSync; checkpoint: (step: string) => void;
}>) {
  const { person, accountId, homeId, homeDir, machineId, automationId, call, db, checkpoint } = input;
  let installationAuthorizationRef: string | undefined;
  if (input.channel === 'slack') {
    checkpoint('registering the Slack installation');
    await call(SLACK_HOME_APP_INSTALLATION_V1.installPath, 'POST', {});
    const route = db.prepare('SELECT id FROM PluginWebhookRoute WHERE opaqueRouteId = ?').get(slackApp.route);
    if (typeof route?.id !== 'string') throw new Error('Home did not configure its signed Slack route');
    // Begin with an approved Slack installation. The Home consumes this proof during real endpoint creation.
    installationAuthorizationRef = randomUUID();
    db.prepare('INSERT INTO RepeatKey (key, value, expiresAt) VALUES (?, ?, ?)').run(
      `plugin_webhook_installation:${installationAuthorizationRef}`,
      JSON.stringify({ accountId, routeId: route.id, providerInstallationId: slackProviderInstallationIdV1(slackApp.team, slackApp.id),
        installerUserId: slackApp.sender }),
      Date.now() + 600_000,
    );
  }
  const account = input.channel === 'slack' ? SLACK_HOME_APP_INSTALLATION_V1.account : {
    localId: TELEGRAM_BOT_CONNECTED_ACCOUNT_ID, modeId: 'bot-token', tokenFieldId: 'token',
  };
  const pluginId = input.channel === 'slack' ? SLACK_APP_WEBHOOK_CONTRIBUTION_V1.pluginId : TELEGRAM_CHANNEL_PLUGIN_ID;
  const ref = { service: { pluginId, localId: account.localId }, accountId: randomUUID() };
  await call('/v4/connect/qualified/credential', 'POST', {
    ref, authenticationModeId: account.modeId, expectedCredentialRevision: null, metadata: {},
    directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
    content: sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'plain', kind: 'credential', randomBytes,
      payload: { v: 1, values: { [account.tokenFieldId]: input.channel === 'slack' ? 'xoxb-joined-wake-fixture' : telegram.token } } }),
  });

  checkpoint('reading the cloud Machine enrollment');
  const enrollment = await readEnrolledProjectDaemonHome({ homeDir, serverId: homeId, accountToken: person.token });
  expect(enrollment.machineId).toBe(machineId);
  const { serversDir } = resolveCliHomeStoragePaths(homeDir);
  const credentials = decodeStoredCredentials(JSON.parse(await readFile(join(serversDir, enrollment.serverId, 'access.key'), 'utf8')));
  if (!credentials || readAccountIdFromToken(credentials.token) !== accountId) throw new Error('Missing enrolled CLI credential');
  const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
    serverId: homeId, serverIdentityId: homeId, serverApiUrl: server.baseUrl });
  checkpoint('connecting the signed-in Action client');
  const ui = await connectUiActionClient({ serverUrl: publicHomeUrl,
    credentials: { token: person.token }, withAccountLifecycle: false });
  const context = () => ({ surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
    serverId: ui.serverId, serverIdentityId: homeId, actionRequestId: randomUUID(),
    externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory: '/tmp' } } });
  try {
    checkpoint(`reading the cloud Machine ${input.channel} setup projection`);
    await waitFor(() => ui.isMachineActive(machineId), { timeoutMs: 60_000, context: 'UI observes the cloud Machine' });
    let selection: unknown;
    await waitFor(async () => {
      const projection = await readUiTargetedPluginProjection(machineId, { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, serverId: ui.serverId });
      if (!projection.supported || !('targetedContributions' in projection)) return false;
      const observed = projection.targetedContributions;
      const operation = observed.points.flatMap(point => point.protocols.flatMap(protocol => protocol.contributions
        .filter(contribution => contribution.contributor.pluginId === ref.service.pluginId)
        .flatMap(contribution => contribution.operations))).find(candidate => candidate.role === 'setup');
      if (!operation) return false;
      selection = PluginTargetedContributionSelectionV1Schema.parse({
        target: { pluginId: observed.target.pluginId, sourceCustody: observed.target.sourceCustody }, point: operation.point,
        contributor: { pluginId: operation.contributor.pluginId, contributionId: operation.contributor.contributionId,
          sourceCustody: operation.contributor.sourceCustody },
      });
      return true;
    }, { timeoutMs: 60_000, context: 'The cloud Machine publishes provider setup for Channels' });
    async function invoke(localId: string, actionInput: unknown) {
      checkpoint(`running the Channel setup Action ${localId}`);
      const response = await executor.execute('action.invoke',
        { action: { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId }, input: actionInput },
        { ...context(), presentUserConfirmation: { actionId: 'action.invoke' } });
      if (!response.ok) throw new Error(`Channel setup ${localId}: ${response.errorCode}`);
      return response.result;
    }
    const actions = CONVERSATION_MANAGEMENT_ACTION_IDS_V1;
    const create = { providerSelection: selection, providerSetupInput: { credentialRef: ref, transport: 'durablePush' },
      credentialRef: ref, selectedTransport: 'durablePush',
      ...(installationAuthorizationRef === undefined ? {} : { installationAuthorizationRef }) };
    const draft = ConversationConnectionCreateResultV1Schema.parse(await invoke(actions.connectionCreate, create));
    if (draft.kind !== 'endpointRequired') throw new Error(`Channel connection setup returned ${draft.kind}`);
    checkpoint('creating the webhook endpoint');
    const ensured = PluginWebhookEndpointEnsureResultV1Schema.parse(await call(
      PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.ensure'], 'POST',
      buildConversationConnectionWebhookEndpointEnsureInput(draft)));
    if (input.channel === 'telegram' && !ensured.oneTimeGeneratedSecret) {
      throw new Error('Home did not generate a Telegram webhook secret');
    }
    const connection = ConversationConnectionCreateResultV1Schema.parse(await invoke(actions.connectionCreate, {
      ...create,
      endpointContinuation: {
        connectionId: draft.connectionId,
        webhookEndpointId: ensured.webhookEndpointId,
        ...(ensured.oneTimeGeneratedSecret === undefined ? {} : { registrationSecret: ensured.oneTimeGeneratedSecret }),
      },
    }));
    if (connection.kind !== 'created') throw new Error(`Channel connection continuation returned ${connection.kind}`);
    const connections = ConversationConnectionListResultV1Schema.parse(await invoke(actions.connectionList, {}));
    const current = connections.connections.find(item => item.connectionId === connection.connectionId);
    if (!current) throw new Error('Channel connection missing from the Account list');
    const target = { kind: 'automation', automationId, policy: { resultDelivery: 'finalResult' } };
    if (input.channel === 'telegram') {
      const challenge = ConversationPairingCreateResultV1Schema.parse(await invoke(actions.connectionPairingCreate, {
        connectionId: current.connectionId, expectedConnectionRevision: current.revision, pairingRequestId: randomUUID(), target,
      }));
      if (challenge.kind !== 'created' || !challenge.webhookPairing) throw new Error('Telegram did not offer webhook pairing');
      const update = (pairing: object) => call(PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.routingPolicy.update'],
        'POST', { webhookEndpointId: ensured.webhookEndpointId, pairing });
      const { codeDigest } = challenge.webhookPairing;
      const botUsername = readTelegramPairingLink(challenge.deepLinkUrl)?.botUsername;
      expect(botUsername).toBe(telegram.username);
      await update({ kind: 'offerCode', codeDigest, botUsername, expiresAtMs: challenge.expiresAt });
      checkpoint('sending the Telegram pairing command from the topic');
      const proof = await postTelegram(telegramUpdate({
        updateId: 900, pairing: true, sender: telegram.senderId, topic: telegram.topic, text: challenge.manualToken,
      }));
      expect(proof.status, await proof.text()).toBe(202);
      const request = { connectionId: current.connectionId, generationId: challenge.generationId };
      let proposalId: string | undefined;
      checkpoint('waiting for the topic pairing proposal');
      await waitFor(async () => {
        const observed = ConversationPairingReadResultV1Schema.parse(await invoke(actions.connectionPairingRead,
          { ...request, challengeId: challenge.challengeId }));
        if (observed.kind !== 'ready') return false;
        const proposal = observed.pairing.proposals.find(item => item.challengeId === challenge.challengeId);
        if (!proposal) return false;
        expect(proposal.proofEndpoint).toMatchObject({ kind: 'thread', id: `${telegram.chatId}:${telegram.topic}` });
        expect(proposal.principalId).toBe(String(telegram.senderId));
        await update({ kind: 'confirm', endpointId: proposal.proofEndpoint.id, senderId: proposal.principalId });
        proposalId = proposal.proposalId;
        return true;
      }, { timeoutMs: 60_000, context: 'Telegram pairing proof reaches the real daemon' });
      if (!proposalId) throw new Error('Telegram proof did not produce a proposal');
      const binding = ConversationPairingFinalizeResultV1Schema.parse(await invoke(actions.connectionPairingFinalize,
        { ...request, proposalId, finalizeIdempotencyKey: proposalId }));
      if (binding.kind !== 'created') throw new Error(`Telegram pairing returned ${binding.kind}`);
      const read = ConversationBindingReadResultV1Schema.parse(await invoke(actions.bindingRead, { bindingId: binding.binding.id }));
      if (read.kind !== 'ready') throw new Error(`Telegram binding read returned ${read.kind}`);
      const enabled = ConversationBindingUpdateResultV1Schema.parse(await invoke(actions.bindingSetEnabled,
        { bindingId: binding.binding.id, expectedRevision: read.revision, enabled: true }));
      expect(enabled.kind).toBe('updated');
    } else {
      const resolved = ConversationBindingResolveResultV1Schema.parse(await invoke(actions.bindingResolve,
        { kind: 'endpoint', connectionId: current.connectionId, expectedConnectionRevision: current.revision, query: slackApp.channel }));
      if (resolved.kind !== 'endpointCandidates' || resolved.candidates.length !== 1) throw new Error('Slack channel did not resolve uniquely');
      const { id, kind, audience } = resolved.candidates[0]!;
      const binding = ConversationBindingCreateResultV1Schema.parse(await invoke(actions.bindingCreate, {
        connectionId: current.connectionId, expectedConnectionRevision: current.revision,
        endpointSelection: { query: slackApp.channel, selected: { id, kind, audience } },
        principalSelection: { query: slackApp.sender, selected: [{ id: `slack:${slackApp.team}:user:${slackApp.sender}`, kind: 'human' }] },
        target,
        inputMode: 'allAllowedMessages', enabled: true,
      }));
      expect(binding.kind).toBe('created');
    }
    checkpoint('stopping the bound cloud Machine');
    const inventory = ManagedListOutputV1Schema.parse(await call(managedMachineActionEndpointPathV1('machines.managed.list'), 'POST',
      { homeId, enrolledMachineId: machineId }));
    const managed = inventory.machines.map(unwrapManagedMachineReadV1)[0];
    if (!managed) throw new Error('Cloud computer missing from managed inventory');
    const stop = await ui.executeConfirmed('machines.managed.power.set',
      { homeId, managedId: managed.id, intent: 'suspend', when: 'now', expectedRevision: managed.intentRevision },
      { ...context(), surface: 'ui' });
    if (!stop.ok) throw new Error(`Stopping the cloud computer failed: ${stop.errorCode}`);
    expect(stop.result).toMatchObject({ kind: 'accepted', managedId: managed.id });
    return { webhookEndpointId: ensured.webhookEndpointId, pathname: new URL(ensured.publicUrl).pathname };
  } finally {
    await ui.close();
  }
}

it.each(['a prepared template with a signed chat wake and reply', 'a prepared template with a Telegram topic wake and reply', 'an ordinary template', 'an ordinary template with its own setup script'] as const)('brings back the Agent\'s answer from a plain Account\'s new cloud computer made from %s', async template => {
  const telegramTopic = template === 'a prepared template with a Telegram topic wake and reply';
  const prepared = telegramTopic || template === 'a prepared template with a signed chat wake and reply';
  let step = 'setting up the scheduled Run';
  const checkpoint = (next: string) => { step = next; };
  if (prepared) onTestFailed(() => { console.error(`Joined wake checkpoint: ${step}`); });
  const ownSetup = template === 'an ordinary template with its own setup script';
  const setupMarker = join(scratch.path, 'own-setup');
  const createdBefore = provider.created.length;

  const person = await createTestAuth(server.baseUrl, { allowPlain: true });
  const stranger = await createTestAuth(server.baseUrl, { allowPlain: true });
  const accountId = readAccountIdFromToken(person.token)!;
  const send = (token: string, path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(server.baseUrl + path, { method, headers: { authorization: `Bearer ${token}`, ...headers,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const call = async <T>(path: string, method = 'GET', body?: unknown, headers?: Record<string, string>): Promise<T> => {
    const response = await send(person.token, path, method, body, headers);
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 2_000)}`).toBe(200);
    return JSON.parse(text) as T;
  };

  expect(await call('/v1/account/encryption')).toMatchObject({ mode: 'plain' });
  const { homeConnectionDescriptor } = await call<{ homeConnectionDescriptor: { homeServerIdentityId: string } }>('/v1/features/authenticated');
  const homeId = homeConnectionDescriptor.homeServerIdentityId;
  const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };

  const resourceId = randomUUID();
  const secret = await call<{ revision: number }>(homeDomainActionTransportV1('secrets.shared.create').path, 'POST', {
    resourceId, displayName: 'Cloud computers', kind: 'token', encryptionMode: 'plain', termsAcceptance,
    storedContent: { t: 'plain', v: { v: 1, name: 'Cloud computers', kind: 'token', value: 'e2b_stand_in',
      hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } },
  });
  const presetId = randomUUID();
  const launch = { name: 'My cloud computer', provider: CONTRIBUTION, schemaVersion: 1, choices: { templateId: 'stand-in', timeoutSeconds: 300 } };
  expect(await call('/v1/machines/presets/create', 'POST', {
    homeId, id: presetId, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain',
    retention: prepared ? { kind: 'until-delete' } : { kind: 'unused', afterMs: 60_000, effect: 'stop' },
    wakeOnAcceptedMessage: prepared, recipients: [],
    content: { t: 'plain', v: { v: 1, name: 'My cloud computer', hostedProviderSecretRef: { resourceId, resourceRevision: secret.revision },
      launch,
      ...(ownSetup ? { setup: { scripts: [{ body: `printf 'ran\\n' >> '${setupMarker}'`, affects: 'none' }] } } : {}),
      // What "Prepare ahead" saved from the person's own computer.
      ...(prepared ? { preparation: { enabled: true }, prepared: { operationId: randomUUID(), status: 'ready', cliBinaryPath: PREPARED_CLI_PATH,
        binding: createManagedMachinePresetPreparationBindingV1({ content: { launch }, cliIdentity: provider.cliIdentity,
          machineId: randomUUID(), credentialConfigurations: [] }),
        artifact: reference({ name: PREPARED_TEMPLATE_ID, templateId: PREPARED_TEMPLATE_ID, buildId: 'build-one',
          launch: { ...launch.choices, templateId: PREPARED_TEMPLATE_ID } }) } } : {}) } },
  })).toMatchObject({ kind: 'saved' });

  const automationId = randomUUID();
  // The Account owner explicitly chooses their Account's approval profile for the chat-triggered Run.
  const approvalProfile = prepared ? { approvalProfileId: null, approvalProfileChosen: true } : {};
  await call('/v3/automations', 'POST', {
    automationId, name: 'Morning check', enabled: true, termsAcceptance,
    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 5_000 } } }],
    executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, presetTarget: { homeId, presetId },
      workflow: { t: 'plain', v: { workspace: { directory: '/tmp' }, executionTarget: { kind: 'session' }, ...approvalProfile, inlineDefinition: {
        version: 1, inputs: [],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'check', document: { text: 'What needs my attention today?', references: [], attachments: [] },
          input: [], result: { kind: 'text' } }],
        ...(prepared ? { finalOutput: { kind: 'result', producer: { blockId: 'check' }, path: [] } } : {}),
      } } } },
  });

  const diagnose = async () => {
    const logs = await Promise.all(provider.homes().map(async home => {
      const names = await readdir(join(home, 'logs')).catch(() => []);
      return Promise.all(names.map(async name => {
        const log = await readFile(join(home, 'logs', name), 'utf8');
        const problems = log.split('\n').filter(line => /\[(WARN|ERROR)\]|\[PLUGIN|[Pp]lugin runtime/.test(line));
        return `${name}\n${problems.join('\n').slice(0, 12_000)}\n…\n${log.slice(-6_000)}`;
      }));
    }));
    const serverLogs = await Promise.all((await readdir(scratch.path)).filter(name => /^server\..*\.log$/.test(name))
      .map(async name => `${name}\n${(await readFile(join(scratch.path, name), 'utf8')).slice(-12_000)}`));
    return [JSON.stringify(provider.commands, null, 1), ...logs.flat(), ...serverLogs].join('\n');
  };
  const finishedRun = async (known: readonly string[]) => {
    let run: Run | undefined;
    await waitFor(async () => {
      const listed = await call<{ runs: Run[] }>(`/v3/automations/${automationId}/runs`);
      run = listed.runs.find(candidate => !known.includes(candidate.id));
      return run !== undefined && ['succeeded', 'failed', 'cancelled', 'expired'].includes(run.state);
      // A new computer starts the CLI from source, which takes minutes on a busy worker.
    }, { timeoutMs: 600_000, intervalMs: 1_000, failFast: true }).catch(async error => {
      throw new Error(`${String(error)}\n${JSON.stringify(run)}\n${await diagnose()}`);
    });
    if (run!.state !== 'succeeded') throw new Error(`${JSON.stringify(run)}\n${await diagnose()}`);
    return run!;
  };
  const expectAnswer = async (run: Run) => {
    const { messages } = await call<{ messages: unknown[] }>(`/v1/sessions/${run.producedSessionId}/messages`);
    expect(JSON.stringify(messages)).toContain('FAKE_CLAUDE_OK_');
    expect([403, 404]).toContain((await send(stranger.token, `/v2/sessions/${run.producedSessionId}`, 'GET')).status);
  };

  checkpoint('waiting for the scheduled Run and its Session answer');
  const first = await finishedRun([]);
  await expectAnswer(first);
  expect(provider.created).toHaveLength(createdBefore + 1);
  // Nobody pressed Install: the new computer had no Agent, and the Run added the one the person chose.
  expect(await readdir(join(provider.homes().at(-1)!, '..', '.local', 'bin'))).toContain('claude');
  if (ownSetup) expect(await readFile(setupMarker, 'utf8')).toBe('ran\n');
  if (!prepared && !ownSetup) return;
  const waitUntilPaused = () => waitFor(() => provider.states()[createdBefore] === 'paused',
    { timeoutMs: 180_000, intervalMs: 1_000, context: 'The provider has paused this cloud computer' });
  let second: Run;
  if (prepared) {
    if (!first.claimedByMachineId) throw new Error('Scheduled Run did not identify its cloud computer');
    const db = new DatabaseSync(join(server.dataDir, 'happier-server-light.sqlite'));
    let joinedEndpointId: string | undefined;
    try {
      const { webhookEndpointId, pathname } = await prepareChatBinding({ channel: telegramTopic ? 'telegram' : 'slack', person, accountId, homeId, automationId,
        homeDir: provider.homes()[createdBefore]!, machineId: first.claimedByMachineId, call, db, checkpoint });
      joinedEndpointId = webhookEndpointId;
      checkpoint('waiting for the provider to pause the Machine');
      await waitUntilPaused();
      const resumesBefore = provider.resumeRequests.length;
      const replies = () => chat.requests().filter(request => request.method === 'POST' && (telegramTopic
        ? request.path === `/bot${telegram.token}/sendMessage` && JSON.parse(request.body).reply_parameters?.message_id === 901
        : request.path === '/api/chat.postMessage'));
      expect(replies()).toHaveLength(0);
      const allDeliveries = () => db.prepare(`
        SELECT id, state, attemptCount, targetMachineId, terminalDisposition, revision
        FROM PluginWebhookDelivery WHERE endpointId = ?
      `).all(webhookEndpointId);
      const pairingDeliveryIds = new Set(allDeliveries().map(delivery => delivery.id));
      expect(pairingDeliveryIds.size).toBe(telegramTopic ? 1 : 0);
      const deliveries = () => allDeliveries().filter(delivery => !pairingDeliveryIds.has(delivery.id));
      const thread = (Date.now() / 1_000).toFixed(6);
      const body = JSON.stringify({ type: 'event_callback', api_app_id: slackApp.id, team_id: slackApp.team,
        event_id: randomUUID(), event: { type: 'message', channel: slackApp.channel, channel_type: 'channel',
          user: slackApp.sender, ts: thread, text: 'Run the morning check' } });
      const timestamp = String(Math.floor(Date.now() / 1_000));
      const telegramEvent = telegramUpdate({ updateId: 901, sender: telegram.senderId, topic: telegram.topic, text: 'Run the morning check' });
      if (telegramTopic) {
        expect((await postTelegram(telegramUpdate({ updateId: 903, sender: 88, topic: telegram.topic, text: 'Refused sender' }))).status).toBe(202);
        expect((await postTelegram(telegramUpdate({ updateId: 904, sender: telegram.senderId, topic: 99, text: 'Refused topic' }))).status).toBe(202);
        expect(deliveries()).toEqual([]);
        expect(provider.resumeRequests).toHaveLength(resumesBefore);
      }
      const post = () => telegramTopic ? postTelegram(telegramEvent) : fetch(server.baseUrl + pathname, { method: 'POST', body, headers: {
        'content-type': 'application/json', 'x-slack-request-timestamp': timestamp,
        'x-slack-signature': `v0=${createHmac('sha256', slackApp.signingSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`,
      } });
      checkpoint('sending the authenticated chat delivery');
      const admitted = await post();
      expect(admitted.status, await admitted.text()).toBe(202);
      checkpoint('waiting for the chat-triggered Run');
      second = await finishedRun([first.id]);
      const { resultEnvelope, cause } = await call<{ resultEnvelope: unknown; cause: unknown }>(
        `/v3/automations/${automationId}/runs/${second.id}`);
      expect(cause).toMatchObject({ kind: 'conversation' });
      expect(second.producedSessionId).toBeTruthy();
      expect(second.producedSessionId).not.toBe(first.producedSessionId);
      const result = openWorkflowFinalResultStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'final_result', accountId, runId: second.id },
        envelope: parseWorkflowStoredContentEnvelopeV1(resultEnvelope) });
      if (result.kind !== 'available' || result.content.result.kind !== 'text') throw new Error('Chat Run did not retain a text result');
      expect(result.content.result.value).toContain('FAKE_CLAUDE_OK_');
      checkpoint('waiting for the chat reply and delivery settlement');
      await waitFor(() => replies().length >= 1 && deliveries()[0]?.state === 'succeeded',
        { timeoutMs: 60_000, context: 'The signed delivery settles and the chat receives the reply' });
      const settled = deliveries();
      expect(settled).toEqual([expect.objectContaining({ state: 'succeeded', attemptCount: 1,
        targetMachineId: first.claimedByMachineId, terminalDisposition: 'accepted' })]);
      checkpoint('replaying the authenticated chat delivery');
      const replay = await post();
      expect(replay.status, await replay.text()).toBe(202);
      expect(deliveries()).toEqual(settled);
      const { runs } = await call<{ runs: Run[] }>(`/v3/automations/${automationId}/runs`);
      expect(runs.map(run => run.id).sort()).toEqual([first.id, second.id].sort());
      expect(provider.resumeRequests.slice(resumesBefore)).toEqual([provider.created[createdBefore]]);
      expect(replies().map(request => JSON.parse(request.body))).toEqual([
        expect.objectContaining(telegramTopic
          ? { chat_id: String(telegram.chatId), message_thread_id: telegram.topic, reply_parameters: { message_id: 901 }, text: result.content.result.value }
          : { channel: slackApp.channel, thread_ts: thread, text: result.content.result.value }),
      ]);
    } catch (error) {
      if (joinedEndpointId !== undefined) {
        const outcomes = db.prepare(`
          SELECT state, attemptCount, terminalDisposition, lastErrorCode
          FROM PluginWebhookDelivery WHERE endpointId = ?
        `).all(joinedEndpointId);
        console.error('Joined wake webhook outcomes:', outcomes);
      }
      throw error;
    } finally {
      db.close();
    }
  } else {
    // It pauses when quiet and the same computer answers again.
    await waitUntilPaused();
    await call(`/v3/automations/${automationId}/run-now`, 'POST', undefined, { 'idempotency-key': randomUUID() });
    second = await finishedRun([first.id]);
  }
  await expectAnswer(second);

  expect(second.claimedByMachineId).toBe(first.claimedByMachineId);
  if (ownSetup) expect(await readFile(setupMarker, 'utf8')).toBe('ran\n');
  expect(provider.created).toHaveLength(createdBefore + 1);
}, 1_500_000);
