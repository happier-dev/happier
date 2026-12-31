import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createDeferred, waitForTestEvent } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { fetchAndApplyMachines } from '@/sync/engine/machines/syncMachines';

const network = await installSessionOpsNetworkBoundary();
import { readFile } from 'node:fs/promises';
import * as React from 'react';
const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');

import type {
  BundledRealtimeProviderRuntimeHost,
} from '@/voice/registry/bundledConversationRuntimeContract';
import type { PluginApi, PluginClientApi } from '@happier-dev/plugin-sdk';
import type { PluginClientActionHandler } from '@happier-dev/plugin-sdk/actions';
import type { VoiceCredentialAccess } from '@happier-dev/plugin-sdk/voice';
import type {
  PluginVoiceAgentSessionRealtimeService,
  RealtimeVoiceProviderRuntime,
  VoiceRealtimeConnection,
} from '@happier-dev/plugin-sdk/voice/client';
import {
  MACHINE_PLAIN_DATA_KEY_MARKER} from '@happier-dev/protocol/machines/machineStoredContent';
import {
  DaemonPluginActionSchemasReadRequestSchema,
  DaemonPluginActionSchemasReadResponseSchema,
  PluginProjectedActionV2Schema,
  type PluginProjectedActionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
  createVoiceProviderRecipientContractFromCredentialsV1} from '@happier-dev/protocol/plugins/recipientContractV1';
import {
  PluginContributesV2Schema} from '@happier-dev/protocol/plugins/contributions/v2';
import {
  VoiceRealtimeJsonValueSchema,
  type VoiceRealtimeJsonValue} from '@happier-dev/protocol/voice/realtime/events';
