import {
  createActionExecutor,
  ingestPluginManifestV2,
  StrictJsonValueSchema,
  type ActionExecutorDeps,
} from '@happier-dev/protocol';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/plugin-sdk/events';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';

import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createBackgroundServiceRunnerHost } from '@/plugins/runtime/lifecycle/contributions/backgroundServices';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { bindDeclaredEventSubscriptions, createPluginInvocationPluginEventsService, createStablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';

/**
 * The Discord Channels plugin is loaded from its own source module by URL, the
 * way an installed path plugin is loaded, so this proof exercises the plugin's
 * real manifest and activation rather than a restatement of them.
 */
const discordPluginRoot = new URL(
  '../../../../../packages/plugins/channel-discord/',
  import.meta.url,
);
const discordPluginModuleUrl = new URL('src/plugin.ts', discordPluginRoot).href;

const PLUGIN_ID = 'happier.channel.discord';
const EVENT_LOCAL_ID = 'automation/channel-message-observed-v1';
const SETUP_ACTION_ID = 'automation/setup-channel-message-source-v1';
const ADMIT_ACTION_ID = 'discord/admit-automation-event';
const GATEWAY_WORKER_ATTEMPT_ACTION_ID = 'discord/gateway-worker-attempt';
const BACKGROUND_SERVICE_ID = 'gateway-supervisor';
const CHANNELS_CORE_PLUGIN_ID = 'happier.channels';
const IMMUTABLE_GENERATION_ID = 'discord-immutable-generation';

const APPLICATION_ID = '111222333444555666';
const BOT_USER_ID = '999888777666555444';
const CHANNEL_ID = '424242424242424242';
const MESSAGE_ID = '900190019001900190';
const MESSAGE_TIMESTAMP = '2026-01-01T00:00:00.000Z';

const credentialRef = Object.freeze({
  service: Object.freeze({ pluginId: PLUGIN_ID, localId: 'discord-bot' }),
  accountId: 'bot:happier',
});

function readLoadedDiscordPlugin(manifest: unknown): LoadedPlugin {
  const canonical = readCanonicalPluginManifest(manifest);
  if (!canonical) throw new Error('the Discord manifest must normalize through the CLI owner');
  const pluginRootPath = discordPluginRoot.pathname;
  return {
    pluginId: canonical.id,
    pluginRootPath,
    manifestPath: `${pluginRootPath}.happier-plugin/plugin.json`,
    daemonEntryPath: `${pluginRootPath}dist/index.js`,
    devDaemonEntryPath: null,
    manifest: canonical,
    sourceSpec: {
      kind: 'path',
      locator: pluginRootPath,
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: canonical.version,
    },
  };
}

function createUnrelatedActionExecutorDeps(): ActionExecutorDeps {
  const empty = async () => ({});
  return {
    executionRunStart: empty,
    executionRunList: empty,
    executionRunGet: empty,
    detachedExecutionRunSend: empty,
    executionRunStop: empty,
    executionRunAction: empty,
    executionRunWait: empty,
    sessionOpen: empty,
    sessionFork: empty,
    sessionRollback: empty,
    sessionSpawnNew: empty,
    sessionModeSet: empty,
    sessionModesList: async () => ({ items: [] }),
    pathsListRecent: async () => ({ items: [] }),
    machinesList: async () => ({ items: [] }),
    serversList: async () => ({ items: [] }),
    reviewEnginesList: async () => ({ items: [] }),
    agentsBackendsList: async () => ({ items: [] }),
    agentsModelsList: async () => ({ items: [] }),
    sessionSendMessage: empty,
    sessionPermissionRespond: empty,
    sessionUserActionAnswer: empty,
    sessionTargetPrimarySet: empty,
    sessionTargetTrackedSet: empty,
    sessionList: async () => ({ sessions: [] }),
    sessionActivityGet: empty,
    sessionRecentMessagesGet: empty,
    daemonMemorySearch: async () => ({ v: 1, ok: true, hits: [] }),
    daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
    daemonMemoryEnsureUpToDate: empty,
    resetGlobalVoiceAgent: async () => {},

  } as unknown as ActionExecutorDeps;
}

function discordRestResponse(value: unknown) {
  return {
    status: 200,
    finalUrl: 'https://discord.com/api/v10/',
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(value)),
  };
}

