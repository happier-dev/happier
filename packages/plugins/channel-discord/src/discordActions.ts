import type { NotificationSendRequest, NotificationSendResult } from '@happier-dev/plugin-sdk/notifications';
import {
  ConversationNotificationDestinationV1Schema, ConversationNotificationDestinationSetupInputV1Schema,
  type ConversationNotificationDestinationSetupResultV1, type ConversationProviderConnectionInputV1,
} from '@happier-dev/channels-protocol/v1';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1, ConversationProviderConnectionsSnapshotV1Schema, hasCurrentConversationProviderConnectionV1 } from '@happier-dev/channels-protocol/v1';
import {
  assertConversationChannelsCoreCallerV1,
  ConversationAttachmentFetchInputV1Schema,
  ConversationAttachmentFetchResultV1Schema,
  encodeConversationAttachmentBytesV1,
  readConversationAttachmentIdV1,
  ConversationConnectionTestInputV1Schema,
  classifyConversationProviderMaterializationFailureV1,
  ConversationConnectionTestResultV1Schema,
  ConversationDeliveryInputV1Schema,
  ConversationEndpointResolveInputV1Schema,
  ConversationEndpointResolveResultV1Schema,
  ConversationPrincipalResolveInputV1Schema,
  ConversationPrincipalResolveResultV1Schema,
  MAX_CONVERSATION_RESOLUTION_CANDIDATES,
  ConversationProviderConnectionInputV1Schema,
  ConversationProviderSetupResultV1Schema,
  type ConversationConnectionTestResultV1,
  type ConversationAttachmentFetchResultV1,
  type ConversationDeliveryResultV1,
  type ConversationEndpointResolveResultV1,
  type ConversationPrincipalResolveResultV1,
  type ConversationProviderFailureV1,
  type ConversationProviderSetupResultV1,
} from '@happier-dev/channels-protocol/v1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
  QualifiedConnectedAccountRefSchema,
  type ConnectedAccountRef,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { createProtocolStoredReadSchema, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

import { createDiscordBotApi, type DiscordApiFailure, type DiscordBotApi } from './discordApi.js';
import { readDiscordEndpointChannels } from './discordEndpointDiscovery.js';
import {
  createDiscordMessagePayload,
  deliverDiscordText,
  type DiscordMessageCreatePayload,
} from './discordDelivery.js';
import {
  resolveDiscordEndpointCandidates,
  type DiscordKnownChannel,
} from './discordEndpointResolution.js';
import {
  createDiscordSetupResult,
  DISCORD_REQUIRED_PERMISSIONS,
  verifyDiscordEndpointPermissions,
  type DiscordGuildRolePermissionEvidence,
} from './discordSetup.js';
import {
  createDiscordChannelEndpointId,
  createDiscordUserPrincipalId,
  DISCORD_BOT_CONNECTED_ACCOUNT_ID,
  DISCORD_BOT_CREDENTIAL_PURPOSE,
  DISCORD_BOT_TOKEN_ENVIRONMENT_KEY,
  DISCORD_PLUGIN_ID,
  DISCORD_CONNECTION_KEY_PREFIX,
  readDiscordChannelEndpointId,
} from './discordPluginConstants.js';

type DiscordSetupInput = Readonly<{ credentialRef: ConnectedAccountRef }>;
type ReadyDiscordConnection = Readonly<{
  api: DiscordBotApi;
  identity: DiscordConnectionConfiguration & Readonly<{ botLabel?: string }>;
}>;
export type DiscordConnectionConfiguration = Readonly<{
  applicationId: string;
  botUserId: string;
}>;
const storedDiscordConnectionConfigSchema = createProtocolStoredReadSchema(defineProtocolObject({
  applicationId: defineProtocolString(),
  botUserId: defineProtocolString(),
  inviteUrl: defineProtocolString().optional(),
}, { policy: 'closed' }));

export function assertDiscordChannelsCoreCaller(context: PluginInvocationContext): void {
  assertConversationChannelsCoreCallerV1(context, {
    code: 'discord_channels_core_caller_required',
    message: 'Discord Channel provider operations require a host-stamped plugin caller.',
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * The manifest declares this exact input and the host rejects anything else
 * before the handler runs, so this is the typed read of an already-admitted
 * value — not a second validator that can disagree with the declaration.
 */
export const DISCORD_SETUP_INPUT_PROTOCOL_SCHEMA = defineProtocolObject({
  credentialRef: QualifiedConnectedAccountRefSchema,
}, { policy: 'closed' });

function readSetupInput(input: unknown): DiscordSetupInput {
  return DISCORD_SETUP_INPUT_PROTOCOL_SCHEMA.parse(input);
}

function isDiscordCredential(credentialRef: ConnectedAccountRef | null): credentialRef is ConnectedAccountRef {
  return credentialRef !== null
    && credentialRef.service.pluginId === DISCORD_PLUGIN_ID
    && credentialRef.service.localId === DISCORD_BOT_CONNECTED_ACCOUNT_ID;
}



function failureFromApi(result: DiscordApiFailure): ConversationProviderFailureV1 {
  return {
    kind: 'notReady',
    reason: result.reason,
    ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
    ...(result.diagnostic === undefined ? {} : { diagnostic: result.diagnostic }),
  };
}

function invalidConfiguration(diagnostic: string): ConversationProviderFailureV1 {
  return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic };
}

function parseConnectionKey(providerConnectionKey: string): string | null {
  if (!providerConnectionKey.startsWith(DISCORD_CONNECTION_KEY_PREFIX)) return null;
  const applicationId = providerConnectionKey.slice(DISCORD_CONNECTION_KEY_PREFIX.length).trim();
  return applicationId || null;
}

function readConnectionConfig(input: Readonly<{
  providerConnectionKey: string;
  providerConfigVersion: number;
  providerConfig: unknown;
  credentialRef: ConnectedAccountRef | null;
}>): ConversationProviderFailureV1 | null {
  if (input.providerConfigVersion !== 1 || !isRecord(input.providerConfig)) {
    return invalidConfiguration('Discord Channel connection configuration is unsupported.');
  }
  const parsed = storedDiscordConnectionConfigSchema.safeParse(input.providerConfig);
  if (!parsed.success) return invalidConfiguration('Discord Channel connection configuration is invalid.');
  const config = parsed.data;
  if (
    !nonEmptyString(config.applicationId)
    || !nonEmptyString(config.botUserId)
    || (config.inviteUrl !== undefined && !nonEmptyString(config.inviteUrl))
    || input.providerConnectionKey !== `${DISCORD_CONNECTION_KEY_PREFIX}${config.applicationId}`
  ) {
    return invalidConfiguration('Discord Channel connection configuration is invalid.');
  }
  if (!isDiscordCredential(input.credentialRef)) {
    return { kind: 'notReady', reason: 'credentialInvalid', diagnostic: 'A Discord bot Connected Account is required.' };
  }
  return null;
}

/**
 * Reuses the action owner’s stored connection/credential validation for the
 * Gateway background worker. It exposes only immutable Discord identity facts,
 * never a Channels binding or mutable policy selection.
 */
export function readDiscordConnectionConfiguration(input: Readonly<{
  providerConnectionKey: string;
  providerConfigVersion: number;
  providerConfig: unknown;
  credentialRef: ConnectedAccountRef | null;
}>): DiscordConnectionConfiguration | ConversationProviderFailureV1 {
  const failure = readConnectionConfig(input);
  if (failure) return failure;
  const config = input.providerConfig as Readonly<{ applicationId: string; botUserId: string }>;
  return { applicationId: config.applicationId, botUserId: config.botUserId };
}

export async function materializeExactDiscordBotToken(
  context: Pick<PluginInvocationContext, 'signal' | 'services'>,
  credentialRef: ConnectedAccountRef,
): Promise<string | ConversationProviderFailureV1> {
  try {
    const materialized = await context.services.connectedAccounts.materialize(
      DISCORD_BOT_CREDENTIAL_PURPOSE,
      { kind: 'environment', keys: [DISCORD_BOT_TOKEN_ENVIRONMENT_KEY] },
      // The target-Action host bound this operation to the selected ref. The
      // plugin may only compare that current host-owned binding.
      { signal: context.signal, expectedAccount: credentialRef },
    );
    context.signal.throwIfAborted();
    const token = materialized.kind === 'environment'
      ? materialized.env[DISCORD_BOT_TOKEN_ENVIRONMENT_KEY]?.trim()
      : undefined;
    if (!token) {
      return { kind: 'notReady', reason: 'credentialInvalid', diagnostic: 'The Discord bot token is unavailable.' };
    }
    return token;
  } catch (error) {
    return classifyConversationProviderMaterializationFailureV1(error, context.signal,
      'The selected Discord bot account could not be materialized.');
  }
}

async function createExactDiscordBotApi(
  context: PluginInvocationContext,
  credentialRef: ConnectedAccountRef,
): Promise<DiscordBotApi | ConversationProviderFailureV1> {
  const token = await materializeExactDiscordBotToken(context, credentialRef);
  return typeof token === 'string'
    ? createDiscordBotApi({ token, http: context.services.http, logger: context.services.logger })
    : token;
}

async function readyConnection(
  context: PluginInvocationContext,
  input: Readonly<{
    providerConnectionKey: string;
    providerConfigVersion: number;
    providerConfig: unknown;
    credentialRef: ConnectedAccountRef | null;
  }>,
  verifyIdentity = false,
): Promise<ReadyDiscordConnection | ConversationProviderFailureV1> {
  const config = readDiscordConnectionConfiguration(input);
  if ('kind' in config) return config;
  const api = await createExactDiscordBotApi(context, input.credentialRef!);
  if ('kind' in api) return api;
  if (!verifyIdentity) return { api, identity: config };
  const identity = await api.getIdentity({ signal: context.signal });
  context.signal.throwIfAborted();
  if ('kind' in identity) return failureFromApi(identity);
  if (
    parseConnectionKey(input.providerConnectionKey) !== identity.applicationId
    || config.applicationId !== identity.applicationId
    || config.botUserId !== identity.botUserId
  ) {
    return invalidConfiguration('The selected Discord bot no longer matches this Channel connection.');
  }
  return { api, identity };
}

const DISCORD_REQUIRED_PERMISSION_LABEL_BY_ID = new Map<string, string>(
  DISCORD_REQUIRED_PERMISSIONS.map((permission) => [permission.id, permission.label] as const),
);
const DISCORD_PRINCIPAL_QUERY_RE = /^(?:<@!?(\d+)>|(?:discord:user:)?(\d+))$/;
const DISCORD_EXACT_ID_RE = /^[0-9]+$/;

function permissionLabels(permissionIds: readonly string[]): string {
  const labels = permissionIds.map((permissionId) => DISCORD_REQUIRED_PERMISSION_LABEL_BY_ID.get(permissionId));
  if (labels.some((label) => label === undefined)) return 'the required Discord permissions';
  const definedLabels = labels as string[];
  if (definedLabels.length <= 1) return definedLabels[0] ?? 'the required Discord permissions';
  if (definedLabels.length === 2) return `${definedLabels[0]} and ${definedLabels[1]}`;
  return `${definedLabels.slice(0, -1).join(', ')}, and ${definedLabels.at(-1)}`;
}

function isDiscordApiFailure(value: unknown): value is DiscordApiFailure {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'notReady';
}

type DiscordGuildPermissionEvidence = Readonly<{
  botRoleIds: readonly string[];
  guildRoles: readonly DiscordGuildRolePermissionEvidence[];
}>;

async function readGuildPermissionEvidence(input: Readonly<{
  api: DiscordBotApi;
  guildId: string;
  botUserId: string;
  signal: AbortSignal;
  cache?: Map<string, Promise<DiscordGuildPermissionEvidence | ConversationProviderFailureV1>>;
}>): Promise<DiscordGuildPermissionEvidence | ConversationProviderFailureV1> {
  const existing = input.cache?.get(input.guildId);
  if (existing !== undefined) return existing;
  const load = (async (): Promise<DiscordGuildPermissionEvidence | ConversationProviderFailureV1> => {
    const [member, roles] = await Promise.all([
      input.api.getGuildMember({ guildId: input.guildId, userId: input.botUserId }, { signal: input.signal }),
      input.api.getGuildRoles({ guildId: input.guildId }, { signal: input.signal }),
    ]);
    input.signal.throwIfAborted();
    if (member === null) {
      return {
        kind: 'notReady',
        reason: 'permissionMissing',
        diagnostic: 'Discord did not confirm the current bot as a member of this target guild.',
      };
    }
    if ('kind' in member) return failureFromApi(member);
    if (isDiscordApiFailure(roles)) return failureFromApi(roles);
    return { botRoleIds: member.roleIds, guildRoles: roles };
  })();
  input.cache?.set(input.guildId, load);
  return load;
}

const DISCORD_ENDPOINT_PERMISSION_CONCURRENCY = 8;

async function verifyCurrentDiscordEndpointPermissions(input: Readonly<{
  api: DiscordBotApi;
  botUserId: string;
  channel: DiscordKnownChannel;
  signal: AbortSignal;
  knownChannelsByChannelId?: ReadonlyMap<string, DiscordKnownChannel>;
  missingParentChannelCache?: Map<string, Promise<DiscordKnownChannel | DiscordApiFailure | null>>;
  guildPermissionEvidenceCache?: Map<string, Promise<DiscordGuildPermissionEvidence | ConversationProviderFailureV1>>;
}>): Promise<ConversationProviderFailureV1 | null> {
  if (input.channel.kind === 'direct') return null;
  if (input.channel.kind !== 'shared' && input.channel.kind !== 'thread') {
    return invalidConfiguration('Discord returned an unsupported channel kind for this target.');
  }
  let permissionChannel: DiscordKnownChannel | DiscordApiFailure | null;
  if (input.channel.kind === 'thread') {
    const parentChannelId = input.channel.parentChannelId;
    if (parentChannelId === undefined) {
      return invalidConfiguration('Discord did not return a parent channel for this thread target.');
    }
    const knownParent = input.knownChannelsByChannelId?.get(parentChannelId);
    if (knownParent !== undefined) {
      permissionChannel = knownParent;
    } else {
      let pendingParent = input.missingParentChannelCache?.get(parentChannelId);
      if (pendingParent === undefined) {
        pendingParent = input.api.getChannel({ channelId: parentChannelId }, { signal: input.signal });
        input.missingParentChannelCache?.set(parentChannelId, pendingParent);
      }
      permissionChannel = await pendingParent;
    }
  } else {
    permissionChannel = input.channel;
  }
  input.signal.throwIfAborted();
  if (permissionChannel === null) {
    return invalidConfiguration('Discord did not confirm the current parent channel for this target.');
  }
  if (permissionChannel.kind === 'notReady') return failureFromApi(permissionChannel);
  if (permissionChannel.kind !== 'shared' && permissionChannel.kind !== 'permissionParent') {
    return invalidConfiguration('Discord did not confirm a permission-bearing shared channel for this target.');
  }
  const guildId = input.channel.guildId;
  if (
    guildId === undefined
    || permissionChannel.guildId === undefined
    || permissionChannel.guildId !== guildId
    || permissionChannel.permissionOverwrites === undefined
  ) {
    return invalidConfiguration('Discord did not return current guild permission evidence for this target.');
  }

  const evidence = await readGuildPermissionEvidence({
    api: input.api,
    guildId,
    botUserId: input.botUserId,
    signal: input.signal,
    ...(input.guildPermissionEvidenceCache === undefined ? {} : { cache: input.guildPermissionEvidenceCache }),
  });
  input.signal.throwIfAborted();
  if ('kind' in evidence) return evidence;
  const verification = verifyDiscordEndpointPermissions({
    endpointKind: input.channel.kind,
    guildId,
    botUserId: input.botUserId,
    botRoleIds: evidence.botRoleIds,
    guildRoles: evidence.guildRoles,
    permissionOverwrites: permissionChannel.permissionOverwrites,
  });
  if (verification.kind === 'verified') return null;
  if (verification.kind === 'invalidEvidence') {
    return invalidConfiguration('Discord returned inconsistent current target permission evidence.');
  }
  return {
    kind: 'notReady',
    reason: 'permissionMissing',
    diagnostic: `Discord cannot currently ${permissionLabels(verification.permissionIds)} in this target.`,
  };
}

function preSendFailureResult(result: ConversationProviderFailureV1): ConversationDeliveryResultV1 {
  if (result.reason === 'rateLimited' && result.retryAfterMs !== undefined) {
    return { kind: 'notDelivered', retry: 'after', retryAfterMs: result.retryAfterMs };
  }
  if (
    result.reason === 'credentialInvalid'
    || result.reason === 'permissionMissing'
    || result.reason === 'invalidConfiguration'
  ) {
    return { kind: 'notDelivered', retry: 'never' };
  }
  // No outbound side effect has started, so transient provider uncertainty is
  // safe to retry. A rate limit without an authoritative delay remains safe.
  return { kind: 'notDelivered', retry: 'safe' };
}

export async function setupDiscordChannels(
  input: unknown,
  context: PluginInvocationContext,
): Promise<ConversationProviderSetupResultV1> {
  assertDiscordChannelsCoreCaller(context);
  const setupInput = readSetupInput(input);
  if (!isDiscordCredential(setupInput.credentialRef)) {
    throw new PluginError({
      code: 'discord_setup_credential_invalid',
      message: 'Discord setup requires a Discord bot Connected Account.',
    });
  }
  const api = await createExactDiscordBotApi(context, setupInput.credentialRef);
  if ('kind' in api) {
    throw new PluginError({ code: `discord_bot_${api.reason}`, message: api.diagnostic ?? 'Discord is unavailable.' });
  }
  // Gateway Bot is the current authority for the Identify session-start
  // budget and URL. Setup does not persist this transient transport fact, but
  // it verifies that a selected bot can obtain it before core creates a socket
  // connection that would otherwise fail only in the background service.
  const [identity, gateway] = await Promise.all([
    api.getIdentity({ signal: context.signal }),
    api.getGatewayBot({ signal: context.signal }),
  ]);
  context.signal.throwIfAborted();
  if ('kind' in identity) {
    const failure = failureFromApi(identity);
    throw new PluginError({ code: `discord_bot_${failure.reason}`, message: failure.diagnostic ?? 'Discord is unavailable.' });
  }
  if ('kind' in gateway) {
    const failure = failureFromApi(gateway);
    throw new PluginError({ code: `discord_gateway_${failure.reason}`, message: failure.diagnostic ?? 'Discord Gateway is unavailable.' });
  }
  return ConversationProviderSetupResultV1Schema.parse(createDiscordSetupResult(identity, setupInput.credentialRef));
}

export async function testDiscordConnection(input: unknown, context: PluginInvocationContext): Promise<ConversationConnectionTestResultV1> {
  assertDiscordChannelsCoreCaller(context);
  const connection = ConversationConnectionTestInputV1Schema.parse(input);
  if (connection.selectedTransport !== 'socket') {
    return ConversationConnectionTestResultV1Schema.parse({
      kind: 'notReady',
      reason: 'unsupported',
      diagnostic: 'Discord Channels supports socket transport only.',
    });
  }
  const config = readDiscordConnectionConfiguration(connection);
  if ('kind' in config) return config;
  const api = await createExactDiscordBotApi(context, connection.credentialRef!);
  if ('kind' in api) return api;
  const [identity, gateway] = await Promise.all([
    api.getIdentity({ signal: context.signal }),
    api.getGatewayBot({ signal: context.signal }),
  ]);
  context.signal.throwIfAborted();
  if ('kind' in identity) return failureFromApi(identity);
  if (
    parseConnectionKey(connection.providerConnectionKey) !== identity.applicationId
    || config.applicationId !== identity.applicationId
    || config.botUserId !== identity.botUserId
  ) {
    return invalidConfiguration('The selected Discord bot no longer matches this Channel connection.');
  }
  if ('kind' in gateway) return failureFromApi(gateway);
  return ConversationConnectionTestResultV1Schema.parse({
    kind: 'ready',
    integrationPrincipal: { id: `discord:bot:${identity.botUserId}`, label: identity.botLabel },
    providerConnectionKey: `${DISCORD_CONNECTION_KEY_PREFIX}${identity.applicationId}`,
  });
}

export async function resolveDiscordEndpoint(input: unknown, context: PluginInvocationContext): Promise<ConversationEndpointResolveResultV1> {
  assertDiscordChannelsCoreCaller(context);
  return resolveDiscordHostEndpoint(input, context);
}

export async function resolveDiscordPrincipal(input: unknown, context: PluginInvocationContext): Promise<ConversationPrincipalResolveResultV1> {
  assertDiscordChannelsCoreCaller(context);
  const request = ConversationPrincipalResolveInputV1Schema.parse(input);
  const channelId = readDiscordChannelEndpointId(request.endpoint.id);
  if (!channelId) return invalidConfiguration('The Discord channel identity is invalid.');
  const query = request.query.trim();
  const match = DISCORD_PRINCIPAL_QUERY_RE.exec(query);
  const userId = match?.[1] ?? match?.[2];
  if (!userId) return { kind: 'resolved', candidates: [] };
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return ready;
  const channel = await ready.api.getChannel({ channelId }, { signal: context.signal });
  context.signal.throwIfAborted();
  if (channel === null) return invalidConfiguration('Discord did not confirm the selected channel.');
  if (channel.kind === 'notReady') return failureFromApi(channel);
  if (!channel.guildId) return { kind: 'notReady', reason: 'unsupported', diagnostic: 'Discord member lookup requires a guild channel.' };
  const member = await ready.api.getGuildMember({ guildId: channel.guildId, userId }, { signal: context.signal });
  context.signal.throwIfAborted();
  if (member === null) return { kind: 'resolved', candidates: [] };
  if ('kind' in member) return failureFromApi(member);
  if (!member.user) return invalidConfiguration('Discord did not confirm the requested member identity.');
  return ConversationPrincipalResolveResultV1Schema.parse({ kind: 'resolved', candidates: [{
    id: createDiscordUserPrincipalId(member.user.id), label: member.user.label.normalize('NFC'), kind: member.user.isBot ? 'bot' : 'human',
  }] });
}

/** Shared provider transport; the caller admits either a Channels operation or a host notification. */
export async function resolveDiscordHostEndpoint(input: unknown, context: PluginInvocationContext): Promise<ConversationEndpointResolveResultV1> {
  const request = ConversationEndpointResolveInputV1Schema.parse(input);
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return ready;
  const channels = await readDiscordEndpointChannels({
    api: ready.api, query: request.query, signal: context.signal,
    ...(request.kinds === undefined ? {} : { kinds: request.kinds }),
  });
  if ('kind' in channels) return failureFromApi(channels);
  const channelsById = new Map(channels.map(channel => [createDiscordChannelEndpointId(channel.channelId), channel]));
  const knownChannelsByChannelId = new Map(channels.map(channel => [channel.channelId, channel]));
  const missingParentChannelCache = new Map<string, Promise<DiscordKnownChannel | DiscordApiFailure | null>>();
  const guildPermissionEvidenceCache = new Map<string, Promise<DiscordGuildPermissionEvidence | ConversationProviderFailureV1>>();
  const candidates = resolveDiscordEndpointCandidates({
    query: request.query, knownChannels: channels,
    ...(request.kinds === undefined ? {} : { kinds: request.kinds }),
  });
  const isExactIdQuery = DISCORD_EXACT_ID_RE.test(request.query.trim());
  const permittedCandidates: typeof candidates[number][] = [];
  for (let index = 0; index < candidates.length;) {
    const wave: typeof candidates[number][] = [];
    const waveGuildIds = new Set<string>();
    const maxWaveLength = Math.max(1, MAX_CONVERSATION_RESOLUTION_CANDIDATES + 1 - permittedCandidates.length);
    while (index < candidates.length && wave.length < maxWaveLength) {
      const candidate = candidates[index]!;
      const channel = channelsById.get(candidate.id)!;
      const guildId = channel.guildId;
      if (guildId !== undefined && !waveGuildIds.has(guildId) && waveGuildIds.size >= DISCORD_ENDPOINT_PERMISSION_CONCURRENCY) {
        break;
      }
      if (guildId !== undefined) waveGuildIds.add(guildId);
      wave.push(candidate);
      index += 1;
    }
    const waveFailures = await Promise.all(wave.map((candidate) => verifyCurrentDiscordEndpointPermissions({
      api: ready.api,
      botUserId: ready.identity.botUserId,
      channel: channelsById.get(candidate.id)!,
      signal: context.signal,
      knownChannelsByChannelId,
      missingParentChannelCache,
      guildPermissionEvidenceCache,
    })));
    for (let waveIndex = 0; waveIndex < wave.length; waveIndex += 1) {
      const permissionFailure = waveFailures[waveIndex]!;
      if (permissionFailure !== null) {
        // A name search can match channels the bot cannot use; other matches
        // remain selectable. Exact-ID lookup keeps its actionable refusal.
        if (!isExactIdQuery && permissionFailure.reason === 'permissionMissing') continue;
        return ConversationEndpointResolveResultV1Schema.parse(permissionFailure);
      }
      permittedCandidates.push(wave[waveIndex]!);
      if (permittedCandidates.length > MAX_CONVERSATION_RESOLUTION_CANDIDATES) {
        return {
          kind: 'notReady', reason: 'unsupported',
          diagnostic: 'Too many Discord channels match. Narrow your search with a channel or thread name, or use its numeric ID.',
        };
      }
    }
  }
  return ConversationEndpointResolveResultV1Schema.parse({
    kind: 'resolved',
    candidates: permittedCandidates,
  });
}

export async function deliverDiscordMessage(input: unknown, context: PluginInvocationContext): Promise<ConversationDeliveryResultV1> {
  assertDiscordChannelsCoreCaller(context);
  return deliverDiscordHostMessage(input, context);
}

/** Shared provider transport; the caller admits either a Channels operation or a host notification. */
export async function deliverDiscordHostMessage(input: unknown, context: PluginInvocationContext,
  attachments?: readonly Readonly<{ filename: string; mime: string; bytes: Uint8Array }>[]): Promise<ConversationDeliveryResultV1> {
  const request = ConversationDeliveryInputV1Schema.parse(input);
  if (request.newThread !== undefined && (request.endpoint.kind !== 'shared' || request.endpoint.audience !== 'shared')) {
    return { kind: 'notReady', reason: 'unsupported' };
  }
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return preSendFailureResult(ready);
  const channelId = readDiscordChannelEndpointId(request.endpoint.id);
  if (
    !channelId
    || (request.endpoint.kind === 'direct' && request.endpoint.audience !== 'direct')
    || (request.endpoint.kind === 'shared' && request.endpoint.audience !== 'shared')
    || (request.endpoint.kind === 'thread' && (request.endpoint.audience !== 'shared' || !request.endpoint.parentId))
  ) {
    return { kind: 'notDelivered', retry: 'never' };
  }
  const endpointThreadId = request.endpoint.kind === 'thread' ? channelId : undefined;
  const requestedThreadId = request.replyContext !== undefined && 'threadId' in request.replyContext
    ? request.replyContext.threadId
    : undefined;
  const replyToMessageId = request.replyContext !== undefined && 'replyToMessageId' in request.replyContext
    ? request.replyContext.replyToMessageId
    : undefined;
  if (
    (endpointThreadId === undefined && requestedThreadId !== undefined)
    || (endpointThreadId !== undefined
      && requestedThreadId !== undefined
      && requestedThreadId !== endpointThreadId
      && requestedThreadId !== request.endpoint.id)
  ) {
    return { kind: 'notDelivered', retry: 'never' };
  }
  let payload: DiscordMessageCreatePayload;
  try {
    payload = await createDiscordMessagePayload({
      content: request.content.text,
      suppressEmbeds: request.linkPreviewPolicy === 'suppress',
      ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      deliveryKey: request.deliveryKey,
    });
  } catch {
    return { kind: 'notDelivered', retry: 'safe' };
  }
  if (context.signal.aborted) return { kind: 'notDelivered', retry: 'safe' };
  return await deliverDiscordText({ api: ready.api, request, channelId, payload, signal: context.signal,
    ...(attachments === undefined ? {} : { attachments }) });
}

/** Fetch live bytes only when the core attachment owner consumes an admitted descriptor. */
export async function fetchDiscordAttachment(input: unknown, context: PluginInvocationContext): Promise<ConversationAttachmentFetchResultV1> {
  assertDiscordChannelsCoreCaller(context);
  const request = ConversationAttachmentFetchInputV1Schema.parse(input);
  const references: { attachmentId: string; channelId: string; nativeAttachmentId: string }[] = [];
  for (const attachmentId of request.attachmentIds) {
    const parts = readConversationAttachmentIdV1(attachmentId, 'discord');
    if (parts?.length !== 3 || !nonEmptyString(parts[0]) || parts[1] !== request.messageId || !nonEmptyString(parts[2])) {
      return { kind: 'notReady', reason: 'unsupported', diagnostic: 'Discord attachment does not belong to this message.' };
    }
    references.push({ attachmentId, channelId: parts[0], nativeAttachmentId: parts[2] });
  }
  const channelId = references[0]!.channelId;
  if (references.some(reference => reference.channelId !== channelId)) {
    return { kind: 'notReady', reason: 'unsupported', diagnostic: 'Discord attachments must belong to one native message.' };
  }
  const ready = await readyConnection(context, request);
  if ('kind' in ready) return ready;
  const native = await ready.api.getMessageAttachments({ channelId, messageId: request.messageId }, { signal: context.signal });
  context.signal.throwIfAborted();
  if (native === null) return { kind: 'notReady', reason: 'unsupported', diagnostic: 'Discord message is no longer available.' };
  if ('kind' in native) return failureFromApi(native);
  const nativeById = new Map(native.map((candidate) => [candidate.id, candidate] as const));
  const matched: { reference: typeof references[number]; attachment: typeof native[number] }[] = [];
  for (const reference of references) {
    const attachment = nativeById.get(reference.nativeAttachmentId);
    if (attachment === undefined) return { kind: 'notReady', reason: 'unsupported', diagnostic: 'Discord attachment is no longer part of this message.' };
    matched.push({ reference, attachment });
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(context.signal.reason);
  if (context.signal.aborted) {
    controller.abort(context.signal.reason);
  } else {
    context.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const outcomes = new Array<Awaited<ReturnType<typeof ready.api.downloadAttachment>> | undefined>(matched.length);
  let nextIndex = 0;
  try {
    const workerCount = Math.min(4, matched.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (!controller.signal.aborted) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= matched.length) return;
        const { attachment } = matched[index]!;
        try {
          const downloaded = await ready.api.downloadAttachment({ channelId, attachment }, { signal: controller.signal });
          outcomes[index] = downloaded;
          if (downloaded.kind === 'notReady') {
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
  for (const [index, downloaded] of outcomes.entries()) {
    if (downloaded === undefined) continue;
    if (downloaded.kind === 'notReady') return failureFromApi(downloaded);
    attachments.push({ attachmentId: matched[index]!.reference.attachmentId, base64: encodeConversationAttachmentBytesV1(downloaded.bytes) });
  }
  return ConversationAttachmentFetchResultV1Schema.parse({ kind: 'fetched', attachments });
}

/** Reads the exact selected connection through the Channels-owned current connection boundary. */
async function readDiscordNotificationConnection(connectionId: string, context: PluginInvocationContext): Promise<ConversationProviderConnectionInputV1 | null> {
  const connections = ConversationProviderConnectionsSnapshotV1Schema.parse(await context.services.actions.execute(
    { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead },
    { connectionId }, { signal: context.signal }));
  const current = connections[connectionId];
  if (!current || !hasCurrentConversationProviderConnectionV1({ connections: { [connectionId]: current },
    providerConnectionKey: current.providerConnectionKey, credentialRef: current.credentialRef })) return null;
  return { v: current.v, connectionId: current.connectionId, providerConnectionKey: current.providerConnectionKey,
    providerConfigVersion: current.providerConfigVersion, providerConfig: current.providerConfig, credentialRef: current.credentialRef };
}

export async function setupDiscordNotificationDestination(input: unknown, context: PluginInvocationContext): Promise<ConversationNotificationDestinationSetupResultV1> {
  const request = ConversationNotificationDestinationSetupInputV1Schema.parse(input);
  const connection = await readDiscordNotificationConnection('destination' in request ? request.destination.connectionId : request.connectionId, context);
  if (!connection) return { kind: 'unavailable', reason: 'notification_connection_unavailable' };
  const config = readDiscordConnectionConfiguration(connection);
  if ('kind' in config) return { kind: 'unavailable', reason: 'notification_connection_unavailable' };
  if ('destination' in request) {
    return request.destination.newThread === undefined && (readDiscordChannelEndpointId(request.destination.endpoint.id) !== null)
      ? { kind: 'ready' } : { kind: 'unavailable', reason: 'notification_destination_unavailable' };
  }
  const result = await resolveDiscordHostEndpoint({ ...connection, query: request.query }, context);
  return result.kind === 'resolved'
    ? { kind: 'resolved', destinations: result.candidates.map(endpoint => ({ connectionId: connection.connectionId, endpoint })) }
    : { kind: 'unavailable', reason: result.reason };
}

/** Host notification effect uses the same provider transport after Channels admits current custody. */
export async function sendDiscordNotification(request: NotificationSendRequest, context: PluginInvocationContext): Promise<NotificationSendResult> {
  const selected = ConversationNotificationDestinationV1Schema.safeParse(request.destination);
  const identity = { deliveryId: request.deliveryId, channelId: request.channelId };
  if (!selected.success) return { ...identity, status: 'failed', code: 'notification_destination_unavailable' };
  const connection = await readDiscordNotificationConnection(selected.data.connectionId, context);
  if (!connection) return { ...identity, status: 'failed', code: 'notification_connection_unavailable' };
  const result = await deliverDiscordHostMessage({ ...connection, endpoint: selected.data.endpoint,
    ...(selected.data.newThread ? { newThread: selected.data.newThread } : {}), deliveryKey: request.deliveryId,
    content: { text: [request.title, request.body].filter(Boolean).join('\n') }, linkPreviewPolicy: 'suppress' }, context,
  request.attachments);
  if (result.kind === 'delivered') return { ...identity, status: 'accepted', evidence: 'provider' };
  if (result.kind === 'outcomeUnknown' || result.kind === 'partial') return { ...identity, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown' };
  return { ...identity, status: 'failed', code: 'notification_delivery_unavailable',
    retryable: result.kind === 'notDelivered' && result.retry !== 'never' };
}
