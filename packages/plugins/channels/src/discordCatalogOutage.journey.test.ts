import { describe, expect, it, vi } from 'vitest';
import { PluginError, type JsonValue, type PluginServices } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { SessionSendRequest } from '@happier-dev/plugin-sdk/sessions';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ConversationProviderConnectionReconciliationSnapshotV1Schema } from '@happier-dev/channels-protocol/v1';
import { activate as activateDiscord, PLUGIN_MANIFEST as DISCORD_MANIFEST } from '@happier-dev/plugins-channel-discord';
import { createDiscordGatewaySupervisor } from '../../channel-discord/src/discordGatewaySupervisor.js';
import { DISCORD_GATEWAY_BACKGROUND_SERVICE_ID, DISCORD_GATEWAY_WORKER_ATTEMPT_ACTION_ID,
  createDiscordChannelEndpointId } from '../../channel-discord/src/discordPluginConstants.js';
import { DISCORD_MESSAGE_CONTENT_INTENT } from '../../channel-discord/src/discordSetup.js';
import { createConversationSessionProjectionFrontierRow } from './sessionProjection.js';
import { boundSessionIngressFixture, createChannelsJourneyFixture } from './testkit/channelsJourney.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { gatewaySocket } from './testkit/discordGatewaySocket.js';