/** The exact Discord Gateway frames a watched channel message arrives in. */
const GATEWAY_FRAMES: readonly unknown[] = Object.freeze([
  { op: 10, d: { heartbeat_interval: 60_000 } },
  {
    op: 0,
    s: 1,
    t: 'READY',
    d: {
      session_id: 'session-1',
      resume_gateway_url: 'wss://gateway.discord.gg/?v=10&encoding=json',
    },
  },
  {
    op: 0,
    s: 2,
    t: 'MESSAGE_CREATE',
    d: {
      id: MESSAGE_ID,
      channel_id: CHANNEL_ID,
      timestamp: MESSAGE_TIMESTAMP,
      type: 0,
      content: '<@999888777666555444> please triage the failing deploy',
      author: { id: '555444333222111000', bot: false },
      mentions: [{ id: BOT_USER_ID }],
      attachments: [],
      embeds: [],
    },
  },
]);

/** The Automation result the core delivers back into the watched channel. */
const DELIVERED_RESULT_TEXT = 'Automation result: the deploy passed.';
const DELIVERED_MESSAGE_ID = '777666555444333222111000999';

function discordGatewaySocket() {
  const pending: unknown[] = [...GATEWAY_FRAMES];
  let wakeReceive: (() => void) | null = null;
  const socket = {
    url: 'wss://gateway.discord.gg/?v=10&encoding=json',
    protocol: '',
    // The supervised session stays open until the fixture enqueues the next
    // Gateway frame or aborts the invocation, so the delivered result's own
    // MESSAGE_CREATE is observed on the same live session that saw the human
    // message.
    closed: Promise.resolve({ kind: 'remote', code: 4_004, wasClean: true }),
    send: vi.fn(async () => undefined),
    receive: vi.fn(async (options?: Readonly<{ signal?: AbortSignal }>) => {
      const frame = pending.shift();
      if (frame !== undefined) return { kind: 'text' as const, text: JSON.stringify(frame) };
      await new Promise<void>((resolve, reject) => {
        wakeReceive = resolve;
        options?.signal?.addEventListener(
          'abort',
          () => reject(options.signal?.reason ?? new Error('Gateway socket receive aborted.')),
          { once: true },
        );
      });
      const next = pending.shift();
      return next === undefined
        ? { kind: 'closed' as const, close: { kind: 'remote' as const, code: 4_004, wasClean: true } }
        : { kind: 'text' as const, text: JSON.stringify(next) };
    }),
    close: vi.fn(),
    dispose: vi.fn(async () => undefined),
  };
  return {
    socket,
    enqueueGatewayFrame(frame: unknown): void {
      pending.push(frame);
      wakeReceive?.();
      wakeReceive = null;
    },
  };
}

const connectionSnapshot = Object.freeze({
  v: 1,
  connectionId: 'connection-1',
  providerConnectionKey: `discord:application:${APPLICATION_ID}`,
  providerConfigVersion: 1,
  providerConfig: { applicationId: APPLICATION_ID, botUserId: BOT_USER_ID },
  credentialRef,
  authorityEpoch: 7,
  enabled: true,
  deletionState: 'none',
  // The watched shared channel's content demand is real: with the Message
  // Content intent active the worker can read every dispatched message,
  // including the integration's own result deliveries, so the composed proof
  // exercises the self-observation drop instead of an unsupported-content
  // shortcut.
  requiresFullSharedMessageContent: true,
});

