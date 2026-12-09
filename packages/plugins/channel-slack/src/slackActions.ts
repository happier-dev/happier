import type { NotificationSendRequest, NotificationSendResult } from '@happier-dev/plugin-sdk/notifications';
import {
  ConversationNotificationDestinationV1Schema, ConversationNotificationDestinationSetupInputV1Schema,
  type ConversationNotificationDestinationSetupResultV1, type ConversationProviderConnectionInputV1,
} from '@happier-dev/channels-protocol/v1';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1, ConversationProviderConnectionsSnapshotV1Schema, hasCurrentConversationProviderConnectionV1 } from '@happier-dev/channels-protocol/v1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { QualifiedConnectedAccountRefSchema, type ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { createProtocolStoredReadSchema, defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import {
  ConversationAttachmentFetchInputV1Schema, ConversationAttachmentFetchResultV1Schema,
  encodeConversationAttachmentBytesV1, readConversationAttachmentIdV1, type ConversationAttachmentFetchResultV1,
  assertConversationChannelsCoreCallerV1, areConversationEndpointIdentitiesEqual, classifyConversationProviderMaterializationFailureV1,
  ConversationConnectionTestInputV1Schema, ConversationConnectionTestResultV1Schema,
  ConversationDeliveryInputV1Schema, ConversationDeliveryResultV1Schema,
  ConversationSessionStatusInputV1Schema, type ConversationSessionStatusInputV1,
  ConversationEndpointResolveInputV1Schema, ConversationEndpointResolveResultV1Schema,
  ConversationPrincipalResolveInputV1Schema, ConversationPrincipalResolveResultV1Schema, ConversationProviderSetupResultV1Schema,
  MAX_CONVERSATION_ENDPOINT_DISPLAY_LABEL_CODE_POINTS,
  type ConversationProviderFailureV1, type ConversationProviderSetupResultV1, type ConversationConnectionTestResultV1,
  type ConversationDeliveryResultV1, type ConversationEndpointResolveResultV1, type ConversationPrincipalResolveResultV1,
  type ConversationResolvedEndpointV1,
} from '@happier-dev/channels-protocol/v1';
import { createSlackApi, type SlackChannel, type SlackCredentials, type SlackIdentity } from './slackApi.js';
import { createSlackMessagePayload, SLACK_MAX_MESSAGE_CODE_POINTS } from './slackDelivery.js';
import { verifySlackSocketIdentity } from './slackSocketWorker.js';
import {
  SLACK_PLUGIN_ID, SLACK_CONNECTED_ACCOUNT_ID, SLACK_CREDENTIAL_PURPOSE,
  SLACK_BOT_TOKEN_ENVIRONMENT_KEY, SLACK_APP_TOKEN_ENVIRONMENT_KEY,
  SLACK_EVENTS_WEBHOOK_ID,
  createSlackEndpointIdentity, createSlackPrincipalId, readSlackEndpointId, readSlackPrincipalId,
  createSlackConnectionKey,
} from './slackPluginConstants.js';

const eventsApiTransport = defineProtocolLiteral('durablePush').optional();
export const SLACK_SETUP_INPUT_PROTOCOL_SCHEMA = defineProtocolObject({
  credentialRef: QualifiedConnectedAccountRefSchema,
  transport: eventsApiTransport,
}, { policy: 'closed' });
const storedConfiguration = createProtocolStoredReadSchema(defineProtocolObject({
  teamId: defineProtocolString({ minLength: 1, pattern: '^[A-Z0-9]+$' }),
  appId: defineProtocolString({ minLength: 1, pattern: '^[A-Z0-9]+$' }),
  botUserId: defineProtocolString({ minLength: 1, pattern: '^[A-Z0-9]+$' }),
  botId: defineProtocolString({ minLength: 1, pattern: '^[A-Z0-9]+$' }),
  label: defineProtocolString({ minLength: 1 }),
  transport: eventsApiTransport,
}, { policy: 'closed' }));
type SlackConnectionConfiguration = SlackIdentity & Readonly<{ transport?: 'durablePush' }>;
type ConnectionInput = Readonly<{ providerConnectionKey: string; providerConfigVersion: number; providerConfig: unknown; credentialRef: ConnectedAccountRef | null }>;
function invalidConfiguration(): ConversationProviderFailureV1 {
  return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Slack did not confirm the selected connection identity or destination.' };
}
function isSlackCredential(ref: ConnectedAccountRef | null): ref is ConnectedAccountRef {
  return ref !== null && ref.service.pluginId === SLACK_PLUGIN_ID && ref.service.localId === SLACK_CONNECTED_ACCOUNT_ID;
}