describe('Discord while the Automation Event catalog is unavailable', () => {
  it('starts a new direct-message connection that answers, keeps a running worker, and applies the demand once the catalog is back', async () => {
    const providerId = DISCORD_MANIFEST.id;
    const materialization = { pluginId: providerId, machineId: 'machine-1', materializationId: 'discord-catalog-outage' };
    const origin = { serverIdentityId: 'srv_plugin_testkit', materializationRef: materialization };
    const credentialRef = { service: { pluginId: providerId, localId: 'discord-bot' }, accountId: 'journey-bot' };
    const sockets = [gatewaySocket('first-session'), gatewaySocket('second-session')] as const;
    const [first, second] = sockets;
    let opened = 0;
    const replies: unknown[] = [];
    const http = createPluginHttpFixture({
      async openWebSocket() {
        const next = sockets[opened++];
        if (next === undefined) throw new Error('A running worker was replaced without a changed demand.');
        return next.socket;
      },
      async request(request) {
        const path = new URL(request.url).pathname.replace('/api/v10', '');
        if (path === '/channels/303/messages') replies.push(JSON.parse(new TextDecoder().decode(request.body)));
        const body = path === '/oauth2/applications/@me' ? { id: '123', flags: 1 << 18 }
          : path === '/users/@me' ? { id: '456', username: 'Journey Bot', bot: true }
          : path === '/gateway/bot' ? { url: 'wss://gateway.discord.gg', session_start_limit: {
            total: 1000, remaining: 1000, reset_after: 86_400_000, max_concurrency: 1 } }
          : path === '/channels/303' ? { id: '303', type: 1 }
          : path === '/channels/303/messages' ? { id: `answer-${replies.length}`, channel_id: '303' }
          : undefined;
        if (body === undefined) throw new Error(`Unexpected Discord boundary path: ${path}`);
        return { status: 200, finalUrl: request.url, headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify(body)) };
      },
    });
    const connectedAccounts = { materialize: async () => ({ kind: 'environment', env: { DISCORD_BOT_TOKEN: 'journey-only-bot-token' } }),
      watch: () => ({ dispose() {} }) } as unknown as PluginServices['connectedAccounts'];

    // The host's lasting conflict arrives as this non-retryable Action failure.
    let catalogAvailable = false;
    let catalogReads = 0;
    const admissions: Extract<SessionSendRequest, { kind: 'userText' }>[] = [];
    async function executeHostAction(action: string): Promise<JsonValue> {
      if (action === 'automation.event.sources.list') {
        catalogReads += 1;
        if (!catalogAvailable) throw new PluginError({ code: 'automation_event_adopted_definitions_unavailable',
          message: 'The Automation Event catalog has a conflict.', retryable: false });
        return { kind: 'page', revision: '1', nextCursor: null, definitions: [{
          automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'trigger-1', triggerRevision: 1,
          eventRef: { pluginId: providerId, localId: 'automation/channel-message-observed-v1' },
          sourceInstanceId: 'discord:application:123:channel:789', sourceSelectorId: '22222222-2222-4222-8222-222222222222',
          sourceContractVersion: 1, sourceConfig: { v: 1, applicationId: '123', channelId: '789' },
          observationTransport: { kind: 'socket', watcherMaterializationRef: materialization }, filter: null, maximumObservationAgeMs: null,
        }] };
      }
      if (action === 'automation.event.source.status.report') return {};
      if (action === 'session.permission.remote.pending.list') return { requests: [], truncated: false, nextCursor: null };
      if (action === 'session.transcript.get') {
        const source = admissions[0]?.source;
        return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 1,
          nextCursor: '1', hasMore: false, items: [{ kind: 'assistantText', sessionId: 'session-1', seq: 1, itemId: 'answer-1',
            turnId: 'turn-1', final: 'completed', text: 'All green.', consumedInputs: [{ localId: 'input-1',
              origin: { v: 1, producer: 'pluginSession', actor: 'collaborator', sourceAuthority: { mediatorPluginId: 'happier.channels',
                sourceRef: source?.sourceRef ?? null, sourceRevisionOrEpoch: source?.sourceRevisionOrEpoch ?? null } } }] }] };
      }
      throw new Error(`Unexpected host Action: ${action}`);
    }
    const sessions = { get: async (id: string) => id === 'session-1' ? {
      summary: async () => ({ id, state: 'idle', runtimeAvailability: { status: 'available' }, storagePolicy: 'optional',
        encryptionMode: 'plain', updatedAtMs: 1 }),
      async send(request: SessionSendRequest) {
        if (request.kind !== 'userText') throw new Error('Expected the admitted direct message');
        admissions.push(request);
        return { status: 'accepted', localId: 'input-1' };
      },
    } : null } as unknown as PluginServices['sessions'];
    sessions.forChannelIngress = boundSessionIngressFixture(sessions.get);

    const provider = await createPluginTestkit({ manifest: DISCORD_MANIFEST, module: { activate: activateDiscord },
      resolveCurrentPluginMaterializationRef: () => materialization, services: { http, connectedAccounts,
        actions: { execute: executeHostAction } as unknown as PluginServices['actions'] } });
    const connection = createCurrentConversationConnectionFixture({ connectionId: 'connection-1',
      authority: { providerPluginId: providerId, providerContributionSelection: { contributionId: 'discord-provider' },
        providerSetupInput: {}, credentialRef, transportOrigin: origin, providerConnectionKey: 'discord:application:123',
        providerConfig: { applicationId: '123', botUserId: '456' }, routingIdentityKey: 'r'.repeat(43),
        integrationPrincipal: { id: 'discord:bot:456' }, authorityEpoch: 1 },
      transport: { kind: 'socket' }, replayContinuity: 'sessionBound', outboundTextLimit: { maximum: 2000, unit: 'unicodeCodePoints' } });
    const binding = { id: 'binding-1', 'record-kind': 'binding', v: 1, 'connection-id': connection.id, 'binding-id': 'binding-1',
      'created-at': 1, 'updated-at': 1, payload: {
        endpoint: { kind: 'direct', audience: 'direct', id: createDiscordChannelEndpointId('303') },
        authorityEpoch: 1, enabled: true, deletionState: 'none',
        target: { kind: 'session', sessionId: 'session-1', policy: { deliveryMode: 'repliesOnly', permissionCeiling: 'read-only',
          approvals: { kind: 'off' }, newSession: { kind: 'off' } } },
        allowedPrincipalIds: ['discord:user:human-1'], allowBotSenders: false, inputMode: 'allAllowedMessages',
        inboundDebounceMs: 0, linkPreviewPolicy: 'suppress', senderFeedback: 'off' } };

    // Only the supervisor's own recovery wait is driven by the test.
    let elapseRecoveryWait: (() => void) | undefined;
    const supervisor = createDiscordGatewaySupervisor({ clock: {
      now: () => Date.now(),
      sleep: (_delayMs, signal) => new Promise<void>((resolve, reject) => {
        elapseRecoveryWait = resolve;
        signal.addEventListener('abort', () => { elapseRecoveryWait = undefined; reject(signal.reason); }, { once: true });
      }),
      setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
      clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
    } });
    const retry = async () => {
      await vi.waitFor(() => expect(elapseRecoveryWait).toBeDefined());
      const reads = catalogReads;
      const elapse = elapseRecoveryWait!;
      elapseRecoveryWait = undefined;
      elapse();
      await vi.waitFor(() => expect(catalogReads).toBeGreaterThan(reads));
    };
    const controller = new AbortController();
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn() };
    let journey!: Awaited<ReturnType<typeof createChannelsJourneyFixture>>;
    let background!: BackgroundServiceContext;
    const actions = { async execute(action: string | { pluginId: string; localId: string }, input: unknown,
      options?: { signal?: AbortSignal }) {
      if (typeof action === 'string') return await executeHostAction(action);
      if (action.pluginId === providerId && action.localId === DISCORD_GATEWAY_WORKER_ATTEMPT_ACTION_ID) {
        await supervisor.runWorkerAttempt(ConversationProviderConnectionReconciliationSnapshotV1Schema.parse(input), {
          ...background, surface: 'plugin', signal: options?.signal ?? controller.signal,
          contribution: { id: action.localId, qualifiedId: `${providerId}/actions/${action.localId}` },
          caller: { kind: 'plugin', pluginId: providerId, occurrenceId: 'discord-journey-generation',
            sourceCustody: { kind: 'development', registeredRootId: 'discord-journey-root' },
            materialization, executionOrigin: origin, contribution: background.contribution, originSurface: 'background' },
        });
        return;
      }
      return await journey.executeProviderCoreAction(action, input, { ...background,
        signal: options?.signal ?? controller.signal, surface: 'plugin' });
    } } as unknown as PluginServices['actions'];
    journey = await createChannelsJourneyFixture({ provider, connection, binding, sessions, actions,
      resolveCurrentProviderExecutionOrigin: () => origin });
    await journey.state.put(createConversationSessionProjectionFrontierRow({ bindingId: 'binding-1', targetSessionId: 'session-1',
      transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: Date.now() }), { expectedRevision: 'absent' });
    background = { plugin: { id: providerId, version: '0.0.0' },
      contribution: { id: DISCORD_GATEWAY_BACKGROUND_SERVICE_ID,
        qualifiedId: `${providerId}/backgroundServices/${DISCORD_GATEWAY_BACKGROUND_SERVICE_ID}` },
      surface: 'background', invokedAtMs: Date.now(), signal: controller.signal,
      services: { actions, connectedAccounts, http, logger } as unknown as PluginServices };
    const running = supervisor.run(background);
    try {
      await vi.waitFor(() => expect(first.intents).toHaveLength(1));
      expect(first.intents[0]! & DISCORD_MESSAGE_CONTENT_INTENT).toBe(0);
      first.dispatch('MESSAGE_CREATE', { id: '9001', channel_id: '303', type: 0, content: 'Is the deployment done?',
        timestamp: new Date().toISOString(), author: { id: 'human-1', username: 'Human', bot: false },
        mentions: [], mention_roles: [], attachments: [], embeds: [] });
      await vi.waitFor(() => expect(admissions).toHaveLength(1));
      expect(admissions[0]).toMatchObject({ text: 'Is the deployment done?' });
      await journey.outward();
      expect(replies).toMatchObject([{ content: 'All green.' }]);

      // The conflict lasts: the running worker stays.
      await retry();
      await vi.waitFor(() => expect(elapseRecoveryWait).toBeDefined());
      expect(first.close).not.toHaveBeenCalled();

      // The catalog is back and names an armed source of this bot.
      catalogAvailable = true;
      await retry();
      await vi.waitFor(() => expect(second.intents).toHaveLength(1), { timeout: 8000 });
      expect(first.close).toHaveBeenCalled();
      expect(second.intents[0]! & DISCORD_MESSAGE_CONTENT_INTENT).toBe(DISCORD_MESSAGE_CONTENT_INTENT);

      // Unknown again must not be read as "no longer needed".
      catalogAvailable = false;
      supervisor.invalidateConnections();
      await retry();
      catalogAvailable = true;
      await retry();
      expect(second.close).not.toHaveBeenCalled();
      expect(opened).toBe(2);
    } finally {
      controller.abort();
      await running;
      await supervisor.dispose();
      await journey.dispose();
      await provider.dispose();
    }
    // Discord's own spacing between two sign-ins (5 s) passes in real time, twice.
  }, 30_000);
});
