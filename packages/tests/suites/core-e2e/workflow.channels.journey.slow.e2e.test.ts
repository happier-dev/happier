import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { connectUiPersonActionClient, readUiTargetedPluginProjection } from '@happier-tests/ui-action-client';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_MANAGEMENT_ACTION_IDS_V1,
  ConversationBindingCreateResultV1Schema, ConversationBindingListResultV1Schema, ConversationBindingResolveResultV1Schema,
  ConversationConnectionCreateResultV1Schema, ConversationConnectionListResultV1Schema,
  ConversationPairingCreateResultV1Schema, ConversationPairingFinalizeResultV1Schema,
  ConversationPairingReadResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { PluginTargetedContributionSelectionV1Schema } from '@happier-dev/protocol/plugins/ui/targetedContributions';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { MachineAccessMutationResultV1Schema, MachineKeyPreparationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { ApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { tryDecryptSessionOwnerMetadata } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { startFinJourneyFixture, type FinJourneyFixture } from '../../src/testkit/finJourney';
import { startChannelTransportBoundary } from '../../src/testkit/providers/channelTransportBoundary';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { readEncryptedAccountWritePolicy } from '../../src/testkit/accountSettings';
import { waitFor } from '../../src/testkit/timing';
import { fetchSessionV2 } from '../../src/testkit/sessions';

const run = createRunDirs({ runLabel: 'fin-channels' });
const prompt = `Return the Channels journey result ${randomUUID()}.`;
// Discord's Gateway MESSAGE_CONTENT wire bit, as observed by the simulated peer.
const discordMessageContentIntent = 1 << 15;
const discordSessionId = 'fin-channel-session';
const slackSockets = new Set<WebSocket>();
const discordContentSockets = new Set<WebSocket>();
let discordRecovery: {
  incumbent: WebSocket;
  sequence: number;
  replay: string;
  marker: string;
  attempts: Array<{ op: 2 } | { op: 6; sessionId: unknown; sequence: unknown }>;
} | undefined;
const slackEnvelopeAcks = new Set<string>();
const telegramBotId = 123;
const telegramChatId = 4000;
const telegramBaseline = 100;
const telegramProof = 101;
const telegramTrigger = 102;
const telegramOffsets: number[] = [];
const telegramUpdates = new Map<number, string>([[telegramBaseline, 'History that must not start a Workflow']]);
let telegramConflictOnOffset: number | undefined;
let telegramFailedPollIndex: number | undefined;
let fixture: FinJourneyFixture | undefined;
let boundary: Awaited<ReturnType<typeof startChannelTransportBoundary>> | undefined;

beforeAll(async () => {
  boundary = await startChannelTransportBoundary({ testDir: run.testDir('transport'),
    connected(socket, request) {
      const slack = request.headers.host === 'socket.slack.com';
      if (slack) {
        slackSockets.add(socket);
        socket.once('close', () => slackSockets.delete(socket));
        socket.on('message', bytes => {
          const frame = JSON.parse(String(bytes));
          if (typeof frame.envelope_id === 'string') slackEnvelopeAcks.add(frame.envelope_id);
        });
        socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: 'A1' } }));
      }
      else {
        socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }));
        socket.once('close', () => discordContentSockets.delete(socket));
        socket.on('message', bytes => {
          const frame = JSON.parse(String(bytes));
          if (frame.op === 1) socket.send(JSON.stringify({ op: 11, d: null }));
          if (frame.op === 2) {
            if (discordRecovery && socket !== discordRecovery.incumbent && (frame.d.intents & discordMessageContentIntent) !== 0) {
              discordRecovery.attempts.push({ op: 2 });
              return;
            }
            socket.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: {
              v: 10, user: { id: '9000', bot: true, username: 'journey-bot' }, guilds: [{ id: '2000', unavailable: false }],
              session_id: discordSessionId, resume_gateway_url: 'wss://gateway.discord.gg', application: { id: '8000', flags: 262144 },
            } }));
            if ((frame.d.intents & discordMessageContentIntent) !== 0) discordContentSockets.add(socket);
          }
          if (frame.op === 6 && discordRecovery && socket !== discordRecovery.incumbent) {
            const { session_id: sessionId, seq: sequence } = frame.d;
            discordRecovery.attempts.push({ op: 6, sessionId, sequence });
            if (sessionId !== discordSessionId || sequence !== discordRecovery.sequence) return;
            discordContentSockets.add(socket);
            socket.send(discordRecovery.replay);
            socket.send(JSON.stringify({ op: 0, t: 'RESUMED', s: sequence + 1, d: {} }));
            socket.send(discordRecovery.marker);
          }
        });
      }
    },
    respond(request) {
      const url = new URL(request.path, `https://${request.host}`);
      if (request.host === 'api.telegram.org') {
        const method = url.pathname.split('/').at(-1);
        const human = { id: telegramChatId, is_bot: false, first_name: 'Journey sender' };
        const chat = { id: telegramChatId, type: 'private', first_name: human.first_name };
        if (method === 'getMe') return { ok: true, result: {
          id: telegramBotId, is_bot: true, username: 'journey_loopback_bot', first_name: 'Journey bot',
        } };
        if (method === 'getWebhookInfo') return { ok: true, result: { url: '', pending_update_count: 0 } };
        if (method === 'getChat') return { ok: true, result: chat };
        if (method === 'sendMessage') return { ok: true, result: { message_id: 200, chat } };
        if (method === 'getUpdates') {
          const { offset } = JSON.parse(request.body);
          telegramOffsets.push(offset);
          if (offset === telegramConflictOnOffset) {
            telegramConflictOnOffset = undefined;
            telegramFailedPollIndex = telegramOffsets.length - 1;
            return { ok: false, error_code: 409, description: 'Conflict: terminated by another getUpdates request' };
          }
          const eligible = [...telegramUpdates].filter(([id]) => id >= offset);
          const page = offset < 0 ? eligible.slice(-1) : eligible;
          return { ok: true, result: page.map(([id, text]) => ({ update_id: id, message: {
            message_id: id, date: Math.floor(Date.now() / 1000), chat, from: human, text,
            ...(text.startsWith('/start ') ? { entities: [{ type: 'bot_command', offset: 0, length: '/start'.length }] } : {}),
          } })) };
        }
      } else if (request.host === 'slack.com') {
        const method = url.pathname.split('/').at(-1);
        if (method === 'auth.test') return { ok: true, team_id: 'T1', user_id: 'U0', bot_id: 'B1', user: 'journey-bot' };
        if (method === 'bots.info') return { ok: true, bot: { id: 'B1', user_id: 'U0', app_id: 'A1', name: 'journey-bot' } };
        if (method === 'apps.connections.open') return { ok: true, url: 'wss://socket.slack.com/journey' };
        if (method === 'conversations.info') return { ok: true, channel: { id: 'C1', name: 'journey', is_im: false,
          is_mpim: false, is_private: false, is_archived: false } };
        if (method === 'users.info') return { ok: true, user: { id: url.searchParams.get('user'), team_id: 'T1',
          is_bot: false, deleted: false, name: 'journey-sender' } };
        if (method === 'chat.postMessage') return { ok: true, channel: 'C1', ts: '1700000001.000001' };
      } else {
        const path = url.pathname.replace('/api/v10', '');
        if (path === '/oauth2/applications/@me') return { id: '8000', flags: 262144 };
        if (path === '/users/@me') return { id: '9000', bot: true, username: 'journey-bot' };
        if (path === '/gateway/bot') return { url: 'wss://gateway.discord.gg', shards: 1,
          session_start_limit: { total: 1000, remaining: 1000, reset_after: 86_400_000, max_concurrency: 1 } };
        if (path === '/users/@me/guilds') return [{ id: '2000', name: 'Journey guild' }];
        if (path === '/guilds/2000/channels') return ['1002', '1001'].map(id => ({ id, guild_id: '2000', name: 'Support', type: 0, permission_overwrites: [] }));
        if (path === '/guilds/2000/threads/active') return { threads: [], members: [], has_more: false };
        if (path === '/guilds/2000/roles') return [{ id: '2000', permissions: '8' }];
        if (path.startsWith('/guilds/2000/members/')) return { user: { id: path.split('/').at(-1), bot: path.endsWith('/9000'), username: 'journey-sender' }, roles: [] };
        if (path === '/channels/1001') return { id: '1001', guild_id: '2000', name: 'Support', type: 0, permission_overwrites: [] };
        if (path === '/channels/1001/messages' && request.method === 'POST') return { id: '3002', channel_id: '1001' };
      }
      throw new Error(`Unexpected Channel provider operation ${request.method} ${url.pathname}`);
    },
  });
  fixture = await startFinJourneyFixture({ testDir: run.testDir('home'), serverEnv: { ...process.env,
    HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
});
afterAll(async () => { try { await fixture?.stop(); } finally { await boundary?.stop(); } });

const providers: ReadonlyArray<{ name: string; pluginId: string; serviceId: string; mode: string; values: Record<string, string>;
  query: string; endpointIds: readonly string[]; principal: string; principalId: string }> = [
    { name: 'Slack', pluginId: 'happier.channel.slack', serviceId: 'slack-bot', mode: 'bot-tokens',
      values: { botToken: 'xoxb-fin-test-only', appToken: 'xapp-fin-test-only' }, query: 'C1',
      endpointIds: ['slack:T1:channel:C1'], principal: 'U1', principalId: 'slack:T1:user:U1' },
    { name: 'Discord', pluginId: 'happier.channel.discord', serviceId: 'discord-bot', mode: 'bot-token',
      values: { token: 'fin-discord-test-only' }, query: 'support',
      endpointIds: ['discord:channel:1001', 'discord:channel:1002'], principal: '4000', principalId: 'discord:user:4000' },
    { name: 'Telegram', pluginId: 'happier.channel.telegram', serviceId: 'telegram-bot', mode: 'bot-token',
      values: { token: '123:Fin_Journey_Loopback_0000000000000000' }, query: String(telegramChatId),
      endpointIds: [String(telegramChatId)], principal: String(telegramChatId), principalId: String(telegramChatId) },
  ];

for (const provider of providers) {
  describe(provider.name, () => {
    let prepared: Awaited<ReturnType<typeof prepareProvider>>;
    // The global per-test reset clears the Person client's persisted Home and credentials.
    beforeEach(async () => { prepared = await prepareProvider(provider); });
    afterEach(async () => { await prepared?.ui.close(); });
    it(`J11 ${provider.name} binding delivers a Workflow text result`, () => exerciseProvider(provider, prepared));
    if (provider.serviceId === 'slack-bot') {
      it('starts the owner’s Session from awake Slack on a lent Machine', () => exerciseOwnerSession(provider, prepared));
    }
  });
}

async function prepareProvider(provider: typeof providers[number]) {
  const home = fixture;
  if (!home || !boundary) throw new Error('Channels journey did not start');
  const transport = boundary;
  // Each test owns its CLI home; a reused home would run two daemons on one Machine registration.
  const name = `channels-owner-${provider.name.toLowerCase()}-e2ee-${randomUUID().slice(0, 8)}`;
  const env = { ...process.env, ...transport.env,
    NODE_OPTIONS: `${home.sourceOptions} ${transport.env.NODE_OPTIONS}`,
    HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  // An E2EE Workflow Run seals its key to the owner's signed recipient, which recovery pairing gives the Machine.
  const actor = await home.createAccount(name, { enrollPqRecovery: true });
  const ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: actor.auth.accountSigningSeed });
  const machine = await home.enrollDaemon(actor, { env, recoverMachineContentRoot: true });
  const credentialMaterial = { type: 'dataKey' as const, machineKey: actor.auth.accountMachineKey,
    contentRoot: deriveAccountContentRootV2(actor.auth.accountSigningSeed) };
  // Setup drives this Machine, so it runs as the Account's CLI paired on it.
  const machineCli = await actor.executeFromEnrolledCli(machine);
  return { home, transport, actor, machine, machineCli, ui, credentialMaterial };
}