/** The Action and socket supervisor consume one stored identity/credential contract. */
export function readSlackConnectionConfiguration(input: ConnectionInput): SlackConnectionConfiguration | ConversationProviderFailureV1 {
  if (!isSlackCredential(input.credentialRef)) return { kind: 'notReady', reason: 'credentialInvalid' };
  const parsed = storedConfiguration.safeParse(input.providerConfig);
  if (input.providerConfigVersion !== 1 || !parsed.success || input.providerConnectionKey !== createSlackConnectionKey(parsed.data)) return invalidConfiguration();
  return parsed.data;
}

export async function materializeExactSlackCredentials(
  context: Pick<PluginInvocationContext, 'services' | 'signal'>,
  credentialRef: ConnectedAccountRef,
  requireAppToken = false,
): Promise<SlackCredentials | ConversationProviderFailureV1> {
  try {
    const keys = requireAppToken ? [SLACK_BOT_TOKEN_ENVIRONMENT_KEY, SLACK_APP_TOKEN_ENVIRONMENT_KEY] : [SLACK_BOT_TOKEN_ENVIRONMENT_KEY];
    const materialized = await context.services.connectedAccounts.materialize(SLACK_CREDENTIAL_PURPOSE,
      { kind: 'environment', keys },
      { signal: context.signal, expectedAccount: credentialRef });
    context.signal.throwIfAborted();
    const botToken = materialized.kind === 'environment' ? materialized.env[SLACK_BOT_TOKEN_ENVIRONMENT_KEY]?.trim() : undefined;
    const appToken = materialized.kind === 'environment' ? materialized.env[SLACK_APP_TOKEN_ENVIRONMENT_KEY]?.trim() : undefined;
    if (!botToken?.startsWith('xoxb-') || (requireAppToken && !appToken?.startsWith('xapp-'))) return { kind: 'notReady', reason: 'credentialInvalid' };
    return { botToken, ...(requireAppToken && appToken !== undefined ? { appToken } : {}) };
  } catch (error) {
    return classifyConversationProviderMaterializationFailureV1(error, context.signal, 'The selected Slack account could not be materialized.');
  }
}

async function exactApi(context: PluginInvocationContext, credentialRef: ConnectedAccountRef, requireAppToken = false) {
  const credentials = await materializeExactSlackCredentials(context, credentialRef, requireAppToken);
  return 'kind' in credentials ? credentials : createSlackApi({ credentials, http: context.services.http, logger: context.services.logger });
}
async function readyConnection(context: PluginInvocationContext, input: ConnectionInput, verifyIdentity = false, requireAppToken = false) {
  const config = readSlackConnectionConfiguration(input);
  if ('kind' in config) return config;
  if (!input.credentialRef) return invalidConfiguration();
  const api = await exactApi(context, input.credentialRef, requireAppToken);
  if ('kind' in api) return api;
  if (!verifyIdentity) return { api, identity: config };
  const identity = await api.getIdentity({ signal: context.signal });
  context.signal.throwIfAborted();
  if ('kind' in identity) return identity;
  if (identity.teamId !== config.teamId || identity.appId !== config.appId || identity.botUserId !== config.botUserId || identity.botId !== config.botId) return invalidConfiguration();
  return { api, identity };
}
function assertCore(context: PluginInvocationContext): void {
  assertConversationChannelsCoreCallerV1(context, { code: 'slack_channels_core_caller_required', message: 'Slack provider operations require a host-stamped plugin caller.' });
}
function endpointFor(identity: SlackIdentity, channel: SlackChannel, threadTs?: string): ConversationResolvedEndpointV1 {
  const endpoint = createSlackEndpointIdentity(identity, channel, threadTs);
  const label = channel.name ?? channel.id;
  return threadTs === undefined ? { ...endpoint, label }
    : { ...endpoint, label, parentLabel: label };
}