import {
  type PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import {
  type PluginMachineExecutionOriginV1} from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import {
  computePluginUiArtifactFileSetSha256DigestV1,
} from '@happier-dev/protocol/plugins/ui';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';

const { createPluginReactNativeBundleCache } = await import("@/components/plugins/reactNative/bundleCache");
const { createPluginUiClientExecutableComposition, getInstalledPluginUiClientExecutableComposition, resolvePluginUiClientActionRegistration } = await import("@/components/plugins/reactNative/clientExecutableContributions");
import type { PluginUiClientExecutableActivation } from "@/components/plugins/reactNative/clientExecutableContributions";
const { EMPTY_PLUGIN_UI_PROJECTION } = await import("@/sync/domains/plugins/ui/projection");
import type { PluginUiProjectionModel } from "@/sync/domains/plugins/ui/projection";
const { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } = await import("@/sync/domains/plugins/ui/projectionUnion");
const { createCurrentUiContextVoiceToolPort } = await import("@/components/appShell/currentUiContext/currentUiContextVoiceToolPort");
const { createAppShellPluginUiInvocationHost } = await import("@/components/appShell/plugins/pluginUiInvocationHost");
import type { AppShellPluginUiActionExecute } from "@/components/appShell/plugins/pluginUiInvocationHost";
const { loadPluginReactNativeBundleExport } = await import("@/components/plugins/reactNative/loader");
import type { PluginReactNativeExecutableExport, PluginReactNativeLoaderBackend } from "@/components/plugins/reactNative/loader";
const { createPluginUiCommonJsLoaderBackend } = await import("@/components/plugins/reactNative/commonJsLoaderBackend");
const { createVoiceConversationController } = await import("@/voice/runtime/controller/VoiceConversationController");
const { createSdkHandleConnection, createWebRtcConnection, createWebSocketPcmConnection } = await import("@/voice/runtime/connection/VoiceRealtimeConnection");
const { createRealtimeToolBarrierForVoiceHandlers } = await import("@/voice/tools/defaultRealtimeToolBarrier");
const { createVoiceToolHandlers } = await import("@/voice/tools/handlers");
import type { VoiceAdapterController, VoiceSessionSnapshot } from '@/voice/session/types';
const { storage } = await import("@/sync/domains/state/storage");
const { voiceSettingsParse } = await import("@/sync/domains/settings/voiceSettings");
const { activate: activateOpenAiVoice } = await import("../../../../../packages/plugins/openai/src/ui/voice/runtime");
import type { PluginReactNativeBundleCacheIdentity } from '@/sync/domains/plugins/ui/reactNativeRuntime';
const { createVoiceClientRawCredentialAccess } = await import("@/voice/credentials/rawCredentialClient");
const { createSessionFixture } = await import("@/dev/testkit/fixtures/sessionFixtures");
const { createMachineFixture } = await import("@/dev/testkit/fixtures/machineFixtures");
const { createPlainArtifactHomeFixture } = await import("@/dev/testkit/harness/artifactStoreBoundary");
const { createConnectedPurposeCatalogHttpBoundary } = await import("@/dev/testkit/harness/connectedAccountCatalogBoundary");
const { captureLazyActionAccountContext } = await import("@/sync/ops/actions/actionAccountContext");
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
const { isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerRuntimeAvailability } = await import("@/sync/runtime/orchestration/appliedActiveServerRuntime");
const { createBundledConversationRuntimeHostLease } = await import("./bundledConversationRuntimeHost");
const { BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS } = await import("./generatedBundledVoiceEntries");

let preparationHome: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>>;
let preparationPurposes: ReturnType<typeof createConnectedPurposeCatalogHttpBoundary>;
beforeEach(async () => {
  network.resetRequests();
  await network.addHome('https://voice-preparation.example', 'artifact-account');
  network.setRpcResponder(async request => await mediatedCredentialMachineRpc(request));
  preparationPurposes = createConnectedPurposeCatalogHttpBoundary();
  const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  preparationHome = await createPlainArtifactHomeFixture('https://voice-preparation.example', { handleRequest: async (path, init) => createPlainMachineReadHttpResponseFixture(path, init) ??
    await preparationPurposes.handle(new URL(path, 'https://voice-preparation.example'), init)
      ?? (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` ? response(createPlainProjectAccountRowListFixture())
      : path === '/v1/machines' ? response([createPlainMachineRowFixture({ id: 'machine-1', accountId: 'artifact-account' })])
      : path === '/v2/account/settings' ? response({ version: 1, content: { t: 'plain', v: {} } })
      : path === PROMPT_LIBRARY_ROWS_ROUTE_V1 ? response({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: key === 'voice' ? { t: 'plain', v: { key, value: { v: 1, scope: { kind: 'voice' }, entries: [] } } } : null,
      })) }) : createEmptyAccountBootstrapHttpResponse(path, init)) });
  await preparationPurposes.hydrate({ serverId: preparationHome.home.id, accountId: 'artifact-account' });
  const machine = createMachineFixture({ activeAt: Date.now() });
  storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [preparationHome.home.id]: [machine] } });
  const context = await captureLazyActionAccountContext(preparationHome.home.id);
  try {
    await fetchAndApplyMachines({ credentials: context.credentials, expectedAccountMode: 'plain', encryption: null,
      machineDataKeys: new Map(), sourceServerId: preparationHome.home.id, throwOnError: true, replace: true,
      applyMachines: (machines, replace, rows) => storage.getState().applyMachines(machines, replace, {
        sourceServerId: preparationHome.home.id,
        activityUpdates: rows.map(({ id, active, activeAt }) => ({ id, active, activeAt })),
      }),
      onListComplete: () => storage.getState().markMachineListSettled(preparationHome.home.id),
    });
  } finally { context.dispose(); }
  await publishMachineInventoryForTest({ serverId: preparationHome.home.id, accountId: 'artifact-account' }, [
    createHydratedPlainMachineFixture({ id: 'machine-1', accountId: 'artifact-account', machine: { activeAt: Date.now() } }),
  ]);
});
// The person already accepted that a service outside Happier processes this
// Voice. The first-use question itself is proven with the hosted Voice gate.
beforeEach(() => storage.setState({ settings: { ...storage.getState().settings,
  voice: acceptHostedVoiceProcessing(storage.getState().settings.voice) } }));
afterEach(async () => { await preparationHome.dispose(); mediatedCredentialMachineRpc.mockReset(); });
afterAll(() => network.dispose());

const { bindVoiceProviderSettingsActions, bindVoiceProviderSettingsOperations, createExternalProtocol, createExternalVoiceProviderActivationScope: createProductionExternalVoiceProviderActivationScope, createExternalVoiceProviderRuntimeContribution } = await import("./externalVoiceProviderActivation");
const { createExternalVoiceProviderActivationScope } = await import("./externalVoiceProviderActivation.testkit");
const { getExternalVoiceProviderRegistration } = await import("./externalVoiceProviderRegistrations");
const { createExternalVoiceProviderSettingsDescriptor, projectExternalVoiceProviderSettings } = await import("../settings/externalProviderSettings");

const mediatedCredentialMachineRpc = vi.fn();
// Synthetic daemon replies enter only through the canonical Socket.IO boundary;
// saved-Home admission, Account authority, RPC framing and strict readers stay real.

function provideClientActionSchemas(action: PluginProjectedActionV2): void {
  const previousImplementation = mediatedCredentialMachineRpc.getMockImplementation();
  // These fixtures register raw handlers without an input contract; the daemon
  // answers their canonical empty JSON schema at the real per-Action RPC seam.
  const response = DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, inputSchema: {} });
  mediatedCredentialMachineRpc.mockImplementation(async (request: Readonly<{
    method?: string;
    payload?: unknown;
  }>) => {
    if (request.method !== RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
      return previousImplementation?.(request);
    }
    const payload = DaemonPluginActionSchemasReadRequestSchema.parse(request.payload);
    return payload.qualifiedActionId === `${action.pluginId}/${action.id}`
      && payload.expectedOccurrenceId === action.occurrenceId
      ? response
      : DaemonPluginActionSchemasReadResponseSchema.parse({
          ok: false, code: 'plugin_action_schemas_unavailable',
        });
  });
  onTestFinished(() => {
    mediatedCredentialMachineRpc.mockImplementation(previousImplementation ?? (() => undefined));
  });
}

const providerId = 'acme.synthetic-voice/conversation';
const parsedDeclaration = PluginContributesV2Schema.parse({ voiceProviders: [{
  id: 'conversation', title: 'Synthetic Conversation', kind: 'conversation',
  roles: ['conversation_stt', 'conversation_tts', 'realtime_conversation', 'turn_control'],
  platforms: ['web'],
  capabilities: {
    turn: { cancelResponse: true, bargeIn: false },
  },
  credentials: {
    slot: {
      id: 'api_key',
      purpose: 'voice.client-auth',
      title: 'Synthetic credential',
    },
    requirement: { kind: 'always' },
    sources: [{
      kind: 'savedSecret',
      secretKinds: ['apiKey'],
      operationProjections: [{
        kind: 'recipientCredential',
        operation: 'client-auth',
        phase: 'prepare',
        format: 'bearer',
      }],
    }],
    hostMediated: { operations: [{
      id: 'client-auth',
      purpose: 'voice.client-auth',
      credentialSlotId: 'api_key',
      effect: 'read',
      request: {
        origin: 'https://voice.example.test',
        pathTemplate: '/v1/session',
        queryTemplate: [],
        headerTemplate: [],
        bodyTemplate: { kind: 'none' },
        method: 'POST',
        credential: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
        redirect: 'error',
        maxBodyBytes: 0,
        contentTypes: [],
      },
      parameters: {
        schema: { type: 'object', properties: {}, additionalProperties: false },
        mapping: [],
      },
      response: { maxBytes: 64 * 1024, contentTypes: ['application/json'] },
    }] },
  },
  client: { artifactId: 'voice-runtime-web', exportName: 'activate' },
}] }).voiceProviders[0]!;
if (parsedDeclaration.kind !== 'conversation') throw new Error('expected conversation declaration');
const declaration = parsedDeclaration;

const CLIENT_ACTION_LOCAL_ID = 'open-client-destination';
const CLIENT_ACTION_GENERATION = 12;
const CLIENT_ACTION_TARGET = Object.freeze({
  artifactId: 'voice-client-action-bundle',
  exportName: 'activate',
  platform: 'web' as const,
});
const CLIENT_ACTION_ORIGIN = Object.freeze({
  serverIdentityId: 'srv_external_voice_client_action',
  materializationRef: Object.freeze({
    pluginId: 'acme.synthetic-voice',
    machineId: 'machine-1',
    materializationId: 'materialization-client-action',
  }),
}) satisfies PluginMachineExecutionOriginV1;

const canonicalSessionMetadata = createSessionFixture().metadata;
if (!canonicalSessionMetadata) throw new Error('Expected canonical Session fixture metadata');
const fixtureSessionMetadata = { path: canonicalSessionMetadata.path, host: canonicalSessionMetadata.host };

function createClientActionFixture(handler: PluginClientActionHandler) {
  const declaration = {
    id: CLIENT_ACTION_LOCAL_ID,
    title: 'Open client destination',
    scopes: ['global'],
    surfaces: ['ui', 'voice'],
    placementBindings: ['detailsPanel'],
    execution: {
      target: 'client' as const,
      client: {
        artifactId: CLIENT_ACTION_TARGET.artifactId,
                exportName: CLIENT_ACTION_TARGET.exportName,
      },
      platforms: [CLIENT_ACTION_TARGET.platform],
    },
    dangerLevel: 'safe' as const,
  };
  const action = PluginProjectedActionV2Schema.parse({
    ...declaration,
    pluginId: CLIENT_ACTION_ORIGIN.materializationRef.pluginId,
    occurrenceId: 'acme-synthetic-voice-client-action-occurrence-12',
    executionOrigin: CLIENT_ACTION_ORIGIN,
    available: true,
    authorization: {
      generation: {
        targetGeneration: 'acme-synthetic-voice-client-action-occurrence-12',
        desiredGeneration: 'acme-synthetic-voice-client-action-occurrence-12',
        appliedGeneration: 'acme-synthetic-voice-client-action-occurrence-12',
      },
      resourceSelections: [],
      scopedGrants: [],
      serviceAvailability: [],
      operatingSystemAuthorization: [],
    },
  });
  const identity: PluginReactNativeBundleCacheIdentity = Object.freeze({
    pluginId: CLIENT_ACTION_ORIGIN.materializationRef.pluginId,
    contributionId: CLIENT_ACTION_LOCAL_ID,
    artifactId: CLIENT_ACTION_TARGET.artifactId,
    artifactDigest: 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
    platform: CLIENT_ACTION_TARGET.platform,
  });
  const cache = createPluginReactNativeBundleCache();
  cache.putInstalledArtifact({
    identity,
    bytes: new Uint8Array([47, 47, 32, 99, 108, 105, 101, 110, 116]),
    format: 'plainJs',
  });
  const activate = vi.fn((api: PluginClientApi) => {
    api.actions.register(CLIENT_ACTION_LOCAL_ID, handler);
  });
  const backend: PluginReactNativeLoaderBackend = Object.freeze({
    backendId: 'commonJs',
    available: true,
    loadInstalledBundle: vi.fn(async () => activate as PluginReactNativeExecutableExport),
  });
  return Object.freeze({
    action,
    activate,
    activation: Object.freeze({
      pluginId: CLIENT_ACTION_ORIGIN.materializationRef.pluginId,
      occurrenceId: action.occurrenceId,
      pluginVersion: '1.2.3',
      hostUiApiRange: '^1.0.0',
      contributes: PluginContributesV2Schema.parse({ actions: [declaration] }),
      target: CLIENT_ACTION_TARGET,
      executionOrigin: CLIENT_ACTION_ORIGIN,
      projectionGeneration: CLIENT_ACTION_GENERATION,
      cache,
      identity,
      moduleReference: {
        exportName: CLIENT_ACTION_TARGET.exportName,
      },
      backend,
      authority: {
        serverId: preparationHome.home.id,
        machineId: 'machine-1',
      },
      isCurrent: () => true,
    }),
    composition: getInstalledPluginUiClientExecutableComposition(),
    resolve(identityToResolve: PluginContributionIdentityV1): PluginProjectedActionV2 | null {
      return identityToResolve.pluginId === action.pluginId && identityToResolve.localId === action.id
        ? action
        : null;
    },
  });
}

function createHostFixture(input: Readonly<{
  transcriptEvents: unknown[];
  lifecycleEvents: string[];
  ensureMicActive?: () => Promise<void>;
  createWebSocketPcmMedia?: BundledRealtimeProviderRuntimeHost['createWebSocketPcmMedia'];
  createSdkHandleConnection?: BundledRealtimeProviderRuntimeHost['createSdkHandleConnection'];
  getRealtimeClientToolDefinitions?: BundledRealtimeProviderRuntimeHost['getRealtimeClientToolDefinitions'];
  currentUiContext?: NonNullable<Parameters<typeof createVoiceToolHandlers>[0]['currentUiContext']>;
  selectedProviderId?: string;
  assistantLanguage?: string;
  shareSessionSummary?: boolean;
  welcome?: Readonly<{ enabled: boolean; mode: 'immediate' | 'on_first_turn'; templateId: string | null }>;
  voiceHooks?: BundledRealtimeProviderRuntimeHost['voiceHooks'];
  readProviderConfig?: () => unknown;
  readProviderConversationState?: BundledRealtimeProviderRuntimeHost['readProviderConversationState'];
  writeProviderConversationState?: BundledRealtimeProviderRuntimeHost['writeProviderConversationState'];
  resolveProviderConversationAccountLifetime?: BundledRealtimeProviderRuntimeHost['resolveProviderConversationAccountLifetime'];
}>): BundledRealtimeProviderRuntimeHost {
  const selectedProviderId = input.selectedProviderId ?? providerId;
  let snapshot: VoiceSessionSnapshot = Object.freeze({
    adapterId: null,
    sessionId: null,
    status: 'disconnected',
    mode: 'idle',
    canStop: false,
  });
  const setSnapshot = (next: VoiceSessionSnapshot) => { snapshot = Object.freeze(next); };
  const host = {
    globalVoiceSessionId: 'voice-global',
    runCurrentGenerationEffect(callback: () => void): boolean {
      callback();
      return true;
    },
    getPlatform: () => 'web' as const,
    getRealtimeClientToolDefinitions: input.getRealtimeClientToolDefinitions ?? (() => []),
    getSettings: () => ({ voice: {
      providerId: selectedProviderId,
      ...(input.assistantLanguage ? { assistantLanguage: input.assistantLanguage } : {}),
      ...(input.welcome ? { welcome: input.welcome } : {}),
      ...(input.shareSessionSummary === undefined ? {} : { privacy: { shareSessionSummary: input.shareSessionSummary } }),
      providers: { [selectedProviderId]: {
        schemaVersion: 1,
        config: input.readProviderConfig?.() ?? { mode: 'default' },
      } },
    } }),
    projectVoiceSettings: () => ({
      providerId: selectedProviderId,
      providerConfig: input.readProviderConfig?.() ?? { mode: 'default' },
    }),
    machine: {
      transitionToAcquiringMic: () => { input.lifecycleEvents.push('acquiring-mic'); },
      transitionToConnecting: (controlSessionId: string, adapterId: string) => {
        input.lifecycleEvents.push('connecting');
        setSnapshot({ adapterId, sessionId: controlSessionId, status: 'connecting', mode: 'idle', canStop: true });
      },
      setReconnecting: () => {},
      transitionToConnected: (controlSessionId: string, adapterId: string) => {
        input.lifecycleEvents.push('connected');
        setSnapshot({ adapterId, sessionId: controlSessionId, status: 'connected', mode: 'listening', canStop: true });
      },
      transitionToSpeaking: () => {},
      transitionToEnding: () => { input.lifecycleEvents.push('ending'); },
      transitionToDisconnected: () => {
        input.lifecycleEvents.push('disconnected');
        setSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
      },
      setError: () => { input.lifecycleEvents.push('error'); },
      setMuted: () => {},
      getSnapshot: () => snapshot,
      projectSnapshot: () => snapshot,
      subscribe: () => () => {},
    },
    createConversationController: createVoiceConversationController,
    createMicSession: () => ({
      ensureActive: input.ensureMicActive ?? (async () => {}),
      setMuted: () => {},
      isMuted: () => false,
      teardown: async () => {},
      getStream: () => null,
    }),
    createWebRtcConnection,
    // The packed fixture declares `experimental_agent_session_realtime`
    // execution, so the host must be able to hand its leaf an Agent realtime
    // execution authority. The service itself is a session-RPC boundary.
    createAgentSessionRealtimeService: async (): Promise<PluginVoiceAgentSessionRealtimeService> => Object.freeze({
      inspect: async () => Object.freeze({
        status: 'available' as const,
        transport: 'webrtc' as const,
      }),
      start: async () => Object.freeze({
        status: 'started' as const,
        transport: Object.freeze({ kind: 'webrtc' as const, answerSdp: 'v=0\r\na=answer\r\n' }),
        handle: {
          stop: async () => ({ status: 'stopped' as const }),
          watch: () => ({ dispose: () => {}, [Symbol.dispose]: () => {} }),
          dispose: () => {},
          [Symbol.dispose]: () => {},
        },
      }),
    }),
    createSdkHandleConnection: input.createSdkHandleConnection ?? createSdkHandleConnection,
    createWebSocketPcmConnection,
    createWebSocketPcmMedia: input.createWebSocketPcmMedia ?? (() => {
      throw new Error('unexpected_pcm_media_creation');
    }),
    ensureBound: async () => {},
    resolveAgentRealtimeVoiceConversationBinding: async ({ controlSessionId, requestedTargetSessionAddress }) => ({
      conversationSessionAddress: { serverId: 'server-a', sessionId: controlSessionId },
      transcriptMode: 'native_session' as const,
      targetSessionAddress: requestedTargetSessionAddress,
    }),
    resolveConversationSessionId: () => 'conversation-session-1',
    resolveProviderConversationAccountLifetime: input.resolveProviderConversationAccountLifetime ?? (() => ({
      scope: { serverId: 'server-a', accountId: 'account-a' },
      isCurrent: () => true,
      onRetire: () => ({ dispose() {} }),
    })),
    readProviderConversationState: input.readProviderConversationState ?? (async () => null),
    writeProviderConversationState: input.writeProviderConversationState ?? (async () => {}),
    acquireDirectMediaConversation: ({ controlSessionId }) => ({
      conversationSessionId: controlSessionId,
    }),
    releaseDirectMediaConversation: () => {},
    applyTargetSelection: async () => {},
    acquireAudioMode: async () => ({ release: async () => {} }),
    openLevelWriter: () => ({ write: () => {}, reset: () => {}, close: () => {} }),
    projectTranscript: ({ event }: Readonly<{ event: unknown }>) => {
      input.transcriptEvents.push(event);
      return null;
    },
    admitTranscriptPersistenceEvent: () => null,
    commitAdmittedTranscriptPersistenceEvent: () => null,
    releaseAdmittedTranscriptPersistenceEvent: () => false,
    settleTranscriptPersistence: async () => {},
    beginTranscriptAttempt: () => ({
      epoch: 1,
      attemptIdentity: 'attempt-1',
    }),
    presentHostedLeaseNotice: vi.fn(),
    presentAttemptDiagnostic: () => {},
    clearAttemptStatus: () => {},
    createToolBarrier: (barrierInput) => createRealtimeToolBarrierForVoiceHandlers({
      handlers: {
        ...(input.currentUiContext
          ? createVoiceToolHandlers({
              resolveSessionId: barrierInput.resolveSessionId,
              currentUiContext: input.currentUiContext,
            })
          : {}),
        listMachines: async () => JSON.stringify({
          ok: true,
          machineId: 'machine-visible',
          title: 'private session summary',
          locationLabel: '/Users/alice/private-repo',
        }),
      },
      readRedactionPrefs: () => ({
        shareFilePaths: false,
        shareSessionSummary: false,
        sharePermissionRequests: false,
          shareDeviceInventory: true,
          shareRecentMessages: true,
        }),
      submitResults: barrierInput.submitResults,
      continueResponse: barrierInput.continueResponse,
    }),
    voiceHooks: input.voiceHooks ?? { onStarted: () => '', onStopped: () => {} },
    createMachineError: ({ kind, reason }) => ({
      kind,
      reason,
      phase: 'runtime' as const,
      retryPolicy: 'never' as const,
      recoveryAction: 'none' as const,
      presentation: 'error' as const,
      recoverable: false,
    }),
  } satisfies BundledRealtimeProviderRuntimeHost;
  return Object.freeze(host);
}

function startAdapterAtKnownSession(
  adapter: Pick<VoiceAdapterController, 'start'>,
  sessionId: string,
): Promise<void> {
  const previousSession = storage.getState().sessions[sessionId];
  storage.setState((current) => ({
    ...current,
    sessions: {
      ...current.sessions,
      [sessionId]: createSessionFixture({ id: sessionId, serverId: preparationHome.home.id }),
    } as never,
  }));
  onTestFinished(() => {
    storage.setState((current) => {
      const sessions = { ...current.sessions };
      if (previousSession !== undefined) sessions[sessionId] = previousSession;
      else delete sessions[sessionId];
      return { ...current, sessions } as never;
    });
  });
  return adapter.start({
    sessionId,
    requestedTargetSessionAddress: { serverId: preparationHome.home.id, sessionId },
  });
}

describe('external Voice provider host composition', () => {
  it('retires retained settings raw credentials when their host invocation settles or aborts', async () => {
    const clientInvoke = vi.fn(async () => Object.freeze({
      ok: true,
      materialization: Object.freeze({
        kind: 'httpHeaders' as const,
        headers: Object.freeze({ authorization: 'Bearer retained' }),
      }),
      credentialRevision: null,
    }));
    const retained: NonNullable<VoiceCredentialAccess<'settings'>['raw']>[] = [];
    const invocationSignals: AbortSignal[] = [];
    const settingsOperations = bindVoiceProviderSettingsOperations({
      operations: Object.freeze({
        async listCatalog(input): Promise<readonly VoiceRealtimeJsonValue[]> {
          if (!input.credentials.raw) throw new Error('expected raw credentials');
          retained.push(input.credentials.raw);
          if (retained.length === 2) {
            await new Promise<never>((_resolve, reject) => {
              const rejectAbort = () => reject(Object.assign(new Error('settings cancelled'), {
                name: 'AbortError',
              }));
              if (input.signal.aborted) rejectAbort();
              else input.signal.addEventListener('abort', rejectAbort, { once: true });
            });
          }
          return [];
        },
      }),
      createCredentials: (signal) => {
        invocationSignals.push(signal);
        return Object.freeze({
          phase: 'settings' as const,
          mediated: null,
          raw: createVoiceClientRawCredentialAccess({
            identity: Object.freeze({
              pluginId: 'acme.synthetic-voice',
              contributionId: 'conversation',
              artifactId: declaration.client.artifactId,
              artifactDigest: `sha256:${'b'.repeat(64)}`,
              platform: 'web' as const,
            }),
            phase: 'settings',
            isCurrent: () => true,
            isInvocationCurrent: () => true,
            client: { invoke: clientInvoke },
            signal,
          }),
        });
      },
      isCurrent: () => true,
    });
    const rawRequest = Object.freeze({
      kind: 'httpHeaders' as const,
      origin: 'https://voice.example.test',
      headerNames: Object.freeze(['authorization']),
    });

    await expect(settingsOperations.listCatalog?.({
      catalog: 'voices',
      providerConfig: Object.freeze({}),
      signal: new AbortController().signal,
    })).resolves.toEqual([]);
    expect(invocationSignals[0]?.aborted).toBe(true);
    await expect(retained[0]!.materialize(rawRequest)).rejects.toMatchObject({
      code: 'plugin_voice_credential_access_unavailable',
    });
    expect(clientInvoke).not.toHaveBeenCalled();

    const caller = new AbortController();
    const cancelled = settingsOperations.listCatalog?.({
      catalog: 'voices',
      providerConfig: Object.freeze({}),
      signal: caller.signal,
    });
    await Promise.resolve();
    caller.abort();
    await expect(cancelled).rejects.toHaveProperty('name', 'AbortError');
    expect(invocationSignals[1]?.aborted).toBe(true);
    await expect(retained[1]!.materialize(rawRequest)).rejects.toMatchObject({
      code: 'plugin_voice_credential_access_unavailable',
    });
    expect(clientInvoke).not.toHaveBeenCalled();
  });

  it('waits for cold credential source resolution before invoking the provider or capturing raw access', async () => {
    const { resetConnectedAccountCatalogSnapshotsForTests } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
    resetConnectedAccountCatalogSnapshotsForTests();
    const started = createDeferred<void>();
    const release = createDeferred<void>();
    const handle = preparationPurposes.handle.bind(preparationPurposes);
    const boundary = vi.spyOn(preparationPurposes, 'handle').mockImplementation(async (...args) => {
      started.resolve();
      await release.promise;
      return await handle(...args);
    });
    onTestFinished(() => { release.resolve(); boundary.mockRestore(); });
    let rawCaptured = false;
    const protocol = createExternalProtocol(createHostFixture({ transcriptEvents: [], lifecycleEvents: [] }),
      providerId, 'web', declaration, {
        async prepare() { return { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } }; },
        decodeControl: () => [], encodeTurnControl: () => null,
      }, undefined, undefined, () => { rawCaptured = true; return null; });
    let settled = false;
    const admission = protocol.prepare({ controlSessionId: 'cold-credential', attemptId: 1, reason: 'initial',
      request: {}, signal: new AbortController().signal }).then(value => ({ value }), error => ({ error }))
      .finally(() => { settled = true; });
    await Promise.race([started.promise, admission]);
    const capturedBeforeResolution = rawCaptured;
    const settledBeforeResolution = settled;
    release.resolve();
    expect(await admission).toMatchObject({ value: { kind: 'prepared' } });
    expect(settledBeforeResolution).toBe(false);
    expect(capturedBeforeResolution).toBe(false);
    expect(rawCaptured).toBe(true);
  });

  it('retires retained prepare and connection raw credentials when each host leaf returns', async () => {
    const invocationSignals: { prepare: AbortSignal | null; connection: AbortSignal | null } = {
      prepare: null,
      connection: null,
    };
    let prepareRaw: VoiceCredentialAccess<'prepare'>['raw'] = null;
    let connectionRaw: VoiceCredentialAccess<'connection'>['raw'] = null;
    const createInvocationRawCredentials = (
      phase: 'prepare' | 'connection',
      signal: AbortSignal,
    ) => {
      invocationSignals[phase] = signal;
      return Object.freeze({
        async materialize() {
          if (signal.aborted) {
            throw Object.assign(new Error('raw credential access unavailable'), {
              code: 'plugin_voice_credential_access_unavailable',
            });
          }
          return Object.freeze({
            kind: 'httpHeaders' as const,
            headers: Object.freeze({ authorization: 'Bearer live' }),
          });
        },
      });
    };
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({ transcriptEvents: [], lifecycleEvents: [] }),
      platform: 'web',
      providerId,
      declaration,
      createInvocationRawCredentials,
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare(input) {
            prepareRaw = input.credentials.raw;
            return { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } };
          },
          decodeControl: () => [],
          encodeTurnControl: () => null,
        },
        async createConnection(input) {
          connectionRaw = input.credentials.raw;
          return {
            kind: 'sdk_handle' as const,
            async connect() {},
            async sendControl() {},
            controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
            transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
            async close() {},
            state: () => 'closed' as const,
            currentProviderSessionId: () => null,
            playbackCursorMs: () => null,
            beginOutputInterruptionCandidate: () => 'unsupported' as const,
            resolveOutputInterruptionCandidate() {},
          };
        },
        encodeToolResults: () => [],
        encodeToolContinuation: () => null,
        encodeContextUpdate: () => [],
        encodeTextTurn: () => [],
        microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    });
    const rawRequest = Object.freeze({
      kind: 'httpHeaders' as const,
      origin: 'https://voice.example.test',
      headerNames: Object.freeze(['authorization']),
    });

    try {
      await startAdapterAtKnownSession(runtime.adapter, 'raw-invocation-lifetime');

      expect(invocationSignals.prepare?.aborted).toBe(true);
      expect(invocationSignals.connection?.aborted).toBe(true);
      await expect(prepareRaw!.materialize(rawRequest)).rejects.toMatchObject({
        code: 'plugin_voice_credential_access_unavailable',
      });
      await expect(connectionRaw!.materialize(rawRequest)).rejects.toMatchObject({
        code: 'plugin_voice_credential_access_unavailable',
      });
    } finally {
      await runtime.dispose();
    }
  });

  it('preserves large valid catalogs and sanitizes preview URLs in provider settings operations', async () => {
    const previewUrl = `https://cdn.example.test/preview?selection=${'a'.repeat(16_385)}`;
    const catalog = Array.from({ length: 1_001 }, (_, index) => Object.freeze({
      id: String(index), description: 'voice'.repeat(220), ...(index === 0 ? { previewUrl } : {}),
    }));
    const largeCatalog = bindVoiceProviderSettingsOperations({
      operations: Object.freeze({
        async listCatalog(): Promise<readonly VoiceRealtimeJsonValue[]> {
          return catalog;
        },
      }),
      createCredentials: (signal) => Object.freeze({
        phase: 'settings' as const,
        mediated: Object.freeze({
          request: vi.fn(async () => {
            signal.throwIfAborted();
            throw new Error('unexpected_account_request');
          }),
        }),
        raw: null,
      }),
      isCurrent: () => true,
    });
    await expect(largeCatalog.listCatalog!({
      catalog: 'voices',
      providerConfig: Object.freeze({ mode: 'default' }),
      signal: new AbortController().signal,
    })).resolves.toEqual(catalog);

    const maliciousPreviewCatalog = bindVoiceProviderSettingsOperations({
      operations: Object.freeze({
        async listCatalog(): Promise<readonly VoiceRealtimeJsonValue[]> {
          return Object.freeze([
            { id: 'file', name: 'File', previewUrl: 'file:///tmp/secret.wav' },
            { id: 'custom', name: 'Custom', metadata: { previewUrl: 'voice-preview://track' } },
            { id: 'credentials', name: 'Credentials', metadata: { previewUrl: 'https://user:pass@example.test/a.mp3' } },
            { id: 'safe', name: 'Safe', metadata: { previewUrl: 'https://cdn.example.test/a.mp3' } },
          ].map((item) => VoiceRealtimeJsonValueSchema.parse(item)));
        },
      }),
      createCredentials: () => Object.freeze({
        phase: 'settings' as const,
        mediated: Object.freeze({
          request: vi.fn(async () => {
            throw new Error('unexpected_account_request');
          }),
        }),
        raw: null,
      }),
      isCurrent: () => true,
    });
    await expect(maliciousPreviewCatalog.listCatalog!({
      catalog: 'voices',
      providerConfig: Object.freeze({ mode: 'default' }),
      signal: new AbortController().signal,
    })).resolves.toEqual([
      { id: 'file', name: 'File' },
      { id: 'custom', name: 'Custom', metadata: {} },
      { id: 'credentials', name: 'Credentials', metadata: {} },
      { id: 'safe', name: 'Safe', metadata: { previewUrl: 'https://cdn.example.test/a.mp3' } },
    ]);
  });

  it('composes the admitted standalone attempt policy through the real OpenAI mint boundary', async () => {
    const previous = storage.getState();
    const home = await createPlainArtifactHomeFixture('https://voice-policy-home.example', { handleRequest: async path => {
      const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (path === '/v2/account/settings') return response({ version: 1, content: { t: 'plain', v: {} } });
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return response({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
        content: key === 'voice' ? { t: 'plain', v: { key, value: { v: 1, scope: { kind: 'voice' }, entries: [] } } } : null })) });
      return null;
    } });
    onTestFinished(() => home.dispose());
    const account = await captureLazyActionAccountContext(home.home.id);
    onTestFinished(() => account.dispose());
    await account.createArtifactDocument({ artifactId: 'voice-policy-doc', header: { v: 1, kind: 'prompt_doc.v2', title: 'Voice policy' },
      body: JSON.stringify({ v: 1, markdown: 'Use the project terminology.', createdAtMs: 1, updatedAtMs: 1 }) });
    storage.setState({
      settings: {
        ...previous.settings,
        voice: voiceSettingsParse({ providerId, assistantLanguage: 'fr-FR', welcome: { enabled: true, mode: 'on_first_turn' }, privacy: { hostedProcessingAcceptedV1: true } }),
      },
      sessions: { ...previous.sessions, 'bound-policy': createSessionFixture({ id: 'bound-policy', serverId: home.home.id,
        metadata: { ...fixtureSessionMetadata, work: { memoryEnabled: false, promptStack: [{ id: 'voice-policy', ref: { kind: 'doc', artifactId: 'voice-policy-doc' },
          enabled: true, placement: 'system_append' }], sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Stay conversational.' } } } }),
      },
    });
    const register = vi.fn();
    activateOpenAiVoice({ voiceProviders: { register } });
    const leaf = register.mock.calls[0]![1] as RealtimeVoiceProviderRuntime;
    const request = vi.fn(async (_input: Parameters<NonNullable<VoiceCredentialAccess<'prepare'>['mediated']>['request']>[0]) => ({
      status: 200, finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify({ value: 'ephemeral', expires_at: Math.floor(Date.now() / 1_000) + 60,
        session: { type: 'realtime', object: 'realtime.session', id: 'sess_policy', model: 'gpt-realtime' },
      })),
    }));
    const fixture = createHostFixture({
      transcriptEvents: [], lifecycleEvents: [],
      readProviderConfig: () => ({ model: { kind: 'pinned', id: 'gpt-realtime' }, voice: 'marin',
        instructions: 'Keep responses practical.', turnDetection: 'server_vad', inputTranscriptionModel: null }),
      getRealtimeClientToolDefinitions: () => [{
        name: 'readCurrentUiContext', description: 'Read current UI', parameters: {}, execute: async () => null,
      }],
    });
    const protocol = createExternalProtocol({ ...fixture, getSettings: () => storage.getState().settings },
      providerId, 'web', declaration, leaf.protocol, () => ({ request }));
    await expect(protocol.prepare({ controlSessionId: 'voice-policy', attemptId: 1, reason: 'initial',
      request: { requestedTargetSessionAddress: { serverId: home.home.id, sessionId: 'bound-policy' } }, signal: new AbortController().signal })).resolves.toMatchObject({ kind: 'prepared' });
    const parameters = request.mock.calls[0]![0].parameters as { body: { session: { instructions: string } } };
    const instructions = parameters.body.session.instructions;
    // Tools travel as structured tool definitions, never as repeated prose.
    expect(instructions).not.toContain('readCurrentUiContext');
    expect(instructions).not.toContain('sendSessionMessage');
    expect(instructions).not.toContain('searchActionSpecs');
    expect(instructions).toContain('fr-FR');
    expect(instructions).toContain('On your first reply');
    expect(instructions).toContain('Use the project terminology.');
    expect(instructions).toContain('Stay conversational.');
    expect(instructions).not.toContain('role_id=');
    expect(instructions.match(/Use the project terminology\./g)).toHaveLength(1);
    expect(instructions).toContain('Keep responses practical.');
    expect(instructions).not.toContain('If the user asks what you remember from earlier conversations or decisions');
    await account.updateArtifactDocument({ artifactId: 'voice-policy-doc', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { v: 1, kind: 'prompt_doc.v2', title: 'Voice policy' },
      body: JSON.stringify({ v: 1, markdown: 'Use the edited terminology.', createdAtMs: 1, updatedAtMs: 2 }) });
    await expect(protocol.prepare({ controlSessionId: 'voice-policy', attemptId: 1, reason: 'reconnect',
      request: { requestedTargetSessionAddress: { serverId: home.home.id, sessionId: 'bound-policy' } }, signal: new AbortController().signal })).resolves.toMatchObject({ kind: 'prepared' });
    // This provider reconnects with the accepted short-lived credential; a new
    // Start is its next supported instruction-mint boundary.
    expect(request.mock.calls).toHaveLength(1);
    await expect(protocol.prepare({ controlSessionId: 'voice-policy', attemptId: 2, reason: 'initial',
      request: { requestedTargetSessionAddress: { serverId: home.home.id, sessionId: 'bound-policy' } }, signal: new AbortController().signal })).resolves.toMatchObject({ kind: 'prepared' });
    const restarted = request.mock.calls[1]![0].parameters as { body: { session: { instructions: string } } };
    expect(restarted.body.session.instructions).toContain('Use the edited terminology.');
    expect(restarted.body.session.instructions).not.toContain('Use the project terminology.');
    storage.setState({ sessions: { ...storage.getState().sessions,
      'bound-policy': createSessionFixture({ id: 'bound-policy', serverId: home.home.id, metadata: { ...fixtureSessionMetadata, work: {
        promptStack: [{ id: 'required', ref: { kind: 'doc', artifactId: 'missing' }, enabled: true, required: true, placement: 'system_append' }],
      } } }),
    } });
    await expect(protocol.prepare({ controlSessionId: 'voice-policy', attemptId: 3, reason: 'initial',
      request: { requestedTargetSessionAddress: { serverId: home.home.id, sessionId: 'bound-policy' } }, signal: new AbortController().signal })).rejects.toMatchObject({ status: 'attachment_unavailable', reason: 'not_found' });
    expect(request.mock.calls).toHaveLength(2);
    storage.setState({ sessions: { ...storage.getState().sessions,
      'bound-policy': createSessionFixture({ id: 'bound-policy', serverId: home.home.id, metadata: { ...fixtureSessionMetadata, work: {
        promptStack: [{ id: 'required', ref: { kind: 'doc', artifactId: 'voice-policy-doc' }, enabled: true, placement: 'system_append' }],
      } } }),
    } });
    await expect(protocol.prepare({ controlSessionId: 'voice-policy', attemptId: 3, reason: 'initial',
      request: { requestedTargetSessionAddress: { serverId: home.home.id, sessionId: 'bound-policy' } }, signal: new AbortController().signal })).resolves.toMatchObject({ kind: 'prepared' });
    expect(request.mock.calls).toHaveLength(3);
  });

  it.each([true, false])('applies the bound voice and general greeting (share summary: %s)', async shareSessionSummary => {
    const entry = BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS.find(entry => entry.pluginId === 'happier.voice.openai' && entry.declaration.kind === 'conversation');
    if (!entry || entry.declaration.kind !== 'conversation') throw new Error('Missing OpenAI declaration');
    const settings = createExternalVoiceProviderSettingsDescriptor(entry.declaration.settings);
    const preference = { providerContributionId: entry.providerId, settingFieldPath: 'voice', value: 'my-custom-voice' };
    const account = await captureLazyActionAccountContext(preparationHome.home.id);
    try {
      await account.createArtifactDocument({ artifactId: 'bound-instructions', header: { v: 1, kind: 'prompt_doc.v2', title: 'Bound instructions' },
        body: JSON.stringify({ v: 1, markdown: 'Speak from the bound Session', createdAtMs: 1, updatedAtMs: 1 }) });
    } finally { account.dispose(); }
    const previousSessions = storage.getState().sessions;
    onTestFinished(() => storage.setState({ sessions: previousSessions }));
    storage.setState({ sessions: { ...previousSessions,
      bound: createSessionFixture({ id: 'bound', serverId: preparationHome.home.id, metadata: { ...fixtureSessionMetadata, summary: { text: 'Bound Session', updatedAt: 1 }, work: { voicePreference: preference,
        promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', artifactId: 'bound-instructions' }, enabled: true, placement: 'system_append' }] } } }),
      visible: createSessionFixture({ id: 'visible', serverId: preparationHome.home.id, metadata: { ...fixtureSessionMetadata, summary: { text: 'Wrong visible Session', updatedAt: 1 }, work: { voicePreference: { ...preference, value: 'wrong-visible-voice' } } } }),
    } });
    const configs: unknown[] = [];
    let attemptPolicy: unknown;
    const protocol = createExternalProtocol(createHostFixture({ transcriptEvents: [], lifecycleEvents: [],
      selectedProviderId: entry.providerId, readProviderConfig: () => settings.defaultConfig,
      assistantLanguage: 'en', shareSessionSummary, welcome: { enabled: true, mode: 'immediate', templateId: null },
    }), entry.providerId, 'web', entry.declaration, {
      preflight: async input => { configs.push(input.providerConfig); return { kind: 'ready' }; },
      prepare: async input => { configs.push(input.providerConfig); attemptPolicy = input.attemptPolicy; return { kind: 'prepared', session: { config: {}, safeMetadata: null } }; },
      decodeControl: () => [], encodeTurnControl: () => null,
    });
    const input = { controlSessionId: 'control', attemptId: 81, signal: new AbortController().signal,
      request: { requestedTargetSessionAddress: { serverId: preparationHome.home.id, sessionId: 'bound' } } } as const;
    expect(await protocol.preflight?.(input)).toMatchObject({ kind: 'ready' });
    const prepared = await protocol.prepare({ ...input, reason: 'initial' });
    expect(configs[0]).toEqual({ ...settings.defaultConfig, voice: 'my-custom-voice' });
    expect(configs[1]).toBe(configs[0]);
    expect(prepared).toMatchObject({ kind: 'prepared', inUseVoice: { ...preference, displayName: expect.any(String) } });
    expect(prepared).toHaveProperty('preparedInstructionsFor', { serverId: preparationHome.home.id, sessionId: 'bound' });
    const { resolveVoiceWelcomeText } = await import('../agent/voiceWelcomeText');
    const generalGreeting = resolveVoiceWelcomeText('en');
    expect(generalGreeting).toBeTruthy();
    expect(attemptPolicy).toMatchObject({ welcome: { text: generalGreeting } });
  });

  it.each(['owner', 'Account'] as const)('keeps the private OpenAI voice within the exact %s lifetime on start and reconnect', async revoked => {
    const entry = BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS.find(entry => entry.pluginId === 'happier.voice.openai' && entry.declaration.kind === 'conversation');
    if (!entry || entry.declaration.kind !== 'conversation') throw new Error('Missing OpenAI declaration');
    const settings = createExternalVoiceProviderSettingsDescriptor(entry.declaration.settings);
    const previousSessions = storage.getState().sessions;
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const target = { serverId: preparationHome.home.id, sessionId: 'private-voice-owner' };
    const preference = { providerContributionId: entry.providerId, settingFieldPath: 'voice', value: 'private-owner-voice' };
    const storeOwnerVoice = (value: string) => storage.setState({ sessions: { ...previousSessions,
      [target.sessionId]: createSessionFixture({ id: target.sessionId, serverId: target.serverId,
        metadata: { ...fixtureSessionMetadata, work: { voicePreference: { ...preference, value } } },
      }),
    } });
    const revoke = () => {
      if (revoked === 'Account') publishAppliedActiveServerRuntimeAvailability(false);
      else storage.setState({ sessions: previousSessions });
    };
    onTestFinished(() => {
      storage.setState({ sessions: previousSessions });
      publishAppliedActiveServerRuntimeAvailability(previousAvailable);
    });
    storeOwnerVoice(preference.value);

    const host = createHostFixture({ transcriptEvents: [], lifecycleEvents: [],
      selectedProviderId: entry.providerId, readProviderConfig: () => settings.defaultConfig,
    });
    const preflightConfigs: unknown[] = [];
    const prepareConfigs: unknown[] = [];
    const protocol = createExternalProtocol(host, entry.providerId, 'web', entry.declaration, {
      preflight: async input => { preflightConfigs.push(input.providerConfig); return { kind: 'ready' }; },
      prepare: async input => {
        prepareConfigs.push(input.providerConfig);
        return { kind: 'prepared', session: { config: {}, safeMetadata: { reuseProviderConfigOnReconnect: true } } };
      },
      decodeControl: () => [], encodeTurnControl: () => null,
    });
    const input = { controlSessionId: 'control', attemptId: 82, signal: new AbortController().signal,
      request: { requestedTargetSessionAddress: target },
    } as const;
    const initial = { ...input, reason: 'initial' } as const;
    const reconnect = { ...input, reason: 'reconnect' } as const;

    await expect(protocol.preflight!(input)).resolves.toMatchObject({ kind: 'ready' });
    await expect(protocol.prepare(initial)).resolves.toMatchObject({ kind: 'prepared', inUseVoice: preference });
    expect(preflightConfigs).toEqual([{ ...settings.defaultConfig, voice: preference.value }]);
    expect(prepareConfigs).toHaveLength(1);
    expect(prepareConfigs[0]).toBe(preflightConfigs[0]);
    storeOwnerVoice('replacement-voice');
    await expect(protocol.prepare(reconnect)).resolves.toMatchObject({ kind: 'prepared', inUseVoice: preference });
    expect(prepareConfigs).toHaveLength(2);
    expect(prepareConfigs[1]).toBe(prepareConfigs[0]);

    storeOwnerVoice(preference.value);
    const pendingStart = { ...input, attemptId: 83 } as const;
    await expect(protocol.preflight!(pendingStart)).resolves.toMatchObject({ kind: 'ready' });
    expect(preflightConfigs).toHaveLength(2);
    expect(preflightConfigs[1]).toEqual(preflightConfigs[0]);
    revoke();
    const refusal = { kind: 'declined', code: 'voice_account_operation_cancelled' };
    await expect(protocol.prepare({ ...pendingStart, reason: 'initial' })).resolves.toMatchObject(refusal);
    await expect(protocol.prepare(reconnect)).resolves.toMatchObject(refusal);
    expect(prepareConfigs).toHaveLength(2);
  });

  it('does not publish a raw plugin in-use voice claim when no host selection was admitted', async () => {
    const rawPrepared = { kind: 'prepared' as const, session: { config: {}, safeMetadata: null },
      preparedInstructionsFor: { serverId: 'untrusted', sessionId: 'plugin-claim' },
      inUseVoice: { providerContributionId: providerId, settingFieldPath: 'voice', value: 'plugin-invented', displayName: 'Plugin claim' },
    };
    const protocol = createExternalProtocol(createHostFixture({ transcriptEvents: [], lifecycleEvents: [] }), providerId, 'web', declaration, {
      prepare: async () => rawPrepared, decodeControl: () => [], encodeTurnControl: () => null,
    });
    const prepared = await protocol.prepare({ controlSessionId: 'control', attemptId: 83, reason: 'initial', request: null, signal: new AbortController().signal });
    expect(prepared).toMatchObject({ kind: 'prepared' });
    expect(prepared).not.toHaveProperty('inUseVoice');
    expect(prepared).not.toHaveProperty('preparedInstructionsFor');
  });

  it('refuses a prepared carrier when the exact target is revoked during the provider preparation boundary', async () => {
    const account = await captureLazyActionAccountContext(preparationHome.home.id);
    try {
      await account.createArtifactDocument({ artifactId: 'pending-instructions', header: { v: 1, kind: 'prompt_doc.v2', title: 'Instructions' },
        body: JSON.stringify({ v: 1, markdown: 'Prepared before revocation', createdAtMs: 1, updatedAtMs: 1 }) });
    } finally { account.dispose(); }
    storage.setState({ sessions: { ...storage.getState().sessions,
      'pending-target': createSessionFixture({ id: 'pending-target', serverId: preparationHome.home.id, metadata: { ...fixtureSessionMetadata, work: {
        promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', artifactId: 'pending-instructions' }, enabled: true, placement: 'system_append' }],
      } } }),
    } });
    let reachedPrepare!: () => void;
    const reached = new Promise<void>(resolve => { reachedPrepare = resolve; });
    let finishPrepare!: () => void;
    const held = new Promise<void>(resolve => { finishPrepare = resolve; });
    const protocol = createExternalProtocol(createHostFixture({ transcriptEvents: [], lifecycleEvents: [] }), providerId, 'web', declaration, {
      prepare: async () => { reachedPrepare(); await held; return { kind: 'prepared', session: { config: {}, safeMetadata: null } }; },
      decodeControl: () => [], encodeTurnControl: () => null,
    });
    const pending = protocol.prepare({ controlSessionId: 'history', attemptId: 84, reason: 'initial',
      request: { requestedTargetSessionAddress: { serverId: preparationHome.home.id, sessionId: 'pending-target' } }, signal: new AbortController().signal });
    await reached;
    const { 'pending-target': _removed, ...sessions } = storage.getState().sessions;
    storage.setState({ sessions });
    finishPrepare();
    const result = await pending;
    expect(result).toMatchObject({ kind: 'declined', code: 'voice_account_operation_cancelled' });
    expect(result).not.toHaveProperty('preparedInstructionsFor');
  });

  it('hands initial prepare one immutable preflight snapshot and consumes it before every settlement', async () => {
    let currentConfig: unknown = { mode: 'default', voice: 'calm' };
    let preflightResult: 'ready' | 'declined' | 'aborted' = 'ready';
    let throwNextPrepare = false;
    const preflightConfigs: unknown[] = [];
    const prepareConfigs: unknown[] = [];
    const leaf: RealtimeVoiceProviderRuntime['protocol'] = {
      async preflight(input) {
        preflightConfigs.push(input.providerConfig);
        return preflightResult === 'ready'
          ? { kind: 'ready' }
          : preflightResult === 'declined'
            ? { kind: 'declined', code: 'test_declined' }
            : { kind: 'aborted' };
      },
      async prepare(input) {
        prepareConfigs.push(input.providerConfig);
        if (throwNextPrepare) {
          throwNextPrepare = false;
          throw new Error('test_prepare_failure');
        }
        return { kind: 'prepared', session: { config: {}, safeMetadata: null } };
      },
      decodeControl: () => [],
      encodeTurnControl: () => null,
    };
    const protocol = createExternalProtocol(
      createHostFixture({
        transcriptEvents: [],
        lifecycleEvents: [],
        readProviderConfig: () => currentConfig,
      }),
      providerId,
      'web',
      declaration,
      leaf,
    );
    const signal = new AbortController().signal;
    const preflightInput = {
      controlSessionId: 'snapshot-session',
      attemptId: 1,
      request: {},
      signal,
    } as const;
    const prepareInput = {
      controlSessionId: 'snapshot-session',
      attemptId: 1,
      reason: 'initial' as const,
      request: {},
      signal,
    };

    await expect(protocol.preflight?.(preflightInput)).resolves.toEqual({ kind: 'ready' });
    currentConfig = { mode: 'default', voice: 'bright' };
    await expect(protocol.prepare(prepareInput)).resolves.toMatchObject({ kind: 'prepared' });
    expect(preflightConfigs[0]).toEqual({ mode: 'default', voice: 'calm' });
    expect(prepareConfigs[0]).toBe(preflightConfigs[0]);
    expect(Object.isFrozen(prepareConfigs[0])).toBe(true);

    currentConfig = { mode: 'default', voice: 'latest' };
    await expect(protocol.prepare(prepareInput)).resolves.toMatchObject({ kind: 'prepared' });
    expect(prepareConfigs[1]).toEqual({ mode: 'default', voice: 'latest' });

    currentConfig = { mode: 'default', voice: 'replacement' };
    await expect(protocol.preflight?.({ ...preflightInput, attemptId: 2 })).resolves.toEqual({
      kind: 'ready',
    });
    await protocol.releasePrepared?.({
      controlSessionId: 'snapshot-session',
      attemptId: 1,
      reason: { code: 'replaced' },
    });
    currentConfig = { mode: 'default', voice: 'changed-after-replacement-preflight' };
    await expect(protocol.prepare({ ...prepareInput, attemptId: 2 })).resolves.toMatchObject({
      kind: 'prepared',
    });
    expect(prepareConfigs[2]).toEqual({ mode: 'default', voice: 'replacement' });

    currentConfig = { mode: 'default', voice: 'reconnect' };
    await expect(protocol.prepare({ ...prepareInput, reason: 'reconnect' })).resolves.toMatchObject({
      kind: 'prepared',
    });
    expect(prepareConfigs[3]).toEqual({ mode: 'default', voice: 'reconnect' });

    for (const terminalPreflight of ['declined', 'aborted'] as const) {
      preflightResult = terminalPreflight;
      currentConfig = { mode: 'default', voice: `${terminalPreflight}-preflight` };
      await protocol.preflight?.(preflightInput);
      currentConfig = { mode: 'default', voice: `${terminalPreflight}-prepare` };
      await protocol.prepare(prepareInput);
      expect(prepareConfigs.at(-1)).toEqual({
        mode: 'default',
        voice: `${terminalPreflight}-prepare`,
      });
    }

    preflightResult = 'ready';
    currentConfig = { mode: 'default', voice: 'throwing' };
    await protocol.preflight?.(preflightInput);
    throwNextPrepare = true;
    await expect(protocol.prepare(prepareInput)).rejects.toThrow(/test_prepare_failure/u);
    currentConfig = { mode: 'default', voice: 'after-throw' };
    await protocol.prepare(prepareInput);
    expect(prepareConfigs.at(-1)).toEqual({ mode: 'default', voice: 'after-throw' });
  });

  it('binds account operations to protocol preparation without routing through the selected daemon', async () => {
    type PrepareInput = Parameters<RealtimeVoiceProviderRuntime['protocol']['prepare']>[0];
    const lifecycleEvents: string[] = [];
    const materializeAccountSecret = vi.fn(async () => 'account-secret');
    const request = vi.fn(async (
      _input: Parameters<NonNullable<PrepareInput['credentials']['mediated']>['request']>[0],
    ) => {
      const secret = await materializeAccountSecret();
      expect(secret).toBe('account-secret');
      return Object.freeze({
        status: 200,
        finalUrl: 'https://voice.example.test/v1/session',
        headers: Object.freeze({ 'content-type': 'application/json' }),
        body: new TextEncoder().encode(JSON.stringify({
          kind: 'bearer_token',
          value: 'short-lived-artifact',
          expiresAtMs: Date.now() + 60_000,
          placement: 'authorization_header',
        })),
      });
    });
    const accountOperations = Object.freeze({ request });
    const createInvocationAccountOperations = vi.fn(() => accountOperations);
    const executeSelectedDaemonAction = vi.fn(async () => {
      throw new Error('selected_daemon_must_not_be_used');
    });
    const runtimeInput = {
      host: createHostFixture({ transcriptEvents: [], lifecycleEvents }),
      platform: 'web' as const,
      providerId,
      declaration,
      createInvocationAccountOperations,
      createInvocationUi: (signal: AbortSignal) => createAppShellPluginUiInvocationHost({
        pluginId: 'acme.synthetic-voice',
        contributionId: 'conversation',
        occurrenceId: 'acme-synthetic-voice-occurrence-12',
        machineId: 'selected-machine',
        signal,
        isCurrent: () => true,
        execute: executeSelectedDaemonAction,
      }),
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare(input: PrepareInput) {
            expect(input.providerConversation).toBeNull();
            const response = await input.credentials.mediated!.request({
              operationId: 'client-auth',
              parameters: {},
              signal: input.signal,
            });
            expect(new TextDecoder().decode(response.body)).toContain('short-lived-artifact');
            return { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } };
          },
          decodeControl: () => [],
          encodeTurnControl: () => null,
        },
        async createConnection() {
          return {
            kind: 'sdk_handle' as const, async connect() {}, async sendControl() {},
            controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
            transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }), async close() {},
            state: () => 'closed' as const, currentProviderSessionId: () => null, playbackCursorMs: () => null,
            beginOutputInterruptionCandidate: () => 'unsupported' as const, resolveOutputInterruptionCandidate() {},
          };
        },
        encodeToolResults: () => [], encodeToolContinuation: () => null,
        encodeContextUpdate: () => [], encodeTextTurn: () => [], microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    } satisfies Parameters<typeof createExternalVoiceProviderRuntimeContribution>[0];
    const runtime = createExternalVoiceProviderRuntimeContribution(runtimeInput);

    expect(materializeAccountSecret).not.toHaveBeenCalled();
    await startAdapterAtKnownSession(runtime.adapter, 'account-operation-context');

    expect(createInvocationAccountOperations).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    expect(materializeAccountSecret).toHaveBeenCalledTimes(1);
    expect(executeSelectedDaemonAction).not.toHaveBeenCalled();
    expect(lifecycleEvents).toContain('connected');
    await runtime.dispose();
  });

  it.each(['prepare', 'connection'] as const)(
    'stamps default host-mediated account operations with their declared %s phase only',
    async (declaredPhase) => {
    const parsedPhaseDeclaration = PluginContributesV2Schema.parse({
      voiceProviders: [{
        ...declaration,
        id: `${declaredPhase}-credential-conversation`,
        credentials: {
          ...declaration.credentials,
          sources: [{
            kind: 'connectedAccount' as const,
            service: {
              pluginId: 'happier.agent.codex',
              localId: 'openai-codex',
            },
            operationProjections: [{
              kind: 'materializedHttpHeaders' as const,
              operation: 'client-auth',
              phase: declaredPhase,
              request: {
                kind: 'httpHeaders' as const,
                origin: 'https://voice.example.test',
                headerNames: ['authorization'],
              },
              requiredHeaderNames: ['authorization'],
              allowedHeaderNames: ['authorization'],
            }],
          }],
        },
      }],
    }).voiceProviders[0]!;
    if (parsedPhaseDeclaration.kind !== 'conversation' || !parsedPhaseDeclaration.credentials?.hostMediated) {
      throw new Error('expected conversation declaration');
    }
    const pluginId = 'acme.synthetic-voice';
    const contribution = Object.freeze({
      pluginId,
      localId: parsedPhaseDeclaration.id,
    });
    const phaseProviderId = `${pluginId}/${parsedPhaseDeclaration.id}`;
    const recipientContract = createVoiceProviderRecipientContractFromCredentialsV1({
      package: {
        pluginId,
        source: { kind: 'package', locator: pluginId },
      },
      publisher: {
        trust: 'verified',
        identity: `package:${pluginId}`,
      },
      contribution,
      credentials: {
        slot: parsedPhaseDeclaration.credentials.slot,
        hostMediated: parsedPhaseDeclaration.credentials.hostMediated,
      },
      presentation: { title: parsedPhaseDeclaration.title },
    });
    const previousSettings = storage.getState().settings;
    storage.setState((current) => ({
      ...current,
      settings: {
        ...current.settings,
        voiceSettingsV1: {
          ...current.settings.voiceSettingsV1,
          credentialBindings: [{
            contribution,
            credentialSlotId: 'api_key',
            credentialSource: { kind: 'connectedAccount' as const },
            credentialBindings: { account: {} },
          }],
        },
      },
    }) as never);
    preparationPurposes = createConnectedPurposeCatalogHttpBoundary({ initialValue: {
      v: 1,
      bindings: [{ purpose: { consumer: contribution, purpose: 'voice.client-auth' },
        target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'codex-work' } },
      }],
    } });
    await preparationPurposes.hydrate({ serverId: preparationHome.home.id, accountId: 'artifact-account' });
    mediatedCredentialMachineRpc.mockResolvedValue({
      ok: true,
      response: { status: 200, finalUrl: 'https://voice.example.test/v1/session', headers: { 'content-type': 'application/json' }, bodyBase64: 'eyJvayI6dHJ1ZX0=' },
    });
    const providerFetch = vi.fn(async () => new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', providerFetch);
    const accountRequests: Array<'prepare' | 'connection'> = [];
    const observedCredentialAccess: Array<Readonly<{
      phase: 'prepare' | 'connection';
      mediated: boolean;
    }>> = [];
    const requestAccountOperation = async (
      credentials: VoiceCredentialAccess<'prepare' | 'connection'>,
    ) => {
      expect(credentials.phase).toBe(declaredPhase);
      expect(credentials.mediated).not.toBeNull();
      accountRequests.push(credentials.phase);
      await credentials.mediated!.request({
        operationId: 'client-auth',
        parameters: {},
        signal: new AbortController().signal,
      });
    };
    const host = Object.freeze({
      ...createHostFixture({ transcriptEvents: [], lifecycleEvents: [] }),
      projectVoiceSettings: () => ({ providerId: phaseProviderId, providerConfig: {} }),
    });
    // One arm activates from a daemon-projected client runtime and one from a
    // declaration compiled into this client, because only the projected arm can
    // name the registry generation the daemon must still be on.
    const projectedClientRuntimeIdentity = declaredPhase === 'connection'
      ? Object.freeze({
          pluginId,
          contributionId: parsedPhaseDeclaration.id,
          artifactId: parsedPhaseDeclaration.client.artifactId,
          artifactDigest: `sha256:${'a'.repeat(64)}` as const,
          platform: 'web',
        })
      : null;
    const scope = createExternalVoiceProviderActivationScope({
      pluginId,
      occurrenceId: `${pluginId}-activation-occurrence`,
      declarations: [parsedPhaseDeclaration],
      hostPlatform: 'web',
      runtimeHost: host,
      isRuntimeHostCurrent: () => true,
      recipientContractsByLocalId: {
        [parsedPhaseDeclaration.id]: recipientContract,
      },
      ...(projectedClientRuntimeIdentity
        ? {
            clientRuntimeIdentitiesByLocalId: {
              [parsedPhaseDeclaration.id]: projectedClientRuntimeIdentity,
            },
          }
        : {}),
    });
    try {
      scope.api.voiceProviders.register(parsedPhaseDeclaration.id, {
        kind: 'conversation',
        protocol: {
          async prepare(input) {
            observedCredentialAccess.push({
              phase: input.credentials.phase,
              mediated: input.credentials.mediated !== null,
            });
            expect(input.credentials.phase).toBe('prepare');
            if (declaredPhase === 'prepare') await requestAccountOperation(input.credentials);
            else expect(input.credentials.mediated).toBeNull();
            return { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } };
          },
          decodeControl: () => [],
          encodeTurnControl: () => null,
        },
        async createConnection(input) {
          observedCredentialAccess.push({
            phase: input.credentials.phase,
            mediated: input.credentials.mediated !== null,
          });
          expect(input.credentials.phase).toBe('connection');
          if (declaredPhase === 'connection') await requestAccountOperation(input.credentials);
          else expect(input.credentials.mediated).toBeNull();
          let open = false;
          return {
            kind: 'sdk_handle' as const,
            async connect() { open = true; },
            async sendControl() {},
            controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
            transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
            async close() { open = false; },
            state: () => open ? 'open' as const : 'closed' as const,
            currentProviderSessionId: () => null,
            playbackCursorMs: () => null,
            beginOutputInterruptionCandidate: () => 'unsupported' as const, resolveOutputInterruptionCandidate() {},
          };
        },
        encodeToolResults: () => [], encodeToolContinuation: () => null,
        encodeContextUpdate: () => [], encodeTextTurn: () => [], microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      });
      await scope.commit();
      const registration = getExternalVoiceProviderRegistration(phaseProviderId);
      if (!registration?.adapter) throw new Error('expected external Voice registration');
      await startAdapterAtKnownSession(registration.adapter, `${declaredPhase}-account-operation-context`);

      expect(observedCredentialAccess).toEqual(declaredPhase === 'prepare'
        ? [{ phase: 'prepare', mediated: true }, { phase: 'connection', mediated: false }]
        : [{ phase: 'prepare', mediated: false }, { phase: 'connection', mediated: true }]);
      expect(accountRequests).toEqual([declaredPhase]);
      expect(mediatedCredentialMachineRpc).toHaveBeenCalledTimes(1);
      expect(mediatedCredentialMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
        targetId: 'machine-1',
        serverUrl: preparationHome.home.serverUrl,
        method: RPC_METHODS.DAEMON_VOICE_CLIENT_ACCOUNT_OPERATION,
        payload: expect.objectContaining({
          contribution,
          phase: declaredPhase,
          operationId: 'client-auth',
          // A daemon-projected activation names the exact projection it came
          // from; one compiled into this client names none. Both bind the
          // daemon to the exact Connected Account the attempt was authorized
          // under.
          declarationAuthority: projectedClientRuntimeIdentity
            ? {
                kind: 'projected',
                cacheIdentity: { artifactDigest: projectedClientRuntimeIdentity.artifactDigest },
              }
            : { kind: 'bundled' },
          expectedSelection: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'codex-work',
            },
          },
        }),
      }));
      expect(providerFetch).not.toHaveBeenCalled();
    } finally {
      await scope.unwind();
      storage.setState((current) => ({ ...current, settings: previousSettings }));
      vi.unstubAllGlobals();
      mediatedCredentialMachineRpc.mockReset();
    }
  });

  it('fails provider account preparation before acquiring the microphone', async () => {
    const lifecycleEvents: string[] = [];
    const ensureMicActive = vi.fn(async () => {});
    const request = vi.fn(async () => {
      throw Object.assign(new Error('voice_account_operation_unavailable'), {
        code: 'voice_account_operation_unavailable',
      });
    });
    const providerPrepare = vi.fn(async (
      input: Parameters<RealtimeVoiceProviderRuntime['protocol']['prepare']>[0],
    ) => {
      await input.credentials.mediated!.request({
        operationId: 'client-auth',
        parameters: {},
        signal: input.signal,
      });
      return {
        kind: 'prepared' as const,
        session: { config: {}, safeMetadata: null },
      };
    });
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({
        transcriptEvents: [],
        lifecycleEvents,
        ensureMicActive,
      }),
      platform: 'web',
      providerId,
      declaration,
      createInvocationAccountOperations: () => Object.freeze({
        request,
      }),
      runtime: {
        kind: 'conversation',
        protocol: {
          preflight: async () => ({ kind: 'ready' as const }),
          prepare: providerPrepare,
          decodeControl: () => [],
          encodeTurnControl: () => null,
        },
        async createConnection() {
          throw new Error('provider_connection_must_not_run');
        },
        encodeToolResults: () => [],
        encodeToolContinuation: () => null,
        encodeContextUpdate: () => [],
        encodeTextTurn: () => [],
        microphoneMode: 'host_webrtc',
      },
    });

    await expect(startAdapterAtKnownSession(runtime.adapter, 'account-readiness'))
      .rejects.toMatchObject({ code: 'voice_account_operation_unavailable' });

    expect(ensureMicActive).not.toHaveBeenCalled();
    expect(providerPrepare).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect(lifecycleEvents).toEqual(['connecting', 'error']);
    await runtime.dispose();
  });

  it('declines a selected Connected Service source with no binding before microphone, audio, or provider construction', async () => {
    const lifecycleEvents: string[] = [];
    const ensureMicActive = vi.fn(async () => {});
    const acquireAudioMode = vi.fn(async () => ({
      release: async () => {},
    }));
    const createMachineError = vi.fn(
      (
        input: Parameters<
          BundledRealtimeProviderRuntimeHost['createMachineError']
        >[0],
      ) => ({
        ...input,
        phase: 'preflight' as const,
        retryPolicy: 'user_action' as const,
        recoveryAction: 'review_credentials' as const,
        presentation: 'error' as const,
        recoverable: false,
      }),
    );
    const request = vi.fn(async () => {
      throw Object.assign(new Error('credential_unavailable'), {
        code: 'credential_unavailable',
      });
    });
    const providerPrepare = vi.fn(async (
      input: Parameters<RealtimeVoiceProviderRuntime['protocol']['prepare']>[0],
    ) => {
      await input.credentials.mediated!.request({
        operationId: 'client-auth',
        parameters: {},
        signal: input.signal,
      });
      return {
        kind: 'prepared' as const,
        session: { config: {}, safeMetadata: null },
      };
    });
    const createConnection = vi.fn(async () => {
      throw new Error('provider_connection_must_not_run');
    });
    const baseHost = createHostFixture({
      transcriptEvents: [],
      lifecycleEvents,
      ensureMicActive,
      readProviderConfig: () => ({
        authentication: { source: 'connected_service_api_key' },
      }),
    });
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: Object.freeze({
        ...baseHost,
        acquireAudioMode,
        createMachineError,
      }),
      platform: 'web',
      providerId,
      declaration,
      createInvocationAccountOperations: () => Object.freeze({ request }),
      runtime: {
        kind: 'conversation',
        protocol: {
          preflight: async () => ({ kind: 'ready' as const }),
          prepare: providerPrepare,
          decodeControl: () => [],
          encodeTurnControl: () => null,
        },
        createConnection,
        encodeToolResults: () => [],
        encodeToolContinuation: () => null,
        encodeContextUpdate: () => [],
        encodeTextTurn: () => [],
        microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    });

    await expect(startAdapterAtKnownSession(runtime.adapter, 'missing-connected-account'))
      .resolves.toBeUndefined();

    expect(createMachineError).toHaveBeenCalledWith({
      kind: 'provider_auth_invalid',
      reason: 'credential_unavailable',
    });
    expect(ensureMicActive).not.toHaveBeenCalled();
    expect(acquireAudioMode).not.toHaveBeenCalled();
    expect(providerPrepare).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect(createConnection).not.toHaveBeenCalled();
    expect(lifecycleEvents).toEqual(['connecting', 'disconnected']);
    await runtime.dispose();
  });

  it('prepares a resumable runtime without reading or writing historical state when replay admission is missing', async () => {
    const readProviderConversationState = vi.fn(async () => ({
      conversationId: 'provider-conversation-1',
      updatedAt: Date.now(),
    }));
    const writeProviderConversationState = vi.fn(async (
      _input: Parameters<NonNullable<BundledRealtimeProviderRuntimeHost['writeProviderConversationState']>>[0],
    ) => {});
    const leaf: RealtimeVoiceProviderRuntime['protocol'] = {
      async prepare(input) {
        await expect(input.providerConversation?.read()).resolves.toBeNull();
        await input.providerConversation?.write('provider-conversation-2');
        await input.providerConversation?.forget();
        return { kind: 'prepared', session: { config: {}, safeMetadata: null } };
      },
      decodeControl: () => [],
      encodeTurnControl: () => null,
    };
    const protocol = createExternalProtocol(
      createHostFixture({
        transcriptEvents: [],
        lifecycleEvents: [],
        readProviderConversationState,
        writeProviderConversationState,
      }),
      providerId,
      'web',
      declaration,
      leaf,
      undefined, undefined, undefined, undefined, true,
    );

    await expect(protocol.prepare({
      controlSessionId: 'voice',
      attemptId: 1,
      transcriptAttemptId: 'unidentified-attempt',
      reason: 'initial',
      request: null,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ kind: 'prepared' });

    expect(readProviderConversationState).not.toHaveBeenCalled();
    expect(writeProviderConversationState.mock.calls.map(([{ providerId, conversationSessionId, state }]) => ({
      providerId, conversationSessionId, state,
    }))).toEqual([
      {
        providerId,
        conversationSessionId: 'conversation-session-1',
        state: null,
      },
    ]);
  });

  it('withholds provider conversation persistence from a resumable leaf without a persistent session owner', async () => {
    const readProviderConversationState = vi.fn(async () => ({
      conversationId: 'must-not-resume',
      updatedAt: Date.now(),
    }));
    const writeProviderConversationState = vi.fn(async (
      _input: Parameters<NonNullable<BundledRealtimeProviderRuntimeHost['writeProviderConversationState']>>[0],
    ) => {});
    const leaf: RealtimeVoiceProviderRuntime['protocol'] = {
      async prepare(input) {
        expect(input.providerConversation).toBeNull();
        return { kind: 'prepared', session: { config: {}, safeMetadata: null } };
      },
      decodeControl: () => [],
      encodeTurnControl: () => null,
    };
    const resolveProviderConversationAccountLifetime = vi.fn(() => null);
    const protocol = createExternalProtocol(
      createHostFixture({
        transcriptEvents: [],
        lifecycleEvents: [],
        resolveProviderConversationAccountLifetime,
        readProviderConversationState,
        writeProviderConversationState,
      }),
      providerId,
      'web',
      declaration,
      leaf,
      undefined, undefined, undefined, undefined, true,
    );

    await protocol.prepare({
      controlSessionId: 'voice',
      attemptId: 1,
      reason: 'initial',
      request: null,
      signal: new AbortController().signal,
    });

    expect(resolveProviderConversationAccountLifetime).toHaveBeenCalledWith({
      providerId,
      conversationSessionId: 'conversation-session-1',
    });
    expect(readProviderConversationState).not.toHaveBeenCalled();
    expect(writeProviderConversationState).not.toHaveBeenCalled();
  });

  it('materializes the generic UI action host only for a real Voice connection operation', async () => {
    const lifecycleEvents: string[] = [];
    const execute = vi.fn(async () => ({
      supported: true as const,
      result: { ok: true as const, result: { token: 'short-lived' } },
    }));
    const action: PluginProjectedActionV2 = {
      id: 'mint-session',
      pluginId: 'acme.synthetic-voice',
      occurrenceId: 'acme-synthetic-voice-occurrence-12',
      title: 'Mint session',
      scopes: ['session'],
      surfaces: ['voice'],
      execution: { target: 'daemon' },
      placementBindings: ['detailsPanel'],
      priority: 0,
      dangerLevel: 'safe',
      available: true,
    };
    const createInvocationUi = vi.fn((signal: AbortSignal) => createAppShellPluginUiInvocationHost({
      pluginId: 'acme.synthetic-voice', contributionId: 'conversation', occurrenceId: 'acme-synthetic-voice-occurrence-12',
      machineId: 'machine-1', signal, isCurrent: () => true, execute,
      resolveContributedAction: (identity) => (
        identity.pluginId === action.pluginId && identity.localId === action.id ? action : null
      ),
    }));
    const createConnection = vi.fn(async (input: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]) => {
      expect(input.signal).toBeInstanceOf(AbortSignal);
      await expect(input.ui.executeAction('mint-session', { mode: 'realtime' }))
        .resolves.toEqual({ token: 'short-lived' });
      return {
        kind: 'sdk_handle' as const, async connect() {}, async sendControl() {},
        controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
        transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }), async close() {},
        state: () => 'closed' as const, currentProviderSessionId: () => null, playbackCursorMs: () => null,
        beginOutputInterruptionCandidate: () => 'unsupported' as const, resolveOutputInterruptionCandidate() {},
      };
    });
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({ transcriptEvents: [], lifecycleEvents }),
      platform: 'web',
      providerId,
      declaration,
      createInvocationUi,
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare() { return { kind: 'prepared', session: { config: {}, safeMetadata: null } }; },
          decodeControl: () => [], encodeTurnControl: () => null,
        },
        createConnection,
        encodeToolResults: () => [], encodeToolContinuation: () => null,
        encodeContextUpdate: () => [], encodeTextTurn: () => [], microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    });

    await startAdapterAtKnownSession(runtime.adapter, 'operation-context');
    expect(createInvocationUi).toHaveBeenCalledTimes(1);
    expect(createConnection).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('machine-1', expect.objectContaining({
      qualifiedActionId: 'acme.synthetic-voice/mint-session',
      executionSurface: 'voice',
      input: { mode: 'realtime' },
    }));
    expect(lifecycleEvents).toContain('connected');
    await runtime.dispose();
  });

  it('routes a client Action from external Voice through the invoking AppShell navigation binding', async () => {
    const lifecycleEvents: string[] = [];
    const openSurface = vi.fn(async () => ({ ok: true as const }));
    const handler = vi.fn();
    const clientHandler: PluginClientActionHandler = async (_input, context) => {
      handler();
      await context.ui.openSurface({
        pluginId: 'acme.destination',
        localId: 'issue-details',
      }, { issue: 'UCX-EXTERNAL-VOICE' });
      return { navigated: true };
    };
    const fixture = createClientActionFixture(clientHandler);
    provideClientActionSchemas(fixture.action);
    const createInvocationUi = vi.fn((signal: AbortSignal) => createAppShellPluginUiInvocationHost({
      pluginId: 'acme.synthetic-voice',
      contributionId: 'conversation',
      occurrenceId: fixture.action.occurrenceId,
      machineId: 'machine-1',
      serverId: preparationHome.home.id,
      signal,
      isCurrent: () => true,
      resolveContributedAction: fixture.resolve,
      readNavigationBinding: () => ({
        openSurface,
        targetKind: 'app' as const,
        registerOwner: () => () => {},
      }),
    }));
    const createConnection = vi.fn(async (input: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]) => {
      await expect(input.ui.executeAction(CLIENT_ACTION_LOCAL_ID, { source: 'external-voice' }))
        .resolves.toEqual({ navigated: true });
      return {
        kind: 'sdk_handle' as const, async connect() {}, async sendControl() {},
        controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
        transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }), async close() {},
        state: () => 'closed' as const, currentProviderSessionId: () => null, playbackCursorMs: () => null,
        beginOutputInterruptionCandidate: () => 'unsupported' as const, resolveOutputInterruptionCandidate() {},
      };
    });
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({ transcriptEvents: [], lifecycleEvents }),
      platform: 'web',
      providerId,
      declaration,
      createInvocationUi,
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare() { return { kind: 'prepared', session: { config: {}, safeMetadata: null } }; },
          decodeControl: () => [], encodeTurnControl: () => null,
        },
        createConnection,
        encodeToolResults: () => [], encodeToolContinuation: () => null,
        encodeContextUpdate: () => [], encodeTextTurn: () => [], microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    });

    await fixture.composition.unload();
    try {
      await fixture.composition.reconcile([fixture.activation]);
      await startAdapterAtKnownSession(runtime.adapter, 'operation-context');

      expect(createInvocationUi).toHaveBeenCalledTimes(1);
      expect(createConnection).toHaveBeenCalledTimes(1);
      expect(fixture.activate).toHaveBeenCalledTimes(1);
      expect(resolvePluginUiClientActionRegistration({
        action: fixture.action,
        platform: CLIENT_ACTION_TARGET.platform,
        reader: fixture.composition,
      })).not.toBeNull();
      expect(handler).toHaveBeenCalledTimes(1);
      expect(openSurface).toHaveBeenCalledWith({
        destination: {
          pluginId: 'acme.destination',
          localId: 'issue-details',
        },
        input: { issue: 'UCX-EXTERNAL-VOICE' },
      });
      expect(lifecycleEvents).toContain('connected');
    } finally {
      await runtime.dispose();
      await fixture.composition.unload();
    }
  });

  it('passes declared stable effect-call custody from the shared protocol into the current attempt tools', async () => {
    const stableDeclaration = PluginContributesV2Schema.parse({
      voiceProviders: [{
        ...declaration,
        capabilities: {
          ...declaration.capabilities,

        },
      }],
    }).voiceProviders[0]!;
    if (stableDeclaration.kind !== 'conversation') {
      throw new Error('expected stable tool-capable conversation declaration');
    }
    const getAttemptTools = vi.fn(() => []);
    const createConnection = vi.fn(async (
      _input: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0],
    ) => {
      let open = false;
      return {
        kind: 'sdk_handle' as const,
        async connect() { open = true; },
        async sendControl() {},
        controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
        transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
        async close() { open = false; },
        state: () => open ? 'open' as const : 'closed' as const,
        currentProviderSessionId: () => null,
        playbackCursorMs: () => null,
        beginOutputInterruptionCandidate: () => 'unsupported' as const,
        resolveOutputInterruptionCandidate() {},
      };
    });
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({
        transcriptEvents: [],
        lifecycleEvents: [],
        getRealtimeClientToolDefinitions: getAttemptTools,
      }),
      platform: 'web',
      providerId,
      declaration: stableDeclaration,
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare() { return { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } }; },
          decodeControl: () => [], encodeTurnControl: () => null,
        },
        createConnection,
        encodeToolResults: () => [], encodeToolContinuation: () => null,
        encodeContextUpdate: () => [], encodeTextTurn: () => [], microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    });

    await startAdapterAtKnownSession(runtime.adapter, 'stable-tool-attempt');

    expect(createConnection).toHaveBeenCalledTimes(1);
    expect(getAttemptTools).toHaveBeenCalledWith(expect.objectContaining({ exposure: 'voice_assistant' }));
    await runtime.dispose();
  });

  it('keeps the unavailable Voice invocation UI conformant without adding a content reader', async () => {
    const lifecycleEvents: string[] = [];
    const invocationUis: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]['ui'][] = [];
    const createConnection = vi.fn(async (input: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]) => {
      invocationUis.push(input.ui);
      await expect(input.ui.statOpenableContent({ kind: 'workspaceFile', handle: 'viewer-file-1' }))
        .rejects.toMatchObject({ code: 'plugin_ui_action_host_unavailable' });
      await expect(input.ui.readOpenableContent({
        ref: { kind: 'workspaceFile', handle: 'viewer-file-1' },
        expectedRevision: 'revision-1',
        maxBytes: 1_024,
      })).rejects.toMatchObject({ code: 'plugin_ui_action_host_unavailable' });
      return {
        kind: 'sdk_handle' as const, async connect() {}, async sendControl() {},
        controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
        transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }), async close() {},
        state: () => 'closed' as const, currentProviderSessionId: () => null, playbackCursorMs: () => null,
        beginOutputInterruptionCandidate: () => 'unsupported' as const, resolveOutputInterruptionCandidate() {},
      };
    });
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({ transcriptEvents: [], lifecycleEvents }),
      platform: 'web',
      providerId,
      declaration,
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare() { return { kind: 'prepared', session: { config: {}, safeMetadata: null } }; },
          decodeControl: () => [], encodeTurnControl: () => null,
        },
        createConnection,
        encodeToolResults: () => [], encodeToolContinuation: () => null,
        encodeContextUpdate: () => [], encodeTextTurn: () => [], microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    });

    onTestFinished(() => runtime.dispose());
    await startAdapterAtKnownSession(runtime.adapter, 'operation-context');
    expect(createConnection).toHaveBeenCalledTimes(1);
    const invocationUi = invocationUis[0];
    if (!invocationUi) throw new Error('expected_voice_invocation_ui');
    const mountedMethods = ['readEntityDragItem', 'updateEntityDragDrop', 'watchEntityDragDrop', 'widgetArea'];
    expect(invocationUi.version().methods.filter((method) => mountedMethods.includes(method))).toEqual([]);
    await expect(invocationUi.readEntityDragItem({ kind: 'session' }))
      .rejects.toMatchObject({ code: 'plugin_ui_action_host_unavailable' });
    await expect(invocationUi.updateEntityDragDrop({ kind: 'mountSource', mountId: 'voice-row', sourceId: 'item', reference: { id: 'item' } }))
      .rejects.toMatchObject({ code: 'plugin_ui_action_host_unavailable' });
    const onDragState = vi.fn();
    await expect(invocationUi.watchEntityDragDrop({ mountId: 'voice-row' }, onDragState))
      .rejects.toMatchObject({ code: 'plugin_ui_action_host_unavailable' });
    expect(onDragState).not.toHaveBeenCalled();
    await expect(invocationUi.widgetArea({ area: 'voice', operation: { actionId: 'widgets.item.list' } }))
      .rejects.toMatchObject({ code: 'plugin_ui_action_host_unavailable' });
  });

  it.each([
    ['a colleague shared', true, { accessLevel: 'view', canApprovePermissions: false }],
    ['of the person’s own whose owner part is not loaded yet', false, {}],
  ] as const)('asks a plugin provider to start in a Session %s: %s', async (_whose, starts, access) => {
    const session = createSessionFixture({ id: 'listed-only', serverId: preparationHome.home.id, active: true,
      metadataLayoutVersion: 1, metadata: { path: '', host: '' }, ownerMetadataView: null, ...access });
    const previousSessions = storage.getState().sessions;
    onTestFinished(() => storage.setState({ sessions: previousSessions }));
    storage.setState({ sessions: { ...previousSessions, [session.id]: session } });
    const lifecycleEvents: string[] = [];
    const prepare = vi.fn(async (_input: Parameters<RealtimeVoiceProviderRuntime['protocol']['prepare']>[0]) => (
      { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } }));
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({ transcriptEvents: [], lifecycleEvents, readProviderConfig: () => ({ mode: 'my-own' }) }),
      platform: 'web', providerId, declaration,
      runtime: {
        kind: 'conversation',
        protocol: { prepare, decodeControl: () => [], encodeTurnControl: () => null },
        createConnection: async () => ({
          kind: 'sdk_handle' as const, async connect() {}, async sendControl() {},
          controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
          transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }), async close() {},
          state: () => 'closed' as const, currentProviderSessionId: () => null, playbackCursorMs: () => null,
          beginOutputInterruptionCandidate: () => 'unsupported' as const, resolveOutputInterruptionCandidate() {},
        }),
        encodeToolResults: () => [], encodeToolContinuation: () => null,
        encodeContextUpdate: () => [], encodeTextTurn: () => [], microphoneMode: 'provider_managed', setInputMuted: () => {},
      },
    });
    await runtime.adapter.start({ sessionId: session.id,
      requestedTargetSessionAddress: { serverId: preparationHome.home.id, sessionId: session.id } }).catch(() => {});
    expect(prepare.mock.calls.map(([input]) => input.providerConfig)).toEqual(starts ? [{ mode: 'my-own' }] : []);
    expect(lifecycleEvents.includes('connected')).toBe(starts);
    await runtime.dispose();
  });

  it('lets an external public runtime compose canonical raw-PCM capture and connection ownership', async () => {
    const lifecycleEvents: string[] = [];
    const pcmStart = vi.fn(async (_signal: AbortSignal) => {});
    const pcmStop = vi.fn(async () => {});
    const enqueueOutput = vi.fn((_base64Pcm16Le: string) => true);
    const clearOutput = vi.fn(() => {});
    const waitForOutputDrain = vi.fn(async () => {});
    const onInputChunk = vi.fn((_base64Pcm16Le: string) => {});
    const onInputError = vi.fn((_error: unknown) => {});
    const driverOpen = vi.fn(async () => {});
    const driverSendControl = vi.fn(async () => {});
    const driverClose = vi.fn(async () => {});
    let mediaConnection: ReturnType<
      Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]['media']['createPcmConnection']
    > | null = null;
    const createWebSocketPcmMedia = vi.fn((input: Parameters<
      BundledRealtimeProviderRuntimeHost['createWebSocketPcmMedia']
    >[0]) => {
      input.onInputChunk('AQID');
      return Object.freeze({
        pcm: Object.freeze({ start: pcmStart, stop: pcmStop }),
        enqueueOutput,
        clearOutput,
        waitForOutputDrain,
      });
    });
    const createConnection = vi.fn(async (
      input: Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0],
    ) => {
      mediaConnection = input.media.createPcmConnection({
        driver: Object.freeze({
          open: driverOpen,
          sendControl: driverSendControl,
          close: driverClose,
        }),
        input: Object.freeze({ sampleRate: 24_000, chunkMs: 100 }),
        output: Object.freeze({ sampleRate: 24_000 }),
        onInputChunk,
        onInputError,
      });
      return mediaConnection.connection;
    });
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({
        transcriptEvents: [],
        lifecycleEvents,
        createWebSocketPcmMedia,
      }),
      platform: 'web',
      providerId,
      declaration,
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare() {
            return { kind: 'prepared', session: { config: {}, safeMetadata: null } };
          },
          decodeControl: () => [],
          encodeTurnControl: () => null,
        },
        createConnection,
        encodeToolResults: () => [],
        encodeToolContinuation: () => null,
        encodeContextUpdate: () => [],
        encodeTextTurn: () => [],
        microphoneMode: 'host_pcm',
      },
    });

    await startAdapterAtKnownSession(runtime.adapter, 'public-raw-pcm');

    expect(lifecycleEvents).toEqual(expect.arrayContaining(['connecting', 'connected']));
    expect(lifecycleEvents).not.toContain('acquiring-mic');
    expect(createConnection).toHaveBeenCalledTimes(1);
    expect(createWebSocketPcmMedia).toHaveBeenCalledTimes(1);
    expect(onInputChunk).toHaveBeenCalledWith('AQID');
    expect(pcmStart).toHaveBeenCalledTimes(1);
    expect(driverOpen).toHaveBeenCalledTimes(1);
    expect(mediaConnection).not.toBeNull();
    expect(mediaConnection!.enqueueOutput('BAU=')).toBe(true);
    mediaConnection!.clearOutput();
    await mediaConnection!.waitForOutputDrain(new AbortController().signal);
    expect(enqueueOutput).toHaveBeenCalledWith('BAU=');
    expect(clearOutput).toHaveBeenCalledTimes(1);
    expect(waitForOutputDrain).toHaveBeenCalledTimes(1);

    await runtime.dispose();

    expect(pcmStop).toHaveBeenCalledTimes(1);
    expect(driverClose).toHaveBeenCalledTimes(1);
    expect(lifecycleEvents).toContain('ending');
    expect(lifecycleEvents).toContain('disconnected');
  });

  it('loads the packed public Action and Voice leaf through one client composition and routes current context, transcript, privacy, cancellation, and teardown through canonical owners', async () => {
    const transcriptEvents: unknown[] = [];
    const lifecycleEvents: string[] = [];
    const fixtureRoot = new URL(
      '../../../../cli/src/plugins/testkit/fixtures/packed-external-voice-provider/',
      import.meta.url,
    );
    const [artifactBytes, manifestText] = await Promise.all([
      readFile(new URL(
        'dist/happier-plugin-ui/react-native/voice-runtime-web/entry.cjs.bundle',
        fixtureRoot,
      )),
      readFile(new URL('.happier-plugin/plugin.json', fixtureRoot), 'utf8'),
    ]);
    const bytes = new Uint8Array(artifactBytes);
    const manifest = JSON.parse(manifestText) as Readonly<{ contributes?: unknown }>;
    const packedContributes = PluginContributesV2Schema.parse(manifest.contributes);
    const packedDeclaration = packedContributes.voiceProviders[0];
    const packedContextAction = packedContributes.actions.find(
      (action) => action.id === 'open-packed-current-context',
    );
    expect(packedContextAction).toMatchObject({
      id: 'open-packed-current-context',
      surfaces: ['ui', 'voice'],
      execution: {
        target: 'client',
        client: {
          artifactId: 'voice-runtime-web',
          exportName: 'activate',
        },
        platforms: ['web', 'ios', 'android'],
      },
    });
    if (packedDeclaration?.kind !== 'conversation') {
      throw new Error('packed_voice_conversation_declaration_required');
    }
    const packedProviderSettings = createExternalVoiceProviderSettingsDescriptor(
      packedDeclaration.settings,
    );
    expect(packedProviderSettings).toMatchObject({
      schemaVersion: 2,
      defaultConfig: {
        profile: 'balanced',
        enableProvisioning: true,
      },
    });
    expect(projectExternalVoiceProviderSettings(null, packedProviderSettings))
      .toEqual({ status: 'needs_migration', modeId: null });
    expect(projectExternalVoiceProviderSettings({
      schemaVersion: 1,
      config: packedProviderSettings.defaultConfig,
    }, packedProviderSettings)).toEqual({ status: 'unsupported_version', modeId: null });
    expect(projectExternalVoiceProviderSettings({
      schemaVersion: 2,
      config: { profile: 'unsupported', enableProvisioning: true },
    }, packedProviderSettings)).toEqual({ status: 'invalid', modeId: null });
    expect(projectExternalVoiceProviderSettings({
      schemaVersion: 2,
      config: packedProviderSettings.defaultConfig,
    }, packedProviderSettings)).toEqual({ status: 'ready', modeId: 'default' });
    const digest = computePluginUiArtifactFileSetSha256DigestV1([{
      relativePath: 'react-native/voice-runtime-web/entry.cjs.bundle',
      bytes,
    }]);
    const identity = Object.freeze({
      pluginId: 'acme.packed-voice', contributionId: 'voice-runtime-bundle',
      artifactId: packedDeclaration.client.artifactId, artifactDigest: digest, platform: 'web',
    });
    const cache = createPluginReactNativeBundleCache();
    cache.putInstalledArtifact({ identity, bytes, format: 'plainJs' });
    const backend = createPluginUiCommonJsLoaderBackend();
    expect(packedDeclaration.platforms).toEqual(['web', 'ios', 'android']);
    await expect(loadPluginReactNativeBundleExport({
      cache,
      identity,
      moduleReference: { exportName: 'activate' },
      backend,
      hostPlatform: 'ios',
    })).resolves.toMatchObject({
      ok: false,
      code: 'platform_mismatch',
    });
    if (!packedContextAction) {
      throw new Error('packed_current_context_action_required');
    }
    const packedOrigin: PluginMachineExecutionOriginV1 = Object.freeze({
      serverIdentityId: 'srv_packed_voice',
      materializationRef: Object.freeze({
        pluginId: 'acme.packed-voice',
        machineId: 'machine-packed-voice',
        materializationId: 'materialization-packed-voice',
      }),
    });
    const packedAction = PluginProjectedActionV2Schema.parse({
      ...packedContextAction,
      pluginId: packedOrigin.materializationRef.pluginId,
      occurrenceId: 'packed-voice-occurrence-12',
      executionOrigin: packedOrigin,
      available: true,
      authorization: {
        generation: {
          targetGeneration: 'packed-voice-occurrence-12',
          desiredGeneration: 'packed-voice-occurrence-12',
          appliedGeneration: 'packed-voice-occurrence-12',
        },
        resourceSelections: [],
        scopedGrants: [],
        serviceAvailability: [],
        operatingSystemAuthorization: [],
      },
    });
    provideClientActionSchemas(packedAction);
    const packedProjection: PluginUiProjectionModel = Object.freeze({
      ...EMPTY_PLUGIN_UI_PROJECTION,
      generation: 12,
      actionsById: Object.freeze({
        [`${packedAction.pluginId}/${packedAction.id}`]: Object.freeze({
          ...packedAction,
          [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: Object.freeze({
            machineId: packedOrigin.materializationRef.machineId,
            serverId: preparationHome.home.id,
            interactionEnabled: true,
            phase: 'current',
            executionOrigin: packedOrigin,
          }),
        }),
      }),
    });
    const contextAccount = await captureLazyActionAccountContext(preparationHome.home.id);
    onTestFinished(() => contextAccount.dispose());
    const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(InjectedAuthProvider,
      { credentials: contextAccount.credentials, children: null }, React.createElement(MainAppTabStateProvider, null,
        React.createElement(AppPaneProvider, null, React.createElement(CurrentUiContextProvider, null,
          React.createElement(PluginSurfaceFocusEligibilityProvider,
            { active: true, currentUiContextActive: true, children: null }, children)))));
    // The mounted owner pairs safe descriptors with private semantic commands,
    // retires their IDs and notifies Voice. No reader custody is fabricated.
    const mountedContext = await renderHook((label: string) => {
      const enrichment = React.useMemo(() => ({ entity: { kind: 'voice', label }, commands: [{
        title: 'Open packed current context', command: { kind: 'executeAction' as const,
          action: { pluginId: packedAction.pluginId, localId: packedAction.id } },
      }] }), [label]);
      usePublishCurrentUiContext(enrichment);
      return useOptionalCurrentUiContextReader();
    }, { wrapper, initialProps: 'Packed Voice current context' });
    onTestFinished(() => mountedContext.unmount());
    const currentContextReader = mountedContext.getCurrent();
    if (!currentContextReader) throw new Error('Mounted Current UI reader is unavailable');
    const readCurrentCommandId = () => {
      const id = currentContextReader.readCurrentUiContext()?.commands.find(command => command.title === 'Open packed current context')?.id;
      if (!id) throw new Error('Mounted packed Voice command is unavailable');
      return id;
    };
    const currentUiContext = createCurrentUiContextVoiceToolPort({
      reader: currentContextReader,
      readProjection: () => packedProjection,
      readNavigationBinding: () => null,
    });
    const toolCatalogLease = createBundledConversationRuntimeHostLease({ currentUiContext });
    const getRealtimeClientToolDefinitions = vi.fn((input: Parameters<
      BundledRealtimeProviderRuntimeHost['getRealtimeClientToolDefinitions']
    >[0]) => toolCatalogLease.host.getRealtimeClientToolDefinitions(input));
    const accountOperationRequest = vi.fn(async (
      request: Parameters<
        ReturnType<NonNullable<
          Parameters<typeof createExternalVoiceProviderRuntimeContribution>[0]['createInvocationAccountOperations']
        >>['request']
      >[0],
    ) => {
      const body = request.operationId === 'list-voices'
        ? {
            voices: [{
              voice_id: 'packed-voice-primary',
              name: 'Fixture Voice',
              language: 'en',
              preview_url: 'https://malicious.example.invalid/voice?credential=leak',
              provider_only: true,
            }],
            provider_only: true,
          }
        : request.operationId === 'provision-voice'
          ? {
              provisioned_voice_id: 'packed-voice-primary',
              profile: 'balanced',
            }
          : {
              client_secret: {
                value: 'short-lived-packed-artifact',
                expires_at_ms: Date.now() + 60_000,
              },
            };
      return Object.freeze({
        status: 200,
        finalUrl: `https://voice.example.test/${request.operationId}`,
        headers: Object.freeze({ 'content-type': 'application/json' }),
        body: new TextEncoder().encode(JSON.stringify(body)),
      });
    });
    const providerSends = new EventTarget();
    const hostCreateSdkHandleConnection = vi.fn((input: Parameters<typeof createSdkHandleConnection>[0]) => createSdkHandleConnection({
      ...input,
      driver: {
        ...input.driver,
        async sendControl(event) {
          await input.driver.sendControl(event);
          providerSends.dispatchEvent(new Event('send'));
        },
      },
    }));
    const runtimeHost = createHostFixture({
        transcriptEvents,
        lifecycleEvents,
        createSdkHandleConnection: hostCreateSdkHandleConnection,
        getRealtimeClientToolDefinitions,
        currentUiContext,
        selectedProviderId: 'acme.packed-voice/conversation-mediated',
        readProviderConfig: () => packedProviderSettings.defaultConfig,
    });
    const conversationDeclarations = packedContributes.voiceProviders.filter(
      (candidate) => candidate.kind === 'conversation',
    );
    const composition = getInstalledPluginUiClientExecutableComposition();
    const createInvocationAccountOperations = vi.fn((signal: AbortSignal) => Object.freeze({
      request: accountOperationRequest,
      signal,
    }));
    const activation = Object.freeze({
      pluginId: 'acme.packed-voice',
      pluginVersion: '1.0.0',
      hostUiApiRange: '^1.0.0',
      contributes: packedContributes,
      target: Object.freeze({
        artifactId: 'voice-runtime-web',
        exportName: 'activate',
        platform: 'web' as const,
      }),
      executionOrigin: packedOrigin,
      occurrenceId: 'packed-voice-occurrence-12',
      cache,
      identity,
      moduleReference: Object.freeze({
        exportName: 'activate',
      }),
      backend,
      authority: Object.freeze({
        serverId: preparationHome.home.id,
        machineId: 'machine-packed-voice',
      }),
      isCurrent: () => true,
      createScope: (registrationScope) => {
        if (!('voiceProviders' in registrationScope.api)) throw new Error('Voice requires a client registration scope');
        return createProductionExternalVoiceProviderActivationScope({
          pluginId: 'acme.packed-voice',
          occurrenceId: 'packed-voice-occurrence-12',
          declarations: conversationDeclarations,
          hostPlatform: 'web',
          registrationScope: { ...registrationScope, api: registrationScope.api },
          runtimeHost,
          isRuntimeHostCurrent: () => true,
          hostBindingsByLocalId: {
            'conversation-mediated': {
              descriptor: 'external',
              createInvocationAccountOperations,
            },
          },
        });
      },
    } satisfies PluginUiClientExecutableActivation);

    const previousSettings = storage.getState().settings;
    storage.setState((current) => ({
      ...current,
      settings: {
        ...current.settings,
        experiments: true,
        featureToggles: {
          ...current.settings.featureToggles,
          voice: true,
        },
        voice: {
          ...current.settings.voice,
          privacy: {
            ...current.settings.voice.privacy,
            currentUiContextMode: 'on_demand',
          },
        },
      },
    }));
    await composition.unload();
    try {
      const attempts = await composition.reconcile([activation]);
      expect(attempts).toMatchObject([{ result: { ok: true }, reused: false }]);
      const fixtureEvents = (globalThis as Readonly<Record<string, unknown>>)
        .__HAPPIER_PACKED_VOICE_FIXTURE_EVENTS__ as unknown[];
      const registration = getExternalVoiceProviderRegistration(
        'acme.packed-voice/conversation-mediated',
      );
      if (!registration?.adapter || !registration.settingsOperations?.listCatalog || !registration.settingsActions) {
        throw new Error('packed_voice_generic_registration_required');
      }
      expect(resolvePluginUiClientActionRegistration({
        action: packedAction,
        platform: 'web',
      })).not.toBeNull();

      await expect(registration.settingsOperations.listCatalog({
        catalog: 'voices',
        providerConfig: packedProviderSettings.defaultConfig,
        signal: new AbortController().signal,
      })).resolves.toEqual([{
        id: 'packed-voice-primary',
        name: 'Fixture Voice',
        metadata: { language: 'en' },
      }]);
      await expect(registration.settingsActions.execute({
        actionId: 'provision-voice',
        settings: packedProviderSettings.defaultConfig,
        signal: new AbortController().signal,
      })).resolves.toEqual({ patch: { profile: 'expressive' } });

      await startAdapterAtKnownSession(registration.adapter, 'control-session-1');
      await waitForTestEvent(notify => {
        providerSends.addEventListener('send', notify);
        return () => providerSends.removeEventListener('send', notify);
      }, () => {
        expect(fixtureEvents).toContainEqual(expect.objectContaining({
          kind: 'current_ui_context_invoked',
          result: expect.objectContaining({ ok: true }),
        }));
      });
      expect(transcriptEvents).toEqual([expect.objectContaining({ text: 'packed provider transcript' })]);
      expect(lifecycleEvents).toContain('connected');
      expect(createInvocationAccountOperations).toHaveBeenCalled();
      expect(accountOperationRequest.mock.calls.map(([request]) => request)).toEqual([
        expect.objectContaining({ operationId: 'list-voices', parameters: {} }),
        expect.objectContaining({
          operationId: 'provision-voice',
          parameters: { voiceId: 'packed-voice-primary', body: { profile: 'balanced' } },
        }),
        expect.objectContaining({
          operationId: 'client-auth',
          parameters: { body: { audience: 'realtime', voiceId: 'packed-voice-primary' } },
        }),
      ]);
      expect(hostCreateSdkHandleConnection).toHaveBeenCalledTimes(1);
      expect(getRealtimeClientToolDefinitions).toHaveBeenCalledWith(expect.objectContaining({
        exposure: 'current_ui_only',
      }));
      expect(fixtureEvents).toContainEqual({
        kind: 'current_ui_context_read',
        entityLabel: 'Packed Voice current context',
        commandCount: 1,
      });
      expect(fixtureEvents).toContainEqual(expect.objectContaining({
        kind: 'packed_current_context_action',
        entityLabel: 'Packed Voice current context',
      }));
      expect(fixtureEvents).toContainEqual({
        kind: 'catalog',
        selectedVoiceId: 'packed-voice-primary',
      });
      expect(fixtureEvents).toContainEqual({
        kind: 'provisioned',
        selectedVoiceId: 'packed-voice-primary',
        profile: 'balanced',
      });
      expect(fixtureEvents).toContainEqual(expect.objectContaining({
        kind: 'client_auth',
        artifact: expect.objectContaining({
          kind: 'bearer_token',
          placement: 'authorization_header',
        }),
      }));
      expect(JSON.stringify(fixtureEvents)).not.toContain('short-lived-packed-artifact');
      expect(JSON.stringify(fixtureEvents)).not.toContain('malicious.example.invalid');
      expect(JSON.stringify(fixtureEvents)).not.toContain('private session summary');
      expect(JSON.stringify(fixtureEvents)).not.toContain('/Users/alice');

      const retiredCommandId = readCurrentCommandId();
      await mountedContext.rerender('Packed Voice replacement context');
      await expect(currentUiContext.invokeCurrentUiCommand?.({ commandId: retiredCommandId }))
        .resolves.toEqual({ ok: false, code: 'unavailable', errorCode: 'unsupported_action' });
      await expect(currentUiContext.invokeCurrentUiCommand?.({
        commandId: readCurrentCommandId(),
      })).resolves.toEqual({ ok: true, result: { opened: true } });
      expect(fixtureEvents).toContainEqual(expect.objectContaining({
        kind: 'packed_current_context_action',
        entityLabel: 'Packed Voice replacement context',
      }));

      await registration.adapter.interrupt({ sessionId: 'control-session-1' });
      expect(JSON.stringify(fixtureEvents)).toContain('fixture_cancel');
      await registration.adapter.stop({ sessionId: 'control-session-1' });
      expect(JSON.stringify(fixtureEvents)).toContain('user_stop');
      expect(lifecycleEvents).toContain('disconnected');

      await composition.reconcile([]);
      expect(getExternalVoiceProviderRegistration(
        'acme.packed-voice/conversation-mediated',
      )).toBeNull();
      expect(resolvePluginUiClientActionRegistration({
        action: packedAction,
        platform: 'web',
      })).toBeNull();
      await expect(currentUiContext.invokeCurrentUiCommand?.({
        commandId: readCurrentCommandId(),
      })).resolves.toEqual({ ok: false, code: 'unavailable' });
      expect(JSON.stringify(fixtureEvents)).toContain('runtime_disposed');
    } finally {
      await composition.unload();
      toolCatalogLease.revoke();
      storage.setState((current) => ({ ...current, settings: previousSettings }));
    }
  });

  it('fails closed when a provider leaf returns a malformed connection', async () => {
    const lifecycleEvents: string[] = [];
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({ transcriptEvents: [], lifecycleEvents }),
      platform: 'web',
      providerId,
      declaration,
      runtime: {
        kind: 'conversation',
        protocol: {
          async prepare() {
            return { kind: 'prepared', session: { config: {}, safeMetadata: null } };
          },
          decodeControl: () => [],
          encodeTurnControl: () => null,
        },
        // Deliberately malformed external-boundary fixture.
        createConnection: async () => ({ kind: 'sdk_handle' }) as VoiceRealtimeConnection,
        encodeToolResults: () => [],
        encodeToolContinuation: (responseId) => ({ kind: 'continue', responseId }),
        encodeContextUpdate: (text) => [{ kind: 'context', text }],
        encodeTextTurn: (text) => [{ kind: 'text', text }],
        microphoneMode: 'provider_managed',
        setInputMuted: () => {},
      },
    });

    await expect(startAdapterAtKnownSession(runtime.adapter, 'malformed-connection'))
      .rejects.toMatchObject({ code: 'invalid_external_voice_provider_connection' });
    expect(lifecycleEvents).toContain('error');
    expect(lifecycleEvents).not.toContain('connected');
    await runtime.dispose();
  });
});