async function prepareConnection(provider: typeof providers[number], prepared: Awaited<ReturnType<typeof prepareProvider>>) {
  const { home, actor, machine, machineCli, ui } = prepared;
  const context = () => ({ surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
    serverId: ui.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID(),
    externalActionTarget: { kind: 'machine' as const, machineId: machine.target.machineId,
      project: { machineId: machine.target.machineId, directory: machine.workspaceDir } } });
  async function invoke(localId: string, input: unknown) {
    const response = await machineCli('action.invoke',
      { action: { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId }, input },
      { ...context(), surface: 'cli', presentUserConfirmation: { actionId: 'action.invoke' } });
    if (!response.ok) throw new Error(`Channel setup ${localId}: ${response.errorCode}`);
    const receipt = ActionApprovalRequestCreatedResultSchema.safeParse(response.result);
    if (!receipt.success) return response.result;
    const { artifactId } = receipt.data;
    const approval = await ui.readStoredApproval(artifactId);
    if (!approval) throw new Error(`The App could not read Channel approval for ${localId}`);
    const { readConfidentialActionInputsApproval } = await import(
      '../../../../apps/ui/sources/components/approvals/confidentialSecretApprovalModel'
    );
    const review = readConfidentialActionInputsApproval(ApprovalRequestSchema.parse(approval));
    if (review) {
      // These locally receiving connections do not register a webhook.
      throw new Error(`Channel setup ${localId} asked for ${review.inputs.map(({ path }) => path).join(', ')}`);
    }
    const decision = await ui.executeConfirmed('approval.request.decide', { artifactId, decision: 'approve' }, context());
    if (!decision.ok) throw new Error(`App Channel approval for ${localId}: ${decision.errorCode}`);
    const settled = await ui.readStoredApproval(artifactId);
    if (settled?.execution?.ok === true) return settled.execution.result;
    throw new Error(`App Channel approval for ${localId} did not return the effect result`);
  }
  // enrollDaemon already waits for the real core RPC registration; this read
  // waits only for the UI's pushed Machine projection to observe that daemon.
  await waitFor(() => ui.isMachineActive(machine.target.machineId),
    { timeoutMs: 60_000, context: 'UI observes the already-ready daemon through the pushed Machine projection' });
  const ref = { service: { pluginId: provider.pluginId, localId: provider.serviceId }, accountId: randomUUID() };
  const metadata = { displayName: 'Constructed journey bot', scopes: [], providerIdentity: { accountId: ref.accountId } };
  const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: provider.mode,
    payload: { v: 1, values: provider.values }, metadata, now: Date.now() });
  const { credentialMaterial } = prepared;
  // The enrolled Account writes in its current Account-scoped frame, as the connected-services testkit does.
  const content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material: credentialMaterial, payload, randomBytes,
    writePolicy: await readEncryptedAccountWritePolicy({ baseUrl: home.server.baseUrl, token: actor.credentials.token }) });
  const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId: provider.mode,
    content, metadata, expectedCredentialRevision: null, directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 });
  const imported = await fetchJson<unknown>(`${home.server.baseUrl}/v4/connect/qualified/credential`, {
    method: 'POST', headers: { Authorization: `Bearer ${actor.credentials.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(mutation) });
  expect(imported.status, JSON.stringify(imported.data)).toBe(200);
  QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(imported.data);
  let projection: Awaited<ReturnType<typeof readUiTargetedPluginProjection>> | undefined;
  await waitFor(async () => {
    projection = await readUiTargetedPluginProjection(machine.target.machineId,
      { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, serverId: ui.serverId });
    return projection.supported && 'targetedContributions' in projection;
  }, { context: 'Channels provider projection is published for the enrolled Machine' }).catch((error: unknown) => {
    throw new Error(`Channels provider projection unavailable: ${JSON.stringify(projection)}`, { cause: error });
  });
  if (!projection?.supported || !('targetedContributions' in projection)) throw new Error('Channels provider projection unavailable');
  const observed = projection.targetedContributions;
  const operation = observed.points.flatMap(point => point.protocols.flatMap(protocol => protocol.contributions
    .filter(contribution => contribution.contributor.pluginId === provider.pluginId)
    .flatMap(contribution => contribution.operations))).find(operation => operation.role === 'setup');
  expect(operation, `${provider.pluginId} has a real admitted provider setup`).toBeDefined();
  if (!operation) throw new Error('Channels provider setup unavailable');
  const providerSelection = PluginTargetedContributionSelectionV1Schema.parse({
    target: { pluginId: observed.target.pluginId, sourceCustody: observed.target.sourceCustody }, point: operation.point,
    contributor: { pluginId: operation.contributor.pluginId, contributionId: operation.contributor.contributionId,
      sourceCustody: operation.contributor.sourceCustody },
  });
  const providerSockets = provider.serviceId === 'slack-bot' ? slackSockets : discordContentSockets;
  const socketBaseline = new Set(providerSockets);
  const connection = ConversationConnectionCreateResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate,
    { providerSelection, providerSetupInput: { credentialRef: ref }, credentialRef: ref,
      selectedTransport: provider.serviceId === 'telegram-bot' ? 'checkpointedPull' : 'socket' }));
  if (connection.kind !== 'created') throw new Error(`Channel connection refused: ${connection.kind}`);
  /** A provider opens its socket once a binding needs it (Discord), so callers read it after binding. */
  async function openedProviderSocket() {
    let providerSocket: WebSocket | undefined;
    await waitFor(() => {
      const candidates = [...providerSockets].filter(socket => !socketBaseline.has(socket) && socket.readyState === 1);
      if (candidates.length > 1) throw new Error(`${provider.name} connection opened more than one provider socket`);
      providerSocket = candidates[0];
      return providerSocket !== undefined;
    }, { context: `${provider.name} connection opens its own provider socket` });
    if (!providerSocket) throw new Error(`${provider.name} connection provider socket unavailable`);
    return providerSocket;
  }
  const connections = ConversationConnectionListResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList, {}));
  const currentConnection = connections.connections.find(item => item.connectionId === connection.connectionId);
  if (!currentConnection) throw new Error('Created Channel connection is absent from the canonical Account list');
  const resolved = ConversationBindingResolveResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingResolve,
    { kind: 'endpoint', connectionId: connection.connectionId, expectedConnectionRevision: currentConnection.revision, query: provider.query }));
  if (resolved.kind !== 'endpointCandidates') throw new Error(`Channel lookup refused: ${resolved.kind}`);
  expect(resolved.candidates.map(candidate => candidate.id)).toEqual(provider.endpointIds);
  const endpoint = resolved.candidates[0]!;
  return { context, invoke, connection, currentConnection, endpoint, openedProviderSocket };
}

async function exerciseProvider(provider: typeof providers[number], prepared: Awaited<ReturnType<typeof prepareProvider>>) {
  const { home, transport, actor, machine, ui } = prepared;
  const { context, invoke, connection, currentConnection, endpoint, openedProviderSocket } = await prepareConnection(provider, prepared);
  const workflow = await ui.executeConfirmed('workflow.trigger.add', {
    target: { kind: 'inline', definition: { version: 1, defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    }, blocks: [{ kind: 'step', id: 'answer', document: { text: prompt, references: [], attachments: [] }, result: { kind: 'text' } }],
    finalOutput: { kind: 'result', producer: { blockId: 'answer' }, path: [] } } },
    project: { machineId: machine.target.machineId, directory: machine.workspaceDir },
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
    // A Channel-started Run otherwise takes External / Restricted, which holds its
    // Session start for review; the owner chooses Account settings for this Workflow.
    approvalProfileId: null,
  }, context());
  if (!workflow.ok) throw new Error(workflow.errorCode);
  const saved = WorkflowTriggerWriteResultV1Schema.parse(workflow.result);
  const slack = provider.serviceId === 'slack-bot';
  const telegram = provider.serviceId === 'telegram-bot';
  const discord = provider.serviceId === 'discord-bot';
  const target = { kind: 'automation', automationId: saved.set.automationId, policy: { resultDelivery: 'finalResult' } };
  const connectionId = connection.connectionId;
  const endpointSelection = { query: provider.query, selected: { kind: endpoint.kind, audience: endpoint.audience, id: endpoint.id } };
  const triggerText = 'Run the saved Workflow';
  let sourceMessageId: string;
  let recoverDiscord: (() => Promise<void>) | undefined;
  const discordSendAttempts = () => transport.requests().filter(request => request.host === 'discord.com' && request.method === 'POST');
  if (telegram) {
    await waitFor(() => telegramOffsets.includes(telegramBaseline + 1), { context: 'Telegram takes the initial baseline without delivering old history' });
    const challenge = ConversationPairingCreateResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingCreate,
      { connectionId, expectedConnectionRevision: currentConnection.revision, pairingRequestId: randomUUID(), endpointSelection, target }));
    if (challenge.kind !== 'created') throw new Error(`Telegram pairing refused: ${challenge.kind}`);
    const exactChallenge = { connectionId, generationId: challenge.generationId, challengeId: challenge.challengeId };
    telegramUpdates.set(telegramProof, `/start ${challenge.manualToken}`);
    let proposalId: string | undefined;
    await waitFor(async () => {
      const current = ConversationPairingReadResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingRead, exactChallenge));
      proposalId = current.kind === 'ready'
        ? current.pairing.proposals.find(proposal => proposal.principalId === String(telegramChatId))?.proposalId
        : undefined;
      return proposalId !== undefined;
    }, { context: 'A native polled Telegram message proves the exact sender before the owner can finalize pairing' });
    if (!proposalId) throw new Error('Telegram proof was not retained');
    const paired = ConversationPairingFinalizeResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingFinalize, {
      connectionId, generationId: challenge.generationId, proposalId, finalizeIdempotencyKey: randomUUID(),
    }));
    expect(paired.kind).toBe('created');
    telegramConflictOnOffset = telegramProof + 1;
    telegramUpdates.set(telegramTrigger, triggerText);
    sourceMessageId = String(telegramTrigger);
  } else {
    const binding = ConversationBindingCreateResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate,
      { connectionId, expectedConnectionRevision: currentConnection.revision, endpointSelection,
        principalSelection: { query: provider.principal, selected: [{ id: provider.principalId, kind: 'human' }] },
        target, inputMode: 'allAllowedMessages', enabled: true }));
    expect(binding.kind).toBe('created');
    const socket = await openedProviderSocket();
    if (discord) {
      sourceMessageId = '3001';
      const { replay, frame } = discordSourceDispatch(sourceMessageId, triggerText);
      const attemptStart = discordSendAttempts().length;
      socket.send(replay);
      recoverDiscord = async () => {
        const requestStart = transport.requests().length;
        const recovery: NonNullable<typeof discordRecovery> = {
          incumbent: socket, sequence: frame.s, replay, attempts: [],
          // A self-authored role mention cannot trigger the Workflow. Its bot-member lookup
          // runs in the same ingress lane, after the replay's admission has settled.
          marker: JSON.stringify({ ...frame, s: frame.s + 2, d: { ...frame.d, id: '3002',
            author: { id: '9000', bot: true, username: 'journey-bot' }, content: '<@&2001>', mention_roles: ['2001'] } }),
        };
        const expectedResume = [{ op: 6, sessionId: discordSessionId, sequence: frame.s }];
        discordRecovery = recovery;
        try {
          socket.send(JSON.stringify({ op: 7, d: null }));
          await waitFor(() => recovery.attempts.length > 0, { context: 'Discord opens a replacement Gateway with retained resume state' });
          expect(recovery.attempts).toEqual(expectedResume);
          const channelRead = '/api/v10/channels/1001';
          const markerRead = '/api/v10/guilds/2000/members/9000';
          const ingressReads = () => transport.requests().slice(requestStart).filter(request => request.host === 'discord.com'
            && request.method === 'GET' && (request.path === channelRead || request.path === markerRead)).map(request => request.path);
          await waitFor(() => ingressReads().includes(markerRead), { context: 'Discord drains the replay before the same-channel marker' });
          expect(ingressReads()).toEqual([channelRead, channelRead, markerRead]);
          const listed = await ui.executeConfirmed('workflow.run.list', { automationId: saved.set.automationId }, context());
          if (!listed.ok) throw new Error(listed.errorCode);
          expect(WorkflowRunListResultV1Schema.parse(listed.result).runs.map(run => run.id)).toEqual([runId]);
          expect(recovery.attempts).toEqual(expectedResume);
          expect(discordSendAttempts().slice(attemptStart)).toEqual(exactReplies());
          expect(exactReplies()).toHaveLength(1);
        } finally {
          discordRecovery = undefined;
        }
      };
    } else {
      sourceMessageId = await emitSlackText(socket, triggerText);
    }
  }
  let runId: string | undefined;
  await waitFor(async () => {
    const listed = await ui.executeConfirmed('workflow.run.list', { automationId: saved.set.automationId }, context());
    if (!listed.ok) throw new Error(listed.errorCode);
    runId = WorkflowRunListResultV1Schema.parse(listed.result).runs[0]?.id;
    return runId !== undefined;
  }, { context: `${provider.pluginId} message admits its saved Workflow Run` });
  if (!runId) throw new Error('Channel message did not admit a Workflow Run');
  const completed = await ui.executeConfirmed('workflow.run.wait', { runId, conditions: ['terminal'] }, context());
  if (!completed.ok) throw new Error(completed.errorCode);
  const { observation, run: completedRun } = WorkflowRunWaitResultV1Schema.parse(completed.result);
  expect({ observation, state: completedRun?.state }).toEqual({ observation: 'terminal', state: 'succeeded' });
  const opened = await ui.executeConfirmed('workflow.run.get', { runId }, context());
  if (!opened.ok) throw new Error(opened.errorCode);
  const finalText = WorkflowRunGetResultV1Schema.parse(opened.result).result;
  expect(typeof finalText).toBe('string');
  if (typeof finalText !== 'string') throw new Error('Channels Workflow did not retain a text result');
  expect(finalText.length).toBeGreaterThan(0);
  const exactReplies = () => transport.requests().filter(request => {
    if (request.method !== 'POST') return false;
    if (telegram) {
      if (request.host !== 'api.telegram.org' || !request.path.endsWith('/sendMessage')) return false;
      const body = JSON.parse(request.body);
      return body.text === finalText && String(body.chat_id) === String(telegramChatId)
        && String(body.reply_parameters?.message_id) === sourceMessageId;
    }
    if (!(slack ? request.path === '/api/chat.postMessage' : request.path === '/api/v10/channels/1001/messages')) return false;
    const body = JSON.parse(request.body);
    return slack
      ? body.text === finalText && body.channel === 'C1' && body.thread_ts === sourceMessageId
      : body.content === finalText && body.message_reference?.message_id === sourceMessageId;
  });
  await waitFor(() => exactReplies().length > 0,
    { context: `${provider.pluginId} receives the actual Workflow text result in the originating conversation over HTTPS` });
  await recoverDiscord?.();
  if (telegram) {
    const failed = telegramFailedPollIndex;
    if (failed === undefined) throw new Error('Telegram did not encounter the scripted poll conflict');
    const acknowledgedAt = () => telegramOffsets.indexOf(telegramTrigger + 1, failed + 1);
    await waitFor(() => acknowledgedAt() !== -1,
      { context: 'Telegram acknowledges the triggering update after poll recovery' });
    expect(telegramOffsets.slice(failed, acknowledgedAt() + 1))
      .toEqual([telegramTrigger, telegramTrigger, telegramTrigger + 1]);
    const listed = await ui.executeConfirmed('workflow.run.list', { automationId: saved.set.automationId }, context());
    if (!listed.ok) throw new Error(listed.errorCode);
    expect(WorkflowRunListResultV1Schema.parse(listed.result).runs.map(run => run.id)).toEqual([runId]);
    expect(exactReplies()).toHaveLength(1);
  }
}

async function exerciseOwnerSession(provider: typeof providers[number], prepared: Awaited<ReturnType<typeof prepareProvider>>) {
  const { home, transport, actor, machine, ui } = prepared;
  const { invoke, connection, currentConnection, endpoint, openedProviderSocket } = await prepareConnection(provider, prepared);
  const borrower = await home.createAccount(`slack-machine-borrower-${randomUUID()}`);
  const ownerId = readAccountIdFromToken(actor.auth.token);
  const borrowerId = readAccountIdFromToken(borrower.auth.token);
  if (!ownerId || !borrowerId) throw new Error('The owner or borrower has no Account identity');
  await home.claimHomeOwner(actor);
  const act = async (id: Parameters<typeof ui.executeConfirmed>[0], input: unknown) => {
    const response = await ui.executeConfirmed(id, input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: ui.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID(),
    });
    if (!response.ok) throw new Error(`${id} refused: ${response.errorCode}`);
    return response.result;
  };
  const team = TeamCreationResultV1Schema.parse(await act('teams.create', {
    v: 1, name: 'Slack Machine Loan', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
  }));
  await act('teams.members.add', {
    v: 1, teamId: team.id, accountId: borrowerId, role: 'member', historyAccess: 'all_existing',
  });
  const grant = MachineAccessMutationResultV1Schema.parse(await act('machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted', principal: { kind: 'account', accountId: borrowerId },
  }));
  if (grant.kind !== 'saved') throw new Error(`The Machine loan was refused: ${grant.kind === 'refused' ? grant.code : grant.kind}`);
  expect(grant.grant.accessClass).toBe('restricted');
  const preparedKeys = MachineKeyPreparationResultV1Schema.parse(await act('machines.access.prepareKeys', machine.target));
  if (preparedKeys.kind !== 'prepared') throw new Error(`The Machine loan keys were not delivered: ${preparedKeys.kind}`);

  const router = ConversationBindingCreateResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate, {
    connectionId: connection.connectionId, expectedConnectionRevision: currentConnection.revision,
    endpointSelection: { query: provider.query, selected: { kind: endpoint.kind, audience: endpoint.audience, id: endpoint.id } },
    principalSelection: { query: provider.principal, selected: [{ id: provider.principalId, kind: 'human' }] },
    target: { kind: 'threadRouter', principalGroups: [{ id: 'operators', principalIds: [provider.principalId] }], routes: [{
      id: 'agent', when: { group: 'operators', forwarded: 'any' },
      recipe: {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, approvalProfileId: null,
      },
      policy: { deliveryMode: 'mirrorSession', permissionCeiling: 'default', approvals: { kind: 'off' }, newSession: { kind: 'off' } },
    }] },
    inputMode: 'allAllowedMessages', enabled: true,
  }));
  if (router.kind !== 'created') throw new Error(`Slack thread router refused: ${router.kind}`);

  const text = `Inspect the owner’s queue ${randomUUID()}`;
  const threadTs = ((Date.now() - 1000) / 1000).toFixed(3);
  const requestStart = transport.requests().length;
  const sourceMessageId = await emitSlackText(await openedProviderSocket(), text, threadTs);
  const { bindings } = ConversationBindingListResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingList, {
    connectionId: connection.connectionId, parentBindingId: router.binding.id,
  }));
  expect(bindings).toHaveLength(1);
  const binding = bindings[0];
  const target = binding?.target;
  if (!binding || target?.kind !== 'session' || !target.sessionId) throw new Error('The Slack thread has no owning Session');
  const { sessionId } = target;

  let answer: string | undefined;
  await waitFor(() => {
    for (const request of transport.requests().slice(requestStart)) {
      if (request.method !== 'POST' || request.path !== '/api/chat.postMessage') continue;
      const body = JSON.parse(request.body);
      if (body.channel === provider.query && body.thread_ts === threadTs && typeof body.text === 'string'
        && body.text.includes('FAKE_CLAUDE_OK_')) {
        answer = body.text;
        return true;
      }
    }
    return false;
  }, { timeoutMs: 60_000, context: 'the owner’s Agent answers the awake Slack thread from the lent Machine' });

  if (answer === undefined) throw new Error('The Slack reply has no Agent answer');
  const transcript = await actor.execute('session.transcript.get', { sessionId });
  if (!transcript.ok) throw new Error(`The owner could not read the Session: ${transcript.errorCode}`);
  const { items } = SessionTranscriptGetSemanticSuccessSchema.parse(transcript.result);
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'user', text: expect.stringContaining(text) }),
    expect.objectContaining({ role: 'assistant', text: expect.stringContaining(answer) }),
  ]));
  const row = await fetchSessionV2(home.server.baseUrl, actor.auth.token, sessionId);
  const ownerMetadata = tryDecryptSessionOwnerMetadata({ credentials: actor.credentials, accountEncryptionMode: 'e2ee',
    rawSession: { metadataLayoutVersion: row.metadataLayoutVersion, ownerMetadata: row.ownerMetadata } });
  expect(ownerMetadata?.system?.attestedContext).toMatchObject({ externalPrincipalId: provider.principalId, sourceMessageId });
  expect(await borrower.execute('session.transcript.get', { sessionId })).toMatchObject({ ok: false });

  const followup = `Continue the owner’s queue ${randomUUID()}`;
  await emitSlackText(await openedProviderSocket(), followup, threadTs);
  await waitFor(async () => {
    const next = await actor.execute('session.transcript.get', { sessionId });
    if (!next.ok) throw new Error(`The owner could not read the Session: ${next.errorCode}`);
    return SessionTranscriptGetSemanticSuccessSchema.parse(next.result).items.some(item =>
      item.role === 'user' && typeof item.text === 'string' && item.text.includes(followup));
  }, { context: 'the next Slack message reaches the same owner Session' });
  const retained = ConversationBindingListResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingList, {
    connectionId: connection.connectionId, parentBindingId: router.binding.id,
  }));
  expect(retained.bindings.map(row => ({ bindingId: row.bindingId, target: row.target })))
    .toEqual([{ bindingId: binding.bindingId, target }]);
}

async function emitSlackText(socket: WebSocket, text: string, threadTs?: string): Promise<string> {
  expect(slackSockets.has(socket)).toBe(true);
  await waitFor(() => socket.readyState === 1,
    { context: 'this Slack connection socket is open' });
  const envelopeId = randomUUID();
  const sourceMessageId = (Date.now() / 1000).toFixed(3);
  socket.send(JSON.stringify({ type: 'events_api', envelope_id: envelopeId, payload: {
    type: 'event_callback', team_id: 'T1', api_app_id: 'A1', event_id: randomUUID(), event: {
      type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text, ts: sourceMessageId,
      ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
    },
  } }));
  await waitFor(() => slackEnvelopeAcks.has(envelopeId),
    { timeoutMs: 60_000, context: 'Slack acknowledges the real Events API envelope after ingress admission' });
  return sourceMessageId;
}

function discordSourceDispatch(sourceMessageId: string, text: string) {
  const frame = { op: 0, t: 'MESSAGE_CREATE', s: 2, d: { id: sourceMessageId, channel_id: '1001', guild_id: '2000',
    author: { id: '4000', bot: false, username: 'journey-sender' }, content: text,
    timestamp: new Date().toISOString(), attachments: [], mentions: [] } };
  return { frame, replay: JSON.stringify(frame) };
}
