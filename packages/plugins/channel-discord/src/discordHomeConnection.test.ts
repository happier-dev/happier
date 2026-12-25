import { CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1, ConversationProviderConnectionReconciliationSnapshotV1Schema, conversationBindingInputModesForEndpointV1, conversationConnectionWebhookSourceInstanceIdV1, createConversationAttachmentIdV1 } from '@happier-dev/channels-protocol/v1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/plugin-sdk/http';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 } from '@happier-dev/plugin-sdk/webhooks';
import { describe, expect, it, vi } from 'vitest';

import { deliverDiscordHostMessage, deliverDiscordMessage, fetchDiscordAttachment, resolveDiscordEndpoint, setupDiscordChannels,
  testDiscordConnection } from './discordActions.js';
import { createDiscordGatewaySupervisor } from './discordGatewaySupervisor.js';
import { parseDiscordMessageDispatch } from './discordMessage.js';
import { mapDiscordMessageToSocketIngress } from './discordObservation.js';
import { receiveDiscordHomeGatewayDelivery } from './homeGatewayWebhookAction.js';

const applicationId = '144000000000000000';
const botUserId = '144000000000000005';
const guildId = '201';
const channelId = '301';
const homeInstallation = { kind: 'discordSharedInstallationV1', applicationId,
  scope: { kind: 'guildChannel', guildId, channelId, guildJoinedAtMs: 1_796_000_000_000 } } as const;
const providerConnectionKey = `discord:home:${applicationId}:channel:${channelId}`;
const connection = { v: 1, connectionId: 'connection-1', providerConnectionKey, providerConfigVersion: 1,
  providerConfig: { applicationId, botUserId, homeInstallation }, credentialRef: null } as const;
const delivery = { ...connection, deliveryKey: 'reply-1', linkPreviewPolicy: 'suppress', content: { text: 'Done.' },
  endpoint: { kind: 'shared', audience: 'shared', id: `discord:channel:${channelId}` } } as const;

const DISCORD_REQUEST = 'plugin.webhook.endpoint.discordRequest';
type HomeInput = Readonly<{ request: Readonly<Record<string, unknown> & { name: string }> }>;

/** The Home's answer is the boundary: this connection has no token and never calls Discord itself. */
function home(answer: (request: HomeInput['request']) => unknown) {
  const execute = vi.fn(async (action: unknown, input: HomeInput) => {
    expect(action).toBe(DISCORD_REQUEST);
    if (input.request.name === 'readApplication') return answered({ id: applicationId, flags: 0 });
    if (input.request.name === 'readBot') return answered({ id: botUserId, bot: true, username: 'Happier' });
    return await answer(input.request);
  });
  const context = {
    plugin: { id: 'happier.channel.discord', version: '0.0.0' },
    surface: 'plugin', signal: new AbortController().signal,
    caller: { kind: 'plugin', pluginId: 'happier.channels', occurrenceId: 'generation-1',
      sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'npm' },
      contribution: { id: 'provider-setup', qualifiedId: 'happier.channels/actions/provider-setup' },
      materialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'happier.channels' } },
    services: {
      actions: { execute },
      connectedAccounts: { materialize: vi.fn(async () => { throw new Error('This connection has no token.'); }) },
      http: { request: vi.fn(async () => { throw new Error('This connection never calls Discord itself.'); }) },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn() },
    },
  } as unknown as PluginInvocationContext;
  return { context, execute, requests: () => execute.mock.calls.map(([, input]) => input) };
}
const answered = (body: unknown, status = 200) => ({ kind: 'answered', status, body });
const sent = answered({ id: '599', channel_id: channelId });