describe('Discord Channels as a first-class Automation Event source', () => {
  it('projects its Event and sends the real Gateway candidate through Channels ingress', async () => {
    const { PLUGIN_MANIFEST, activate } = await import(discordPluginModuleUrl);
    const parsed = ingestPluginManifestV2(PLUGIN_MANIFEST);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('the Discord manifest must ingest');

    // The cold CLI registry is the projection the Automation composer actually
    // reads. This is not a fixture TargetedContributionsService.
    const registry = createResolvedContributionRegistry({
      ...projectLoadedPluginContributes({
        loadResult: {
          loadedPlugins: [readLoadedDiscordPlugin(PLUGIN_MANIFEST)],
          diagnosticsByPluginId: {},
        },
        // This source module is the bundled first-party plugin under test;
        // treating it as an external path plugin would add the same bundled
        // locator as a reference and manufacture a duplicate identity.
        provenance: 'first_party',
      }),
      immutableGenerationIdsByPluginId: { [PLUGIN_ID]: IMMUTABLE_GENERATION_ID },
      occurrenceIdsByPluginId: { [PLUGIN_ID]: createPluginRuntimeOccurrenceId(PLUGIN_ID) },
    });
    expect(registry.automationEligibleEvents).toEqual([
      expect.objectContaining({
        event: expect.objectContaining({
          id: `${PLUGIN_ID}/${EVENT_LOCAL_ID}`,
          identity: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
          occurrenceId: registry.occurrenceIdsByPluginId?.[PLUGIN_ID],
        }),
        setupAction: expect.objectContaining({
          identity: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_ID },
          occurrenceId: registry.occurrenceIdsByPluginId?.[PLUGIN_ID],
        }),
      }),
    ]);
    expect(registry.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        definition: expect.objectContaining({
          id: `${PLUGIN_ID}/${EVENT_LOCAL_ID}`,
          automation: expect.objectContaining({
            eligible: true,
            source: expect.objectContaining({
              supportedObservationTransports: ['socket', 'durablePush'],
              setupActionRef: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_ID },
            }),
          }),
        }),
      }),
    ]));
    expect(registry.actions.map((action) => action.identity?.localId)).toEqual(expect.arrayContaining([
      SETUP_ACTION_ID,
      ADMIT_ACTION_ID,
      GATEWAY_WORKER_ATTEMPT_ACTION_ID,
    ]));

    const callerFixture = createPluginActionCallerMaterializationFixture(PLUGIN_ID, {
      machineId: 'machine-1',
    });
    const connectedAccounts = {
      materialize: vi.fn(async () => ({
        kind: 'environment' as const,
        env: { DISCORD_BOT_TOKEN: 'bot-token' },
      })),
      watch: vi.fn(() => ({ dispose: vi.fn() })),
    };
    const socketEnvelope = discordGatewaySocket();
    const socket = socketEnvelope.socket;
    const messagePosts: Array<Readonly<{ content?: unknown }>> = [];
    const http = {
      request: vi.fn(async (request: Readonly<{ url: string; method?: string; body?: Uint8Array }>) => {
        if (request.url.endsWith('/oauth2/applications/@me')) {
          // The Message Content intent bit is set, so a demanded intent can be
          // requested and prove active on this session.
          return discordRestResponse({
            id: APPLICATION_ID,
            flags: 1 << 18,
            flags_new: String(1 << 18),
          });
        }
        if (request.url.endsWith('/users/@me')) {
          return discordRestResponse({ id: BOT_USER_ID, username: 'Happier', bot: true });
        }
        if (request.url.endsWith('/gateway/bot')) {
          return discordRestResponse({
            url: 'wss://gateway.discord.gg/',
            shards: 1,
            session_start_limit: {
              total: 1_000,
              remaining: 1_000,
              reset_after: 86_400_000,
              max_concurrency: 16,
            },
          });
        }
        if (request.url.endsWith(`/channels/${CHANNEL_ID}`)) {
          return discordRestResponse({ id: CHANNEL_ID, type: 0, name: 'deploys' });
        }
        if (
          request.url.endsWith(`/channels/${CHANNEL_ID}/messages`)
          && request.method === 'POST'
        ) {
          messagePosts.push(JSON.parse(new TextDecoder().decode(request.body ?? new Uint8Array())));
          return discordRestResponse({ id: DELIVERED_MESSAGE_ID, channel_id: CHANNEL_ID });
        }
        throw new Error(`Unexpected Discord request ${request.url}`);
      }),
      openWebSocket: vi.fn(async () => socket),
    };
    const observationIngests: unknown[] = [];
    const coreActionIds: string[] = [];
    const testkitActions = {
      execute: vi.fn(async (action: Readonly<{ pluginId: string; localId: string }>) => {
        if (
          action.pluginId === CHANNELS_CORE_PLUGIN_ID
          && action.localId === 'provider/connections-list-v1'
        ) {
          coreActionIds.push(action.localId);
          return { 'connection-1': connectionSnapshot };
        }
        throw new Error(`Unexpected setup Action ${action.pluginId}/${action.localId}`);
      }),
    };
    const testkit = await createPluginTestkit({
      manifest: PLUGIN_MANIFEST,
      module: { activate },
      services: { http, connectedAccounts, actions: testkitActions } as never,
    });
    const invocationController = new AbortController();
    const channelsManifest = getResolvedContributionRegistry().activationTargets
      .find((target) => target.pluginId === CHANNELS_CORE_PLUGIN_ID)?.manifest;
    if (!channelsManifest) throw new Error('Channels core declaration is required for the real event subscription');
    const eventErrors: unknown[] = [];
    const eventHost = {
      broker: createStablePluginEventsBroker({ onListenerError: (error) => { eventErrors.push(error); } }),
      activePluginIds: new Set([PLUGIN_ID, CHANNELS_CORE_PLUGIN_ID]),
      declarationsByPluginId: new Map([
        [PLUGIN_ID, parsed.manifest.contributes.events],
        [CHANNELS_CORE_PLUGIN_ID, channelsManifest.contributes.events],
      ]),
    };
    const events = {
      plugin: createPluginInvocationPluginEventsService({
        seed: {
          plugin: { id: PLUGIN_ID, version: '0.0.0' },
          contribution: { id: BACKGROUND_SERVICE_ID, qualifiedId: `${PLUGIN_ID}/backgroundServices/${BACKGROUND_SERVICE_ID}` },
          occurrenceId: 'discord-occurrence',
          correlationId: 'discord-fixture',
          surface: 'background',
          signal: invocationController.signal,
          isOccurrenceCurrent: () => !invocationController.signal.aborted,
        },
        ...eventHost,
      }),
    };
    const coreEvents = createPluginInvocationPluginEventsService({
      ...eventHost,
      seed: {
        plugin: { id: CHANNELS_CORE_PLUGIN_ID, version: '0.0.0' },
        contribution: { id: 'connection-supervisor', qualifiedId: `${CHANNELS_CORE_PLUGIN_ID}/backgroundServices/connection-supervisor` },
        occurrenceId: 'channels-occurrence', correlationId: 'channels-fixture',
        surface: 'background', signal: invocationController.signal,
        isOccurrenceCurrent: () => !invocationController.signal.aborted,
      },
    });

    let pluginActions: ReturnType<typeof createPluginInvocationActionsService>;
    const SUPERVISOR_CALLER = {
      kind: 'plugin' as const,
      pluginId: PLUGIN_ID,
      contribution: { id: BACKGROUND_SERVICE_ID, qualifiedId: `${PLUGIN_ID}/backgroundServices/${BACKGROUND_SERVICE_ID}` },
      materialization: { machineId: 'machine-1', materializationId: 'discord-materialization', pluginId: PLUGIN_ID },
      originSurface: 'background' as const,
    };
    type ContributedCall = Pick<Parameters<Parameters<typeof createPluginInvocationActionsService>[0]['invokeContributedAction']>[0],
      'action' | 'input' | 'signal' | 'caller'>;
    const invokeContributed = async ({ action, input, signal, caller }: ContributedCall) => {
      const executed = (value: unknown) => ({
        status: 'executed' as const,
        value: StrictJsonValueSchema.parse(value),
      });
      if (action.pluginId === CHANNELS_CORE_PLUGIN_ID) {
        coreActionIds.push(action.localId);
        if (action.localId === 'provider/connections-list-v1') {
          return executed({ 'connection-1': connectionSnapshot });
        }
        if (action.localId === 'provider/connection-read-v1') {
          return executed({ 'connection-1': connectionSnapshot });
        }
        if (action.localId === 'provider/observation-ingest-v1') {
          observationIngests.push(input);
          return executed({});
        }
        if (action.localId === 'provider/transport-fact-report-v1') {
          return executed({ kind: 'recorded' });
        }
      }
      if (action.pluginId === PLUGIN_ID && action.localId === GATEWAY_WORKER_ATTEMPT_ACTION_ID) {
        const workerAttempt = testkit.registration('actions', GATEWAY_WORKER_ATTEMPT_ACTION_ID);
        if (!workerAttempt) throw new Error('the Discord plugin must register its Gateway worker Action');
        return executed(await workerAttempt(input as never, {
          plugin: { id: PLUGIN_ID, version: '0.0.0' },
          contribution: {
            id: GATEWAY_WORKER_ATTEMPT_ACTION_ID,
            qualifiedId: `${PLUGIN_ID}/actions/${GATEWAY_WORKER_ATTEMPT_ACTION_ID}`,
          },
          caller,
          surface: 'plugin',
          signal,
          services: { http, connectedAccounts, actions: pluginActions, events,
            logger: { debug() {}, info() {}, warn() {}, error() {} } },
        } as never));
      }
      throw new Error(`Unexpected contributed Action ${action.pluginId}/${action.localId}`);
    };
    const supervisorOccurrence = {
      occurrenceId: 'discord-occurrence',
      sourceCustody: { kind: 'managed', immutableGenerationId: IMMUTABLE_GENERATION_ID, installSource: 'archive' },
    } as const;
    pluginActions = createPluginInvocationActionsService({
      seed: {
        plugin: { id: PLUGIN_ID, version: '0.0.0' },
        contribution: {
          id: BACKGROUND_SERVICE_ID,
          qualifiedId: `${PLUGIN_ID}/backgroundServices/${BACKGROUND_SERVICE_ID}`,
        },
        ...supervisorOccurrence,
        surface: 'background',
        resolveCurrentPluginMaterializationRef:
          callerFixture.resolveCurrentPluginMaterializationRef,
        signal: invocationController.signal,
        isOccurrenceCurrent: () => true,
      },
      // A plugin's call of another plugin's Action goes through the shared Action executor.
      actionExecutor: createActionExecutor({ ...createUnrelatedActionExecutorDeps(),
        invokeContributedAction: async ({ action, input, signal }) => ({ ok: true, result: (await invokeContributed({
          action, input: StrictJsonValueSchema.parse(input ?? {}), signal: signal ?? invocationController.signal,
          caller: { ...SUPERVISOR_CALLER, ...supervisorOccurrence } })).value }) }),
      invokeContributedAction: invokeContributed,
    });

    const serviceDiagnostics: unknown[] = [];
    const registeredRunner = testkit.registration('backgroundServices', BACKGROUND_SERVICE_ID);
    expect(registeredRunner).toEqual(expect.any(Function));
    if (!registeredRunner) {
      await testkit.dispose();
      throw new Error('the Discord plugin must register its Gateway supervisor');
    }
    const serviceHost = createBackgroundServiceRunnerHost({
      registrations: [{
        pluginId: PLUGIN_ID,
        pluginVersion: '0.0.0',
        occurrenceId: 'discord-generation',
        localId: BACKGROUND_SERVICE_ID,
        runner: registeredRunner,
      }],
      createContext: ({ signal }) => ({
        context: Object.freeze({
          plugin: { id: PLUGIN_ID, version: '0.0.0' },
          contribution: {
            id: BACKGROUND_SERVICE_ID,
            qualifiedId: `${PLUGIN_ID}/backgroundServices/${BACKGROUND_SERVICE_ID}`,
          },
          surface: 'background',
          signal,
          services: Object.freeze({
            actions: pluginActions,
            events,
            connectedAccounts,
            http,
            logger: Object.freeze({
              debug: vi.fn(),
              info: vi.fn(),
              warn: vi.fn(),
              error: vi.fn(),
              diagnostic: vi.fn(),
            }),
          }),
        }) as never,
        complete: () => {},
      }),
      onDiagnostic: (event) => { serviceDiagnostics.push(event); },
    });
    const invalidationHandler = testkit.registration('events', 'connections-invalidated-v1');
    if (!invalidationHandler) throw new Error('Discord must register its manifest-owned connection invalidation handler');
    let deliveredInvalidations = 0;
    const eventBinding = bindDeclaredEventSubscriptions({
      host: eventHost,
      registrations: [{
        pluginId: PLUGIN_ID, pluginVersion: '0.0.0', occurrenceId: 'discord-occurrence',
        localId: 'connections-invalidated-v1',
        handler: async (payload, context) => {
          await invalidationHandler(payload, context);
          deliveredInvalidations += 1;
        },
      }],
      isOccurrenceCurrent: () => !invocationController.signal.aborted,
      createContext: ({ localId, signal }) => ({
        context: {
          plugin: { id: PLUGIN_ID, version: '0.0.0' },
          contribution: { id: localId, qualifiedId: `${PLUGIN_ID}/events/${localId}` },
          surface: 'background', signal, services: { actions: pluginActions, events, connectedAccounts, http,
            logger: { debug() {}, info() {}, warn() {}, error() {} } },
        } as never,
        complete() {},
      }),
    });

    try {
      const setupResult = await testkit.invokeAction(
        SETUP_ACTION_ID,
        { credentialRef, channelId: CHANNEL_ID },
        { surface: 'plugin' },
      );
      const source = PluginEventAutomationSetupResultV1Schema.parse(setupResult);
      expect(source).toEqual({
        v: 1,
        sourceInstanceId: `discord:application:${APPLICATION_ID}:channel:${CHANNEL_ID}`,
        sourceContractVersion: 1,
        sourceConfig: { v: 1, applicationId: APPLICATION_ID, channelId: CHANNEL_ID },
        displayLabel: '#deploys',
        webhookDelivery: 'disabled',
      });

      // A declared hint before startup must leave the initial census intact.
      await coreEvents.emit('connections-invalidated-v1', {});
      await vi.waitFor(() => expect(deliveredInvalidations).toBe(1));
      expect(http.openWebSocket).not.toHaveBeenCalled();
      serviceHost.start();
      await vi.waitFor(() => expect(coreActionIds).toContain('provider/connections-list-v1'), { timeout: 15_000 });
      await vi.waitFor(() => {
        expect(serviceDiagnostics).toEqual([]);
        expect(observationIngests).toHaveLength(1);
      }, { timeout: 15_000 });

      // Deliver one Automation result back into the watched endpoint through
      // the provider's real delivery Action, invoked with the exact Channels
      // core caller proof the host enforces.
      const deliverMessage = testkit.registration('actions', 'discord/post-message');
      if (!deliverMessage) throw new Error('the Discord plugin must register its message-delivery Action');
      await expect(deliverMessage({
        v: 1,
        connectionId: 'connection-1',
        providerConnectionKey: `discord:application:${APPLICATION_ID}`,
        providerConfigVersion: 1,
        providerConfig: { applicationId: APPLICATION_ID, botUserId: BOT_USER_ID },
        credentialRef,
        endpoint: { kind: 'shared', audience: 'shared', id: `discord:channel:${CHANNEL_ID}` },
        content: { text: DELIVERED_RESULT_TEXT },
        deliveryKey: 'automation-result-delivery-1',
        linkPreviewPolicy: 'providerDefault',
      }, {
        plugin: { id: PLUGIN_ID, version: '0.0.0' },
        contribution: {
          id: 'discord/post-message',
          qualifiedId: `${PLUGIN_ID}/actions/discord/post-message`,
        },
        surface: 'plugin',
        caller: {
          kind: 'plugin',
          pluginId: CHANNELS_CORE_PLUGIN_ID,
          contribution: {
            id: 'messageDeliver',
            qualifiedId: `${CHANNELS_CORE_PLUGIN_ID}/actions/message-deliver`,
          },
          materialization: {
            machineId: 'machine-1',
            materializationId: 'channels-core-materialization',
            pluginId: CHANNELS_CORE_PLUGIN_ID,
          },
        },
        signal: invocationController.signal,
        services: { http, connectedAccounts, actions: pluginActions },
      } as never)).resolves.toEqual({
        kind: 'delivered',
        providerMessageIds: [DELIVERED_MESSAGE_ID],
      });
      expect(messagePosts).toHaveLength(1);
      expect(messagePosts[0]?.content).toEqual(DELIVERED_RESULT_TEXT);

      // Discord echoes the delivered bot-authored message back over the same
      // live Gateway session.
      socketEnvelope.enqueueGatewayFrame({
        op: 0,
        s: 3,
        t: 'MESSAGE_CREATE',
        d: {
          id: DELIVERED_MESSAGE_ID,
          channel_id: CHANNEL_ID,
          timestamp: '2026-01-01T00:01:00.000Z',
          type: 0,
          content: DELIVERED_RESULT_TEXT,
          author: { id: BOT_USER_ID, bot: true },
          application_id: APPLICATION_ID,
          mentions: [],
          attachments: [],
          embeds: [],
        },
      });
      await vi.waitFor(() => expect(observationIngests).toHaveLength(2), { timeout: 15_000 });
    } finally {
      await serviceHost.dispose();
      // The same active public handler remains harmless after its run stops.
      const deliveredBeforeStop = deliveredInvalidations;
      await coreEvents.emit('connections-invalidated-v1', {});
      await vi.waitFor(() => expect(deliveredInvalidations).toBe(deliveredBeforeStop + 1));
      await eventBinding.dispose();
      invocationController.abort(new Error('Discord fixture complete.'));
      await testkit.dispose();
    }

    expect(serviceDiagnostics).toEqual([]);
    expect(eventErrors).toEqual([]);
    expect(coreActionIds).toEqual(expect.arrayContaining([
      'provider/connections-list-v1',
      'provider/observation-ingest-v1',
    ]));
    expect(http.openWebSocket).toHaveBeenCalledWith(
      { url: 'wss://gateway.discord.gg/?v=10&encoding=json' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(socket.receive.mock.calls.length).toBeGreaterThanOrEqual(GATEWAY_FRAMES.length);
    expect(observationIngests).toHaveLength(2);
    expect(observationIngests[0]).toEqual({
      connectionId: 'connection-1',
      authorityEpoch: 7,
      entry: {
        observation: {
          kind: 'fullText',
          observation: expect.objectContaining({
            occurrenceId: `discord:message:${MESSAGE_ID}`,
            message: expect.objectContaining({
              text: 'please triage the failing deploy',
            }),
          }),
        },
        eventCandidate: {
          eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
          sourceInstanceId: `discord:application:${APPLICATION_ID}:channel:${CHANNEL_ID}`,
          sourceContractVersion: 1,
          payload: {
            v: 1,
            channelId: CHANNEL_ID,
            channelKind: 'shared',
            messageId: MESSAGE_ID,
            text: 'please triage the failing deploy',
            textTruncated: false,
            addressingEvidence: 'directIntegrationMention',
            contentProvenance: 'original',
            actorKind: 'human',
            actorPrincipalId: 'discord:user:555444333222111000',
          },
        },
      },
    });
    // The delivered result's own MESSAGE_CREATE reached Channels as a normal
    // observation, but the provider Event candidate owner dropped the
    // integration's own message, so the census can never freeze a second Event
    // obligation for it and no second admission can occur. No loop detector,
    // lineage counter, or delivery ledger participates: the single candidate
    // owner is the only place the loop closes.
    expect(observationIngests[1]).toMatchObject({
      connectionId: 'connection-1',
      entry: {
        observation: {
          kind: 'fullText',
          observation: {
            occurrenceId: `discord:message:${DELIVERED_MESSAGE_ID}`,
            actor: {
              principalId: `discord:application:${APPLICATION_ID}`,
              kind: 'integration',
              isIntegrationSelf: true,
            },
            message: expect.objectContaining({ text: DELIVERED_RESULT_TEXT }),
          },
        },
        eventCandidate: null,
      },
    });
  }, 30_000);
});