export async function setupSlackChannels(input: unknown, context: PluginInvocationContext): Promise<ConversationProviderSetupResultV1> {
  assertCore(context);
  const { credentialRef, transport } = SLACK_SETUP_INPUT_PROTOCOL_SCHEMA.parse(input);
  if (!isSlackCredential(credentialRef)) throw new PluginError({ code: 'slack_setup_credential_invalid', message: 'Select a Slack bot Connected Account.' });
  const api = await exactApi(context, credentialRef, transport !== 'durablePush');
  if ('kind' in api) throw new PluginError({ code: `slack_bot_${api.reason}`, message: api.diagnostic ?? 'Slack credentials are unavailable.' });
  const identity = await api.getIdentity({ signal: context.signal });
  context.signal.throwIfAborted();
  if ('kind' in identity) throw new PluginError({ code: `slack_bot_${identity.reason}`, message: identity.diagnostic ?? 'Slack identity could not be verified.' });
  const common = {
    v: 1, credentialRef, providerConnectionKey: createSlackConnectionKey(identity), providerConfigVersion: 1,
    integrationPrincipal: { id: createSlackPrincipalId(identity.teamId, identity.botUserId), label: identity.label },
    overlapSafety: 'safe',
    outboundTextLimit: { maximum: SLACK_MAX_MESSAGE_CODE_POINTS, unit: 'unicodeCodePoints', formatting: 'preservesNativeUnits' },
  } as const;
  if (transport === 'durablePush') return ConversationProviderSetupResultV1Schema.parse({
    ...common,
    providerConfig: { ...identity, transport },
    supportedTransports: [transport], recommendedTransport: transport, replayContinuity: 'none',
    webhookContributionRef: { pluginId: SLACK_PLUGIN_ID, localId: SLACK_EVENTS_WEBHOOK_ID },
    webhookEndpointBinding: { kind: 'slackSharedInstallationV1', teamId: identity.teamId, appId: identity.appId },
  });
  const socketFailure = await verifySlackSocketIdentity({ api, identity, webSockets: context.services.http, signal: context.signal });
  context.signal.throwIfAborted();
  if (socketFailure) throw new PluginError({ code: `slack_socket_${socketFailure.reason}`, message: socketFailure.diagnostic ?? 'Slack Socket Mode could not be verified.' });
  return ConversationProviderSetupResultV1Schema.parse({
    ...common, providerConfig: identity,
    supportedTransports: ['socket'], recommendedTransport: 'socket', replayContinuity: 'sessionBound',
    setupGuidance: { externalUrl: 'https://api.slack.com/apps',
      requiredPermissionsLabel: 'Enable Socket Mode and message events; bot: chat:write, files:read, files:write, users:read, conversation read/history scopes; app token: connections:write. Invite the bot to each conversation.',
      steps: [
        { title: 'Create a Slack app in the workspace that will own this connection', externalUrl: 'https://api.slack.com/apps' },
        { title: 'Enable Socket Mode for the app', externalUrl: 'https://docs.slack.dev/apis/events-api/using-socket-mode/' },
        { title: 'Generate an app-level token with the connections:write scope',
          externalUrl: 'https://docs.slack.dev/reference/scopes/connections.write/',
          copyableValues: [{ label: 'App-level token scope', value: 'connections:write' }] },
        { title: 'Configure bot scopes and subscribe to message events', externalUrl: 'https://docs.slack.dev/reference/app-manifest/',
          copyableValues: [
            { label: 'Bot scopes', value: 'chat:write, files:read, files:write, users:read, channels:read, channels:history, groups:read, groups:history, im:read, im:history, mpim:read, mpim:history' },
            { label: 'Bot events', value: 'message.channels, message.groups, message.im, message.mpim' },
          ] },
        { title: 'Install the app, invite its bot to each conversation, and save the bot and app-level tokens in a Slack Bot Connected Account' },
      ],
    },
  });
}