describe('a Discord connection through the Home\'s own bot', () => {
  it('sets up from the approval alone, without a bot account', async () => {
    const { context, requests } = home(() => { throw new Error('Only the bot itself is read before the endpoint exists.'); });
    const setup = await setupDiscordChannels({ credentialRef: null, homeInstallation }, context);
    expect(setup).toMatchObject({
      credentialRef: null, providerConnectionKey, providerConfig: { applicationId, botUserId, homeInstallation },
      integrationPrincipal: { id: `discord:bot:${botUserId}`, label: 'Happier' },
      supportedTransports: ['durablePush'], recommendedTransport: 'durablePush', overlapSafety: 'safe', replayContinuity: 'none',
      webhookContributionRef: { pluginId: 'happier.channel.discord', localId: 'discord/home-gateway' }, webhookEndpointBinding: homeInstallation,
    });
    expect(conversationBindingInputModesForEndpointV1({ ...setup, audience: 'shared' }))
      .toEqual(['directMentionsOnly']);
    await expect(testDiscordConnection({ ...connection, selectedTransport: 'durablePush' }, context))
      .resolves.toMatchObject({ kind: 'ready', providerConnectionKey });
    expect(requests()).toEqual(expect.arrayContaining([{ applicationId, request: { name: 'readBot' } }]));
  });

  it.each([
    ['channel', connection, { name: 'readChannel', channelId }, answered({ id: channelId, type: 0, name: 'team', guild_id: guildId, permission_overwrites: [] })],
    ['direct message', { ...connection, providerConnectionKey: `discord:home:${applicationId}:user:801`,
      providerConfig: { applicationId, botUserId, homeInstallation: { ...homeInstallation, scope: { kind: 'directMessage', userId: '801' } } } },
      { name: 'listGuilds' }, answered([])],
  ] as const)('tests the approved %s once its endpoint exists, not only the bot', async (place, stored, request, body) => {
    const input = { ...stored, selectedTransport: 'durablePush', webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw' };
    const working = home(() => body);
    const result = await testDiscordConnection(input, working.context);
    expect(result.kind).toBe('ready');
    if (result.kind === 'ready' && place === 'channel') {
      expect(conversationBindingInputModesForEndpointV1({ ...result, audience: 'shared' }))
        .toEqual(['directMentionsOnly']);
    }
    expect(working.requests().map(asked => asked.request)).toContainEqual(request);

    // The bot left the server, or someone else brought it back.
    const refused = home(() => ({ kind: 'unavailable', code: 'discord_target_not_installed' }));
    await expect(testDiscordConnection(input, refused.context)).resolves.toMatchObject({ kind: 'notReady', reason: 'permissionMissing' });
  });

  it('gives each approved place its own connection', async () => {
    const { context } = home(() => null);
    const direct = { ...homeInstallation, scope: { kind: 'directMessage', userId: '801' } } as const;
    await expect(setupDiscordChannels({ credentialRef: null, homeInstallation: direct }, context))
      .resolves.toMatchObject({ providerConnectionKey: `discord:home:${applicationId}:user:801` });
  });

  it('refuses a stored connection that is neither an own bot nor one approved place', async () => {
    const { context, execute } = home(() => sent);
    for (const changed of [
      { providerConnectionKey: `discord:application:${applicationId}` },
      { providerConfig: { applicationId, botUserId } },
      { providerConfig: { ...connection.providerConfig, homeInstallation: { ...homeInstallation, applicationId: '1' } } },
      { providerConfig: { ...connection.providerConfig, homeInstallation: { kind: 'capabilityUrlV1' } } },
    ]) await expect(deliverDiscordMessage({ ...delivery, ...changed }, context)).resolves.toEqual({ kind: 'notDelivered', retry: 'never' });
    expect(execute).not.toHaveBeenCalled();
    await expect(setupDiscordChannels({ credentialRef: null, homeInstallation: { kind: 'accountEndpointV1', credential: 'serverGenerated' } }, context))
      .rejects.toMatchObject({ code: 'discord_setup_credential_invalid' });
  });

  it('sends a reply through the Home as this connection', async () => {
    const { context, requests } = home(() => sent);
    await expect(deliverDiscordMessage(delivery, context)).resolves.toEqual({ kind: 'delivered', providerMessageIds: ['599'] });
    expect(requests()).toEqual([{ applicationId, scope: homeInstallation.scope,
      sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1('connection-1'),
      request: { name: 'sendMessage', channelId, message: expect.objectContaining({ content: 'Done.', allowed_mentions: { parse: [] }, enforce_nonce: true }) } }]);
  });

  it.each([
    ['the Home refused it', () => ({ kind: 'unavailable', code: 'always_on_required' }), { kind: 'notDelivered', retry: 'never' }],
    ['Discord refused it', () => answered({ message: 'Missing Access' }, 403), { kind: 'notDelivered', retry: 'never' }],
    ['the channel is gone', () => answered({ message: 'Unknown Channel' }, 404), { kind: 'notDelivered', retry: 'never' }],
    ['a person must approve it first', () => ({ kind: 'approval_request_created', artifactId: 'approval-1', actionId: DISCORD_REQUEST }), { kind: 'notDelivered', retry: 'never' }],
    ['Discord asks the shared bot to wait', () => answered({ message: 'limited', retry_after: 3.5 }, 429), { kind: 'notDelivered', retry: 'after', retryAfterMs: 3_500 }],
    ['Discord gave the Home no answer', () => ({ kind: 'unanswered' }), { kind: 'outcomeUnknown' }],
    ['the Home gave no answer', () => { throw new Error('socket hang up'); }, { kind: 'outcomeUnknown' }],
  ])('asks once when %s', async (_case, answer, expected) => {
    const { context, execute } = home(answer);
    await expect(deliverDiscordMessage(delivery, context)).resolves.toEqual(expected);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('sends a file with its message, and the text alone when the Home could not receive the file', async () => {
    const { context, execute, requests } = home(() => sent);
    const file = (bytes: Uint8Array) => [{ filename: 'report.txt', mime: 'text/plain', bytes }];
    await expect(deliverDiscordHostMessage(delivery, context, file(new TextEncoder().encode('hello')))).resolves.toMatchObject({ kind: 'delivered' });
    expect(requests()[0]!.request.attachments).toEqual([{ filename: 'report.txt', mime: 'text/plain', base64: 'aGVsbG8=' }]);
    await expect(deliverDiscordHostMessage(delivery, context, file(new Uint8Array(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 * 3 / 4))))
      .resolves.toMatchObject({ kind: 'delivered' });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(requests()[1]!.request).not.toHaveProperty('attachments');
    expect(requests()[1]!.request.message).toMatchObject({ content: expect.stringMatching(/^Done\.\n\n.+too large/u) });
  });

  it('reads a file by message and file, never by its address', async () => {
    const { context, requests } = home(({ name }) => name === 'readAttachment' ? { kind: 'attachment', base64: 'aGVsbG8=' }
      : answered({ id: '501', channel_id: channelId, attachments: [{ id: '601', filename: 'a.txt', size: 5,
        url: `https://cdn.discordapp.com/attachments/${channelId}/601/a.txt` }] }));
    const attachmentId = createConversationAttachmentIdV1('discord', [channelId, '501', '601']);
    const input = { ...connection, messageId: '501', attachmentIds: [attachmentId] };
    await expect(fetchDiscordAttachment(input, context)).resolves.toEqual({ kind: 'fetched', attachments: [{ attachmentId, base64: 'aGVsbG8=' }] });
    expect(requests().at(-1)!.request).toEqual({ name: 'readAttachment', channelId, messageId: '501', attachmentId: '601' });

    const withdrawn = home(() => ({ kind: 'unavailable', code: 'endpoint_unavailable' }));
    await expect(fetchDiscordAttachment(input, withdrawn.context)).resolves.toMatchObject({ kind: 'notReady', reason: 'permissionMissing' });
    expect(withdrawn.execute).toHaveBeenCalledTimes(1);
  });

  it('offers the approved channel as a destination', async () => {
    const { context } = home(({ name }) => name === 'listGuilds' ? answered([{ id: guildId }])
      : name === 'readGuildChannels' ? answered([{ id: channelId, type: 0, name: 'team', permission_overwrites: [] }])
      : name === 'readGuildThreads' ? answered({ threads: [] })
      : name === 'readGuildRoles' ? answered([{ id: guildId, permissions: '8' }])
      : name === 'readGuildMember' ? answered({ user: { id: botUserId, username: 'Happier' }, roles: [] }) : answered(null, 404));
    await expect(resolveDiscordEndpoint({ ...connection, query: 'team' }, context))
      .resolves.toMatchObject({ kind: 'resolved', candidates: [{ id: `discord:channel:${channelId}` }] });
  });

  it('opens no Gateway of its own', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const supervisor = createDiscordGatewaySupervisor();
    const snapshot = ConversationProviderConnectionReconciliationSnapshotV1Schema.parse({ ...connection, authorityEpoch: 1, enabled: true,
      deletionState: 'none', requiresFullSharedMessageContent: false });
    const execute = vi.fn(async (_action: unknown) => ({ 'connection-1': snapshot }));
    const running = supervisor.run({ plugin: { id: 'happier.channel.discord', version: '0.0.0' }, surface: 'background', signal: controller.signal,
      services: { actions: { execute }, http: {}, connectedAccounts: { watch: () => ({ dispose() {} }) },
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn() } } } as unknown as BackgroundServiceContext);
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(execute.mock.calls.map(([action]) => (action as { pluginId: string }).pluginId)).toEqual(['happier.channels']);
    } finally { controller.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
  });

  it('keeps a retired host generation as its own failure', async () => {
    const { context } = home(() => { throw new PluginError({ code: 'plugin_final_generation_retired', message: 'retired' }); });
    await expect(fetchDiscordAttachment({ ...connection, messageId: '501',
      attachmentIds: [createConversationAttachmentIdV1('discord', [channelId, '501', '601'])] }, context)).rejects.toMatchObject({ code: 'plugin_final_generation_retired' });
  });
});

describe('a message the Home\'s Gateway delivers', () => {
  it('reaches Channels as this connection', async () => {
    const observation = mapDiscordMessageToSocketIngress({ parsed: parseDiscordMessageDispatch({ event: 'MESSAGE_CREATE',
      channel: { kind: 'shared', channelId }, context: { botUserId, applicationId, botRoleIds: [], messageContentIntentEnabled: true },
      payload: { id: '501', timestamp: '2026-12-02T03:04:05.000Z', content: 'hello', type: 0, author: { id: '801', bot: false }, mentions: [{ id: botUserId }] } }), durableDelivery: true });
    const body = new TextEncoder().encode(JSON.stringify(observation));
    const snapshot = { ...connection, authorityEpoch: 3, enabled: true, deletionState: 'none', requiresFullSharedMessageContent: false };
    const execute = vi.fn(async (action: Readonly<{ localId: string }>, _input: unknown) =>
      action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead ? { 'connection-1': snapshot } : { kind: 'accepted' });
    const localId = 'discord/home-gateway';
    await expect(receiveDiscordHomeGatewayDelivery({ v: 1,
      endpoint: { webhookContribution: { pluginId: 'happier.channel.discord', localId }, webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1('connection-1') },
      verified: { verifier: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 },
      delivery: { deliveryId: 'delivery-1', attempt: 1, replay: 0, providerDeliveryId: 'discord:message:501', receivedAtMs: 1_798_000_000_000 },
      request: { contentType: 'application/json', headers: [], rawBodyBytes: body.byteLength, rawBodyBase64: encodeBase64(body) },
    }, { surface: 'plugin', signal: new AbortController().signal, services: { actions: { execute } }, caller: { kind: 'host', domain: 'ingress', originSurface: 'webhook',
      contribution: { id: localId, qualifiedId: `happier.channel.discord/${localId}` } } } as unknown as PluginInvocationContext))
      .resolves.toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(execute.mock.calls.at(-1)![1]).toMatchObject({ connectionId: 'connection-1', authorityEpoch: 3, entry: { observation } });
  });
});