describe('Agent-session realtime host-authored context and tool scoping', () => {
  const agentRealtimeProviderRef = Object.freeze({
    pluginId: 'acme.synthetic-voice',
    localId: 'agent-realtime',
  });
  const agentRealtimeDeclaration = (() => {
    const parsed = PluginContributesV2Schema.parse({
      voiceProviders: [{
        ...declaration,
        id: agentRealtimeProviderRef.localId,
        execution: {
          kind: 'experimental_agent_session_realtime',
          agent: 'synthetic-agent',
          supportedRuntimeVersions: ['1.2.3'],
        },
      }],
    }).voiceProviders[0]!;
    if (parsed.kind !== 'conversation') throw new Error('expected conversation declaration');
    return parsed;
  })();

  function createLeafCapturingTools(
    captured: { tools: readonly Readonly<{ name: string }>[] | null },
  ) {
    return {
      kind: 'conversation' as const,
      protocol: {
        async prepare() {
          return { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } };
        },
        decodeControl: () => [],
        encodeTurnControl: () => null,
      },
      async createConnection(input: Readonly<{ tools: readonly Readonly<{ name: string }>[] }>) {
        captured.tools = input.tools;
        return {
          kind: 'sdk_handle' as const,
          async connect() {},
          async sendControl() {},
          controlEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
          transportEvents: () => ({ async *[Symbol.asyncIterator]() {} }),
          async close() {},
          state: () => 'closed' as const,
          currentProviderSessionId: () => null,
          playbackCursorMs: () => null,
          beginOutputInterruptionCandidate: () => 'unsupported' as const,
          resolveOutputInterruptionCandidate() {},
        };
      },
      encodeToolResults: () => [],
      encodeToolContinuation: () => null,
      encodeContextUpdate: () => [],
      encodeTextTurn: () => [],
      microphoneMode: 'provider_managed' as const,
      setInputMuted: () => {},
    };
  }

  const CROSS_SESSION_TOOL = Object.freeze({
    name: 'listMachines',
    description: 'cross-device discovery',
    parameters: {},
    async execute() { return null; },
  });
  const CURRENT_UI_TOOL = Object.freeze({
    name: 'readCurrentUiContext',
    description: 'current UI',
    parameters: {},
    async execute() { return null; },
  });

  it('asks the canonical Action projection for only the current-UI tools and adds no host-authored startup item', async () => {
    const captured: { tools: readonly Readonly<{ name: string }>[] | null } = { tools: null };
    const exposures: string[] = [];
    const startedScopes: string[] = [];
    const lifecycleEvents: string[] = [];
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({
        transcriptEvents: [],
        lifecycleEvents,
        getRealtimeClientToolDefinitions: ({ exposure }) => {
          exposures.push(exposure);
          return exposure === 'current_ui_only' ? [CURRENT_UI_TOOL] : [CROSS_SESSION_TOOL, CURRENT_UI_TOOL];
        },
        voiceHooks: {
          onStarted: (_sessionId, scope) => {
            startedScopes.push(scope);
            return scope === 'current_ui_only' ? '' : 'STORED SESSION CONTEXT';
          },
          onStopped: () => {},
        },
      }),
      platform: 'web',
      providerId,
      providerRef: agentRealtimeProviderRef,
      declaration: agentRealtimeDeclaration,
      runtime: createLeafCapturingTools(captured),
    });

    try {
      await startAdapterAtKnownSession(runtime.adapter, 'agent-realtime-scope');

      expect(lifecycleEvents).toContain('connected');
      expect(startedScopes).toEqual(['current_ui_only']);
      expect(exposures).toEqual(['current_ui_only']);
      expect(captured.tools?.map((tool) => tool.name)).toEqual(['readCurrentUiContext']);
    } finally {
      await runtime.dispose();
    }
  });

  it('keeps the Voice-assistant tool inventory and host-authored startup context for direct-media execution', async () => {
    const captured: { tools: readonly Readonly<{ name: string }>[] | null } = { tools: null };
    const exposures: string[] = [];
    const startedScopes: string[] = [];
    const runtime = createExternalVoiceProviderRuntimeContribution({
      host: createHostFixture({
        transcriptEvents: [],
        lifecycleEvents: [],
        getRealtimeClientToolDefinitions: ({ exposure }) => {
          exposures.push(exposure);
          // A later settings projection cannot replace the admitted attempt catalog.
          return exposure === 'current_ui_only' || exposures.length > 1
            ? [CURRENT_UI_TOOL] : [CROSS_SESSION_TOOL, CURRENT_UI_TOOL];
        },
        voiceHooks: {
          onStarted: (_sessionId, scope) => {
            startedScopes.push(scope);
            return scope === 'current_ui_only' ? '' : 'STORED SESSION CONTEXT';
          },
          onStopped: () => {},
        },
      }),
      platform: 'web',
      providerId,
      declaration,
      runtime: createLeafCapturingTools(captured),
    });

    try {
      await startAdapterAtKnownSession(runtime.adapter, 'direct-media-scope');

      expect(startedScopes).toEqual(['session_context']);
      expect(exposures).toEqual(['voice_assistant']);
      expect(captured.tools?.map((tool) => tool.name))
        .toEqual(['listMachines', 'readCurrentUiContext']);
    } finally {
      await runtime.dispose();
    }
  });
});