export async function testSlackConnection(input: unknown, context: PluginInvocationContext): Promise<ConversationConnectionTestResultV1> {
  assertCore(context);
  const request = ConversationConnectionTestInputV1Schema.parse(input);
  const configuration = readSlackConnectionConfiguration(request);
  if ('kind' in configuration) return configuration;
  const transport = configuration.transport ?? 'socket';
  if (request.selectedTransport !== transport) return { kind: 'notReady', reason: 'unsupported' };
  const ready = await readyConnection(context, request, true, transport === 'socket');
  if ('kind' in ready) return ready;
  const failure = transport === 'socket' ? await verifySlackSocketIdentity({ api: ready.api, identity: ready.identity, webSockets: context.services.http, signal: context.signal }) : null;
  context.signal.throwIfAborted();
  return failure ?? ConversationConnectionTestResultV1Schema.parse({ kind: 'ready', providerConnectionKey: createSlackConnectionKey(ready.identity),
    integrationPrincipal: { id: createSlackPrincipalId(ready.identity.teamId, ready.identity.botUserId), label: ready.identity.label } });
}

export async function resolveSlackEndpoint(input: unknown, context: PluginInvocationContext): Promise<ConversationEndpointResolveResultV1> {
  assertCore(context);
  return resolveSlackHostEndpoint(input, context);
}

/** Shared provider transport; the caller admits either a Channels operation or a host notification. */
export async function resolveSlackHostEndpoint(input: unknown, context: PluginInvocationContext): Promise<ConversationEndpointResolveResultV1> {
  const request = ConversationEndpointResolveInputV1Schema.parse(input);
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return ready;
  const query = request.query.trim();
  const selected = readSlackEndpointId(query);
  const channelId = selected?.channelId ?? (/^[CDG][A-Z0-9]+$/.test(query) ? query : null);
  if (!channelId || (selected && selected.teamId !== ready.identity.teamId)) return { kind: 'resolved', candidates: [] };
  const channel = await ready.api.getChannel(channelId, { signal: context.signal });
  context.signal.throwIfAborted();
  if ('kind' in channel) return channel;
  if (channel.id !== channelId) return invalidConfiguration();
  let threadTs = selected?.threadTs;
  if (threadTs) {
    const root = await ready.api.getThreadRoot(channelId, threadTs, { signal: context.signal });
    context.signal.throwIfAborted();
    if ('kind' in root) return root;
    threadTs = root.threadTs;
  }
  const endpoint = endpointFor(ready.identity, channel, threadTs);
  return ConversationEndpointResolveResultV1Schema.parse({ kind: 'resolved', candidates: request.kinds && !request.kinds.includes(endpoint.kind) ? [] : [endpoint] });
}

export async function resolveSlackPrincipal(input: unknown, context: PluginInvocationContext): Promise<ConversationPrincipalResolveResultV1> {
  assertCore(context);
  const request = ConversationPrincipalResolveInputV1Schema.parse(input);
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return ready;
  const endpoint = readSlackEndpointId(request.endpoint.id);
  if (!endpoint || endpoint.teamId !== ready.identity.teamId) return invalidConfiguration();
  const query = request.query.trim();
  const qualified = readSlackPrincipalId(query);
  const userId = qualified?.userId ?? (/^[UW][A-Z0-9]+$/.test(query) ? query : null);
  if (!userId || (qualified && qualified.teamId !== ready.identity.teamId)) return { kind: 'resolved', candidates: [] };
  const user = await ready.api.getUser(userId, { signal: context.signal });
  context.signal.throwIfAborted();
  if ('kind' in user) return user;
  return ConversationPrincipalResolveResultV1Schema.parse({ kind: 'resolved', candidates: user.id !== userId || user.teamId !== ready.identity.teamId || user.deleted ? [] : [{
    id: createSlackPrincipalId(ready.identity.teamId, user.id), label: user.label,
    kind: user.id === ready.identity.botUserId ? 'integration' : user.isBot ? 'bot' : 'human',
  }] });
}

function preSendFailure(failure: ConversationProviderFailureV1): ConversationDeliveryResultV1 {
  if (failure.reason === 'rateLimited' && failure.retryAfterMs !== undefined) return { kind: 'notDelivered', retry: 'after', retryAfterMs: failure.retryAfterMs };
  return { kind: 'notDelivered', retry: failure.reason === 'credentialInvalid' || failure.reason === 'permissionMissing' || failure.reason === 'invalidConfiguration' ? 'never' : 'safe' };
}
async function readyDestination(context: PluginInvocationContext, request: ConnectionInput & Readonly<{ endpoint: ConversationResolvedEndpointV1 }>): Promise<
  ConversationDeliveryResultV1 | Readonly<{ api: ReturnType<typeof createSlackApi>; selected: NonNullable<ReturnType<typeof readSlackEndpointId>> }>
> {
  if (context.signal.aborted) return { kind: 'notDelivered', retry: 'safe' };
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return preSendFailure(ready);
  const selected = readSlackEndpointId(request.endpoint.id);
  if (!selected || selected.teamId !== ready.identity.teamId) return { kind: 'notDelivered', retry: 'never' };
  const expected = createSlackEndpointIdentity(
    ready.identity,
    { id: selected.channelId, isIm: selected.channelId.startsWith('D'), isMpim: false },
    selected.threadTs,
  );
  if (!areConversationEndpointIdentitiesEqual(expected, request.endpoint)) return { kind: 'notDelivered', retry: 'never' };
  return { api: ready.api, selected };
}

export async function deliverSlackMessage(input: unknown, context: PluginInvocationContext): Promise<ConversationDeliveryResultV1> {
  assertCore(context);
  return deliverSlackHostMessage(input, context);
}

/** Shared provider transport; the caller admits either a Channels operation or a host notification. */
export async function deliverSlackHostMessage(input: unknown, context: PluginInvocationContext,
  attachments?: readonly Readonly<{ filename: string; mime: string; bytes: Uint8Array }>[]): Promise<ConversationDeliveryResultV1> {
  const request = ConversationDeliveryInputV1Schema.parse(input);
  if (request.newThread !== undefined && attachments?.length) return { kind: 'notReady', reason: 'unsupported' };
  const ready = await readyDestination(context, request);
  if ('kind' in ready) return ready;
  const { selected } = ready;
  if (request.newThread !== undefined && (selected.threadTs !== undefined || request.replyContext !== undefined)) {
    return { kind: 'notDelivered', retry: 'never' };
  }
  const reply = request.replyContext;
  const requestedThread = reply && 'threadId' in reply ? reply.threadId : undefined;
  const replyTo = reply && 'replyToMessageId' in reply ? reply.replyToMessageId : undefined;
  if (requestedThread !== undefined && requestedThread !== selected.threadTs && requestedThread !== request.endpoint.id) return { kind: 'notDelivered', retry: 'never' };
  const threadTs = selected.threadTs ?? replyTo;
  if (threadTs !== undefined && !/^\d+\.\d+$/.test(threadTs)) return { kind: 'notDelivered', retry: 'never' };
  let payload;
  try { payload = createSlackMessagePayload({ channelId: selected.channelId, text: request.content.text,
    ...(threadTs === undefined ? {} : { threadTs }), linkPreviewPolicy: request.linkPreviewPolicy }); }
  catch { return { kind: 'notDelivered', retry: 'never' }; }
  if (context.signal.aborted) return { kind: 'notDelivered', retry: 'safe' };
  if (attachments?.length) return ConversationDeliveryResultV1Schema.parse(await ready.api.uploadFilesV2({
    channelId: selected.channelId, text: payload.text, files: attachments,
    ...(threadTs === undefined ? {} : { threadTs }),
  }, { signal: context.signal }));
  const result = await ready.api.postMessage(payload, { signal: context.signal });
  if (request.newThread !== undefined && result.kind === 'delivered') {
    const rootTs = result.providerMessageIds[0];
    if (rootTs === undefined) return { kind: 'outcomeUnknown' };
    const threadIdentity = createSlackEndpointIdentity(
      { teamId: selected.teamId },
      { id: selected.channelId, isIm: selected.channelId.startsWith('D'), isMpim: false },
      rootTs,
    );
    const label = Array.from(request.newThread.subject.trim()).slice(0, MAX_CONVERSATION_ENDPOINT_DISPLAY_LABEL_CODE_POINTS).join('');
    return ConversationDeliveryResultV1Schema.parse({
      ...result,
      endpoint: {
        ...threadIdentity,
        ...(label ? { label } : request.endpoint.label ? { label: request.endpoint.label } : {}),
        ...(request.endpoint.label ? { parentLabel: request.endpoint.label } : {}),
      },
    });
  }
  return ConversationDeliveryResultV1Schema.parse(result);
}

const sessionStatusText = {
  received: 'Received.',
  working: 'Received. Working…',
  waitingForApproval: 'Waiting for approval.',
  idle: 'Finished.',
} satisfies Record<ConversationSessionStatusInputV1['status'], string>;

/** Status text is provider-owned and never accepts Session content. */
export async function updateSlackSessionStatus(input: unknown, context: PluginInvocationContext): Promise<ConversationDeliveryResultV1> {
  assertCore(context);
  const request = ConversationSessionStatusInputV1Schema.parse(input);
  const ready = await readyDestination(context, request);
  if ('kind' in ready) return ready;
  const { channelId, threadTs } = ready.selected;
  const text = sessionStatusText[request.status];
  const result = request.providerMessageId === undefined
    ? await ready.api.postMessage(createSlackMessagePayload({ channelId, text,
      ...(threadTs === undefined ? {} : { threadTs }), linkPreviewPolicy: 'suppress' }), { signal: context.signal })
    : await ready.api.updateMessage({ channel: channelId, ts: request.providerMessageId, text, as_user: true }, { signal: context.signal });
  return ConversationDeliveryResultV1Schema.parse(result);
}

/** Uses the admitted connection and native file IDs; Channels owns materialization and failures. */
export async function fetchSlackAttachments(input: unknown, context: PluginInvocationContext): Promise<ConversationAttachmentFetchResultV1> {
  assertCore(context);
  const request = ConversationAttachmentFetchInputV1Schema.parse(input);
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return ready;
  const references: { attachmentId: string; fileId: string }[] = [];
  for (const attachmentId of request.attachmentIds) {
    const parts = readConversationAttachmentIdV1(attachmentId, 'slack');
    if (parts?.length !== 4 || parts[0] !== ready.identity.teamId
      || typeof parts[1] !== 'string' || !/^[A-Z0-9]+$/.test(parts[1])
      || parts[2] !== request.messageId || typeof parts[3] !== 'string' || !/^[A-Z0-9]+$/.test(parts[3])) {
      return { kind: 'notReady', reason: 'unsupported', diagnostic: 'Slack attachment does not belong to this workspace and message.' };
    }
    references.push({ attachmentId, fileId: parts[3] });
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(context.signal.reason);
  if (context.signal.aborted) {
    controller.abort(context.signal.reason);
  } else {
    context.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const outcomes = new Array<Awaited<ReturnType<typeof ready.api.downloadFile>> | undefined>(references.length);
  let nextIndex = 0;
  try {
    const workerCount = Math.min(4, references.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (!controller.signal.aborted) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= references.length) return;
        try {
          const result = await ready.api.downloadFile(references[index]!.fileId, { signal: controller.signal });
          outcomes[index] = result;
          if (result.kind === 'notReady') {
            controller.abort();
            return;
          }
        } catch (error) {
          if (controller.signal.aborted && !context.signal.aborted) return;
          controller.abort();
          throw error;
        }
      }
    }));
  } finally {
    context.signal.removeEventListener('abort', onParentAbort);
  }
  context.signal.throwIfAborted();
  const attachments: { attachmentId: string; base64: string }[] = [];
  for (const [index, result] of outcomes.entries()) {
    if (result === undefined) continue;
    if (result.kind === 'notReady') return result;
    attachments.push({ attachmentId: references[index]!.attachmentId, base64: encodeConversationAttachmentBytesV1(result.bytes) });
  }
  return ConversationAttachmentFetchResultV1Schema.parse({ kind: 'fetched', attachments });
}

/** Reads the exact selected connection through the Channels-owned current connection boundary. */
async function readSlackNotificationConnection(connectionId: string, context: PluginInvocationContext): Promise<ConversationProviderConnectionInputV1 | null> {
  const connections = ConversationProviderConnectionsSnapshotV1Schema.parse(await context.services.actions.execute(
    { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead },
    { connectionId }, { signal: context.signal }));
  const current = connections[connectionId];
  if (!current || !hasCurrentConversationProviderConnectionV1({ connections: { [connectionId]: current },
    providerConnectionKey: current.providerConnectionKey, credentialRef: current.credentialRef })) return null;
  return { v: current.v, connectionId: current.connectionId, providerConnectionKey: current.providerConnectionKey,
    providerConfigVersion: current.providerConfigVersion, providerConfig: current.providerConfig, credentialRef: current.credentialRef };
}

export async function setupSlackNotificationDestination(input: unknown, context: PluginInvocationContext): Promise<ConversationNotificationDestinationSetupResultV1> {
  const request = ConversationNotificationDestinationSetupInputV1Schema.parse(input);
  const connection = await readSlackNotificationConnection('destination' in request ? request.destination.connectionId : request.connectionId, context);
  if (!connection) return { kind: 'unavailable', reason: 'notification_connection_unavailable' };
  const config = readSlackConnectionConfiguration(connection);
  if ('kind' in config) return { kind: 'unavailable', reason: 'notification_connection_unavailable' };
  if ('destination' in request) {
    return request.destination.newThread === undefined && (readSlackEndpointId(request.destination.endpoint.id)?.teamId === config.teamId)
      ? { kind: 'ready' } : { kind: 'unavailable', reason: 'notification_destination_unavailable' };
  }
  const result = await resolveSlackHostEndpoint({ ...connection, query: request.query }, context);
  return result.kind === 'resolved'
    ? { kind: 'resolved', destinations: result.candidates.map(endpoint => ({ connectionId: connection.connectionId, endpoint })) }
    : { kind: 'unavailable', reason: result.reason };
}

/** Host notification effect uses the same provider transport after Channels admits current custody. */
export async function sendSlackNotification(request: NotificationSendRequest, context: PluginInvocationContext): Promise<NotificationSendResult> {
  const selected = ConversationNotificationDestinationV1Schema.safeParse(request.destination);
  const identity = { deliveryId: request.deliveryId, channelId: request.channelId };
  if (!selected.success) return { ...identity, status: 'failed', code: 'notification_destination_unavailable' };
  const connection = await readSlackNotificationConnection(selected.data.connectionId, context);
  if (!connection) return { ...identity, status: 'failed', code: 'notification_connection_unavailable' };
  const result = await deliverSlackHostMessage({ ...connection, endpoint: selected.data.endpoint,
    ...(selected.data.newThread ? { newThread: selected.data.newThread } : {}), deliveryKey: request.deliveryId,
    content: { text: [request.title, request.body].filter(Boolean).join('\n') }, linkPreviewPolicy: 'suppress' }, context,
  request.attachments);
  if (result.kind === 'delivered') return { ...identity, status: 'accepted', evidence: 'provider' };
  if (result.kind === 'outcomeUnknown' || result.kind === 'partial') return { ...identity, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown' };
  return { ...identity, status: 'failed', code: 'notification_delivery_unavailable',
    retryable: result.kind === 'notDelivered' && result.retry !== 'never' };
}
