import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { COMPUTER_CAPTURE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { VOICE_ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/voice/actions';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { HOSTED_VOICE_LLM_PROVIDER_UNAVAILABLE, hostedVoiceReplayQuestionItemId } from '@happier-dev/protocol/voice/hostedVoice';
import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { waitForTestEvent } from '@/dev/testkit';
import * as React from 'react';
import { createOpenAiVoiceRuntimeEnvironment, type OpenAiMintTransport } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEncoding } from 'js-tiktoken';
import { z } from 'zod/mini';
import { type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';

import { log } from '@/log';
import { t } from '@/text';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { sync } from '@/sync/sync';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-audio', async () => (await import('@/dev/testkit/mocks/expoAudio')).expoAudioModuleMock());
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import {
  installVoiceWebRtcBrowserBoundary,
  TestVoiceAudioContext,
  TestVoiceWebRtcPeer,
} from '@/dev/testkit/harness/voiceWebRtcHarness';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useVoiceAttemptControl } from '@/components/voice/attempt/useVoiceAttemptControl';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
  CurrentUiContextProvider,
  type CurrentUiContextReader,
  useOptionalCurrentUiContextReader,
  usePublishCurrentUiContext,
} from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
  createPluginSurfaceDestinationNavigationBinding,
  PluginSurfaceDestinationNavigationBindingProvider,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import type { PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { readStoredSessionMessages } from "@happier-dev/session-core/messages";
import { setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

import { storage } from '@/sync/domains/state/storage';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';

import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import {
  captureServerRequestAuthorityForServerAccountScope,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import '@/sync/syncEngine';

import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { voiceSessionBindingManager } from '@/voice/binding/voiceConversationBindingRuntime';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { createVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleController';
import { handleDeleteSessionSocketUpdate } from '@/sync/engine/sessions/syncSessions';

import {
  buildVoiceTranscriptHistorySessionMetadata,
  runVoiceTranscriptHistoryCarrierOperation,
} from '@/voice/persistence/voiceTranscriptHistorySession';
import {
  VOICE_WEBRTC_LIMITS,
} from '@/voice/runtime/connection/VoiceRealtimeConnection';

import * as realtimeMicSession from '@/voice/runtime/mic/createRealtimeMicSession';
import { createVoiceHistoryConsumer } from '@/voice/history/voiceHistoryConsumer';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';
import { VoiceSessionRuntime } from '@/voice/session/VoiceSessionRuntime';
import { getVoiceSessionLifecycleController, setVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleControllerStore';
import { XaiVoiceWebSocket } from '@/dev/testkit/harness/xaiVoiceRuntime';

import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { createBuiltinVoiceAdapterAssembly } from '@/dev/testkit/harness/builtinVoiceAdapters';
import {
  readCanonicalVoiceTranscriptSnapshot,
} from '@/voice/transcript/voiceConversationTranscript';

import {
  selectVoiceTranscriptEntriesForConversationSession,
} from '@/voice/transcript/voiceTranscriptSelectors';
import { getCurrentBundledConversationRuntimeHost } from './bundledConversationRuntimeHost';

import { getExternalVoiceProviderRegistration, subscribeExternalVoiceProviderRegistrations } from './externalVoiceProviderRegistrations';
import { getVoiceSessionSnapshot, setVoiceSessionSnapshot, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Select Metro's web implementation and substitute only the browser VAD boundary.
vi.mock('@/voice/runtime/input/WebVadController', () => import('@/voice/runtime/input/WebVadController.web'));
type HostedVadBoundaryOptions = {
  audioContext: AudioContext;
  getStream(): Promise<MediaStream>;
  onSpeechStart(): void;
  onSpeechEnd(): void;
  onVADMisfire(): void;
};
const hostedVadBoundary = vi.hoisted(() => ({
  start: vi.fn(),
  options: null as HostedVadBoundaryOptions | null,
}));
const readAttachedVad = () => hostedVadBoundary.options;
vi.mock('@/voice/runtime/input/loadWebVad.web', () => ({
  loadWebVad: async () => ({
    assetBaseUrl: 'https://app.example/assets/voice-vad/',
    MicVAD: { new: async (options: HostedVadBoundaryOptions) => ({
      start: async () => {
        await options.getStream();
        hostedVadBoundary.options = options;
        hostedVadBoundary.start();
      },
      pause: async () => {},
    }) },
  }),
}));

// The composed gate crosses the real AppShell provider. Router, native host,
// and active-window state remain framework/host boundaries; all current-UI,
// adapter, lifecycle, and attempt logic stays real below.
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({
    pathname: '/',
    params: {},
    segments: [],
  }).module;
});

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  return {
    ...await importOriginal<typeof import('@legendapp/list/react-native')>(),
    ...createCapturingLegendListMock({ renderItems: true }).module,
  };
});

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({ Platform: { OS: 'web' } });
});

const OPENAI_HISTORY_SESSION_ID = 'voice-history-openai-composed';
const OPENAI_CREDENTIAL_MACHINE_ID = 'openai-credential-machine';
function readMintRequestAccount(request: Parameters<OpenAiMintTransport>[0]): string {
  expect(request).toMatchObject({
    contribution: { pluginId: 'happier.voice.openai', localId: 'realtime-openai' },
    platform: 'web', phase: 'prepare', operationId: 'client-auth',
    declarationAuthority: { kind: 'bundled' },
    expectedSelection: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } } },
  });
  if (request.expectedSelection.kind !== 'account') throw new Error('Expected an Account mint request');
  return request.expectedSelection.account.accountId;
}

function createDeferredVoid(): Readonly<{
  promise: Promise<void>;
  resolve(): void;
  reject(reason: unknown): void;
}> {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return Object.freeze({ promise, resolve, reject });
}

const COMPOSED_CURRENT_UI_DESTINATION = Object.freeze({
  pluginId: 'happier.current-ui-composed-gate',
  localId: 'account-bound-destination',
});

const composedCurrentUiDestinationBinding = normalizePluginUiDestinationBindingV1({
  pluginId: COMPOSED_CURRENT_UI_DESTINATION.pluginId,
  destinationId: COMPOSED_CURRENT_UI_DESTINATION.localId,
  rendererId: 'account-bound-renderer',
  container: 'appPage',
  target: { kind: 'app' },
});

if (!composedCurrentUiDestinationBinding) {
  throw new Error('Expected a normalized Account-retirement current-UI destination fixture.');
}

const composedCurrentUiPlacement = Object.freeze({
  id: 'surfacePlacement:happier.current-ui-composed-gate:account-bound-destination',
  pluginId: COMPOSED_CURRENT_UI_DESTINATION.pluginId,
  occurrenceId: 'happier-current-ui-composed-gate-occurrence-1',
  contributionKind: 'surfacePlacement',
  descriptorId: COMPOSED_CURRENT_UI_DESTINATION.localId,
  binding: composedCurrentUiDestinationBinding,
  target: composedCurrentUiDestinationBinding.target,
  renderer: { kind: 'reactNative', contributionId: 'account-bound-renderer' },
  display: { developerFallback: 'Account-bound destination' },
  availability: { state: 'available', reason: 'available', diagnostics: [] },
  headerActions: [],
  hostOrigin: {
    machineId: 'current-ui-composed-machine',
    serverId: 'current-ui-composed-server',
    phase: 'current',
    interactionEnabled: true,
    executionOrigin: {
      serverIdentityId: 'srv_current-ui-composed-server-identity',
      materializationRef: {
        pluginId: COMPOSED_CURRENT_UI_DESTINATION.pluginId,
        machineId: 'current-ui-composed-machine',
        materializationId: 'current-ui-composed-materialization',
      },
    } satisfies PluginMachineExecutionOriginV1,
  },
} satisfies PluginUiSurfacePlacementProjection);

function CurrentUiContextPublication(props: Readonly<{
  label: string;
  onReader: (reader: CurrentUiContextReader | null) => void;
}>): null {
  const enrichment = React.useMemo(() => Object.freeze({
    entity: Object.freeze({
      kind: 'issue',
      label: props.label,
      reference: Object.freeze({ number: props.label === 'Account A' ? 1 : 2 }),
    }),
    commands: Object.freeze([Object.freeze({
      title: `Open ${props.label}`,
      command: Object.freeze({
        kind: 'openSurface' as const,
        destination: COMPOSED_CURRENT_UI_DESTINATION,
      }),
    })]),
  }), [props.label]);
  usePublishCurrentUiContext(enrichment);
  const reader = useOptionalCurrentUiContextReader();
  React.useLayoutEffect(() => {
    props.onReader(reader);
  }, [props.onReader, reader]);
  return null;
}

function renderAccountRetirementVoiceComposition(input: Readonly<{
  label: string;
  credentials: AuthCredentials;
  navigationBinding: ReturnType<typeof createPluginSurfaceDestinationNavigationBinding>;
  onReader: (reader: CurrentUiContextReader | null) => void;
  children?: React.ReactNode;
}>): React.ReactElement {
  return React.createElement(InjectedAuthProvider, {
    credentials: input.credentials,
    children: React.createElement(MainAppTabStateProvider, null,
      React.createElement(AppPaneProvider, null,
        React.createElement(
          CurrentUiContextProvider,
          null,
          React.createElement(
            PluginSurfaceDestinationNavigationBindingProvider,
            { binding: input.navigationBinding },
            React.createElement(
              PluginSurfaceFocusEligibilityProvider,
              {
                active: true,
                currentUiContextActive: true,
                children: React.createElement(
                  React.Fragment,
                  null,
                  React.createElement(CurrentUiContextPublication, {
                    label: input.label,
                    onReader: input.onReader,
                  }),
                  React.createElement(VoiceSessionRuntime),
                  input.children,
                ),
              },
            ),
          ),
        ),
      ),
    ),
  });
}

function readOpenAiFunctionCallOutputIds(sent: readonly string[]): readonly string[] {
  return sent.flatMap((serialized) => {
    const event = JSON.parse(serialized) as Readonly<{
      type?: unknown;
      item?: Readonly<{ type?: unknown; call_id?: unknown }>;
    }>;
    return event.type === 'conversation.item.create'
      && event.item?.type === 'function_call_output'
      && typeof event.item.call_id === 'string'
      ? [event.item.call_id]
      : [];
  });
}

function sendOpenAiCurrentUiToolCalls(input: Readonly<{
  channel: TestVoiceWebRtcPeer['channel'];
  responseId: string;
  commandId: string;
}>): void {
  input.channel.message(JSON.stringify({
    type: 'response.done',
    event_id: `${input.responseId}:done`,
    response: {
      id: input.responseId,
      object: 'realtime.response',
      status: 'completed',
      output: [
        {
          type: 'function_call',
          call_id: `${input.responseId}:read`,
          name: 'readCurrentUiContext',
          arguments: '{}',
        },
        {
          type: 'function_call',
          call_id: `${input.responseId}:invoke`,
          name: 'invokeCurrentUiCommand',
          arguments: JSON.stringify({ commandId: input.commandId }),
        },
      ],
    },
  }));
}

function setBufferedAmount(
  channel: TestVoiceWebRtcPeer['channel'],
  bufferedAmount: number,
): void {
  channel.bufferedAmountLowThreshold = 0;
  Object.defineProperties(channel, {
    bufferedAmount: {
      configurable: true,
      writable: true,
      value: bufferedAmount,
    },
  });
}

function openAiSessionUpdates(sent: readonly string[]): readonly unknown[] {
  return sent
    .map((value) => JSON.parse(value) as unknown)
    .filter((value) => (
      value !== null
      && typeof value === 'object'
      && !Array.isArray(value)
      && (value as Readonly<{ type?: unknown }>).type === 'session.update'
    ));
}

/**
 * The event ladder a live OpenAI Realtime WebRTC session emits over
 * `oai-events` for two complete spoken turns, including the opening
 * `session.created` boundary, per-item interim deltas, and `response.done`.
 */
function buildLiveShapedOpenAiTurnEvents(): readonly Readonly<Record<string, unknown>>[] {
  const turns = [
    Object.freeze({
      index: 1,
      userText: 'Please reply out loud with exactly these words: History Canary Delta 92.',
      assistantText: 'History canary delta 9 2',
    }),
    Object.freeze({
      index: 2,
      userText: 'Say it one more time.',
      assistantText: 'History canary delta 9 2 again',
    }),
  ] as const;
  const events: Readonly<Record<string, unknown>>[] = [
    {
      type: 'session.created',
      event_id: 'event_live_session_created',
      session: {
        id: 'sess_live_shaped',
        type: 'realtime',
        object: 'realtime.session',
        model: 'gpt-realtime',
      },
    },
    {
      type: 'session.updated',
      event_id: 'event_live_session_updated',
      session: { id: 'sess_live_shaped', type: 'realtime' },
    },
  ];
  for (const turn of turns) {
    const userItem = `item_live_user_${turn.index}`;
    const assistantItem = `item_live_assistant_${turn.index}`;
    const responseId = `resp_live_${turn.index}`;
    const prefix = `event_live_${turn.index}`;
    const userHead = turn.userText.slice(0, 8);
    const assistantHead = turn.assistantText.slice(0, 8);
    events.push(
      { type: 'input_audio_buffer.speech_started', event_id: `${prefix}_speech_started`, audio_start_ms: 120, item_id: userItem },
      { type: 'input_audio_buffer.speech_stopped', event_id: `${prefix}_speech_stopped`, audio_end_ms: 2_480, item_id: userItem },
      { type: 'input_audio_buffer.committed', event_id: `${prefix}_committed`, item_id: userItem, previous_item_id: null },
      {
        type: 'conversation.item.created',
        event_id: `${prefix}_user_item_created`,
        previous_item_id: null,
        item: { id: userItem, object: 'realtime.item', type: 'message', status: 'completed', role: 'user', content: [{ type: 'input_audio', transcript: null }] },
      },
      { type: 'conversation.item.input_audio_transcription.delta', event_id: `${prefix}_user_delta_1`, item_id: userItem, content_index: 0, delta: userHead },
      { type: 'conversation.item.input_audio_transcription.delta', event_id: `${prefix}_user_delta_2`, item_id: userItem, content_index: 0, delta: turn.userText.slice(8) },
      {
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: `${prefix}_user_final`,
        item_id: userItem,
        content_index: 0,
        transcript: turn.userText,
        usage: { type: 'tokens', total_tokens: 41, input_tokens: 39, output_tokens: 2, input_token_details: { text_tokens: 9, audio_tokens: 30 } },
      },
      { type: 'response.created', event_id: `${prefix}_response_created`, response: { id: responseId, object: 'realtime.response', status: 'in_progress', output: [] } },
      {
        type: 'response.output_item.added',
        event_id: `${prefix}_output_item_added`,
        response_id: responseId,
        output_index: 0,
        item: { id: assistantItem, object: 'realtime.item', type: 'message', status: 'in_progress', role: 'assistant', content: [] },
      },
      { type: 'response.content_part.added', event_id: `${prefix}_content_part_added`, response_id: responseId, item_id: assistantItem, output_index: 0, content_index: 0, part: { type: 'audio', transcript: '' } },
      { type: 'response.output_audio_transcript.delta', event_id: `${prefix}_assistant_delta_1`, response_id: responseId, item_id: assistantItem, output_index: 0, content_index: 0, delta: assistantHead },
      { type: 'output_audio_buffer.started', event_id: `${prefix}_audio_buffer_started`, response_id: responseId },
      { type: 'response.output_audio_transcript.delta', event_id: `${prefix}_assistant_delta_2`, response_id: responseId, item_id: assistantItem, output_index: 0, content_index: 0, delta: turn.assistantText.slice(8) },
      { type: 'output_audio_buffer.stopped', event_id: `${prefix}_audio_buffer_stopped`, response_id: responseId },
      {
        type: 'response.output_audio_transcript.done',
        event_id: `${prefix}_assistant_final`,
        response_id: responseId,
        item_id: assistantItem,
        output_index: 0,
        content_index: 0,
        transcript: turn.assistantText,
      },
      { type: 'response.content_part.done', event_id: `${prefix}_content_part_done`, response_id: responseId, item_id: assistantItem, output_index: 0, content_index: 0, part: { type: 'audio', transcript: turn.assistantText } },
      {
        type: 'response.output_item.done',
        event_id: `${prefix}_output_item_done`,
        response_id: responseId,
        output_index: 0,
        item: { id: assistantItem, object: 'realtime.item', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'audio', transcript: turn.assistantText }] },
      },
      {
        type: 'response.done',
        event_id: `${prefix}_response_done`,
        response: {
          id: responseId,
          object: 'realtime.response',
          status: 'completed',
          output: [{ id: assistantItem, object: 'realtime.item', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'audio', transcript: turn.assistantText }] }],
          usage: { total_tokens: 120, input_tokens: 80, output_tokens: 40 },
        },
      },
    );
  }
  return Object.freeze(events);
}

function removeOpenAiSavedSecret(): void {
  storage.setState((current) => ({
    ...current,
    settings: {
      ...current.settings,
      secrets: [],
    },
  }) as never);
}

const CONNECTED_ACCOUNT_CREDENTIAL_SUITE = 'with a Connected Account credential source';
const LINKED_PROVIDER_CASE = 'keeps PCM turns, a client Action, and call recovery on the linked custom Provider origin';
const ACCOUNT_RETIREMENT_CASE = 'fences an Account-retired real OpenAI attempt before retained current-UI read or command tool calls can reach A or B';

async function expectComputerShareAcrossReconnect(
  beginReconnect: () => Promise<() => Promise<void>>,
  recipient: string,
): Promise<void> {
  const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { useMachineComputerVoiceShare } = await import('@/components/computer/useMachineComputerVoiceShare');
  const { Modal } = await import('@/modal');
  const { t } = await import('@/text');
  const visual = await getRegisteredVoiceVisualFeature();
  const lifetime = captureActiveServerAccountScopeLifetime();
  if (!visual?.available || !lifetime) throw new Error('Expected the mounted visual attempt');
  const feature = visual;
  const accountLifetime = lifetime;
  const { scope } = accountLifetime;
  const target = { kind: 'display', displayId: 'main' } as const;
  const machineScope = { serverId: scope.serverId, machineId: 'machine', source: { kind: 'machine-person', personId: scope.accountId } } as const;
  function ComputerViewer() {
    return useMachineComputerVoiceShare({
      feature, scope: machineScope, accountLifetime,
      selection: { sourceId: 'screen', selectedTarget: target, provider: 'cua', access: 'see', consentGranted: true,
        approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: false } },
      execute: async () => { throw new Error('No Machine input belongs to this question'); },
    }).controls;
  }
  const questions: string[] = [];
  const unmountDialog = Modal.registerProvider({
    isRoot: true,
    showModal(config) {
      if (config.type === 'confirm') questions.push(config.message ?? '');
      return 'reconnect-share-question';
    },
    hideModal() {}, hideAllModals() {}, updateCustomModalProps() {},
  });
  const screen = await renderScreen(React.createElement(ComputerViewer));
  try {
    const finishReconnect = await beginReconnect();
    let questionsDuringReconnect: number;
    try {
      await screen.pressByTestIdAsync('computer-voice-share');
      questionsDuringReconnect = questions.length;
    } finally {
      await act(finishReconnect);
    }
    await vi.waitFor(() => expect(questions).toHaveLength(1));
    expect(questions[0]).toContain(t('computerUse.picker.accessSeeHint', { agent: recipient }));
    expect(questionsDuringReconnect).toBe(0);
    await act(async () => Modal.resolveConfirm('reconnect-share-question', false));
  } finally {
    await screen.unmount();
    unmountDialog();
  }
}

describe('realtime_openai source-composed WebRTC gate', () => {
  let environment: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>;
  const openAiEntry = () => environment.entry;
  const createOpenAiClientAuthProviderResponse = (...args: Parameters<typeof environment.createClientAuthProviderResponse>) => environment.createClientAuthProviderResponse(...args);
  const transcriptMessageUrl = (sessionId: string) => environment.transcriptMessageUrl(sessionId);
  let transcriptRequest: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>['transcriptRequest'];
  let sessionHttp: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>['sessionHttp'];
  let homeRequest: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>['homeRequest'];
  let allowedTranscriptMessageUrls: Set<string>;
  let accountConnection: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>['accountConnection'];
  let purposes: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>['purposes'];
  let onTranscriptPageRead: ((path: string) => void) | undefined;
  const voiceRequest = vi.fn<(path: string, init: RequestInit | undefined, url: URL) => Response | undefined | Promise<Response | undefined>>();
  // Connected Account credential tests live in the nested suite below; every other
  // case composes the approved SavedSecret source.
  beforeEach(async context => {
    voiceRequest.mockReset();
    onTranscriptPageRead = undefined;
    environment = await createOpenAiVoiceRuntimeEnvironment({
      credentialSource: context.task.suite?.name === CONNECTED_ACCOUNT_CREDENTIAL_SUITE ? 'connectedAccount' : 'savedSecret',
      ...(context.task.name.startsWith('admits Session sends') ? { serverIdentityId: 'srv_realtime_send' } : {}),
      ...(context.task.name.startsWith('answers Browser questions in Hosted Voice') ? {
        serverIdentityId: 'srv_realtime_snapshot',
        serverFeatures: createRootLayoutFeaturesResponse({
          features: { voice: { enabled: true, happierVoice: { enabled: true } }, browser: {
            enabled: true, viewTargets: { enabled: true }, internal: { enabled: true },
            sidecar: { enabled: true }, automation: { enabled: true },
          } },
          capabilities: { serverIdentity: { serverIdentityId: 'srv_realtime_snapshot' } },
        }),
      } : {}),
      ...(context.task.name.includes('after withdrawal') || context.task.name.includes('withdrawal with conversations disabled') ? {
        serverIdentityId: 'srv_voice_withdrawal',
        serverFeatures: createRootLayoutFeaturesResponse({
          features: { voice: { enabled: !context.task.name.includes('conversations disabled'), happierVoice: { enabled: true } } },
          capabilities: { serverIdentity: { serverIdentityId: 'srv_voice_withdrawal' } },
        }),
      } : {}),
      ...(context.task.name === LINKED_PROVIDER_CASE || context.task.name === ACCOUNT_RETIREMENT_CASE ? {
        serverFeatures: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
      } : {}),
      voiceRequest,
      onTranscriptPageRead: path => onTranscriptPageRead?.(path),
    });
    await environment.configureVoice(acceptHostedVoiceProcessing(voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1)));
    ({ transcriptRequest, sessionHttp, homeRequest, allowedTranscriptMessageUrls, accountConnection, purposes } = environment);
  });
  afterEach(async () => { await environment?.dispose(); });

  it(LINKED_PROVIDER_CASE, async () => {
    hostedVadBoundary.start.mockClear();
    const [{ once }, { WebSocketServer },
      { createAccountProviderActionExecuteV1 }, { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 },
      { createPlainAccountEncryptionCurrentnessFixture }, { formatSharedSavedSecretRefV1 },
      { normalizeCustomProviderTemplateV1 }, { OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1 }, { ProviderConnectionIdSchema }] = await Promise.all([
      import('node:events'), import('ws'),
      import('@happier-dev/protocol/providers/connections/accountProviderActionV1'),
      import('@happier-dev/protocol/providers/connections/connectionRowsV1'),
      import('@/dev/testkit/fixtures/accountEncryptionCurrentness'),
      import('@happier-dev/protocol/account/settings/savedSecretReferenceV1'),
      import('@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1'),
      import('@happier-dev/protocol/providers/capabilities/v1'),
      import('@happier-dev/protocol/providers/ids'),
    ]);
    let holdUpgrade: ((release: (accepted: boolean) => void) => void) | undefined;
    const upgradeRequests: (string | undefined)[] = [];
    const server = new WebSocketServer({
      host: '127.0.0.1', port: 0,
      verifyClient: ({ req }, done) => {
        upgradeRequests.push(req.url);
        if (holdUpgrade) holdUpgrade(accepted => done(accepted));
        else done(true);
      },
    });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const connectionId = ProviderConnectionIdSchema.parse('pc_voice_loopback');
    const secretId = 'voice-loopback-key';
    const secretRef = formatSharedSavedSecretRefV1(secretId);
    const bearer = 'loopback-test-bearer';
    const handshakes: Readonly<{ url: string | undefined; protocols: string[] | undefined }>[] = [];
    const connected = createDeferred<import('ws').WebSocket>();
    const wire: string[] = [];
    let rejectAudioFormat = false;
    server.on('connection', (socket, request) => {
      connected.resolve(socket);
      handshakes.push({ url: request.url, protocols: request.headers['sec-websocket-protocol']?.split(',').map(value => value.trim()) });
      socket.on('message', data => {
        wire.push(String(data));
        const event = JSON.parse(String(data));
        if (event.type === 'session.update') {
          socket.send(JSON.stringify(rejectAudioFormat ? {
            type: 'error', event_id: 'format-rejected',
            error: { type: 'invalid_request_error', code: 'invalid_value', event_id: event.event_id,
              param: 'session.audio.input.format', message: 'Unsupported audio format' },
          } : { type: 'session.updated', event_id: 'configured', session: { id: 'sess_custom' } }));
        }
      });
    });
    const context = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => context as unknown as AudioContext });
    const now = Date.now;
    let elapsedMs = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + elapsedMs);
    let composed: Awaited<ReturnType<typeof environment.createRuntime>> | undefined;
    let activated = false;
    const coldStart = createVoiceSessionLifecycleController({
      getRegistry: () => {
        const registry = getVoiceAdapterRegistry();
        return { ...registry, get: (id: string) => activated ? registry.get(id) : null };
      },
      activateProvider: async () => { activated = true; },
    });
    try {
      let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
      const link = createAccountProviderActionExecuteV1({
        assertCurrent() {}, readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
        async writeCatalog(input) { catalog = input.catalog; return { status: 'updated' }; },
        readDefinitions: async () => [], now: () => 1,
      });
      const template = normalizeCustomProviderTemplateV1({
        name: 'Loopback voice', protocol: OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1,
        baseUrl: `http://127.0.0.1:${address.port}/voice/realtime`, credentialStyle: 'bearer', catalog: 'manual',
      });
      const linked = await link({ actionId: 'providers.connections.create_custom', input: {
        action: 'createCustom', connectionId, savedSecretId: secretRef, enable: true, template,
        manualModels: [
          { id: 'gpt-realtime', name: 'Gateway Realtime', imageInput: 'supported' },
          { id: 'another-model', imageInput: 'supported' },
        ],
      } }, {});
      expect(linked, JSON.stringify(linked)).toMatchObject({ ok: true });
      async function changeImageInput(imageInput: 'unknown' | 'unsupported') {
        const changed = await link({ actionId: 'providers.models.manual.add', input: {
          action: 'manualAdd', connectionId, expectedConnectionRevision: catalog.connections[0]!.revision,
          models: [{ id: 'gpt-realtime', name: 'Gateway Realtime', imageInput }],
        } }, {});
        expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true });
      }
      voiceRequest.mockImplementation(path => {
        if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
          return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: catalog } });
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [{
          resourceId: secretId, encryptionMode: 'plain', recipientEnvelope: null,
          storedContent: { t: 'plain', v: { v: 1, name: 'Loopback voice key', kind: 'apiKey', value: bearer } },
          entry: { ref: secretRef, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'openai-composed-account',
            name: 'Loopback voice key', kind: 'apiKey', revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] });
      });
      const providerId = openAiEntry().providerId;
      const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
      const provider = voice.providers[providerId]!;
      await environment.configureVoice({ ...voice, welcome: { ...voice.welcome, enabled: false }, providers: { ...voice.providers, [providerId]: {
        ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode: 'custom', providerConnectionId: connectionId },
      } } });

      composed = await environment.createRuntime(browser);
      await environment.selectConnectedAccount(null);
      storage.getState().applyMachines([], true, { sourceServerId: getActiveServerSnapshot().serverId });
      coldStart.setConfiguredProviderId(providerId);
      await coldStart.toggle(null);
      expect(coldStart.getSnapshot()).toMatchObject({ status: 'connected' });
      expect(composed.runtime.adapter.getSnapshot()).toMatchObject({ status: 'connected' });
      expect(handshakes).toEqual([{ url: '/voice/realtime?model=gpt-realtime', protocols: ['realtime', `openai-insecure-api-key.${bearer}`] }]);
      expect(hostedVadBoundary.start).not.toHaveBeenCalled();
      const socket = await connected.promise;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.send(JSON.stringify(event));
      const sent = (type: string) => wire.map(frame => JSON.parse(frame)).filter(event => event.type === type);
      async function sendMicrophone(amplitude: number) {
        const previousChunks = sent('input_audio_buffer.append').length;
        context.emitInput(Float32Array.from({ length: 2_400 }, (_, i) => amplitude * Math.sin(i / 10)));
        await vi.waitFor(() => expect(sent('input_audio_buffer.append').length).toBeGreaterThan(previousChunks));
        const audio = Buffer.from(sent('input_audio_buffer.append')[previousChunks].audio, 'base64');
        expect(Array.from({ length: audio.length / 2 }, (_, index) => audio.readInt16LE(index * 2))
          .some(sample => Math.abs(sample) > 1_000)).toBe(true);
      }
      function commitTurn(id: string, transcript: string) {
        emit({ type: 'input_audio_buffer.speech_stopped', event_id: `${id}_speech_end`, item_id: id });
        emit({ type: 'input_audio_buffer.committed', event_id: `${id}_commit`, item_id: id });
        emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: `${id}_transcript`, item_id: id, transcript });
      }
      function beginReply(id: string) {
        emit({ type: 'response.created', event_id: `${id}_begin`, response: { id, status: 'in_progress' } });
      }
      function playReply(id: string, itemId: string) {
        const samples = new Int16Array(24_000).fill(8_000);
        emit({ type: 'response.output_audio.delta', event_id: `${id}_pcm`, response_id: id, item_id: itemId,
          delta: Buffer.from(samples.buffer).toString('base64') });
      }

      emit({ type: 'session.created', event_id: 'accepted', session: { id: 'sess_custom' } });
      await vi.waitFor(() => expect(context.processor.onaudioprocess).not.toBeNull());
      await vi.waitFor(() => expect(composed!.runtime.adapter.resolveVisualTurn?.(composed!.controlSessionId)?.nativeDestination)
        .toBe('Gateway Realtime · Loopback voice'));

      {
        const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId } = await import('@/voice/session/voiceSessionStore');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
        const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
        const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
        const { useMachineComputerVoiceShare } = await import('@/components/computer/useMachineComputerVoiceShare');
        const { VoiceSharingTrigger, VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the mounted Account');
        const { scope } = accountLifetime;
        setVoiceSessionSnapshot(composed.runtime.adapter.getSnapshot(), null, { accountScope: scope, conversationScope: null });
        const feature = await getRegisteredVoiceVisualFeature();
        if (!feature?.available) throw new Error('Expected the visual feature');
        const state = applyBrowserControlEvent(createBrowserControlState(), {
          kind: 'viewOpened', eventId: 'opened', occurredAt: 1, browserSessionId: 'browser', viewId: 'tab', navigationGeneration: 0,
          target: { kind: 'externalUrl', targetId: 'form', url: 'https://form.example.test/' }, platform: 'web',
          adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
            adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
          }),
        });
        const unmountBrowser = registerBrowserRuntimeControlAdapter({ browserSessionId: 'browser', managedAutomationMachineId: 'machine',
          control: { readState: () => state, applyDispatchResult() {}, accountLifetime } });
        const questions: string[] = [];
        const unmountDialog = Modal.registerProvider({
          isRoot: true,
          showModal(config) {
            if (config.type === 'confirm') questions.push(config.message ?? '');
            return 'share-question';
          },
          hideModal() {}, hideAllModals() {}, updateCustomModalProps() {},
        });
        // The dialog frame is the platform's; the card inside it is the real one.
        const frame = createModalModuleMock({ renderCustomModals: true });
        const show = vi.spyOn(Modal, 'show').mockImplementation(frame.spies.show);
        try {
          const recipient = 'Gateway Realtime · Loopback voice';
          const service = 'OpenAI Realtime Voice';
          const sharing = { canUseBrowserTools: true, processor: service };
          const glance = React.createElement(React.Fragment, null,
            React.createElement(frame.module.ModalProvider, null, React.createElement(VoiceSharingTrigger, sharing)),
            React.createElement(VoiceVisualControls, sharing));
          const screen = await renderScreen(glance);
          try {
            await vi.waitFor(() => expect(screen.findByTestId('voice-sharing-trigger')).not.toBeNull());
            await screen.pressByTestIdAsync('voice-sharing-trigger');
            // The card names who gets the pictures, not the service the call runs on.
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('computerUse.picker.goesTo', { destination: recipient })));
            expect(screen.findByTestId('voice-browser-shared-page')).toBeNull();
            await screen.pressByTestIdAsync('voice-show-happier-share');
            await vi.waitFor(() => expect(screen.findByTestId('voice-browser-shared-page')).not.toBeNull());
            expect(screen.getTextContent()).toContain(recipient);
            const selection = feature.readVoiceVisualSelection(getVoiceSessionAttemptId());
            if (!selection) throw new Error('Expected the shared browser tab');
            await act(async () => feature.stopSharing(selection));

            const target = { kind: 'display', displayId: 'main' } as const;
            const machineScope = { serverId: scope.serverId, machineId: 'machine', source: { kind: 'machine-person', personId: scope.accountId } } as const;
            const ComputerViewer = () => {
              return useMachineComputerVoiceShare({
                feature, scope: machineScope, accountLifetime: accountLifetime!,
                selection: { sourceId: 'screen', selectedTarget: target, provider: 'cua', access: 'see', consentGranted: true,
                  approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: false } },
                execute: async () => { throw new Error('No Machine input belongs to this question'); },
              }).controls;
            };
            await screen.update(React.createElement(React.Fragment, null, glance, React.createElement(ComputerViewer)));
            await screen.pressByTestIdAsync('computer-voice-share');
            expect(questions.at(-1)).toContain(recipient);
            await act(async () => Modal.resolveConfirm('share-question', true));
            expect(screen.findByTestId('voice-glance-computer-shared')).not.toBeNull();
            expect(screen.getTextContent()).toContain(recipient);
            await screen.pressByTestIdAsync('voice-glance-computer-stop');
          } finally {
            await screen.unmount();
          }
        } finally {
          unmountBrowser();
          show.mockRestore();
          unmountDialog();
        }
      }

      await sendMicrophone(0.19);
      emit({ type: 'input_audio_buffer.speech_started', event_id: 'first_speech', item_id: 'first' });
      commitTurn('first', 'List my sessions');
      await vi.waitFor(() => expect(sent('response.create')).toHaveLength(1));
      beginReply('action_reply');
      emit({ type: 'response.done', event_id: 'action_done', response: { id: 'action_reply', status: 'completed', output: [{
        type: 'function_call', call_id: 'custom_session_list', name: 'listSessions', arguments: '{"limit":1}',
      }] } });
      await vi.waitFor(() => expect(readOpenAiFunctionCallOutputIds(wire)).toEqual(['custom_session_list']));
      const result = sent('conversation.item.create').find(event => event.item?.call_id === 'custom_session_list');
      const actionResult = JSON.parse(result.item.output);
      expect(actionResult, `Custom Session list Action returned ${actionResult.errorCode ?? 'no typed refusal'}`)
        .toMatchObject({ ok: true, sessions: expect.any(Array) });
      await vi.waitFor(() => expect(sent('response.create')).toHaveLength(2));
      beginReply('action_continuation');
      playReply('action_continuation', 'heard_reply');
      await vi.waitFor(() => expect(context.sources[0]?.start).toHaveBeenCalledOnce());
      expect(context.sources[0]!.buffer?.samples[0]).toBeGreaterThan(0.2);

      elapsedMs += 1_500;
      context.currentTime = 0.25;
      await sendMicrophone(0.32);
      emit({ type: 'input_audio_buffer.speech_started', event_id: 'interruption', item_id: 'second' });
      await vi.waitFor(() => expect(context.sources[0]?.stop).toHaveBeenCalledOnce());
      elapsedMs += 1_000;
      commitTurn('second', 'Stop and answer my new question');
      await vi.waitFor(() => {
        expect(sent('response.cancel')).toHaveLength(1);
        expect(sent('conversation.item.truncate')).toEqual([expect.objectContaining({ item_id: 'heard_reply', audio_end_ms: 250 })]);
      });
      emit({ type: 'response.done', event_id: 'cancelled_reply', response: { id: 'action_continuation', status: 'cancelled', output: [] } });
      await vi.waitFor(() => expect(sent('response.create')).toHaveLength(3));
      beginReply('recovery');
      emit({ type: 'response.output_audio.delta', event_id: 'late_pcm', response_id: 'action_continuation',
        item_id: 'heard_reply', delta: Buffer.from(new Int16Array(24_000).fill(100).buffer).toString('base64') });
      playReply('recovery', 'recovered_reply');
      await vi.waitFor(() => expect(context.sources[1]?.start).toHaveBeenCalledOnce());
      const recovered = context.sources[1]!;
      expect(recovered.buffer?.samples[0]).toBeGreaterThan(0.2);
      expect(handshakes).toHaveLength(1);
      await composed.runtime.adapter.sendContextText!({ sessionId: composed.controlSessionId, text: 'The Session finished its check.' });
      emit({ type: 'response.done', event_id: 'recovery_done', response: { id: 'recovery', status: 'completed', output: [] } });
      expect(sent('response.create')).toHaveLength(3);
      recovered.onended?.();
      await vi.waitFor(() => expect(sent('response.create')).toHaveLength(4));
      beginReply('session_report');
      emit({ type: 'response.done', event_id: 'session_report_done', response: { id: 'session_report', status: 'completed', output: [] } });
      await vi.waitFor(() => expect(composed!.runtime.adapter.getSnapshot().mode).toBe('listening'));
      await composed.runtime.adapter.prepareTextTurn!({
        controlSessionId: composed.controlSessionId,
        conversationSessionId: composed.historySessionId,
        text: 'What is in this picture?',
        media: { input: { turnId: 'custom-picture', text: 'What is in this picture?',
          parts: [{ kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([9]), captureId: 'custom-capture',
            marks: { v: 1, image: { width: 400, height: 300, scale: 1 },
              marks: [{ id: 'custom-mark', kind: 'step', at: { x: 10, y: 20 }, color: 'red', size: 'm' }] },
          }] }, isCurrent: () => true },
      })({ localId: 'custom-picture', deliveryCommand: 'interrupt_and_send', onAccepted: async () => {} });
      const pictureItems = () => sent('conversation.item.create').filter(event =>
        event.item?.content?.some((part: { type: string }) => part.type === 'input_image'));
      await vi.waitFor(() => expect(pictureItems()).toEqual([expect.objectContaining({ item: expect.objectContaining({
        role: 'user', content: [{ type: 'input_text', text: 'What is in this picture?' },
          { type: 'input_image', image_url: 'data:image/png;base64,CQ==' },
          { type: 'input_text', text: '[captureId of preceding image] custom-capture' },
          { type: 'input_text', text: expect.stringContaining('custom-mark') }],
      }) })]));
      const reconnectWireStart = wire.length;
      await expectComputerShareAcrossReconnect(async () => {
        const held = createDeferred<(accepted: boolean) => void>();
        holdUpgrade = held.resolve;
        socket.terminate();
        const release = await held.promise;
        return async () => {
          holdUpgrade = undefined;
          release(true);
          await vi.waitFor(() => {
            expect(handshakes).toHaveLength(2);
            expect(composed!.runtime.adapter.getSnapshot()).toMatchObject({ status: 'connected' });
            const replay = wire.slice(reconnectWireStart);
            expect(replay.filter(frame => frame.includes('What is in this picture?')).map(frame => JSON.parse(frame).item))
              .toEqual([{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'What is in this picture?' }] }]);
            expect(replay.join('\n')).not.toMatch(/input_image|custom-capture|custom-mark|Picture from tool call/);
          }, { timeout: 5_000 });
        };
      }, 'Gateway Realtime · Loopback voice');
      await coldStart.stop(composed.controlSessionId);
      await changeImageInput('unknown');

      const { adapter } = composed.runtime;
      const start = () => adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      rejectAudioFormat = true;
      await start();
      await vi.waitFor(() => expect(adapter.getSnapshot()).toMatchObject({
        errorCode: 'provider_setup_required', errorMessage: 'voice_session_config_rejected',
      }));
      rejectAudioFormat = false;

      const pendingUpgrade = createDeferred<(accepted: boolean) => void>();
      holdUpgrade = release => pendingUpgrade.resolve(release);
      const cancelledStart = start();
      const releaseUpgrade = await pendingUpgrade.promise;
      try {
        await adapter.stop({ sessionId: composed.controlSessionId });
        await cancelledStart;
        expect(adapter.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
        expect(handshakes).toHaveLength(3);
        expect(browser.micTracks.every(track => track.readyState === 'ended')).toBe(true);
      } finally {
        holdUpgrade = undefined;
        releaseUpgrade(false);
      }

      await start();
      expect(adapter.getSnapshot()).toMatchObject({ status: 'connected' });
      expect(handshakes).toHaveLength(4);
      expect(adapter.resolveVisualTurn?.(composed.controlSessionId)?.nativeDestination).toBeNull();
      expect(pictureItems()).toHaveLength(1);
      await adapter.stop({ sessionId: composed.controlSessionId });
      await changeImageInput('unsupported');
      expect(voiceRequest).not.toHaveBeenCalledWith('/v1/voice/token');
      voiceRequest.mockClear();

      const retargeted = await link({ actionId: 'providers.connections.endpoint.set', input: {
        action: 'setEndpointOverride', connectionId, expectedRevision: catalog.connections[0]!.revision,
        endpointTemplateId: template.endpointTemplates[0]!.id, scope: 'account',
        baseUrl: `http://localhost:${address.port}/retargeted`,
      } }, {});
      expect(retargeted, JSON.stringify(retargeted)).toMatchObject({ ok: true });
      const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
      const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
      const { t } = await import('@/text');
      const { router } = await import('expo-router');
      const lifecycle = createVoiceSessionLifecycleController({ getRegistry: getVoiceAdapterRegistry });
      lifecycle.setConfiguredProviderId(adapter.id);
      setVoiceSessionLifecycleController(lifecycle);
      const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
      function Dock() {
        const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
        return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
      }
      const dock = await renderScreen(React.createElement(Dock));
      try {
        const upgradesBeforeRefusal = upgradeRequests.length;
        await act(async () => { await lifecycle.toggle(null); });
        expect(getVoiceSessionSnapshot()).toMatchObject({
          errorMessage: 'provider_account_grant_stale',
          errorProviderError: { code: 'provider_account_grant_stale', connectionId },
        });
        expect(dock.getTextContent()).toContain(t('settingsProviders.accountAccessStale'));
        await dock.pressByTestIdAsync('voice-glance-transport-recover');
        await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith(`/(app)/settings/providers/${connectionId}`));
        expect(upgradeRequests).toHaveLength(upgradesBeforeRefusal);
        expect(handshakes).toHaveLength(4);
        expect(voiceRequest).not.toHaveBeenCalledWith('/v1/account/saved-secrets/resources/materials');
        expect(composed.requestAccountOperation).not.toHaveBeenCalled();
        expect(environment.providerFetch).not.toHaveBeenCalled();
        expect(voiceRequest).not.toHaveBeenCalledWith('/v1/voice/token');

        const approved = await link({ actionId: 'providers.connections.enabled.set', input: {
          action: 'setEnabled', connectionId, scope: 'account', enabled: true,
        } }, {});
        expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true });
        await act(async () => { await lifecycle.toggle(null); });
        expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected' });
        expect(upgradeRequests.slice(upgradesBeforeRefusal)).toEqual(['/retargeted?model=gpt-realtime']);
        expect(handshakes).toHaveLength(5);
        expect(handshakes.at(-1)?.url).toBe('/retargeted?model=gpt-realtime');
        expect(adapter.resolveVisualTurn?.(composed.controlSessionId)?.nativeDestination).toBeNull();
        expect(pictureItems()).toHaveLength(1);
      } finally {
        await dock.unmount();
        unsubscribe();
        await lifecycle.dispose();
        setVoiceSessionLifecycleController(null);
      }
    } finally {
      for (const source of context.sources) source.onended?.();
      clock.mockRestore();
      await coldStart.dispose();
      await composed?.runtime.dispose();
      composed?.hostLease.revoke();
      browser.restore();
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it.each([
    [null, 'errors.voiceServiceUnavailable'],
    ['plan_config_unavailable', 'errors.hostedVoicePlanUnavailable'],
    ['voice_bridge_unavailable', 'errors.hostedVoiceBridgeUnavailable'],
  ] as const)('presents the Hosted Start refusal %s and distinguishes an offline Home', async (reason, copy) => {
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    let composed: Awaited<ReturnType<typeof environment.createRuntime>> | undefined;
    try {
      composed = await environment.createRuntime(browser);
      const { adapter } = composed;
      const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
      const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
      const { t } = await import('@/text');
      const present = (snapshot: ReturnType<typeof adapter.getSnapshot>) => projectVoiceAttemptPresentation({
        control: resolveVoiceAttemptControl({ status: snapshot.status, sessionId: snapshot.sessionId, canStop: snapshot.canStop,
          muted: false, capturing: false, startAdmitted: false, hasRecovery: true, canDismissFailedAttempt: true, surfaceState: 'error', tone: 'error' }),
        attemptId: 'attempt', ended: false,
        errorCode: snapshot.errorCode, errorMessage: snapshot.errorMessage, errorFailureCause: snapshot.errorFailureCause,
        recoveryAction: snapshot.errorRecoveryAction ?? null,
        recoveryContext: { connectRecoveryTarget: { kind: 'unavailable' }, runtimeRecoveryTarget: null,
          attemptSessionId: snapshot.sessionId, startSessionId: null, globalStartAuthorized: false },
        serviceTitle: 'Happier', agentTitle: null, agentMachineLabel: null,
      });
      voiceRequest.mockImplementation(path => path === '/v1/voice/token'
        ? Response.json(reason ? { allowed: false, reason } : { error: 'not ready' }, { status: 503 })
        : undefined);
      await adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' }).catch(() => {});
      const refused = adapter.getSnapshot();
      expect(present(refused)).toMatchObject({ failureMessage: t(copy), recovery: { action: 'retry' } });

      // Without a connection the App sends nothing. This is its real refusal, as a Start gets it.
      const { resolveServerAccountRequestContext } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext');
      const { readSafeVoiceRuntimeFailureFacts } = await import('@/voice/runtime/voiceRuntimeFailureCode');
      storage.setState({ endpointStatus: 'offline' });
      const away = await resolveServerAccountRequestContext({ serverId: environment.accountConnection.home.id, preferScoped: true, timeoutMs: 1_000 })
        .then(() => null, error => error);
      expect(away).toMatchObject({ code: 'transport_unavailable' });
      expect(present({ ...refused, errorCode: 'provider_error', errorMessage: away.code,
        errorFailureCause: readSafeVoiceRuntimeFailureFacts(away).failureCause }).failureMessage)
        .toBe(t('settingsPlugins.targetSelection.unreachableThisHome'));
    } finally {
      storage.setState({ endpointStatus: 'online' });
      await composed?.runtime.dispose();
      composed?.hostLease.revoke();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each([true, false])('keeps the same Hosted call after a refused reconnect handshake (online: %s)', async online => {
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    const previousOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    class ReconnectingBridgeSocket extends XaiVoiceWebSocket {
      private announcedSession = false;

      override send(frame: string) {
        super.send(frame);
        if (this === XaiVoiceWebSocket.instances[0] || this.announcedSession || JSON.parse(frame).type !== 'session.update') return;
        this.announcedSession = true;
        this.emit('message', { data: JSON.stringify({ type: 'session.created', session: { id: 'sess_hosted' } }) });
      }

      override emit(type: string, event?: unknown): void {
        if (type === 'error' || type === 'open') {
          Object.defineProperty(navigator, 'onLine', { configurable: true, value: type === 'open' || online });
        }
        super.emit(type, event);
      }
    }
    vi.stubGlobal('WebSocket', ReconnectingBridgeSocket);
    XaiVoiceWebSocket.instances.length = 0;
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
        leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
        endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
      if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
    });
    let composed: Awaited<ReturnType<typeof environment.createRuntime>> | undefined;
    try {
      const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
      await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
      const call = await environment.createRuntime(browser);
      composed = call;
      const captureEnabled: boolean[] = [];
      vi.mocked(browser.micSession.ensureActive).mockRestore();
      const ensureActive = browser.micSession.ensureActive.bind(browser.micSession);
      vi.spyOn(browser.micSession, 'ensureActive').mockImplementation(async () => {
        await ensureActive();
        captureEnabled.push(browser.micTrack.enabled);
      });
      const starting = call.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '', startMuted: true });
      void starting.catch(() => {});
      await waitForTestEvent(XaiVoiceWebSocket.subscribe, () => XaiVoiceWebSocket.instances[0]?.readyState,
        state => state === XaiVoiceWebSocket.OPEN);
      const first = XaiVoiceWebSocket.instances[0]!;
      first.emit('message', { data: JSON.stringify({ type: 'session.created', session: { id: 'sess_hosted' } }) });
      await starting;
      const attemptId = call.controller?.getOwnedAttemptId();
      expect(attemptId).toBeTypeOf('number');
      expect(call.adapter.getSnapshot()).toMatchObject({ adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID, status: 'connected' });

      XaiVoiceWebSocket.refusedHandshakes = 1;
      first.emit('close', { code: 1006, reason: '' });
      const outcome = await waitForTestEvent(notify => {
        const unsubscribeSocket = XaiVoiceWebSocket.subscribe(notify);
        const unsubscribeCall = call.adapter.subscribe!(notify);
        return () => { unsubscribeSocket(); unsubscribeCall(); };
      }, () => {
        const snapshot = call.adapter.getSnapshot();
        if (snapshot.errorCode) return `ended:${snapshot.errorCode}`;
        return XaiVoiceWebSocket.instances[2]?.readyState === XaiVoiceWebSocket.OPEN && snapshot.status === 'connected'
          ? 'reconnected' : null;
      }, value => value !== null);
      expect(outcome).toBe('reconnected');
      expect(XaiVoiceWebSocket.instances[1]?.readyState).toBe(XaiVoiceWebSocket.CLOSED);
      expect(XaiVoiceWebSocket.instances[2]?.protocols).toEqual(first.protocols);
      expect(call.controller?.getOwnedAttemptId()).toBe(attemptId);
      expect(call.adapter.getSnapshot().micMuted).toBe(true);
      // A call started muted never opens the microphone, reconnecting included.
      expect(captureEnabled).toEqual([]);
      expect(voiceRequest.mock.calls.map(([path]) => path).filter(path => path.startsWith('/v1/voice/')))
        .toEqual(['/v1/voice/token']);
    } finally {
      await composed?.runtime.dispose();
      composed?.hostLease.revoke();
      XaiVoiceWebSocket.refusedHandshakes = 0;
      browser.restore();
      vi.unstubAllGlobals();
      if (previousOnline) Object.defineProperty(navigator, 'onLine', previousOnline);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });

  it.each([200, 503])('preserves the final Hosted balance decline when lease release returns %s', async releaseStatus => {
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    XaiVoiceWebSocket.instances.length = 0;
    const now = Date.now;
    let elapsedMs = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + elapsedMs);
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/voice/token') {
        const expiresAtMs = Date.now() + 1_000;
        elapsedMs += 1_001;
        return Response.json({ allowed: true, token: 'hosted-test-token', leaseId: 'hosted-final-lease',
          bindingNonce: 'hosted-test-binding', expiresAtMs, endpointUrl: 'wss://hosted.example.test/v1/realtime',
          reservedSeconds: 1, deadlineCause: 'voice_balance_depleted', purpose: 'conversation' });
      }
      if (path === '/v1/voice/session/release') {
        return Response.json(releaseStatus === 200 ? { ok: true } : { error: 'unavailable' }, { status: releaseStatus });
      }
    });
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    let composed: Awaited<ReturnType<typeof environment.createRuntime>> | undefined;
    try {
      composed = await environment.createRuntime(browser);
      const logStart = log.getLogs().length;
      const start = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      const outcome = await start.then(() => ({ kind: 'settled' }), (error: unknown) => ({ kind: 'rejected', error }));
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/token')).toHaveLength(1);
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/session/release')).toHaveLength(1);
      expect(voiceRequest).not.toHaveBeenCalledWith('/v1/voice/session/complete');
      expect(browser.captures).toHaveLength(0);
      expect(XaiVoiceWebSocket.instances).toHaveLength(0);
      expect(composed.adapter.getSnapshot()).toMatchObject({ status: 'error', errorMessage: 'voice_balance_depleted' });
      expect(outcome).toEqual({ kind: 'settled' });
      const releaseFailures = log.getLogs().slice(logStart)
        .filter(line => line.includes('"reason":"hosted_conversation_release_failed"'));
      expect(releaseFailures).toHaveLength(releaseStatus === 503 ? 1 : 0);
    } finally {
      await composed?.runtime.dispose();
      composed?.hostLease.revoke();
      clock.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('refuses a final-credit Hosted lease that expires during microphone preparation with its signed cause', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    XaiVoiceWebSocket.instances.length = 0;
    const now = Date.now;
    let elapsedMs = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + elapsedMs);
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/voice/token') {
        return Response.json({ allowed: true, token: 'hosted-test-token', leaseId: 'hosted-final-lease',
          bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 1_000, endpointUrl: 'wss://hosted.example.test/v1/realtime',
          reservedSeconds: 1, deadlineCause: 'voice_balance_depleted', purpose: 'conversation' });
      }
      if (path === '/v1/voice/session/release') return Response.json({ ok: true });
    });
    // The person answers the microphone prompt after the final second of credit has run out.
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(async () => {
      elapsedMs += 1_001;
      return browser.allocateCapture().stream;
    });
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    let composed: Awaited<ReturnType<typeof environment.createRuntime>> | undefined;
    try {
      composed = await environment.createRuntime(browser);
      const outcome = await composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' })
        .then(() => ({ kind: 'settled' }), (error: unknown) => ({ kind: 'rejected', error }));
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/token')).toHaveLength(1);
      expect(browser.captures).toHaveLength(1);
      expect(composed.adapter.getSnapshot()).toMatchObject({
        errorCode: 'voice_balance_depleted', hostedQuotaRecovery: 'admission_refused',
      });
      expect(outcome).toEqual({ kind: 'settled' });
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/session/release')).toHaveLength(1);
      expect(voiceRequest).not.toHaveBeenCalledWith('/v1/voice/session/complete');
      expect(XaiVoiceWebSocket.instances).toHaveLength(0);
    } finally {
      await composed?.runtime.dispose();
      composed?.hostLease.revoke();
      clock.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the settled Hosted transcript in order after three wordless sounds', async () => {
    const { EventEmitter } = await import('node:events');
    const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
    const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
    const { mergeVoiceSurfaceTranscriptEntries } = await import('@/components/voice/surface/mergeVoiceSurfaceTranscriptEntries');
    const pcm = Float32Array.from({ length: 2400 }, (_, index) => 0.19 * Math.sin(index / 10));
    let recognize: Parameters<Parameters<typeof openVoiceSession>[3]['stt']>[0] | undefined;
    let disposeBridge: (() => void) | undefined;
    let eventId = 0;

    class BridgeSocket extends XaiVoiceWebSocket {
      private readonly wire = new EventEmitter();

      override send(frame: string) {
        super.send(frame);
        disposeBridge ??= openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'wordless-transcript', 'conversation', {
          async *llm(messages) {
            yield { text: messages.filter(message => message.role === 'user').at(-1)?.content === 'First question?'
              ? 'First answer.' : 'Typed answer.' };
          },
          stt(emit) {
            recognize = emit;
            return { append() {}, commit() {}, close() {} };
          },
          tts: { async *synthesize() { yield Buffer.alloc(4800); } },
        }, defaultVoiceBridgeLimits, (type, fields) => {
          this.emit('message', { data: JSON.stringify({ ...fields, type, event_id: String(++eventId) }) });
        }, code => { throw new Error(code); });
        this.wire.emit('message', Buffer.from(frame));
      }
    }

    serveHostedVoiceCalls();
    const call = await openHostedVoiceCall(environment, true, BridgeSocket);
    try {
      const binding = getVoiceSessionPresentedBinding();
      if (!binding) throw new Error('Expected the mounted conversation');
      const canonical = () => readCanonicalVoiceTranscriptSnapshot(binding.conversationSessionId);
      const saved = () => selectVoiceTranscriptEntriesForConversationSession(storage.getState(), binding.conversationSessionId);
      const live = () => mergeVoiceSurfaceTranscriptEntries(saved(), canonical());
      await vi.waitFor(() => expect(call.speaker.processor.onaudioprocess).not.toBeNull());
      call.speaker.emitInput(pcm);
      expect(recognize).toBeTypeOf('function');
      recognize!({ type: 'start' });
      recognize!({ type: 'partial', text: 'First' });
      await vi.waitFor(() => expect(live().at(-1)).toMatchObject({ kind: 'user', text: 'First', transcriptState: 'partial' }));
      recognize!({ type: 'final', text: 'First question?' });
      await vi.waitFor(() => expect(saved().at(-1)).toMatchObject({ kind: 'assistant', text: 'First answer.' }));
      for (const source of call.speaker.sources) source.onended?.();

      for (let i = 0; i < 3; i++) {
        const previousRequests = call.replyRequests();
        call.speaker.emitInput(pcm);
        recognize!({ type: 'start' });
        recognize!({ type: 'final', text: '' });
        await vi.waitFor(() => expect(call.replyRequests()).toBe(previousRequests + 1));
        await settleHostedVoiceEvents();
      }

      const result = await sendVoiceSessionComposerText({
        conversationSessionId: binding.conversationSessionId, text: 'Typed question?',
        getAdapter: id => getVoiceAdapterRegistry().get(id),
        pendingPort: {
          enqueuePendingMessage: async ({ localId }) => ({ localId, accepted: true, externalHandoffClaimed: true }),
          markPendingDeliveryHandled: async () => {},
          blockPendingDelivery: async () => {},
        },
      });
      expect(result.ok).toBe(true);
      expect(call.spokenTexts()).toEqual(['Typed question?']);
      const expected = ['First question?', 'First answer.', 'Typed answer.'];
      await vi.waitFor(() => expect(saved().filter(row => row.kind !== 'note').map(row => row.text)).toEqual(expected));
      expect(live().filter(row => row.kind !== 'note').map(row => row.text)).toEqual(expected);
      expect(live().slice(-3).map(row => row.text)).toEqual(expected);
    } finally {
      await call.close();
      disposeBridge?.();
    }
  });

  it('keeps heard words when Hosted corrects a partially synthesized reply to empty', async () => {
    const { EventEmitter } = await import('node:events');
    const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
    const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const heard = 'Already heard.';
    const unfinished = 'I can check.';
    const sentPartialAudio = createDeferred<void>();
    const audioFinals: unknown[] = [];
    let disposeBridge: (() => void) | undefined;
    let question: string | undefined;
    let replies = 0;
    let eventId = 0;

    class BridgeSocket extends XaiVoiceWebSocket {
      private readonly wire = new EventEmitter();

      override send(frame: string) {
        super.send(frame);
        disposeBridge ??= openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'spoken-correction', 'conversation', {
          async *llm() {
            if (++replies === 1) {
              yield { text: heard };
              return;
            }
            if (replies === 2) {
              yield { text: `${unfinished} Starting now` };
              await sentPartialAudio.promise;
              yield { calls: [{ id: 'list-while-speaking', type: 'function',
                function: { name: 'listSessions', arguments: '{"limit":1}' } }] };
            }
          },
          stt(emit) {
            return { append() {
              if (!question) return;
              const text = question;
              question = undefined;
              emit({ type: 'start' });
              emit({ type: 'final', text });
            }, commit() {}, close() {} };
          },
          tts: { async *synthesize(text, signal) {
            if (text === heard) {
              yield Buffer.alloc(4800);
              return;
            }
            if (signal.aborted) return;
            yield Buffer.alloc(480);
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
          } },
        }, defaultVoiceBridgeLimits, (type, fields) => {
          this.emit('message', { data: JSON.stringify({ ...fields, type, event_id: String(++eventId) }) });
          if (replies === 2 && type === 'response.output_audio.delta') sentPartialAudio.resolve();
          if (type === 'response.output_audio_transcript.done') audioFinals.push(fields && 'transcript' in fields ? fields.transcript : undefined);
        }, code => { throw new Error(code); });
        this.wire.emit('message', Buffer.from(frame));
      }
    }

    serveHostedVoiceCalls();
    const call = await openHostedVoiceCall(environment, true, BridgeSocket);
    try {
      const binding = getVoiceSessionPresentedBinding();
      if (!binding) throw new Error('Expected the mounted conversation');
      const assistants = () => readCanonicalVoiceTranscriptSnapshot(binding.conversationSessionId)
        .filter(row => row.role === 'assistant' && row.final && row.text).map(row => row.text);
      const persistedAssistants = () => selectVoiceTranscriptEntriesForConversationSession(storage.getState(), binding.conversationSessionId)
        .filter(row => row.kind === 'assistant').map(row => row.text);
      await vi.waitFor(() => expect(call.speaker.processor.onaudioprocess).not.toBeNull());
      const input = Float32Array.from({ length: 2400 }, (_, index) => 0.19 * Math.sin(index / 10));
      question = 'Tell me the first result.';
      call.speaker.emitInput(input);
      await vi.waitFor(() => expect(persistedAssistants()).toEqual([heard]));
      for (const source of call.speaker.sources) source.onended?.();
      question = 'Can you check another thing?';
      call.speaker.emitInput(input);
      await vi.waitFor(() => expect(audioFinals).toEqual([heard, '']));
      await settleHostedVoiceEvents();
      expect(assistants()).toEqual([heard]);
      expect(persistedAssistants()).toEqual([heard]);
    } finally {
      await call.close();
      disposeBridge?.();
    }
  });

  it.each(['idle Stop', 'playback only', 'spoken overlap', 'protected correction',
    'unconfirmed overlap', 'acoustic false start', 'hold while thinking', 'hold while speaking', 'manual Stop', 'manual Stop speaking'] as const)(
    'keeps Hosted playback and transport consistent during %s', async mode => {
      const context = new TestVoiceAudioContext();
      const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => context as unknown as AudioContext });
      const needsWindow = typeof window === 'undefined';
      const needsDocument = typeof document === 'undefined';
      if (needsWindow) vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: globalThis.localStorage }));
      if (needsDocument) vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
      vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
      XaiVoiceWebSocket.instances.length = 0;
      hostedVadBoundary.options = null;
      hostedVadBoundary.start.mockClear();
      voiceRequest.mockImplementation(path => {
        if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
          leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
          endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
        if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
      });
      const providerId = openAiEntry().providerId;
      const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
      const provider = voice.providers[providerId]!;
      await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
        providers: { ...voice.providers, [providerId]: {
          ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode: 'happier' },
        } },
      });
      const readClock = Date.now;
      let elapsedMs = 0;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => readClock() + elapsedMs);
      let composed: Awaited<ReturnType<typeof environment.createRuntime>> | undefined;
      let stage = 'connect Hosted transport';
      try {
        composed = await environment.createRuntime(browser);
        const starting = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
        void starting.catch(() => {});
        await vi.waitFor(() => expect(XaiVoiceWebSocket.instances.at(-1)?.readyState).toBe(XaiVoiceWebSocket.OPEN));
        const socket = XaiVoiceWebSocket.instances.at(-1)!;
        const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
        const sentTypes = () => socket.sent.map(frame => JSON.parse(frame).type);
        const voicedOutput = new Int16Array(24_000).fill(8_000);
        emit({ type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted' } });
        await starting;
        expect(composed.adapter.getSnapshot()).toMatchObject({ adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID, status: 'connected' });
        stage = 'send energized microphone PCM';
        await vi.waitFor(() => expect(context.processor.onaudioprocess).not.toBeNull());
        context.emitInput(Float32Array.from({ length: 2_400 }, (_, index) => 0.19 * Math.sin(index / 10)));
        await vi.waitFor(() => expect(sentTypes()).toContain('input_audio_buffer.append'));
        const requests = () => sentTypes().filter(type => type === 'response.create').length;
        if (mode === 'idle Stop') {
          stage = mode;
          emit({ type: 'input_audio_buffer.speech_started', event_id: 'stop_start', item_id: 'stop' });
          emit({ type: 'input_audio_buffer.committed', event_id: 'stop_commit', item_id: 'stop' });
          emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'stop_final',
            item_id: 'stop', transcript: 'Stop.' });
          emit({ type: 'input_audio_buffer.speech_stopped', event_id: 'stop_end', item_id: 'stop' });
          await vi.waitFor(() => expect(sentTypes()).toContain('response.cancel'));
          expect(requests()).toBe(0);
          return;
        }
        stage = 'play assistant PCM';
        emit({ type: 'input_audio_buffer.committed', event_id: 'initial_input_commit', item_id: 'initial_user' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'initial_input_final',
          item_id: 'initial_user', transcript: 'Please answer my first question' });
        const verifyHeldInputInterruptsReply = async () => {
          const beforeHold = sentTypes().length;
          const hold = composed!.adapter.beginHoldToTalk?.({ sessionId: composed!.controlSessionId });
          expect(hold).toBeTruthy();
          expect(await hold!.ready).toBe(true);
          expect(composed!.adapter.getSnapshot()).toMatchObject({ status: 'connected', inputHeld: true });
          await vi.waitFor(() => expect(sentTypes().slice(beforeHold)).toContain('response.cancel'));
          await hold!.cancel();
          expect(sentTypes().slice(beforeHold)).toContain('input_audio_buffer.clear');
        };
        emit({ type: 'response.created', event_id: 'created', response: { id: 'response', status: 'in_progress' } });
        if (mode === 'hold while thinking') {
          await vi.waitFor(() => expect(composed!.adapter.getSnapshot().mode).toBe('thinking'));
          await verifyHeldInputInterruptsReply();
          return;
        }
        emit({ type: 'response.output_audio.delta', event_id: 'audio', response_id: 'response', item_id: 'assistant',
          delta: Buffer.from(voicedOutput.buffer).toString('base64') });
        await vi.waitFor(() => expect(context.sources).toHaveLength(1));
        const source = context.sources[0]!;
        await vi.waitFor(() => expect(source.start).toHaveBeenCalled());
        stage = 'attach the shared microphone to WebVAD';
        await vi.waitFor(() => expect(hostedVadBoundary.start).toHaveBeenCalledOnce());
        const assistantReply = 'Here is the whole answer before you continue';
        const binding = voiceSessionBindingStore.getState().getByControlSessionId(composed.controlSessionId);
        if (!binding) throw new Error('Hosted Voice did not bind its conversation');
        const readReply = () => readCanonicalVoiceTranscriptSnapshot(binding.conversationSessionId)
          .filter(entry => entry.role === 'assistant');
        stage = 'persist the assistant transcript';
        emit({ type: 'response.output_audio_transcript.done', event_id: 'assistant_final', response_id: 'response',
          item_id: 'assistant', transcript: assistantReply });
        await vi.waitFor(() => expect(readReply()).toEqual([
          expect.objectContaining({ role: 'assistant', text: assistantReply }),
        ]));
        const vad = readAttachedVad();
        if (!vad) throw new Error('Hosted Voice did not attach the browser VAD');
        expect(vad.audioContext).toBe(context);
        expect(await vad.getStream()).toBe(browser.micStream);
        expect(browser.captures).toHaveLength(1);
        expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ echoCancellation: true }) });
        context.currentTime = 0.25;

        stage = mode;
        if (mode === 'hold while speaking' || mode === 'manual Stop' || mode === 'manual Stop speaking') {
          expect(composed.adapter.getSnapshot().mode).toBe('speaking');
          if (mode === 'hold while speaking') await verifyHeldInputInterruptsReply();
          else await composed.adapter.interrupt({ sessionId: composed.controlSessionId, replyOnly: mode === 'manual Stop speaking' });
          await vi.waitFor(() => expect(source.stop).toHaveBeenCalledOnce());
          await vi.waitFor(() => expect(socket.sent.map(frame => JSON.parse(frame))
            .filter(event => event.type === 'conversation.item.truncate'))
            .toEqual([expect.objectContaining({ item_id: 'assistant', audio_end_ms: 250 })]));
          return;
        }

        if (mode === 'playback only') {
          context.emitInput(new Float32Array(2_400));
          expect(source.stop).not.toHaveBeenCalled();
          expect(sentTypes()).not.toContain('response.cancel');
          return;
        }

        if (mode === 'protected correction') {
          elapsedMs += 300;
          vad.onSpeechStart();
          emit({ type: 'input_audio_buffer.speech_started', event_id: 'correction_start', item_id: 'correction' });
          emit({ type: 'input_audio_buffer.committed', event_id: 'correction_commit', item_id: 'correction' });
          emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'correction_final',
            item_id: 'correction', transcript: 'Stop and change it to Tuesday.' });
          emit({ type: 'input_audio_buffer.speech_stopped', event_id: 'correction_end', item_id: 'correction' });
          await vi.waitFor(() => expect(sentTypes()).toEqual(expect.arrayContaining(['response.cancel', 'conversation.item.truncate'])));
          emit({ type: 'response.done', event_id: 'interrupted', response: { id: 'response', status: 'cancelled', output: [] } });
          await vi.waitFor(() => expect(requests()).toBe(1));

          stage = 'interrupt the next reply after a late stop for the first reply';
          emit({ type: 'response.created', event_id: 'next_created', response: { id: 'next_response', status: 'in_progress' } });
          emit({ type: 'response.output_audio.delta', event_id: 'next_audio', response_id: 'next_response', item_id: 'next_assistant',
            delta: Buffer.from(voicedOutput.buffer).toString('base64') });
          const nextSource = await context.sourceCreated(1);
          await nextSource.started;
          emit({ type: 'output_audio_buffer.stopped', event_id: 'late_buffer_stop', response_id: 'response' });
          emit({ type: 'response.done', event_id: 'late_response_done', response: { id: 'response', status: 'cancelled', output: [] } });
          emit({ type: 'response.output_audio_transcript.done', event_id: 'next_assistant_final', response_id: 'next_response',
            item_id: 'next_assistant', transcript: 'The updated answer for Tuesday' });
          await vi.waitFor(() => expect(readReply().at(-1)?.text).toBe('The updated answer for Tuesday'));
          expect(nextSource.stop).not.toHaveBeenCalled();
          expect(composed.adapter.getSnapshot()).toMatchObject({ status: 'connected', mode: 'speaking' });

          context.currentTime = 0.625;
          elapsedMs += 1_500;
          vad.onSpeechStart();
          emit({ type: 'input_audio_buffer.speech_started', event_id: 'next_speech', item_id: 'next_user' });
          elapsedMs += 1_000;
          emit({ type: 'input_audio_buffer.speech_stopped', event_id: 'next_speech_end', item_id: 'next_user' });
          emit({ type: 'input_audio_buffer.committed', event_id: 'next_committed', item_id: 'next_user' });
          emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'next_user_final', item_id: 'next_user',
            transcript: 'Please stop and answer my new question' });
          await vi.waitFor(() => expect(socket.sent.map(frame => JSON.parse(frame)).filter(event => event.type === 'conversation.item.truncate'))
            .toEqual([
              expect.objectContaining({ item_id: 'assistant', audio_end_ms: 250 }),
              expect.objectContaining({ item_id: 'next_assistant', audio_end_ms: 375 }),
            ]));
          return;
        }

        // The observed source may be 250 ms into this buffer while the assistant
        // has already been speaking past the normal protected opening.
        elapsedMs += 1_500;
        vad.onSpeechStart();
        expect(source.stop).toHaveBeenCalledOnce();
        expect(sentTypes()).not.toContain('response.cancel');
        expect(sentTypes()).not.toContain('conversation.item.truncate');
        if (mode === 'unconfirmed overlap' || mode === 'acoustic false start') {
          if (mode === 'unconfirmed overlap') {
            elapsedMs += 1_000;
            vad.onSpeechEnd();
          } else {
            vad.onVADMisfire();
          }
          await vi.waitFor(() => expect(context.sources[1]?.start).toHaveBeenCalled());
          const resumed = context.sources[1]!;
          expect(resumed.buffer?.samples[0]).toBeGreaterThan(0.2);
          expect(readReply()).toEqual([expect.objectContaining({ role: 'assistant', text: assistantReply })]);
          expect(sentTypes()).not.toContain('response.cancel');
          expect(sentTypes()).not.toContain('conversation.item.truncate');
          return;
        }

        emit({ type: 'input_audio_buffer.speech_started', event_id: 'speech', item_id: 'user' });
        elapsedMs += 1_000;
        emit({ type: 'input_audio_buffer.speech_stopped', event_id: 'speech_end', item_id: 'user' });
        emit({ type: 'input_audio_buffer.committed', event_id: 'committed', item_id: 'user' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'user_final', item_id: 'user',
          transcript: 'Please stop and answer my new question' });
        await vi.waitFor(() => expect(sentTypes()).toEqual(expect.arrayContaining(['response.cancel', 'conversation.item.truncate'])));
        expect(source.stop).toHaveBeenCalledOnce();
        expect(sentTypes().filter(type => type === 'response.cancel')).toHaveLength(1);
        expect(socket.sent.map(frame => JSON.parse(frame)).filter(event => event.type === 'conversation.item.truncate'))
          .toEqual([expect.objectContaining({ item_id: 'assistant', audio_end_ms: 250 })]);
      } catch (error) {
        console.error('Hosted browser fixture stopped at', stage, error);
        throw error;
      } finally {
        for (const source of context.sources) source.onended?.();
        try {
          if (composed) await composed.adapter.stop({ sessionId: composed.controlSessionId });
        } finally {
          try {
            await composed?.runtime.dispose();
          } finally {
            composed?.hostLease.revoke();
            clock.mockRestore();
            browser.restore();
          }
        }
      }
    },
  );

  it('starts paid Voice with OpenAI disabled and clears the dock warning at End', async () => {
    const { TestVoiceAudioContext } = await import('@/dev/testkit/harness/voiceWebRtcHarness');
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    const mintRequests = vi.fn(() => Response.json({ allowed: true, token: 'hosted-test-token',
      leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
      endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' }));
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/voice/token') return mintRequests();
      if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
      if (path === '/v1/voice/balance') return Response.json({ remainingSeconds: 55, monthlyIncludedSeconds: 60,
        packRemainingSeconds: 0, resetsAt: '2027-01-01T00:00:00.000Z', planId: null, status: 'low', canPurchaseTopUp: false });
    });
    const providerId = openAiEntry().providerId;
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    const provider = voice.providers[providerId]!;
    await environment.configureVoice({ ...voice, providers: { ...voice.providers, [providerId]: {
      ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode: 'happier' },
    } } });
    const { createBuiltinVoiceAdapterAssembly } = await import('@/voice/adapters/registerBuiltinVoiceAdapters');
    const { createDefaultVoiceProviderRegistry } = await import('./defaultRegistry');
    const { replaceExternalVoiceProviderProjectionAuthority, removeExternalVoiceProviderRegistration } =
      await import('./externalVoiceProviderRegistrations');
    const projection = {};
    replaceExternalVoiceProviderProjectionAuthority(null, projection, new Map());
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const assembly = createBuiltinVoiceAdapterAssembly();
    const lifecycle = createVoiceSessionLifecycleController({
      getRegistry: getVoiceAdapterRegistry,
      activateProvider: id => assembly.activateProvider(id),
    });
    lifecycle.setConfiguredProviderId(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    setVoiceSessionLifecycleController(lifecycle);
    // VoiceSessionRuntime normally connects the mounted lifecycle to the public store.
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    function Dock() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
    }
    const dock = await renderScreen(React.createElement(Dock));
    try {
      expect(createDefaultVoiceProviderRegistry().get(providerId)).toBeNull();
      await act(async () => { await lifecycle.toggle(null); });
      expect(mintRequests).toHaveBeenCalledOnce();
      const active = getVoiceSessionSnapshot();
      expect(active).toMatchObject({ adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID, status: 'connected', hostedLeaseWarningMinutes: 1 });
      expect(dock.findByType(VoiceGlance).props.model).toMatchObject({ hostedLeaseWarningMinutes: 1 });
      expect(dock.findByTestId('voice-glance-quota-low'), dock.getTextContent()).not.toBeNull();
      expect(dock.findByTestId('voice-glance-switch-own-stack')).not.toBeNull();
      expect(dock.findByTestId('voice-glance-add-minutes')).toBeNull();
      expect(dock.findByTestId('voice-glance-transport-end')).not.toBeNull();
      const controlSessionId = active.sessionId;
      if (!controlSessionId) throw new Error('The active hosted attempt has no control session');
      await act(async () => { await lifecycle.stop(controlSessionId); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'disconnected' });
      expect(getVoiceSessionSnapshot()).not.toHaveProperty('hostedLeaseWarningMinutes', 1);
      expect(dock.findByTestId('voice-glance-quota-low')).toBeNull();
      await act(async () => { await lifecycle.toggle(null); });
      const fresh = XaiVoiceWebSocket.instances.at(-1)!;
      expect(mintRequests).toHaveBeenCalledTimes(2);
      const startFrame = fresh.sent.length;
      const { sync } = await import('@/sync/syncEngine');
      const { handleUpdate } = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
      const coding = createSessionFixture({ id: 'late-coding-ready', serverId: getActiveServerSnapshot().serverId,
        latestReadyEventSeq: 2 });
      storage.getState().applySessions([coding]);
      const pushReady = (seq: number, latestReadyEventSeq: number) => act(async () => {
        await handleUpdate({ id: `ready-${seq}`, seq, createdAt: Date.now(),
          body: { t: 'update-session', id: coding.id, latestReadyEventSeq, latestReadyEventAt: Date.now() } });
      });
      const responseFrames = () => fresh.sent.slice(startFrame).map(frame => JSON.parse(frame).type)
        .filter(type => type === 'conversation.item.create' || type === 'response.create');

      // The Home can echo the prior Ready after a fresh start. The next Ready can speak in this quiet call.
      await pushReady(3, 2);
      expect(responseFrames()).toEqual([]);
      await pushReady(4, 4);
      await vi.waitFor(() => expect(responseFrames()).toContain('response.create'));
    } finally {
      await dock.unmount();
      unsubscribe();
      await lifecycle.dispose();
      setVoiceSessionLifecycleController(null);
      await assembly.dispose();
      removeExternalVoiceProviderRegistration(projection);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('shows the Home refusal on cold Hosted Voice Start without a Machine-provided adapter', async () => {
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const { t } = await import('@/text');
    const browser = installVoiceWebRtcBrowserBoundary();
    const reason = 'voice_no_allowance';
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/voice/token') return Response.json({ allowed: false, reason }, { status: 403 });
      if (path === '/v1/voice/balance') return Response.json({
        remainingSeconds: 0, monthlyIncludedSeconds: 0, packRemainingSeconds: 0, planId: null,
        resetsAt: new Date().toISOString(), status: 'no_minutes_on_plan', canPurchaseTopUp: false,
      });
    });
    const providerId = openAiEntry().providerId;
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    const provider = voice.providers[providerId]!;
    await environment.configureVoice({ ...voice, providers: { ...voice.providers, [providerId]: {
      ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode: 'happier' },
    } } });
    const { createBuiltinVoiceAdapterAssembly } = await import('@/voice/adapters/registerBuiltinVoiceAdapters');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const releaseShell = publishCommittedAppShellPluginUiProjection(() => null, undefined, undefined, undefined,
      provider => provider === HAPPIER_HOSTED_VOICE_PROVIDER_ID ? Promise.resolve() : null);
    const assembly = createBuiltinVoiceAdapterAssembly();
    const lifecycle = createVoiceSessionLifecycleController({
      getRegistry: getVoiceAdapterRegistry,
      activateProvider: id => assembly.activateProvider(id),
    });
    lifecycle.setConfiguredProviderId(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    setVoiceSessionLifecycleController(lifecycle);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    function Dock() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
    }
    const dock = await renderScreen(React.createElement(Dock));
    try {
      await act(async () => { await lifecycle.toggle(null); });
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/token')).toHaveLength(1);
      expect(getVoiceSessionSnapshot()).toMatchObject({
        status: 'error', errorCode: reason, errorMessage: reason, errorRecoveryAction: 'none',
      });
      expect(dock.getTextContent()).toContain(t('settingsVoice.pages.minutes.noMinutesYourPlan'));
      expect(dock.findByTestId('voice-glance-add-minutes')).toBeNull();
      expect(browser.peers).toHaveLength(0);
    } finally {
      await dock.unmount();
      unsubscribe();
      await lifecycle.dispose();
      setVoiceSessionLifecycleController(null);
      await assembly.dispose();
      releaseShell();
      browser.restore();
    }
  });

  it.each([true, false])('keeps actionable Setup recovery after a Home quota refusal (Pack available: %s)', async canPurchaseTopUp => {
    const { useVoiceSetupBlock } = await import('@/voice/settings/setup/VoiceSetupItem');
    const { resolveVoiceConversationsMode } = await import('@happier-dev/protocol/voice/settings/providerSelection');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { createDefaultVoiceProviderRegistry } = await import('./defaultRegistry');
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { Modal } = await import('@/modal');
    const { HappierVoiceMinutesSheet } = await import('@/voice/minutes/HappierVoiceMinutesSheet');
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const { t } = await import('@/text');
    const browser = installVoiceWebRtcBrowserBoundary();
    // This person never had a call: a kept conversation with words in it counts as the finished first try.
    storage.getState().deleteSession(OPENAI_HISTORY_SESSION_ID);
    sessionHttp.replaceSession(OPENAI_HISTORY_SESSION_ID);
    const person = createModalModuleMock();
    const show = vi.spyOn(Modal, 'show').mockImplementation(person.spies.show);
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(person.spies.alert);
    const originalPermissions = Object.getOwnPropertyDescriptor(navigator, 'permissions');
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: {
      query: async () => ({ state: 'granted' }),
    } });
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        return Response.json({ features: { voice: { enabled: true, happierVoice: { enabled: true } },
          plans: { enabled: true, paid: { enabled: true } } }, capabilities: { voice: { configured: true } } });
      }
      if (path === '/v1/voice/token') {
        return Response.json({ allowed: false, reason: 'voice_no_allowance' }, { status: 403 });
      }
      if (path === '/v1/voice/balance') {
        return Response.json({ remainingSeconds: 0, monthlyIncludedSeconds: 0, packRemainingSeconds: 0,
          planId: null, resetsAt: '2027-01-01T00:00:00.000Z', status: 'no_minutes_on_plan', canPurchaseTopUp,
          ...(canPurchaseTopUp ? { packOffers: [{ minutes: 60, amountMinor: 300, currency: 'USD' }] } : {}) });
      }
    });
    resetServerFeaturesClientForTests();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    function SetupScene() {
      const setup = useVoiceSetupBlock({ layout: 'wide' });
      return React.createElement(React.Fragment, null, React.createElement(VoiceSessionRuntime),
        setup?.renderPanel?.({ close() {} }));
    }
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    try {
      screen = await renderScreen(React.createElement(InjectedAuthProvider, {
        credentials: environment.accountConnection.credentials,
        children: React.createElement(SetupScene),
      }));
      const setup = screen;
      const phraseId = 'voice-setup.step.first_turn.phrase';
      await vi.waitFor(() => expect(setup.findByTestId(phraseId)).not.toBeNull());
      await setup.pressByTestIdAsync(phraseId);
      await vi.waitFor(() => expect(setup.getTextContent()).toContain(t('settingsVoice.pages.minutes.noMinutesYourPlan')));
      expect(getVoiceSessionSnapshot()).toMatchObject({ errorCode: 'voice_no_allowance', errorRecoveryAction: 'none' });
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/token')).toHaveLength(1);
      expect(browser.captures).toHaveLength(0);
      expect(setup.getTextContent()).toContain(t('voicePresence.dismiss'));
      expect(setup.getTextContent()).toContain(t('voiceMoments.setupNotNow'));
      expect(setup.findByTestId('voice-setup-quota-switch-own-stack')).not.toBeNull();
      if (canPurchaseTopUp) {
        await vi.waitFor(() => expect(setup.findByTestId('voice-setup-quota-add-minutes')).not.toBeNull());
        await setup.pressByTestIdAsync('voice-setup-quota-add-minutes');
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ component: HappierVoiceMinutesSheet }));
      } else {
        expect(setup.findByTestId('voice-setup-quota-add-minutes')).toBeNull();
      }
      await setup.pressByTestIdAsync('voice-setup-quota-switch-own-stack');
      await vi.waitFor(() => {
        expect(alert).not.toHaveBeenCalled();
        expect(resolveVoiceConversationsMode(
          voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1),
          createDefaultVoiceProviderRegistry(),
        )).toBe('local');
      }, { timeout: 5_000 });
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/token')).toHaveLength(1);
    } finally {
      const lifecycle = getVoiceSessionLifecycleController();
      await screen?.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      if (originalPermissions) Object.defineProperty(navigator, 'permissions', originalPermissions);
      else Reflect.deleteProperty(navigator, 'permissions');
      alert.mockRestore();
      show.mockRestore();
      disposeActionLoader();
      browser.restore();
    }
  });

  /** Happier Voice's own service: it admits the call and accepts pictures as tool results. */
  function serveHostedVoiceCalls(
    holdReconnect?: (release: () => void) => void,
    completeSession = () => Response.json({ ok: true }),
  ): void {
    class HostedVoiceSocket extends XaiVoiceWebSocket {
      private announcedSession = false;

      override emit(type: string, event?: unknown): void {
        if (type === 'open' && holdReconnect && XaiVoiceWebSocket.instances.length > 1) {
          holdReconnect(() => super.emit(type, event));
        } else {
          super.emit(type, event);
        }
      }

      override send(frame: string) {
        super.send(frame);
        const event = JSON.parse(frame);
        if (event.type === 'conversation.item.create' && event.event_id) {
          this.emit('message', { data: JSON.stringify({ type: 'conversation.item.created', client_event_id: event.event_id }) });
        }
        if (this.announcedSession || event.type !== 'session.update') return;
        this.announcedSession = true;
        this.emit('message', { data: JSON.stringify({
          type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted', happier_image_tool_results: true },
        }) });
      }
    }
    vi.stubGlobal('WebSocket', HostedVoiceSocket);
    XaiVoiceWebSocket.instances.length = 0;
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        return Response.json({ features: { voice: { enabled: true, happierVoice: { enabled: true } } }, capabilities: {} });
      }
      if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
        leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
        endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
      if (path === '/v1/voice/session/complete') return completeSession();
      if (path === '/v1/voice/session/release') return Response.json({ ok: true });
    });
  }

  it('sends from an idle Voice card before acquiring a microphone and starts capture on Unmute', async () => {
    const { changeTextTestInstance } = await import('@/dev/testkit');
    const { t } = await import('@/text');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const context = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => context as unknown as AudioContext });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', getElementById: () => ({}) }));
    serveHostedVoiceCalls();
    const { createSessionPendingHttpBoundary } = await import('@/dev/testkit/harness/sessionPendingHttpBoundary');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { DEFAULT_SESSION_CAPABILITIES } = await import('@happier-dev/protocol/features/payload/capabilities/sessionCapabilities');
    const { PENDING_INPUT_PROTOCOL_VERSION_V5 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
    const answerHostedRequest = voiceRequest.getMockImplementation();
    const pending = new Map<string, ReturnType<typeof createSessionPendingHttpBoundary>>();
    voiceRequest.mockImplementation((path, init, url) => {
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        return Response.json(createRootLayoutFeaturesResponse({
          features: { voice: { enabled: true, happierVoice: { enabled: true } } },
          capabilities: { session: { ...DEFAULT_SESSION_CAPABILITIES,
            pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 } } },
        }));
      }
      const pendingSession = /^\/v2\/sessions\/([^/]+)\/pending$/.exec(path)?.[1];
      if (pendingSession && url) {
        const sessionId = decodeURIComponent(pendingSession);
        if (!pending.has(sessionId)) pending.set(sessionId, createSessionPendingHttpBoundary(sessionId));
        const response = pending.get(sessionId)?.handle(url, init);
        if (response) return response;
      }
      return answerHostedRequest?.(path, init, url);
    });

    resetServerFeaturesClientForTests();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...voice, providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });

    function Card() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'popover' }) : null;
    }
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: accountConnection.credentials,
      children: React.createElement(React.Fragment, null, React.createElement(VoiceSessionRuntime), React.createElement(Card)) }));
    const lifecycle = getVoiceSessionLifecycleController();
    try {
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      const words = 'Say lemon please.';
      const field = screen.findAll(node => node.props?.accessibilityLabel === t('voicePresence.typeToVoice')
        && (node.props.onChangeText || node.props.onComposerChange || node.props.onChange))[0]!;
      await act(async () => { changeTextTestInstance(field, words); });
      const send = screen.findAll(node => node.props?.accessibilityLabel === t('common.send')
        && typeof node.props.onPress === 'function')[0]!;
      await act(async () => { send.props.onPress(); });
      const sent = () => XaiVoiceWebSocket.instances.flatMap(socket => socket.sent.map(frame => JSON.parse(frame)));
      await act(async () => {
        await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true }));
      });
      const active = lifecycle.getSnapshot();
      expect(active).toMatchObject({ status: 'connected', micMuted: true });
      context.emitInput(new Float32Array(2_400).fill(0.25));
      expect(sent()).not.toContainEqual(expect.objectContaining({ type: 'input_audio_buffer.append' }));
      expect({
        acquisitions: vi.mocked(navigator.mediaDevices.getUserMedia).mock.calls.length,
        tracks: browser.micTracks.map(track => ({ enabled: track.enabled, readyState: track.readyState })),
      }).toEqual({ acquisitions: 0, tracks: [] });

      await vi.waitFor(() => {
        const sentUserText = sent().filter(frame => frame.type === 'conversation.item.create' && frame.item?.role === 'user')
          .flatMap(frame => frame.item.content.map((part: { text?: string }) => part.text));
        expect(sentUserText).toEqual([expect.stringContaining(words)]);
      });

      const sessionId = active.sessionId;
      if (!sessionId) throw new Error('Expected an active control session');
      await act(async () => { await lifecycle.setMuted(sessionId, false); });
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
      expect(lifecycle.getSnapshot().micMuted).not.toBe(true);
      context.emitInput(new Float32Array(2_400).fill(0.25));
      await vi.waitFor(() => {
        expect(sent()).toContainEqual(expect.objectContaining({ type: 'input_audio_buffer.append' }));
      });
    } finally {
      await screen.unmount();
      disposeActionLoader();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each(['Privacy row', 'another device'] as const)('ends a Hosted call and asks again after withdrawal from %s', async source => {
    const [{ VoicePrivacySettingsScreen }, { Modal }, { installRealActionExecutorModuleLoader }] = await Promise.all([
      import('@/voice/settings/screens/VoicePrivacySettingsScreen'),
      import('@/modal'),
      import('@/dev/testkit/harness/actionHomesHttpHarness'),
    ]);
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    const { hostedProcessingAcceptedV1: _accepted, ...privacy } = voice.privacy;
    await environment.configureVoice({ ...voice, privacy, providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const confirmations: string[] = [];
    const unmountDialog = Modal.registerProvider({
      isRoot: true,
      showModal(config) {
        if (config.type === 'confirm') confirmations.push(config.title ?? '');
        return `hosted-disclosure-${confirmations.length}`;
      },
      hideModal() {}, hideAllModals() {}, updateCustomModalProps() {},
    });
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: accountConnection.credentials,
      children: React.createElement(React.Fragment, null,
        React.createElement(VoiceSessionRuntime), React.createElement(VoicePrivacySettingsScreen)) }));
    const lifecycle = getVoiceSessionLifecycleController();
    const withdraw = 'settings.voice.privacy.withdrawHostedProcessing';
    try {
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      expect(screen.findByTestId(withdraw)).toBeNull();
      let start!: Promise<void>;
      await act(async () => { start = lifecycle.toggle(null); });
      await vi.waitFor(() => expect(confirmations).toHaveLength(1));
      await act(async () => {
        Modal.resolveConfirm('hosted-disclosure-1', true);
        await start;
      });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
      expect(browser.micTrack.readyState).toBe('live');
      expect(voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1).privacy.hostedProcessingAcceptedV1).toBe(true);

      if (source === 'Privacy row') {
        await screen.pressByTestIdAsync(withdraw);
      } else {
        await act(async () => {
          await environment.configureVoice({ ...storage.getState().settings.voice, privacy });
        });
      }
      expect(storage.getState().settings.voice.privacy.hostedProcessingAcceptedV1).toBeUndefined();
      await act(async () => {
        await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'disconnected', canStop: false }));
      });
      expect(browser.micTrack.readyState).toBe('ended');
      expect(voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1).privacy.hostedProcessingAcceptedV1).toBeUndefined();
      expect(screen.findByTestId(withdraw)).toBeNull();
      expect(confirmations).toHaveLength(1);

      let next!: Promise<void>;
      await act(async () => { next = lifecycle.toggle(null); });
      await vi.waitFor(() => expect(confirmations).toHaveLength(2));
      expect(confirmations[1]).toBe(confirmations[0]);
      await act(async () => { Modal.resolveConfirm('hosted-disclosure-2', false); await next; });
      expect(XaiVoiceWebSocket.instances).toHaveLength(1);
    } finally {
      await screen.unmount();
      unmountDialog();
      disposeActionLoader();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('saves withdrawal with conversations disabled on the Home', async () => {
    const [{ VoicePrivacySettingsScreen }, { installRealActionExecutorModuleLoader }] = await Promise.all([
      import('@/voice/settings/screens/VoicePrivacySettingsScreen'),
      import('@/dev/testkit/harness/actionHomesHttpHarness'),
    ]);
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: accountConnection.credentials,
      children: React.createElement(VoicePrivacySettingsScreen) }));
    try {
      expect(storage.getState().settings.voice.privacy.hostedProcessingAcceptedV1).toBe(true);
      await screen.pressByTestIdAsync('settings.voice.privacy.withdrawHostedProcessing');
      expect(voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1).privacy.hostedProcessingAcceptedV1).toBeUndefined();
    } finally {
      await screen.unmount();
      disposeActionLoader();
    }
  });

  it('withdraws Hosted Hold capture when a private field opens', async () => {
    const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
    const context = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => context as unknown as AudioContext });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    const lifecycle = getVoiceSessionLifecycleController()!;
    try {
      await act(async () => { await lifecycle.toggle(null); });
      const sessionId = lifecycle.getSnapshot().sessionId!;
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected' });
      const hold = lifecycle.beginHoldToTalk(sessionId);
      if (!hold || !await hold.ready) throw new Error('Expected Hosted Voice to admit Hold');
      const sentTypes = () => XaiVoiceWebSocket.instances.flatMap(socket => socket.sent.map(frame => JSON.parse(frame).type));
      const startPrivate = sentTypes().length;
      const form = await renderScreen(React.createElement(FieldTextInput, {
        value: '', onChangeText: () => {}, accessibilityLabel: 'Secret', secureTextEntry: true,
      }));
      try {
        expect(browser.micTrack.enabled).toBe(false);
        await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ micMuted: true }));
        await vi.waitFor(() => expect(sentTypes().slice(startPrivate)).toContain('input_audio_buffer.clear'));
        context.emitInput(Float32Array.from({ length: 2_400 }, (_, index) => 0.19 * Math.sin(index / 10)));
        await hold.release();
        expect(sentTypes().slice(startPrivate)).not.toContain('input_audio_buffer.append');
        expect(sentTypes().slice(startPrivate)).not.toContain('input_audio_buffer.commit');
        expect(sentTypes().slice(startPrivate)).not.toContain('response.create');
      } finally {
        await form.unmount();
      }
      expect(browser.micTrack.enabled).toBe(false);
    } finally {
      await screen.unmount();
      await lifecycle.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('ends a Hosted call by voice and releases the microphone while the tool result is pending', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    await environment.configureVoice({
      ...acceptHostedVoiceProcessing(voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1)),
      providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
    });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    const lifecycle = getVoiceSessionLifecycleController();
    try {
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const sent = () => socket.sent.map(frame => JSON.parse(frame));
      expect(browser.micTrack.readyState).toBe('live');
      const tools = sent().flatMap(event => event.session?.tools ?? []);
      expect(tools).toContainEqual(
        expect.objectContaining({ name: 'endVoiceCall', parameters: expect.objectContaining({ properties: {} }) }),
      );
      const watch = tools.find(tool => tool.name === 'startVoiceWatch');
      expect(watch).toBeDefined();
      expect(JSON.stringify(watch.parameters)).not.toContain('"hangUp"');
      const beforeSpeech = sent().length;
      emit({ type: 'input_audio_buffer.speech_started', item_id: 'goodbye', event_id: 'goodbye_start' });
      emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'goodbye', event_id: 'goodbye_end' });
      emit({ type: 'input_audio_buffer.committed', item_id: 'goodbye', event_id: 'goodbye_commit' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'goodbye',
        event_id: 'goodbye_text', transcript: "That's all, bye." });
      await vi.waitFor(() => expect(sent().slice(beforeSpeech).map(event => event.type)).toContain('response.create'));
      emit({ type: 'response.created', event_id: 'ending', response: { id: 'ending', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'ended', response: { id: 'ending', status: 'completed', output: [
        { type: 'function_call', call_id: 'end-call', name: 'endVoiceCall', arguments: '{}' },
      ] } });
      await vi.waitFor(() => {
        expect({
          status: getVoiceSessionSnapshot().status,
          canStop: getVoiceSessionSnapshot().canStop,
          mic: browser.micTrack.readyState,
          deliveredToolResult: sent().find(event => event.item?.call_id === 'end-call')?.item.output,
        }).toEqual({ status: 'disconnected', canStop: false, mic: 'ended', deliveredToolResult: undefined });
      }, { timeout: 20_000 });
      expect(getVoiceSessionSnapshot().errorMessage).toBeUndefined();
      expect(XaiVoiceWebSocket.instances).toHaveLength(1);
    } finally {
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    'line dropped after announcement', 'line dropped before announcement', 'line dropped as the question was sent',
    'person pressed Stop', 'person pressed Stop before announcement', 'answer already began',
  ] as const)('reconnects Hosted Voice after a typed answer was interrupted: %s', async interruption => {
    const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
    const { getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    serveHostedVoiceCalls();
    const call = await openHostedVoiceCall(environment);
    try {
      const sessionId = getVoiceSessionPresentedBinding()!.conversationSessionId;
      const question = 'Which branch contains the fixtures?';
      const originalFrameCount = call.sent().length;
      const firstSocket = XaiVoiceWebSocket.instances.at(-1)!;
      const questionSent = createDeferred<void>();
      const droppedOnWrite = interruption === 'line dropped as the question was sent';
      if (droppedOnWrite) {
        const send = firstSocket.send.bind(firstSocket);
        vi.spyOn(firstSocket, 'send').mockImplementation(frame => {
          send(frame);
          const event = JSON.parse(frame);
          if (event.item?.role === 'user' && event.item.content.some((part: { text?: string }) => part.text === question)) {
            // The browser accepted the write just before losing the wire. No provider event arrives.
            firstSocket.readyState = XaiVoiceWebSocket.CLOSING;
            questionSent.resolve();
          }
        });
      }
      const submit = sendVoiceSessionComposerText({
        text: question,
        getAdapter: id => getVoiceAdapterRegistry().get(id),
        pendingPort: {
          enqueuePendingMessage: async ({ localId }) => ({ localId, accepted: true, externalHandoffClaimed: true }),
          markPendingDeliveryHandled: async () => {},
          blockPendingDelivery: async () => {},
        },
      });
      if (droppedOnWrite) await questionSent.promise;
      else await expect(submit).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      expect(call.spokenTexts()).toEqual([question]);

      const requests = (frames: ReturnType<typeof call.sent>) => frames.filter(event => event.type === 'response.create');
      const replyControl = { type: 'response.create', response: { output_modalities: ['text'] } };
      expect(requests(call.sent().slice(originalFrameCount))).toEqual(droppedOnWrite ? [] : [replyControl]);
      const responseId = 'typed_reply_before_reconnect';
      const stopBeforeAnnouncement = interruption === 'person pressed Stop before announcement';
      if (!droppedOnWrite && interruption !== 'line dropped before announcement' && !stopBeforeAnnouncement) {
        call.beginReply(responseId, 'typed_answer');
        await settleHostedVoiceEvents();
      }
      if (interruption === 'answer already began') {
        call.emit({ type: 'response.output_text.delta', response_id: responseId, item_id: 'typed_answer', delta: 'The fixtures' });
      }
      if (interruption === 'person pressed Stop' || stopBeforeAnnouncement) {
        const lifecycle = getVoiceSessionLifecycleController()!;
        const beforeStop = call.sent().length;
        await lifecycle.interrupt(lifecycle.getSnapshot().sessionId!);
        expect(call.sent().slice(beforeStop)).toContainEqual(expect.objectContaining({ type: 'response.cancel' }));
      }
      if (stopBeforeAnnouncement) call.beginReply(responseId, 'typed_answer');
      if (!droppedOnWrite) await settleHostedVoiceEvents();
      const reconnectFrameCount = call.sent().length;
      await call.reconnect();
      await submit;
      await settleHostedVoiceEvents();
      expect(call.spokenTexts()).toEqual([question, question]);
      const shouldAnswer = interruption === 'line dropped after announcement'
        || interruption === 'line dropped before announcement' || droppedOnWrite;
      const resumedControl = { ...replyControl, response: {
        ...replyControl.response, input: [{ type: 'item_reference', id: hostedVoiceReplayQuestionItemId }],
      } };
      expect(requests(call.sent().slice(reconnectFrameCount))).toEqual(shouldAnswer ? [resumedControl] : []);

      if (shouldAnswer) {
        const recoveredReply = 'The fixtures are on the release branch.';
        const recoveredId = 'typed_reply_after_reconnect';
        const recoveredItem = 'typed_answer_after_reconnect';
        call.beginReply(recoveredId, recoveredItem);
        call.emit({ type: 'response.output_text.done', response_id: recoveredId, item_id: recoveredItem, text: recoveredReply });
        call.endReply(recoveredId);
        await waitForTestEvent(storage.subscribe, () => {
          expect(readCanonicalVoiceTranscriptSnapshot(sessionId).filter(row => row.role === 'assistant' && row.text === recoveredReply)).toHaveLength(1);
        });
        expect(requests(call.sent().slice(reconnectFrameCount))).toEqual([resumedControl]);
      }
    } finally {
      await call.close();
    }
  });

  it.each(['awaiting', 'created', 'stopped'] as const)('reconnects Hosted Voice with a %s answer', async disposition => {
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    serveHostedVoiceCalls();
    const call = await openHostedVoiceCall(environment);
    try {
      const question = 'Which branch contains the fixtures?';
      const beforeQuestion = call.replyRequests();
      call.personSays(question);
      await vi.waitFor(() => expect(call.replyRequests()).toBe(beforeQuestion + 1));
      if (disposition === 'created') call.beginReply('reply_lost_before_words');
      if (disposition === 'stopped') {
        const lifecycle = getVoiceSessionLifecycleController()!;
        await lifecycle.interrupt(lifecycle.getSnapshot().sessionId!);
      }
      await settleHostedVoiceEvents();
      await call.reconnect();
      await settleHostedVoiceEvents();
      expect(call.spokenTexts().filter(text => text === question)).toEqual([question]);
      expect(call.replyRequests()).toBe(beforeQuestion + (disposition === 'stopped' ? 1 : 2));
    } finally {
      await call.close();
    }
  });

  it.each(['recovers', 'ends', 'is refused', 'is stopped by consent withdrawal'] as const)('settles typed Hosted Voice text when reconnect %s', async outcome => {
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const { t } = await import('@/text');
    const { changeTextTestInstance } = await import('@/dev/testkit');
    const { settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const reconnectOpening = createDeferred<() => void>();
    let lineCut = false;
    const completeSession = vi.fn(() => lineCut
      ? Response.json({ error: 'upstream_error' }, { status: 503 })
      : Response.json({ ok: true }));
    serveHostedVoiceCalls(reconnectOpening.resolve, completeSession);
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    function Dock() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
    }
    const screen = await renderScreen(React.createElement(React.Fragment, null,
      React.createElement(VoiceSessionRuntime), React.createElement(Dock)));
    const lifecycle = getVoiceSessionLifecycleController()!;
    const sentTexts = () => XaiVoiceWebSocket.instances.flatMap(socket => socket.sent.map(frame => JSON.parse(frame)))
      .filter(event => event.type === 'conversation.item.create' && event.item?.role === 'user')
      .flatMap(event => event.item.content.map((part: { text?: string }) => part.text));
    try {
      await act(async () => { await lifecycle.toggle(null); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
      const binding = getVoiceSessionPresentedBinding()!;
      const attemptId = getVoiceSessionAttemptId();
      lineCut = true;
      XaiVoiceWebSocket.instances[0]!.emit('close', { code: 1006, reason: '' });
      const release = await reconnectOpening.promise;
      const replacement = XaiVoiceWebSocket.instances[1]!;
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connecting', presentationState: 'reconnecting' });
      expect(replacement.readyState).toBe(XaiVoiceWebSocket.CONNECTING);
      if (outcome === 'is stopped by consent withdrawal') {
        const { hostedProcessingAcceptedV1: _accepted, ...privacy } = storage.getState().settings.voice.privacy;
        await act(async () => environment.configureVoice({ ...storage.getState().settings.voice, privacy }));
        await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'disconnected', canStop: false }));
        expect(completeSession).toHaveBeenCalled();
        expect(browser.micTrack.readyState).toBe('ended');
        expect(XaiVoiceWebSocket.instances).toHaveLength(2);
        return;
      }
      const text = 'Which branch contains the fixtures?';
      const handled = vi.fn(async () => {});
      const blocked = vi.fn(async () => {});
      let settled = false;
      const send = sendVoiceSessionComposerText({
        conversationSessionId: binding.conversationSessionId, text,
        getAdapter: id => getVoiceAdapterRegistry().get(id),
        pendingPort: {
          enqueuePendingMessage: async ({ localId }) => ({ localId, accepted: true, externalHandoffClaimed: true }),
          markPendingDeliveryHandled: handled,
          blockPendingDelivery: blocked,
        },
      }).finally(() => { settled = true; });
      await settleHostedVoiceEvents();
      expect(getVoiceSessionAttemptId(), 'Send must keep the original attempt').toBe(attemptId);
      expect(voiceRequest.mock.calls.filter(([path]) => path === '/v1/voice/token')).toHaveLength(1);
      expect(replacement.readyState).toBe(XaiVoiceWebSocket.CONNECTING);
      expect(completeSession).not.toHaveBeenCalled();
      expect(settled).toBe(false);
      expect(sentTexts()).not.toContain(text);

      if (outcome === 'ends') {
        await act(async () => lifecycle.stop(binding.controlSessionId).catch(() => undefined));
        expect(completeSession).toHaveBeenCalled();
        expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
      } else if (outcome === 'is refused') {
        replacement.emit('close', { code: 4001, reason: 'voice_balance_depleted' });
      } else {
        const field = screen.findAll(node => node.props?.accessibilityLabel === t('voicePresence.typeToVoice')
          && (node.props.onChangeText || node.props.onComposerChange || node.props.onChange))[0];
        await act(async () => { changeTextTestInstance(field, text); });
        expect(field?.props.textSource.getPrompt()).toBe(text);
        expect(screen.findByTestId('new-session-composer-send')?.props.accessibilityState).toMatchObject({ disabled: false });
        lineCut = false;
        release();
      }
      if (outcome === 'recovers') {
        await expect(send).resolves.toMatchObject({ ok: true, disposition: 'settled' });
        expect(getVoiceSessionAttemptId()).toBe(attemptId);
        expect(getVoiceSessionPresentedBinding()?.conversationSessionId).toBe(binding.conversationSessionId);
        expect(XaiVoiceWebSocket.instances).toHaveLength(2);
        expect(sentTexts().filter(words => words === text)).toEqual([text]);
        expect(completeSession).not.toHaveBeenCalled();
        expect(handled).toHaveBeenCalledOnce();
        expect(blocked).not.toHaveBeenCalled();
      } else {
        await expect(send).resolves.toMatchObject({ ok: false, reason: 'terminal_rejected' });
        if (outcome === 'is refused') {
          expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'error', errorCode: 'voice_balance_depleted' });
        }
        expect(XaiVoiceWebSocket.instances).toHaveLength(2);
        expect(sentTexts()).not.toContain(text);
        expect(handled).not.toHaveBeenCalled();
        expect(blocked).toHaveBeenCalledOnce();
      }
    } finally {
      lineCut = false;
      await screen.unmount();
      await lifecycle.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('names the Hosted picture recipient when Computer Share is pressed during reconnect', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const held = createDeferred<() => void>();
    serveHostedVoiceCalls(held.resolve);
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    try {
      const lifecycle = getVoiceSessionLifecycleController();
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
      await expectComputerShareAcrossReconnect(async () => {
        XaiVoiceWebSocket.instances[0]!.emit('close', { code: 1006, reason: '' });
        const release = await held.promise;
        return async () => {
          release();
          await waitForTestEvent(subscribeToVoiceSessionSnapshot, getVoiceSessionSnapshot, snapshot => snapshot.status === 'connected');
        };
      }, 'Happier Voice · Gemini');
    } finally {
      await screen.unmount();
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('uses what the person shares in a call started from a Session composer', async () => {
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { VoiceEnergyProvider } = await import('@/components/voice/light/useVoiceEnergy');
    const { VoiceComposerPlanetMount } = await import('@/components/voice/composer/VoiceComposerPlanetMount');
    const { installVoicePictureCanvas } = await import('@/dev/testkit/harness/voicePictureCanvas');
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const raster = await installVoicePictureCanvas();
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    resetServerFeaturesClientForTests();
    await environment.configureVoice({
      ...acceptHostedVoiceProcessing(voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1)),
      providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
    });
    const sessionAddress = { serverId: getActiveServerSnapshot().serverId, sessionId: 'open-session' };
    storage.getState().applySessions([{ ...createSessionFixture({ id: sessionAddress.sessionId, active: true }), serverId: sessionAddress.serverId }]);
    const mount = new AbortController();
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, {
      credentials: environment.accountConnection.credentials,
      children: React.createElement(VoiceEnergyProvider, {
        state: { luminosity: 0.4, energized: false, direction: 'none' }, previewTimeMs: 0,
        children: React.createElement(React.Fragment, null,
          React.createElement(VoiceSessionRuntime),
          React.createElement(VoiceComposerPlanetMount, { target: { kind: 'session', sessionAddress } })),
      }),
    }));
    try {
      await screen.pressByTestIdAsync('session-composer-voice');
      await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID }));
      expect(getVoiceSessionPresentedBinding()?.targetSessionAddress).toEqual(sessionAddress);
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const sent = () => socket.sent.map(frame => JSON.parse(frame));
      const told = () => sent().flatMap(event => event.item?.role === 'system'
        ? event.item.content.map((part: { text: string }) => part.text) : [])
        .filter(text => /(A Computer window is shared|Nothing is shared)/.test(text));

      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
      const source = { machineId: 'shared-machine', provider: 'cua' as const,
        target: { kind: 'window', displayId: ':1', windowId: 7, pid: 3 } as const };
      const binding = await feature.reviewComputerShare({ source, access: 'see', processingDestination: 'Happier Voice' },
        { sourceId: 'shared-window', accountLifetime, signal: mount.signal }).share();
      if (!('marks' in binding)) throw new Error('Expected the shared window');
      await vi.waitFor(() => expect(told().at(-1)).toMatch(/Computer window is shared.*computer\.recording\.start/s));

      feature.presentComputerCapture(binding, { ok: true, result: { status: 'captured', sourceId: 'shared-window', target: source.target,
        provider: 'cua', captureId: 'window-now', geometry: { captureWidth: 3, captureHeight: 3, nativeWidth: 3, nativeHeight: 3,
          scaleX: 1, scaleY: 1, originX: 0, originY: 0, crop: { x: 0, y: 0, width: 3, height: 3 } },
        frame: { mimeType: 'image/png', base64: raster.uri.split(',')[1]! } } });
      binding.marks.update(binding.marks.read()!.picture, 'person', [
        { id: 'cover', kind: 'blur', size: 'm', rect: { x: 0, y: 0, width: 1, height: 1 } },
      ]);
      const start = sent().length;
      emit({ type: 'input_audio_buffer.speech_started', item_id: 'spoken', event_id: 'speech_start' });
      emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'spoken', event_id: 'speech_end' });
      emit({ type: 'input_audio_buffer.committed', item_id: 'spoken', event_id: 'commit' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'spoken',
        event_id: 'transcript', transcript: 'Look at this window and record it.' });
      await vi.waitFor(() => expect(sent().slice(start).map(event => event.type)).toContain('response.create'));
      const useTool = async (callId: string, actionId: string) => {
        emit({ type: 'response.created', event_id: `${callId}_started`, response: { id: `${callId}_reply`, status: 'in_progress' } });
        emit({ type: 'response.done', event_id: `${callId}_done`, response: { id: `${callId}_reply`, status: 'completed', output: [
          { type: 'function_call', call_id: callId, name: 'action_execute', arguments: JSON.stringify({ actionId, input: {} }) },
        ] } });
        const answer = () => sent().find(event => event.item?.call_id === callId)?.item.output;
        await vi.waitFor(() => expect(answer()).toBeDefined(), { timeout: 20_000 });
        return JSON.parse(answer());
      };
      expect(await useTool('look', 'computer.capture')).toMatchObject({ ok: true, result: { captureId: 'window-now' } });
      // The start leaves the call for the shared window's Machine, which this Home does not have.
      // Without the share it never leaves: `target_unavailable`.
      expect(await useTool('record', 'computer.recording.start')).toMatchObject({ ok: false, errorCode: 'access_denied' });
    } finally {
      mount.abort();
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('answers something else while long tools run, then tells each of their results', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    const answersSessions = createDeferred<undefined>();
    try {
      const lifecycle = getVoiceSessionLifecycleController();
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      // The Home takes its time to list the Sessions.
      const answersAtOnce = voiceRequest.getMockImplementation()!;
      voiceRequest.mockImplementation((path, init, url) =>
        path === '/v2/sessions' ? answersSessions.promise : answersAtOnce(path, init, url));
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const sent = () => socket.sent.map(frame => JSON.parse(frame));
      const asked = () => sent().filter(event => event.type === 'response.create' || event.type === 'response.cancel').map(event => event.type);
      const results = () => sent().flatMap(event => event.item?.type === 'function_call_output' ? [event.item.call_id] : []);
      const before = asked().length;
      const says = async (item: string) => {
        const requests = asked().length;
        emit({ type: 'input_audio_buffer.speech_started', item_id: item, event_id: `${item}_start` });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: item, event_id: `${item}_end` });
        emit({ type: 'input_audio_buffer.committed', item_id: item, event_id: `${item}_commit` });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, event_id: `${item}_text`, transcript: item });
        await vi.waitFor(() => expect(asked().slice(requests)).toEqual(['response.create']));
        emit({ type: 'response.created', event_id: `${item}_created`, response: { id: item, status: 'in_progress' } });
      };
      const ends = (id: string, output: readonly unknown[] = []) =>
        emit({ type: 'response.done', event_id: `${id}_done`, response: { id, status: 'completed', output } });
      const listsSessions = (id: string) => ends(id, [{ type: 'function_call', call_id: `${id}_call`, name: 'action_execute',
        arguments: JSON.stringify({ actionId: 'session.list', input: {} }) }]);
      await says('first');
      listsSessions('first');
      await says('second');
      listsSessions('second');
      await says('something else');
      answersSessions.resolve(undefined);
      await vi.waitFor(() => expect([...results()].sort()).toEqual(['first_call', 'second_call']), { timeout: 20_000 });
      // Everything a result sets off has run: the reply about something else is still open and is left alone.
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(asked().slice(before)).toEqual(['response.create', 'response.create', 'response.create']);
      ends('something else');
      // The service says nothing to a bare request after its own answer, so each names the result it is for.
      for (const [told, requests] of [['one', 4], ['two', 5]] as const) {
        await vi.waitFor(() => expect(asked().slice(before)).toHaveLength(requests));
        expect(asked().at(-1)).toBe('response.create');
        expect(sent().at(-2)).toMatchObject({ item: { role: 'user', content: [{ text: expect.stringContaining('action_execute') }] } });
        emit({ type: 'response.created', event_id: `${told}_created`, response: { id: told, status: 'in_progress' } });
        ends(told);
      }
      await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', mode: 'listening' }));
      expect(asked().slice(before)).toHaveLength(5);
    } finally {
      answersSessions.resolve(undefined);
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
    }
  });

  it.each([
    { providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID, from: 'Local', to: 'Hosted' },
    { providerId: 'local_conversation', from: 'Hosted', to: 'Local' },
  ] as const)('continues saved Voice History from $from with $to selected', async ({ providerId, from }) => {
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { VoiceHistoryScreen } = await import('@/voice/history/VoiceHistoryScreen');
    const { createVoiceHistoryListRowFixture } = await import('@/voice/history/voiceConversationHistory.testkit');
    const { buildSystemSessionMetadataV1 } = await import('@happier-dev/protocol/sessions/control/contract');
    const { writeVoiceConversationBindingMetadata } = await import('@/voice/binding/voiceConversationBindingMetadata');
    const { writeVoiceConversationScopeMetadata } = await import('@/voice/persistence/voiceConversationScopeMetadata');
    const { buildRealtimeConversationRawRecord } = await import('@/voice/transcript/VoiceTranscriptProjector');
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const address = { serverId: accountConnection.home.id, sessionId: 'earlier-local-voice' };
    const earlierWords = 'Only Local heard these words';
    const metadata = from === 'Hosted' ? {
      ...createSessionFixture().metadata!,
      ...buildVoiceTranscriptHistorySessionMetadata(),
    } : writeVoiceConversationBindingMetadata(writeVoiceConversationScopeMetadata({
      ...createSessionFixture().metadata!,
      name: 'Earlier Local Voice',
      machineId: OPENAI_CREDENTIAL_MACHINE_ID,
      ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
    }, { kind: 'voice_home' }), {
      adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      conversationSessionId: address.sessionId, conversationSessionAddress: address,
      transcriptMode: 'native_session', targetSessionAddress: null, updatedAt: 0,
    });
    const conversation = createSessionFixture({ id: address.sessionId, serverId: address.serverId,
      active: from === 'Local', seq: 1, encryptionMode: 'plain', metadata });
    sessionHttp.replaceSession(conversation.id, createPlainSessionCurrentProjectionRecordFixture({
      id: conversation.id, seq: conversation.seq, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt,
      active: conversation.active, activeAt: conversation.activeAt, metadata: conversation.metadata,
      metadataVersion: conversation.metadataVersion, agentStateVersion: conversation.agentStateVersion,
    }));
    const row = await createVoiceHistoryListRowFixture(conversation, { credentials: accountConnection.credentials, mode: 'plain' });

    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const serveHosted = voiceRequest.getMockImplementation();
    const stored: Record<string, unknown>[] = [];
    voiceRequest.mockImplementation((path, init, url) => {
      if (path === '/v2/sessions/query') {
        const query = JSON.parse(String(init?.body)) as { storage: string };
        return Response.json({ sessions: query.storage === 'archived' ? [] : [row], hasNext: false,
          nextCursor: null, attentionNextCursor: null, attentionHasNext: false });
      }
      if (path === '/v2/sessions') return Response.json({ sessions: [row], hasNext: false, nextCursor: null });
      if (path === '/v2/sessions/archived') return Response.json({ sessions: [], hasNext: false, nextCursor: null });
      if (path === `/v1/sessions/${conversation.id}/messages` && (init?.method ?? 'GET') === 'GET') {
        return Response.json({ messages: [{ id: 'local-words', localId: null, seq: 1, createdAt: 1, messageRole: 'user',
          content: { t: 'plain', v: buildRealtimeConversationRawRecord({ id: 'local-words', role: 'user', text: earlierWords }) } }, ...stored],
          hasMore: false, nextBeforeSeq: null });
      }
      if (path === `/v2/sessions/${conversation.id}/messages` && init?.method === 'POST') {
        const { localId, messageRole, content } = JSON.parse(String(init.body)) as Record<string, unknown>;
        const seq = stored.length + 2;
        const note = { id: `stored-note-${seq}`, seq, localId, createdAt: seq };
        stored.push({ ...note, messageRole, content });
        return Response.json({ didWrite: true, message: note });
      }
      return serveHosted?.(path, init, url);
    });
    resetServerFeaturesClientForTests();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId });
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, {
      credentials: accountConnection.credentials,
      children: React.createElement(React.Fragment, null, React.createElement(VoiceSessionRuntime),
        React.createElement(VoiceHistoryScreen, {})),
    }));
    try {
      const continueId = `voice-history-conversation-${conversation.id}-continue`;
      await vi.waitFor(() => {
        expect(screen.findByTestId(`voice-history-conversation-${conversation.id}`), JSON.stringify({
          rows: Object.keys(storage.getState().sessionListRowsByServerId[address.serverId] ?? {}),
          requestedPages: voiceRequest.mock.calls.filter(([path]) => path.startsWith('/v2/sessions')).map(([path]) => path).slice(-8),
          errorVisible: screen.findByTestId('voice-history-conversations-error') !== null,
        })).not.toBeNull();
      }, { timeout: 5000 });
      expect(screen.findByTestId(continueId)).not.toBeNull();
      if (from === 'Hosted') return;
      const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
      const { getVoiceSessionPresentedAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
      const context = { navigate() {} };
      const start = () => executeVoiceConversationAction('ui.voice_global.start',
        { expectedAttempt: null, target: { kind: 'global' } }, context);
      const end = () => executeVoiceConversationAction('ui.voice_global.end',
        { expectedAttempt: getVoiceSessionPresentedAttemptId() }, context);
      const lifecycle = getVoiceSessionLifecycleController()!;
      await act(async () => { await lifecycle.toggle(null); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected' });
      expect(getVoiceSessionPresentedBinding()?.conversationSessionAddress).toEqual({
        sessionId: OPENAI_HISTORY_SESSION_ID, serverId: address.serverId,
      });
      await act(async () => { expect(await end()).toMatchObject({ status: 'completed' }); });
      await screen.pressByTestIdAsync(continueId);
      await vi.waitFor(() => {
        expect(getVoiceSessionSnapshot(), String(screen.findByTestId('voice-history-action-message')?.props.children ?? '')).toMatchObject({ adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID, status: 'connected' });
      });
      const socket = XaiVoiceWebSocket.instances.at(-1);
      expect(socket?.sent.join('')).not.toContain(earlierWords);
      const { t } = await import('@/text');
      await waitForTestEvent(storage.subscribe, () => expect(
        selectVoiceTranscriptEntriesForConversationSession(storage.getState(), conversation.id),
      ).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'note',
        text: t('voiceSurface.earlierConversationUnavailable', { service: 'Happier Voice' }) })])));
      expect(getVoiceSessionPresentedBinding()?.conversationSessionAddress).toEqual(address);
      await act(async () => {
        expect(await end()).toMatchObject({ status: 'completed' });
        const restarted = await start();
        expect(restarted, restarted.status === 'unavailable' ? restarted.code : '').toMatchObject({
          status: 'completed', voice: { conversationSessionAddress: address },
        });
      });
      await act(async () => {
        expect(await end()).toMatchObject({ status: 'completed' });
        storage.setState(({ settings }) => {
          const voice = structuredClone(settings.voice);
          const config = voice.providers.local_conversation!.config as { agent: object };
          config.agent = { ...config.agent, rootSessionPolicy: 'new' };
          return { settings: { ...settings, voice } };
        });
        await start();
      });
      expect(getVoiceSessionPresentedBinding()?.conversationSessionAddress).toEqual({
        sessionId: OPENAI_HISTORY_SESSION_ID, serverId: address.serverId,
      });
    } finally {
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      disposeActionLoader();
      capture.mockRestore();
      browser.restore();
    }
  });

  it('gives a tool result nobody heard its own reply, once, behind the answer to newer words', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    try {
      const lifecycle = getVoiceSessionLifecycleController();
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const sent = () => socket.sent.map(frame => JSON.parse(frame));
      // What goes out with the request for a reply. Other notes, such as what is shared, come at their own time.
      const goesOut = (from: number) => sent().slice(from).flatMap(event => event.type === 'response.create' ? ['response.create']
        : event.item?.role === 'user' && event.item.content?.[0]?.text?.includes('before you answered it') ? ['the earlier result'] : []);
      const says = async (item: string) => {
        const from = socket.sent.length;
        emit({ type: 'input_audio_buffer.speech_started', item_id: item, event_id: `${item}_start` });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: item, event_id: `${item}_end` });
        emit({ type: 'input_audio_buffer.committed', item_id: item, event_id: `${item}_commit` });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, event_id: `${item}_text`, transcript: item });
        await vi.waitFor(() => expect(goesOut(from).at(-1)).toBe('response.create'));
        emit({ type: 'response.created', event_id: `${item}_created`, response: { id: item, status: 'in_progress' } });
        return goesOut(from);
      };
      const ends = (id: string, output: readonly unknown[] = []) =>
        emit({ type: 'response.done', event_id: `${id}_done`, response: { id, status: 'completed', output } });
      const listsSessions = (id: string) => ends(id, [{ type: 'function_call', call_id: `${id}_call`, name: 'action_execute',
        arguments: JSON.stringify({ actionId: 'session.list', input: {} }) }]);
      const tells = async (id: string) => {
        const from = socket.sent.length;
        listsSessions(id);
        await vi.waitFor(() => expect(goesOut(from).at(-1)).toBe('response.create'), { timeout: 20_000 });
        emit({ type: 'response.created', event_id: `${id}_telling_created`, response: { id: `${id}_telling`, status: 'in_progress' } });
        return goesOut(from);
      };
      expect(await says('first')).toEqual(['response.create']);
      expect(await tells('first')).toEqual(['response.create']);
      // The person goes on before a word of the result was heard.
      expect(await says('something else')).toEqual(['response.create']);
      // The answer takes a tool first, and that result goes before the earlier one.
      expect(await tells('something else')).toEqual(['response.create']);
      const answered = socket.sent.length;
      ends('something else_telling');
      await vi.waitFor(() => expect(goesOut(answered)).toEqual(['the earlier result', 'response.create']));
      emit({ type: 'response.created', event_id: 'earlier_created', response: { id: 'earlier', status: 'in_progress' } });
      ends('earlier');
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(goesOut(answered)).toEqual(['the earlier result', 'response.create']);
      expect(await says('and more')).toEqual(['response.create']);
      // The steps of one request are told together at its end.
      expect(await tells('and more')).toEqual(['response.create']);
      expect(await tells('and more_telling')).toEqual(['response.create']);
      ends('and more_telling_telling');
      expect(await says('thanks')).toEqual(['response.create']);
    } finally {
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
    }
  });

  it('starts on Home without introducing a waiting Session and still reports a new request', async () => {
    const { getVoiceSessionAttemptStartedAt, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore');
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    storage.setState(current => ({ settings: { ...current.settings, voice: { ...current.settings.voice,
      privacy: { ...current.settings.voice.privacy, sharePermissionRequests: true, shareSessionSummary: true, shareToolArgs: true },
      ui: { ...current.settings.voice.ui, updates: { ...current.settings.voice.ui.updates, otherSessions: 'summaries' } },
    } } }));
    const address = { serverId: getActiveServerSnapshot().serverId, sessionId: 'earlier-session' };
    const previous = createSessionFixture({ id: address.sessionId, serverId: address.serverId, active: true, encryptionMode: 'plain',
      metadata: { path: '/work', host: 'test', name: 'An earlier Session' } });
    const row = createPlainSessionCurrentProjectionRecordFixture({
      id: previous.id, active: true, metadata: previous.metadata, metadataVersion: previous.metadataVersion,
    });
    const hydrateRequests = async (version: number, requests: NonNullable<NonNullable<typeof previous.agentState>['requests']>) => {
      environment.sessionHttp.replaceSession(address.sessionId, { ...row,
        agentStateVersion: version, agentState: JSON.stringify({ requests }),
      });
      await act(async () => {
        await sync.ensureSessionVisibleForMessageRoute(address.sessionId, {
          serverId: address.serverId, forceRefresh: true, hydrateMessages: false,
        });
      });
      expect(storage.getState().sessions[address.sessionId]?.agentState?.requests).toEqual(requests);
    };
    storage.getState().applySessions([previous]);
    const oldRequest = { tool: 'AskUserQuestion', kind: 'user_action' as const,
      arguments: { questions: [{ question: 'An old question', options: [{ label: 'Continue' }] }] }, createdAt: Date.now() - 10_000 };
    useVoiceTargetStore.getState().setLastFocusedSessionAddress(address);
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    try {
      const lifecycle = getVoiceSessionLifecycleController();
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
      expect(getVoiceSessionPresentedBinding()?.targetSessionAddress).toBeNull();
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      await hydrateRequests(previous.agentStateVersion + 1, { waiting: oldRequest });
      const sent = () => socket.sent.join('\n');
      expect(sent()).not.toContain(address.sessionId);
      expect(sent()).not.toContain('An earlier Session');
      expect(sent()).not.toContain('An old question');

      await hydrateRequests(previous.agentStateVersion + 2, { waiting: oldRequest, newRequest: {
        ...oldRequest, createdAt: getVoiceSessionAttemptStartedAt()! + 1,
      } });
      expect(sent()).toContain('newRequest');
    } finally {
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
    }
  });

  it('answers everything the person said when they go on before a reply is heard', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    try {
      const lifecycle = getVoiceSessionLifecycleController();
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const asked = () => socket.sent.map(frame => JSON.parse(frame).type).filter(type => type === 'response.create' || type === 'response.cancel');
      const say = (item: string, transcript: string) => {
        emit({ type: 'input_audio_buffer.speech_started', item_id: item, event_id: `${item}_start` });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: item, event_id: `${item}_end` });
        emit({ type: 'input_audio_buffer.committed', item_id: item, event_id: `${item}_commit` });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, event_id: `${item}_text`, transcript });
      };
      const before = asked().length;
      say('first', 'Look at the tests.');
      await vi.waitFor(() => expect(asked().slice(before)).toEqual(['response.create']));
      emit({ type: 'response.created', event_id: 'one', response: { id: 'one', status: 'in_progress' } });
      say('second', 'And fix the red one.');
      // The service makes one reply at a time and refuses a second request while the first is open.
      await vi.waitFor(() => expect(asked().slice(before)).toEqual(['response.create', 'response.cancel', 'response.create']));
      emit({ type: 'response.done', event_id: 'one_done', response: { id: 'one', status: 'cancelled', output: [] } });
      emit({ type: 'response.created', event_id: 'two', response: { id: 'two', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'two_done', response: { id: 'two', status: 'completed', output: [] } });
      say('third', 'Thank you.');
      // A finished reply is not taken back.
      await vi.waitFor(() => expect(asked().slice(before + 3)).toEqual(['response.create']));
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected' });
    } finally {
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
    }
  });

  it.each(['auto', 'live_watch', 'reconnected', 'unshared'] as const)('updates Hosted Voice when a Computer window is shared in %s and sends its marked picture before a spoken response', async scenario => {
    const recovering = scenario === 'reconnected' || scenario === 'unshared';
    const observationMode = scenario === 'live_watch' ? 'live_watch' : 'auto';
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installVoicePictureCanvas } = await import('@/dev/testkit/harness/voicePictureCanvas');
    const raster = await installVoicePictureCanvas();
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const reconnectOpening = createDeferred<() => void>();
    serveHostedVoiceCalls(recovering ? reconnectOpening.resolve : undefined);
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
      visual: { ...voice.visual, observationMode } });
    const mount = new AbortController();
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    try {
      const lifecycle = getVoiceSessionLifecycleController();
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const sent = () => socket.sent.map(frame => JSON.parse(frame));
      const tools = sent().find(event => event.type === 'session.update')?.session.tools;
      const draw = tools?.find((tool: { name: string }) => tool.name === 'media_annotation_apply');
      expect(draw?.parameters.properties.target.properties.kind.enum).toEqual(['capture']);
      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
      const source = { machineId: 'machine', provider: 'cua' as const,
        target: { kind: 'window', displayId: ':1', windowId: 7, pid: 3 } as const };
      const share = (access: 'see' | 'use') => feature.reviewComputerShare({
        source, access, processingDestination: 'Happier Voice',
      }, { sourceId: 'shared-window', accountLifetime, signal: mount.signal }).share();
      const contextUpdates = () => sent().flatMap(event => event.item?.role === 'system'
        ? event.item.content.map((part: { text: string }) => part.text) : []);
      // Only the shared-source updates; the large initial context makes a failing diff too slow to settle.
      const computerUpdates = () => contextUpdates()
        .filter(text => /^(\[Context update\]\n)?(A Computer (window|display) is shared|A Browser tab is shared|Nothing is shared)/.test(text));
      // A call that starts with nothing shared says so, or a clip that never was is left out of a message without a word.
      await vi.waitFor(() => expect(computerUpdates()).toEqual([expect.stringMatching(/Nothing is shared.*recording/)]));
      await share('see');
      await vi.waitFor(() => expect(computerUpdates()).toEqual(expect.arrayContaining([
        expect.stringMatching(/Computer window.*see.*computer.capture/i),
      ])));
      const binding = await share('use');
      if (!('marks' in binding)) throw new Error('Expected the shared window');
      await vi.waitFor(() => expect(computerUpdates()).toEqual(expect.arrayContaining([
        expect.stringMatching(/Computer window.*use.*computer.input/i),
      ])));
      const image = { width: 120, height: 80, scale: 1 };
      const questionPicture = { id: 'question-frame', image, uri: raster.noise(image.width, image.height) };
      binding.marks.present(questionPicture);
      binding.marks.update(questionPicture, 'person', [
        { id: 'question', kind: 'step', size: 's', color: 'red', at: { x: 90, y: 58 } },
      ]);
      // Annotate stays open: the person has not pressed Done.
      binding.marks.setPersonDrawing(true);
      const pointing = sent().length;
      emit({ type: 'input_audio_buffer.speech_started', item_id: 'pointing', event_id: 'point_start' });
      emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'pointing', event_id: 'point_end' });
      emit({ type: 'input_audio_buffer.committed', item_id: 'pointing', event_id: 'point_commit' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'pointing',
        event_id: 'point_transcript', transcript: 'Point to the button beside my mark.' });
      await vi.waitFor(() => expect(sent().slice(pointing).map(event => event.type)).toEqual([
        'conversation.item.create', 'response.create',
      ]));
      const guide = sent()[pointing]!.item.content.find((part: { text?: string }) => part.text?.includes(draw.name));
      const target = JSON.parse(guide?.text?.match(/Use target (\{[^\n]*?\})/)?.[1] ?? 'null');
      expect(target).toEqual({ kind: 'capture', captureRef: questionPicture.id });
      if (recovering) {
        socket.emit('close', { code: 1006, reason: '' });
        const release = await reconnectOpening.promise;
        if (scenario === 'unshared') feature.stopSharing();
        release();
        await waitForTestEvent(subscribeToVoiceSessionSnapshot, getVoiceSessionSnapshot, snapshot => snapshot.status === 'connected');
        const replacement = XaiVoiceWebSocket.instances.at(-1)!;
        expect(replacement).not.toBe(socket);
        const wire = () => replacement.sent.map(frame => JSON.parse(frame));
        await vi.waitFor(() => expect(wire().filter(event => event.type === 'response.create')).toHaveLength(1));
        const events = wire();
        const pictures = events.filter(event => event.item?.content?.some((part: { type: string }) => part.type === 'input_image'));
        expect(pictures).toHaveLength(scenario === 'unshared' ? 0 : 1);
        if (scenario === 'reconnected') expect(events.indexOf(pictures[0])).toBeLessThan(events.findIndex(event => event.type === 'response.create'));
        return;
      }
      emit({ type: 'response.created', event_id: 'point_reply', response: { id: 'point-reply', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'point_done', response: { id: 'point-reply', status: 'completed', output: [{
        type: 'function_call', call_id: 'draw-arrow', name: draw.name, arguments: JSON.stringify({
          target, operations: [
            { kind: 'mark.add', mark: { id: 'answer-arrow', kind: 'arrow', color: 'blue', size: 'm',
              from: { x: 100, y: 100 }, to: { x: 500, y: 500 } } },
            { kind: 'mark.add', mark: { id: 'second-arrow', kind: 'arrow', color: 'blue', size: 'm',
              from: { x: 600, y: 200 }, to: { x: 700, y: 300 } } },
          ],
        }),
      }] } });
      await vi.waitFor(() => expect(binding.marks.read()).toMatchObject({
        picture: { id: questionPicture.id }, voice: { marks: [{ id: 'answer-arrow' }, { id: 'second-arrow' }] },
      }));

      await vi.waitFor(() => {
        const toolResult = sent().find(event => event.item?.call_id === 'draw-arrow')?.item;
        expect(toolResult && JSON.parse(toolResult.output)).toMatchObject({ ok: true });
        expect(sent().at(-1)?.type).toBe('response.create');
      });
      emit({ type: 'response.created', event_id: 'draw_reply', response: { id: 'draw-reply', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'draw_done', response: { id: 'draw-reply', status: 'completed', output: [] } });
      await vi.waitFor(() => expect(binding.marks.read()).toMatchObject({
        person: { marks: [{ id: 'question' }] }, voice: { marks: [{ id: 'answer-arrow' }, { id: 'second-arrow' }] },
      }));

      const { HeldComputerAnnotation } = await import('@/components/computer/HeldComputerAnnotation');
      const { useMachineComputerVoiceShare } = await import('@/components/computer/useMachineComputerVoiceShare');
      if (!feature?.available) throw new Error('Expected Voice visual help');
      const mountedFeature = feature;
      const shownWindow = binding;
      function HeldViewer() {
        const { heldAnnotation } = useMachineComputerVoiceShare({ feature: mountedFeature, accountLifetime: accountLifetime!,
          scope: { serverId: accountLifetime!.scope.serverId, machineId: source.machineId,
            source: { kind: 'machine-person', personId: accountLifetime!.scope.accountId } },
          selection: { sourceId: shownWindow.sourceId, selectedTarget: source.target, provider: source.provider,
            access: 'use', consentGranted: true, approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: false } },
          execute: async () => { throw new Error('Undo the held drawing without contacting the Machine'); },
        });
        return heldAnnotation ? React.createElement(HeldComputerAnnotation, { annotation: heldAnnotation }) : null;
      }
      const viewer = await renderScreen(React.createElement(HeldViewer));
      const { EventEmitter, once } = await import('node:events');
      const { createGeminiLlm } = await import('../../../../../packages/voice-realtime-bridge/src/adapters');
      const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
      const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
      type GeminiPart = { inlineData?: { data: string }; text?: string };
      const requests: { contents: { parts: GeminiPart[] }[] }[] = [];
      const nextFetch = globalThis.fetch;
      const gemini = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (new URL(input instanceof Request ? input.url : input).hostname !== 'generativelanguage.googleapis.com') {
          return nextFetch(input, init);
        }
        requests.push(JSON.parse(String(init?.body)));
        return new Response('data: ' + JSON.stringify({
          candidates: [{ content: { role: 'model', parts: [{ text: 'Ready.' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 },
        }) + '\n\n');
      });
      const wire = new EventEmitter();
      const replies = new EventEmitter();
      const stopBridge = openVoiceSession(wire as Parameters<typeof openVoiceSession>[0], 'hosted-computer-undo', 'conversation', {
        llm: createGeminiLlm({ model: 'gemini-2.5-flash-lite', apiKey: 'fixture' }),
        stt: onEvent => ({ append() {}, commit() { onEvent({ type: 'final', text: 'What did you mark?' }); }, close() {} }),
        tts: { async *synthesize() {} },
      }, defaultVoiceBridgeLimits, (type, fields) => { replies.emit(type, fields); },
      code => { replies.emit('error', new Error(code)); }, undefined, {}, { imageInput: true });
      async function askAboutTheArrows(id: string) {
        const start = sent().length;
        emit({ type: 'input_audio_buffer.speech_started', item_id: id, event_id: `${id}_start` });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: id, event_id: `${id}_end` });
        emit({ type: 'input_audio_buffer.committed', item_id: id, event_id: `${id}_commit` });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id,
          event_id: `${id}_text`, transcript: 'What did you mark?' });
        await vi.waitFor(() => expect(sent().slice(start).map(event => event.type)).toEqual([
          'conversation.item.create', 'response.create',
        ]));
        const frames = sent().slice(start);
        const done = once(replies, 'response.done', { signal: AbortSignal.timeout(3000) });
        // The bridge hears the question itself; the App adds only its picture.
        wire.emit('message', Buffer.from(JSON.stringify({ type: 'session.update', session: { output_modalities: ['text'], turn_detection: null } })));
        wire.emit('message', Buffer.from(JSON.stringify({ type: 'input_audio_buffer.append', audio: Buffer.alloc(480).toString('base64') })));
        wire.emit('message', Buffer.from(JSON.stringify({ type: 'input_audio_buffer.commit' })));
        wire.emit('message', Buffer.from(JSON.stringify(frames[0])));
        wire.emit('message', Buffer.from(JSON.stringify(frames[1])));
        expect((await done)[0].response.status).toBe('completed');
        emit({ type: 'response.created', event_id: `${id}_reply`, response: { id: `${id}_answer`, status: 'in_progress' } });
        emit({ type: 'response.done', event_id: `${id}_done`, response: { id: `${id}_answer`, status: 'completed', output: [] } });
        const contents = requests.at(-1)?.contents ?? [];
        expect(contents.flatMap(content => content.parts.filter(part => part.inlineData))).toHaveLength(1);
        return contents.at(-1)?.parts ?? [];
      }
      try {
        const beforeUndo = await askAboutTheArrows('arrows');
        await viewer.pressByTestIdAsync('annotator-undo');
        expect(binding.marks.read()).toMatchObject({
          person: { marks: [{ id: 'question' }] }, voice: { marks: [{ id: 'answer-arrow' }] },
        });
        const afterUndo = await askAboutTheArrows('one-arrow');
        const imageOf = (parts: GeminiPart[]) => parts.find(part => part.inlineData)?.inlineData?.data;
        expect(imageOf(beforeUndo)).toBe(questionPicture.uri.split(',')[1]);
        expect(imageOf(afterUndo)).toBe(imageOf(beforeUndo));
        const marksOf = (parts: { text?: string }[]) => JSON.parse(parts.find(part => part.text?.startsWith('[Marks on preceding image]\n'))?.text?.split('\n')[1] ?? 'null');
        expect(marksOf(beforeUndo)).toMatchObject({
          marks: [{ id: 'question' }], voiceMarks: [{ id: 'answer-arrow' }, { id: 'second-arrow' }],
        });
        const remaining = marksOf(afterUndo);
        expect(remaining).toMatchObject({
          marks: [{ id: 'question' }], voiceMarks: [{ id: 'answer-arrow', from: { x: 100, y: 100 }, to: { x: 500, y: 500 } }],
        });
        const captureRef = afterUndo.find(part => part.text?.startsWith('[captureId of preceding image] '))?.text?.split(' ').at(-1);
        expect(captureRef).toBe(questionPicture.id);
        const [arrow] = remaining.voiceMarks;
        const moved = { ...arrow, to: { x: 600, y: 700 } };
        expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
          scope: accountLifetime.scope, target: { kind: 'capture', captureRef: captureRef! },
          operations: [{ kind: 'mark.update', mark: moved }],
        } })).toEqual({ status: 'replaced' });
        expect(binding.marks.read()?.voice.marks).toMatchObject([{ id: arrow.id, to: { x: 72, y: 56 } }]);
        expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
          scope: accountLifetime.scope, target: { kind: 'capture', captureRef: captureRef! },
          operations: [{ kind: 'mark.remove', id: arrow.id }],
        } })).toEqual({ status: 'replaced' });
        const afterRemoval = marksOf(await askAboutTheArrows('removed'));
        expect(afterRemoval).toMatchObject({ marks: [{ id: 'question' }], voiceMarks: [] });
        expect(binding.marks.read()).toMatchObject({ person: { marks: [{ id: 'question' }] }, voice: { marks: [] } });
      } finally {
        stopBridge();
        gemini.mockRestore();
        await viewer.unmount();
      }

      if (observationMode === 'live_watch') return;
      const picture = { id: 'held-frame', image, uri: raster.noise(image.width, image.height) };
      binding.marks.present(picture);
      const marks = [
        { id: 'step', kind: 'step', size: 's', color: 'red', at: { x: 90, y: 58 }, note: 'Visible note' },
        { id: 'covered-step', kind: 'step', size: 's', color: 'red', at: { x: 20, y: 23 }, note: 'Hidden step note' },
        { id: 'covered-text', kind: 'text', size: 's', color: 'red', at: { x: 12, y: 15 }, text: 'Hidden label' },
        { id: 'around', kind: 'rectangle', size: 's', color: 'red', rect: { x: 9, y: 11, width: 90, height: 55 } },
        { id: 'covered', kind: 'blur', size: 's', rect: { x: 10, y: 12, width: 45, height: 26 } },
      ] satisfies ImageMarksDocumentV1['marks'];
      binding.marks.update(picture, 'person', marks);
      const expectCover = (uri: string, origin = { x: 0, y: 0 }) => {
        for (const [x, y] of [[10, 12], [54, 37]] as const) {
          expect(raster.pixel(uri, x - origin.x, y - origin.y)).toEqual([0, 0, 0, 255]);
        }
        expect(raster.pixel(uri, 80 - origin.x, 62 - origin.y)).toEqual(raster.pixel(picture.uri, 80, 62));
      };
      const start = sent().length;
      // Keep preparation in flight while the second utterance is admitted by the audio and transcript owners.
      const firstDecodeStarted = createDeferred<void>();
      const finishFirstDecode = createDeferred<void>();
      const finishSecondDecode = createDeferred<void>();
      const setImageSource = Object.getOwnPropertyDescriptor(Image.prototype, 'src')!.set!;
      const decode = vi.spyOn(Image.prototype, 'src', 'set')
        .mockImplementationOnce(function (this: HTMLImageElement, uri: string) {
          firstDecodeStarted.resolve();
          void finishFirstDecode.promise.then(() => setImageSource.call(this, uri));
        })
        .mockImplementationOnce(function (this: HTMLImageElement, uri: string) {
          void finishSecondDecode.promise.then(() => setImageSource.call(this, uri));
        });
      try {
        emit({ type: 'input_audio_buffer.speech_started', item_id: 'first-words', event_id: 'first_start' });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'first-words', event_id: 'first_end' });
        emit({ type: 'input_audio_buffer.committed', item_id: 'first-words', event_id: 'first_commit' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'first-words',
          event_id: 'first_transcript', transcript: 'Look at this window.' });
        await firstDecodeStarted.promise;
        expect(sent()).toHaveLength(start);
        emit({ type: 'input_audio_buffer.speech_started', item_id: 'spoken', event_id: 'speech_start' });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'spoken', event_id: 'speech_end' });
        emit({ type: 'input_audio_buffer.committed', item_id: 'spoken', event_id: 'commit' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'spoken',
          event_id: 'transcript', transcript: 'What did I mark?' });
        const conversation = getVoiceSessionPresentedBinding();
        if (!conversation) throw new Error('Expected the Hosted Voice transcript');
        await waitForTestEvent(storage.subscribe, () => expect(
          readCanonicalVoiceTranscriptSnapshot(conversation.conversationSessionId),
        ).toContainEqual(expect.objectContaining({ role: 'user', text: 'What did I mark?' })));
        expect(sent()).toHaveLength(start);
      } finally {
        finishFirstDecode.resolve();
        finishSecondDecode.resolve();
        decode.mockRestore();
      }
      await vi.waitFor(() => expect(sent().slice(start).map(event => event.type)).toEqual([
        'conversation.item.create', 'response.create',
      ]));
      // Spoken words are answered aloud, also when a shared picture goes with them.
      expect(sent().at(-1)).toEqual({ type: 'response.create' });
      const [imagePart, capturePart, marksPart, drawingGuide] = sent()[start]?.item.content;
      const parts = [imagePart, capturePart, marksPart];
      expect(drawingGuide.text).toContain('{"kind":"capture","captureRef":"held-frame"}');
      expect(parts).toEqual([
        { type: 'input_image', image_url: expect.stringMatching(/^data:image\/png;base64,/) },
        // The model clicks on the picture it is shown, so it needs that picture's own capture.
        { type: 'input_text', text: '[captureId of preceding image] held-frame' },
        { type: 'input_text', text: expect.stringContaining('"id":"step"') },
      ]);
      expectCover(parts[0].image_url);
      expect(parts[2].text).toContain('Visible note');
      expect(parts[2].text).toContain('"id":"around"');
      expect(parts[2].text).not.toMatch(/covered|Hidden/i);
      emit({ type: 'response.created', event_id: 'started', response: { id: 'reply', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'finished', response: { id: 'reply', status: 'completed', output: [] } });
      // The person's marks stay visible and go with the next question too: the service kept no picture.
      await vi.waitFor(() => expect(binding.marks.read()?.person.marks).toEqual(marks));
      const followUp = sent().length;
      emit({ type: 'input_audio_buffer.speech_started', item_id: 'spoken-again', event_id: 'next-start' });
      emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'spoken-again', event_id: 'next-end' });
      emit({ type: 'input_audio_buffer.committed', item_id: 'spoken-again', event_id: 'next-commit' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'spoken-again',
        event_id: 'next-transcript', transcript: 'And now?' });
      await vi.waitFor(() => expect(sent().slice(followUp).map(event => event.type)).toEqual([
        'conversation.item.create', 'response.create',
      ]));
      expectCover(sent()[followUp]!.item.content[0].image_url);
      emit({ type: 'response.created', event_id: 'followed', response: { id: 'follow-up', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'followed_done', response: { id: 'follow-up', status: 'completed', output: [] } });

      // Exercise the held source's existing crop path. The current held palette has the crop tool disabled.
      const crop = { x: 8, y: 10, width: 100, height: 60 };
      binding.marks.update(picture, 'person', [...marks]);
      Object.assign(binding.marks.read()!.person, { crop });
      const cropped = sent().length;
      emit({ type: 'input_audio_buffer.speech_started', item_id: 'cropped', event_id: 'crop_start' });
      emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'cropped', event_id: 'crop_end' });
      emit({ type: 'input_audio_buffer.committed', item_id: 'cropped', event_id: 'crop_commit' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'cropped',
        event_id: 'crop_transcript', transcript: 'And in this part?' });
      await vi.waitFor(() => expect(sent().slice(cropped).map(event => event.type)).toEqual([
        'conversation.item.create', 'response.create',
      ]));
      const [croppedImage, ...croppedText] = sent()[cropped]!.item.content;
      expect(raster.size(croppedImage.image_url)).toEqual({ width: crop.width, height: crop.height });
      expectCover(croppedImage.image_url, crop);
      // Marks address the whole picture, so none goes with a part of it.
      expect(croppedText).toEqual([]);
      emit({ type: 'response.created', event_id: 'crop_answer', response: { id: 'crop-reply', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'crop_done', response: { id: 'crop-reply', status: 'completed', output: [] } });
      await vi.waitFor(() => expect(binding.marks.read()?.person).toMatchObject({ crop, marks }));

      // An ordinary window is far larger than one message to the service.
      const full = { width: 1920, height: 1080 };
      feature.presentComputerCapture(binding, { ok: true, result: { status: 'captured', sourceId: 'shared-window', target: source.target,
        provider: 'cua', captureId: 'full-window', geometry: { captureWidth: full.width, captureHeight: full.height,
          nativeWidth: full.width, nativeHeight: full.height, scaleX: 1, scaleY: 1, originX: 0, originY: 0, crop: { x: 0, y: 0, ...full } },
        frame: { mimeType: 'image/png', base64: raster.noise(full.width, full.height).split(',')[1] } } });
      const wide = binding.marks.read()?.picture;
      if (!wide) throw new Error('Expected the captured window');
      binding.marks.update(wide, 'person', [
        { id: 'far', kind: 'step', size: 'm', color: 'red', at: { x: 1800, y: 1000 } },
        { id: 'hidden', kind: 'blur', size: 's', rect: { x: 0, y: 0, width: 960, height: 540 } },
      ]);
      // A person's picture and a tool's picture travel in one request beside the instructions, tools and words.
      const expectSmallPicture = (uri: string, mimeType: string) => {
        const [format, base64] = uri.split(';base64,');
        expect(format).toBe(`data:${mimeType}`);
        expect(base64!.length).toBeLessThanOrEqual(VOICE_WEBRTC_LIMITS.outboundControlBytes / 3);
        const { width, height } = raster.size(uri);
        expect(width / height).toBeCloseTo(full.width / full.height, 1);
        const [red, green, blue] = raster.pixel(uri, 0, 0)!; // The covered corner.
        expect(Math.max(red!, green!, blue!)).toBeLessThan(16);
      };
      const large = sent().length;
      emit({ type: 'input_audio_buffer.speech_started', item_id: 'large', event_id: 'large_start' });
      emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'large', event_id: 'large_end' });
      emit({ type: 'input_audio_buffer.committed', item_id: 'large', event_id: 'large_commit' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'large',
        event_id: 'large_transcript', transcript: 'What is in the corner?' });
      await vi.waitFor(() => expect(sent().slice(large).map(event => event.type)).toEqual([
        'conversation.item.create', 'response.create',
      ]), { timeout: 20_000 });
      const [picture1080, capture1080, marks1080] = sent()[large]!.item.content;
      expectSmallPicture(picture1080.image_url, 'image/webp');
      // The capture keeps the real window's own pixels; its marks are in thousandths of it, as Voice points and presses.
      expect(capture1080.text).toBe('[captureId of preceding image] full-window');
      expect(marks1080.text).toContain('"coordinateSpace":"normalized_1000"');
      expect(marks1080.text).toContain('"at":{"x":938,"y":926}');

      raster.encodesWebp = false; // WebKit cannot encode WebP.
      // While a question waits, and while Voice makes a reply or runs a step for it, the call says that it works.
      await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('thinking'));
      emit({ type: 'response.created', event_id: 'looking', response: { id: 'look', status: 'in_progress' } });
      await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('thinking'));
      emit({ type: 'response.done', event_id: 'looked', response: { id: 'look', status: 'completed', output: [{
        type: 'function_call', call_id: 'look-again', name: 'action_execute',
        arguments: JSON.stringify({ actionId: 'computer.capture', input: {} }),
      }] } });
      const toolResult = () => sent().find(event => event.item?.call_id === 'look-again')?.item;
      await vi.waitFor(() => expect(toolResult()).toBeDefined(), { timeout: 20_000 });
      expect(JSON.parse(toolResult().output)).toMatchObject({ ok: true, result: { captureId: 'full-window' } });
      expectSmallPicture(toolResult().image.image_url, 'image/jpeg');
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', mode: 'thinking' });
      emit({ type: 'response.created', event_id: 'saying', response: { id: 'said', status: 'in_progress' } });
      emit({ type: 'response.done', event_id: 'said_done', response: { id: 'said', status: 'completed', output: [] } });
      await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', mode: 'listening' }));
      binding.release();
      await vi.waitFor(() => expect(computerUpdates().at(-1)).toMatch(/nothing is shared/i));

      const row = { key: 'form', browserSessionId: 'browser', viewId: 'view', navigationGeneration: 0,
        url: 'https://form.example.test/', title: 'Form', platform: 'web' as const };
      const shareTab = (access: 'see' | 'use') => feature.mountVoiceBrowserPicker({ machineId: 'machine', accountLifetime,
        processingDestination: 'Happier Voice', listViews: () => [row], readView: () => row,
      }, mount.signal)?.disclose({ key: 'form', access })?.share();
      expect(shareTab('see')).toBe(true);
      await vi.waitFor(() => expect(computerUpdates().at(-1)).toMatch(/Browser tab.*see mode.*semanticSnapshot/i));
      expect(computerUpdates().at(-1)).toMatch(/asks to switch to Use.*wait for the person/);
      expect(computerUpdates().at(-1)).not.toContain('setValue');
      expect(shareTab('use')).toBe(true);
      await vi.waitFor(() => expect(computerUpdates().at(-1)).toMatch(/Browser tab.*use mode.*setValue.*reviewedClick/i));
      feature.stopSharing(feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!);
      await vi.waitFor(() => expect(computerUpdates().at(-1)).toMatch(/nothing is shared/i));
    } finally {
      mount.abort();
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each(['while speaking', 'after the final transcript', 'before reply acknowledgement',
    'during a tool follow-up', 'during picture refusal', 'during picture cancellation'] as const)(
    'answers a shared page question before a Session report due %s', async timing => {
      const { EventEmitter } = await import('node:events');
      const { randomUUID } = await import('node:crypto');
      const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
      const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
      const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
      const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
      const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
      const { installVoicePictureCanvas } = await import('@/dev/testkit/harness/voicePictureCanvas');
      const { useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore');
      const { voiceHooks } = await import('@/voice/context/voiceHooks');
      const raster = await installVoicePictureCanvas();
      const question = 'What is beside my mark?';
      const report = 'The migration check passed.';
      const answer = 'The button beside your mark is Save.';
      const spoken: string[] = [];
      const pictures: string[] = [];
      const errors: unknown[] = [];
      const bridgeEvents: string[] = [];
      const letToolFinish = createDeferred<void>();
      let forwardPicture: (() => void) | undefined;
      let forwardReplyStart: (() => void) | undefined;
      let pictureEventId: string | undefined;
      let replyStarted = false;
      const releaseAnswer = createDeferred<void>();
      let speech: 'start' | 'final' | 'noise' | 'empty' | undefined;
      let forwardSpeechEnd: (() => void) | undefined;
      let disposeBridge: (() => void) | undefined;

      class BridgeSocket extends XaiVoiceWebSocket {
        private readonly wire = new EventEmitter();

        override send(frame: string) {
          super.send(frame);
          disposeBridge ??= openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'spoken-page-report', 'conversation', {
            async *llm(messages) {
              if (timing === 'during a tool follow-up' && !replyStarted) {
                replyStarted = true;
                await letToolFinish.promise;
                yield { calls: [{ id: 'list-page-sessions', type: 'function',
                  function: { name: 'listSessions', arguments: '{"limit":1}' } }] };
                return;
              }
              const input = messages.filter(message => message.role === 'user').at(-1);
              for (const part of input?.parts ?? []) {
                if (part.type === 'image') pictures.push(part.data);
              }
              await releaseAnswer.promise;
              yield { text: input?.content.includes(report) ? report : answer };
            },
            stt(emit) {
              return { append() {
                const edge = speech;
                speech = undefined;
                if (edge === 'start') {
                  emit({ type: 'start' });
                  emit({ type: 'partial', text: 'What is' });
                }
                if (edge === 'noise') emit({ type: 'start' });
                if (edge === 'empty') emit({ type: 'final', text: '' });
                if (edge === 'final') emit({ type: 'final', text: question });
              }, commit() {}, close() {} };
            },
            tts: { async *synthesize() { yield Buffer.alloc(4800); } },
          }, defaultVoiceBridgeLimits, (type, fields) => {
            if (type === 'response.output_audio_transcript.done' && fields && 'transcript' in fields) {
              spoken.push(String(fields.transcript));
            }
            bridgeEvents.push(type);
            if (type === 'error') errors.push(fields);
            const forward = () => this.emit('message', { data: JSON.stringify({ ...fields, type, event_id: randomUUID() }) });
            if (type === 'input_audio_buffer.speech_stopped') forwardSpeechEnd = forward;
            else if (type === 'conversation.item.created' && pictureEventId && fields && 'client_event_id' in fields && fields.client_event_id === pictureEventId
              && timing === 'during picture cancellation') forwardPicture = forward;
            else if (type === 'response.created' && timing === 'before reply acknowledgement' && !forwardReplyStart) forwardReplyStart = forward;
            else forward();
          }, code => { throw new Error(code); }, undefined, {}, { imageInput: true });
          const event = JSON.parse(frame);
          const imagePart = event.item?.content?.find((part: { type: string }) => part.type === 'input_image');
          if (imagePart) {
            pictureEventId = event.event_id;
            if (timing === 'during picture refusal') imagePart.image_url = 'invalid-image';
          }
          this.wire.emit('message', Buffer.from(imagePart ? JSON.stringify(event) : frame));
        }
      }

      serveHostedVoiceCalls();
      const call = await openHostedVoiceCall(environment, true, BridgeSocket);
      const mount = new AbortController();
      const { primaryActionSessionAddress: previousTarget } = useVoiceTargetStore.getState();
      try {
        const { settings } = storage.getState();
        storage.setState({ settings: { ...settings, voice: { ...settings.voice, spokenReplies: 'always',
          privacy: { ...settings.voice.privacy, shareSessionSummary: true, shareRecentMessages: true } } } });
        const serverId = getActiveServerSnapshot().serverId;
        if (!serverId) throw new Error('Expected the active server');
        const address = { serverId, sessionId: 'page-report-session' };
        const metadata = { path: '/tmp/project', host: 'happier.test', summary: { text: 'Migration', updatedAt: 1 } };
        sessionHttp.replaceSession(address.sessionId, createPlainSessionCurrentProjectionRecordFixture({
          id: address.sessionId, active: true, activeAt: Date.now(), metadata,
        }));
        storage.getState().applySessions([createSessionFixture({ ...address, active: true, presence: 'online',
          encryptionMode: 'plain', metadata })]);
        useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
        const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
        const shared = await feature.reviewComputerShare({
          source: { machineId: 'machine', provider: 'cua', target: { kind: 'window', displayId: ':1', windowId: 7, pid: 3 } },
          access: 'see', processingDestination: 'Happier Voice',
        }, { sourceId: 'shared-window', accountLifetime, signal: mount.signal }).share();
        if (!('marks' in shared)) throw new Error('Expected the shared window');
        const image = { width: 120, height: 80, scale: 1 };
        const picture = { id: 'report-frame', image, uri: raster.noise(image.width, image.height) };
        shared.marks.present(picture);
        shared.marks.update(picture, 'person', [{ id: 'mark', kind: 'step', color: 'red', size: 's', at: { x: 90, y: 58 } }]);

        await vi.waitFor(() => expect(call.speaker.processor.onaudioprocess).not.toBeNull());
        const input = Float32Array.from({ length: 2400 }, (_, index) => 0.19 * Math.sin(index / 10));
        const sendSpeech = (edge: typeof speech) => {
          speech = edge;
          call.speaker.emitInput(input);
        };
        const releaseSpeechEnd = () => {
          const forward = forwardSpeechEnd;
          forwardSpeechEnd = undefined;
          if (!forward) throw new Error('Expected the end of speech');
          forward();
        };
        const announceReport = () => voiceHooks.onReady(address, [{ kind: 'agent-text', id: 'migration-answer', localId: null,
          text: report, createdAt: Date.now() }]);
        const conversation = getVoiceSessionPresentedBinding();
        if (!conversation) throw new Error('Expected the mounted conversation');
        const readSpeech = () => readCanonicalVoiceTranscriptSnapshot(conversation.conversationSessionId);
        const expectRequests = (count: number) => expect(call.replyRequests(), JSON.stringify({
          bridgeEvents, sent: call.sent().map(event => event.type), muted: getVoiceSessionSnapshot().micMuted,
        })).toBe(count);
        const before = call.replyRequests();
        sendSpeech('start');
        await vi.waitFor(() => expect(readSpeech()).toContainEqual(expect.objectContaining({ text: 'What is', final: false })));
        if (timing === 'while speaking') {
          await announceReport();
          await settleHostedVoiceEvents();
          expectRequests(before);
        }
        sendSpeech('final');
        await vi.waitFor(() => expect(readSpeech()).toContainEqual(expect.objectContaining({ text: question, final: true })));
        expect(forwardSpeechEnd).toBeTypeOf('function');
        if (timing === 'after the final transcript' || timing === 'during picture refusal') await announceReport();
        await settleHostedVoiceEvents();
        expectRequests(before);
        releaseSpeechEnd();
        if (timing === 'during picture cancellation') {
          await vi.waitFor(() => expect(forwardPicture).toBeTypeOf('function'));
          await announceReport();
          await settleHostedVoiceEvents();
          expectRequests(before);
          const { getVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
          await getVoiceSessionLifecycleController()!.interrupt(getVoiceSessionSnapshot().sessionId!);
        }
        await vi.waitFor(() => expectRequests(before + 1));
        if (timing === 'before reply acknowledgement') {
          await vi.waitFor(() => expect(forwardReplyStart).toBeTypeOf('function'));
          await announceReport();
          await settleHostedVoiceEvents();
          expectRequests(before + 1);
          forwardReplyStart!();
        }
        if (timing === 'during a tool follow-up') {
          await announceReport();
          await settleHostedVoiceEvents();
          expectRequests(before + 1);
          letToolFinish.resolve();
          await vi.waitFor(() => expectRequests(before + 2));
          expect(call.sent().find(event => event.item?.call_id === 'list-page-sessions')?.item.output).toBeDefined();
        }
        if (timing === 'during picture refusal' || timing === 'during picture cancellation') {
          expect(pictures).toEqual([]);
        } else {
          await vi.waitFor(() => expect(pictures).toEqual([picture.uri.split(',')[1]]));
        }
        releaseAnswer.resolve();

        const firstAudibleRequest = before + (timing === 'during a tool follow-up' ? 2 : 1);
        const expectedSpeech = timing === 'during picture cancellation' ? [report] : [answer, report];
        for (const [index, words] of expectedSpeech.entries()) {
          await vi.waitFor(() => {
            expect(spoken[index]).toBe(words);
            expect(call.speaker.sources[index]?.start).toHaveBeenCalled();
          });
          expectRequests(firstAudibleRequest + index);
          call.speaker.sources[index]!.onended?.();
        }
        forwardPicture?.();
        await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));
        await settleHostedVoiceEvents();
        expect(spoken).toEqual(expectedSpeech);
        expectRequests(firstAudibleRequest + expectedSpeech.length - 1);
        expect(errors).toHaveLength(timing === 'during picture refusal' ? 1 : 0);

        if (timing === 'after the final transcript') {
          feature.stopSharing();
          await vi.waitFor(() => expect(call.sent().some(event => event.type === 'conversation.image.clear')).toBe(true));
          const beforeEmpty = bridgeEvents.length;
          sendSpeech('noise');
          sendSpeech('empty');
          await vi.waitFor(() => expect(forwardSpeechEnd).toBeTypeOf('function'));
          releaseSpeechEnd();
          await vi.waitFor(() => expectRequests(before + 3));
          await settleHostedVoiceEvents();
          await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));
          expect(bridgeEvents.slice(beforeEmpty).filter(type => type.startsWith('response.')))
            .toEqual(['response.created', 'response.done']);
          expect(spoken).toEqual(expectedSpeech);
        }
      } finally {
        releaseAnswer.resolve();
        letToolFinish.resolve();
        mount.abort();
        useVoiceTargetStore.getState().setPrimaryActionSessionAddress(previousTarget);
        disposeBridge?.();
        await call.close();
      }
    },
  );

  it.each([
    'new connection', 'replayed history', 'pending spoken question', 'pending typed question',
    'reconnecting spoken question', 'reconnecting typed question',
  ] as const)('keeps Hosted history and outstanding answers separate for %s', async scenario => {
    const { EventEmitter } = await import('node:events');
    const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
    const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
    const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
    const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
    const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
    const { DaemonBrowserContextDispatchRequestV1Schema } = await import('@happier-dev/protocol/browser/context/v1');
    const { ActionExecuteFailureSchema, projectActionFailureCauseV1 } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
    const { readSharedPictureUnavailableGuidance } = await import('@/voice/visual/sharedPictureUnavailable');
    const guidance = readSharedPictureUnavailableGuidance('sensitiveFieldsPresent');
    const spokenQuestion = scenario === 'pending spoken question' || scenario === 'reconnecting spoken question';
    const typedQuestion = scenario === 'pending typed question' || scenario === 'reconnecting typed question';
    const reconnectingQuestion = scenario === 'reconnecting spoken question' || scenario === 'reconnecting typed question';
    const pcm = Float32Array.from({ length: 2400 }, (_, index) => 0.19 * Math.sin(index / 10));
    type VoiceProviders = Parameters<typeof openVoiceSession>[3];
    let recognize: Parameters<VoiceProviders['stt']>[0] | undefined;
    let eventId = 0;
    const bridges: Array<() => void> = [];
    const modelInputs: Array<Parameters<VoiceProviders['llm']>[0]> = [];
    const spoken: string[] = [];
    const finished: string[] = [];
    const transcripts: string[] = [];
    const captureStarted = createDeferred<void>();
    const releaseCapture = createDeferred<void>();
    const heldReplies: Array<() => void> = [];
    let holdReplies = false;

    class ProtectedPageBridgeSocket extends XaiVoiceWebSocket {
      private readonly wire = new EventEmitter();
      private disposeBridge: (() => void) | undefined;

      override emit(type: string, event?: unknown) {
        if (type === 'close') this.disposeBridge?.();
        super.emit(type, event);
      }

      override send(frame: string) {
        super.send(frame);
        if (!this.disposeBridge) {
          this.disposeBridge = openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'protected-page', 'conversation', {
            async *llm(messages) {
              modelInputs.push(structuredClone(messages));
              yield { text: 'Here is my answer.' };
            },
            stt(emit) {
              recognize = emit;
              return { append() {}, commit() {}, close() {} };
            },
            tts: { async *synthesize(text) {
              spoken.push(text);
              yield Buffer.alloc(4800);
            } },
          }, defaultVoiceBridgeLimits, (type, fields) => {
            if (type === 'conversation.item.input_audio_transcription.completed' && fields && 'transcript' in fields) {
              transcripts.push(String(fields.transcript));
            }
            if (type === 'response.done' && fields && 'response' in fields) {
              finished.push(String((fields.response as { status: string }).status));
            }
            this.emit('message', { data: JSON.stringify({ ...fields, type, event_id: String(++eventId) }) });
          }, code => { throw new Error(code); }, undefined, {}, { imageInput: true });
          bridges.push(this.disposeBridge);
        }
        const forward = () => this.wire.emit('message', Buffer.from(frame));
        if (holdReplies && JSON.parse(frame).type === 'response.create') heldReplies.push(forward);
        else forward();
      }
    }

    serveHostedVoiceCalls();
    const call = await openHostedVoiceCall(environment, true, ProtectedPageBridgeSocket);
    const surface = new AbortController();
    const callMachine = machineRpc.machineRpcWithServerScope;
    const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async params => {
      const request = DaemonBrowserContextDispatchRequestV1Schema.safeParse(params.payload);
      if (!request.success || request.data.actionId !== 'browser.context.captureScreenshot') return callMachine(params);
      if (spokenQuestion) {
        captureStarted.resolve();
        await releaseCapture.promise;
      }
      return ActionExecuteFailureSchema.parse({
        ok: false, errorCode: 'browser_context_sensitive_fields_present', error: 'Protected field',
        failureCause: projectActionFailureCauseV1({ code: 'browser_context_sensitive_fields_present' },
          'browser.context.captureScreenshot', { allowUnknownErrorCode: true }),
      });
    });
    let stopControl: (() => void) | undefined;
    const say = async (text: string) => {
      await vi.waitFor(() => expect(call.speaker.processor.onaudioprocess).not.toBeNull());
      call.speaker.emitInput(pcm);
      expect(recognize).toBeTypeOf('function');
      recognize!({ type: 'start' });
      recognize!({ type: 'final', text });
    };
    try {
      if (scenario === 'replayed history') {
        await say('Earlier question?');
        await vi.waitFor(() => expect(finished).toEqual(['completed']));
        for (const source of call.speaker.sources) source.onended?.();
        await call.reconnect();
        expect(call.sent().filter(event => event.item?.role === 'user')).toHaveLength(1);
      }
      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
      const row = { key: 'tab', browserSessionId: 'browser', viewId: 'tab', navigationGeneration: 3,
        url: 'https://form.example.test/', title: 'Form', platform: 'web' as const };
      const { browserSessionId, viewId, navigationGeneration } = row;
      const state = applyBrowserControlEvent(createBrowserControlState(), {
        kind: 'viewOpened', eventId: 'opened', occurredAt: 1, browserSessionId, viewId, navigationGeneration,
        target: { kind: 'externalUrl', targetId: 'form', url: row.url }, platform: row.platform,
        adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
        adapterCapabilities: buildBrowserAdapterCapabilities({
          adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
        }),
      });
      stopControl = registerBrowserRuntimeControlAdapter({ browserSessionId, managedAutomationMachineId: 'machine',
        control: { readState: () => state, applyDispatchResult() {}, accountLifetime } });
      expect(feature.mountVoiceBrowserPicker({ machineId: 'machine', accountLifetime, processingDestination: 'Happier Voice',
        listViews: () => [row], readView: () => row,
      }, surface.signal)?.disclose({ key: row.key, access: 'see' })?.share()).toBe(true);
      if (spokenQuestion || typedQuestion) {
        const question = 'What can you see?';
        if (spokenQuestion) {
          await say(question);
          await captureStarted.promise;
          expect(transcripts).toEqual([question]);
          expect(call.replyRequests()).toBe(0);
        } else {
          const binding = getVoiceSessionPresentedBinding();
          if (!binding) throw new Error('Expected the mounted conversation');
          holdReplies = true;
          const result = await sendVoiceSessionComposerText({
            conversationSessionId: binding.conversationSessionId, text: question,
            getAdapter: id => getVoiceAdapterRegistry().get(id),
            pendingPort: {
              enqueuePendingMessage: async ({ localId }) => ({ localId, accepted: true, externalHandoffClaimed: true }),
              markPendingDeliveryHandled: async () => {},
              blockPendingDelivery: async () => {},
            },
          });
          expect(result.ok).toBe(true);
          expect(call.spokenTexts()).toEqual([question]);
          await vi.waitFor(() => expect(heldReplies).toHaveLength(1));
        }
        expect(modelInputs).toHaveLength(0);

        if (reconnectingQuestion) {
          holdReplies = false;
          const reconnecting = call.reconnect();
          releaseCapture.resolve();
          await reconnecting;
        } else {
          await say('');
          expect(transcripts.at(-1)).toBe('');
          holdReplies = false;
          for (const forward of heldReplies) forward();
          releaseCapture.resolve();
        }

        await vi.waitFor(() => expect(finished).toContain('completed'));
        await settleHostedVoiceEvents();
        expect(modelInputs.map(messages => messages.filter(message => message.role === 'user').at(-1)?.content))
          .toEqual([question]);
        const binding = getVoiceSessionPresentedBinding();
        if (!binding) throw new Error('Expected the mounted conversation');
        await vi.waitFor(() => expect(selectVoiceTranscriptEntriesForConversationSession(storage.getState(), binding.conversationSessionId))
          .toContainEqual(expect.objectContaining({ kind: 'assistant', text: 'Here is my answer.' })));
        return;
      }

      const oldInputs = modelInputs.length;
      const oldSpeech = spoken.length;
      const oldFinished = finished.length;
      const previousRequests = call.replyRequests();

      await say('');
      await vi.waitFor(() => expect(call.replyRequests()).toBe(previousRequests + 1));
      await vi.waitFor(() => expect(finished.length).toBeGreaterThan(oldFinished));
      await settleHostedVoiceEvents();
      expect(call.sent().flatMap(event => event.item?.content ?? []).flatMap(part => part.text ? [part.text] : []))
        .toContainEqual(expect.stringContaining(guidance));
      expect(modelInputs.slice(oldInputs).map(input => input.at(-1)?.role)).toEqual([]);
      expect(spoken.slice(oldSpeech)).toEqual([]);
      expect(finished.slice(oldFinished)).toEqual(['cancelled']);

      await say('What can you see?');
      await vi.waitFor(() => expect(modelInputs).toHaveLength(oldInputs + 1));
      expect(modelInputs.at(-1)).toEqual(expect.arrayContaining([
        ...(scenario === 'replayed history' ? [{ role: 'user', content: 'Earlier question?' }] : []),
        expect.objectContaining({ role: 'user', content: 'What can you see?' }),
        expect.objectContaining({ role: 'context', content: expect.stringContaining(guidance) }),
      ]));
      await vi.waitFor(() => expect(spoken.slice(oldSpeech)).toEqual(['Here is my answer.']));
    } finally {
      releaseCapture.resolve();
      stopControl?.();
      surface.abort();
      rpc.mockRestore();
      await call.close();
      for (const disposeBridge of bridges) disposeBridge();
    }
  });

  it('lets the next Hold question use its shared target after recognition fails', async () => {
    const { EventEmitter } = await import('node:events');
    const { randomUUID } = await import('node:crypto');
    const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
    const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId } = await import('@/voice/session/voiceSessionStore');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installVoicePictureCanvas } = await import('@/dev/testkit/harness/voicePictureCanvas');
    const raster = await installVoicePictureCanvas();
    type VoiceProviders = Parameters<typeof openVoiceSession>[3];
    let recognize: Parameters<VoiceProviders['stt']>[0] | undefined;
    let disposeBridge: (() => void) | undefined;
    const bridgeEvents: string[] = [];
    const modelInputs: Array<Parameters<VoiceProviders['llm']>[0]> = [];
    const captureCallId = 'capture-next';

    class BridgeSocket extends XaiVoiceWebSocket {
      private readonly wire = new EventEmitter();

      override send(frame: string) {
        super.send(frame);
        disposeBridge ??= openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'hold-with-picture', 'conversation', {
          async *llm(messages) {
            modelInputs.push(structuredClone(messages));
            if (modelInputs.length === 1) {
              yield { calls: [{ id: captureCallId, type: 'function', function: {
                name: VOICE_ACTION_EXECUTE_TOOL_NAME,
                arguments: JSON.stringify({ actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} }),
              } }] };
            } else {
              yield { text: 'The mark is in the corner.' };
            }
          },
          stt(emit) {
            recognize = emit;
            return { append() {}, commit() {}, close() {} };
          },
          tts: { async *synthesize() { yield Buffer.alloc(4800); } },
        }, defaultVoiceBridgeLimits, (type, fields) => {
          bridgeEvents.push(type);
          this.emit('message', { data: JSON.stringify({ ...fields, type, event_id: randomUUID() }) });
        }, code => { throw new Error(code); }, undefined, {}, { imageInput: true });
        this.wire.emit('message', Buffer.from(frame));
      }
    }

    serveHostedVoiceCalls();
    const call = await openHostedVoiceCall(environment, true, BridgeSocket);
    const mount = new AbortController();
    try {
      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
      const target = { kind: 'window', displayId: ':1', windowId: 7, pid: 3 } as const;
      const shared = await feature.reviewComputerShare({
        source: { machineId: 'machine', provider: 'cua', target },
        access: 'see', processingDestination: 'Happier Voice',
      }, { sourceId: 'shared-window', accountLifetime, signal: mount.signal }).share();
      if (!('marks' in shared)) throw new Error('Expected the shared window');
      const image = { width: 120, height: 80, scale: 1 };
      const picture = { id: 'held-frame', image, uri: raster.noise(image.width, image.height) };
      shared.marks.present(picture);
      shared.marks.update(picture, 'person', [{ id: 'mark', kind: 'step', color: 'red', size: 's', at: { x: 90, y: 58 } }]);

      const lifecycle = getVoiceSessionLifecycleController()!;
      const pcm = Float32Array.from({ length: 2400 }, (_, index) => 0.19 * Math.sin(index / 10));
      const releaseHold = async () => {
        const hold = lifecycle.beginHoldToTalk(getVoiceSessionSnapshot().sessionId!);
        if (!hold || !await hold.ready) throw new Error('Expected Hosted Voice to admit Hold');
        await vi.waitFor(() => expect(call.speaker.processor.onaudioprocess).not.toBeNull());
        call.speaker.emitInput(pcm);
        await hold.release();
      };
      const picturesSent = () => call.sent().flatMap(event => event.item?.content ?? [])
        .filter(part => part.type === 'input_image');
      await releaseHold();
      expect(picturesSent()).toHaveLength(1);
      expect(bridgeEvents).toContain('conversation.item.created');
      expect(call.replyRequests()).toBe(1);
      expect(recognize).toBeTypeOf('function');
      const beforeFailure = bridgeEvents.length;
      recognize!({ type: 'error' });
      await settleHostedVoiceEvents();
      expect.soft(bridgeEvents.slice(beforeFailure).filter(type => type.startsWith('response.')))
        .toEqual(['response.created', 'response.done']);
      expect(bridgeEvents).toContain('conversation.item.input_audio_transcription.failed');
      expect.soft(getVoiceSessionSnapshot().mode).toBe('listening');
      expect(modelInputs).toEqual([]);

      const nextImage = { ...image, width: 140 };
      const nextPicture = { id: 'next-frame', image: nextImage, uri: raster.noise(nextImage.width, nextImage.height) };
      const captured = feature.presentComputerCapture(shared, { ok: true, result: {
        status: 'captured', sourceId: 'shared-window', target, provider: 'cua', captureId: nextPicture.id,
        geometry: { captureWidth: nextImage.width, captureHeight: nextImage.height,
          nativeWidth: nextImage.width, nativeHeight: nextImage.height, scaleX: 1, scaleY: 1,
          originX: 0, originY: 0, crop: { x: 0, y: 0, width: nextImage.width, height: nextImage.height } },
        frame: { mimeType: 'image/png', base64: nextPicture.uri.split(',')[1]! },
      } });
      expect(captured.ok).toBe(true);
      const markedPicture = shared.marks.read()!.picture;
      shared.marks.update(markedPicture, 'person', [
        { id: 'next-mark', kind: 'step', color: 'red', size: 's', at: { x: 25, y: 25 } },
        { id: 'cover', kind: 'blur', size: 's', rect: { x: 0, y: 0, width: 10, height: 10 } },
      ]);
      const nextQuestion = 'Where is the new mark?';
      await releaseHold();
      expect(call.replyRequests()).toBe(2);
      const sentPictures = picturesSent();
      expect(sentPictures).toHaveLength(2);
      expect(sentPictures[0]!.image_url).toBe(picture.uri);
      const newImageUri = sentPictures[1]!.image_url;
      expect(raster.size(newImageUri)).toMatchObject({ width: nextImage.width, height: nextImage.height });
      expect(raster.pixel(newImageUri, 5, 5)).toEqual([0, 0, 0, 255]);
      expect(call.sent().some(event => event.type === 'conversation.image.clear')).toBe(false);
      recognize!({ type: 'final', text: nextQuestion });
      const toolResult = await vi.waitFor(() => {
        const output = call.sent().find(event =>
          event.item?.type === 'function_call_output' && event.item.call_id === captureCallId)?.item.output;
        expect(output).toBeTypeOf('string');
        return JSON.parse(output);
      });
      expect.soft(toolResult, JSON.stringify(toolResult)).toMatchObject({ ok: true, result: { captureId: nextPicture.id } });
      await vi.waitFor(() => expect(call.speaker.sources[0]?.start).toHaveBeenCalled());
      call.speaker.sources[0]!.onended?.();
      await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));
      expect(modelInputs).toHaveLength(2);
      const userInput = modelInputs[0]!.filter(message => message.role === 'user');
      expect(userInput.map(message => message.content).filter(Boolean)).toEqual([nextQuestion]);
      const pictureLabels = new Map([
        [picture.uri.split(',')[1], 'previous picture'],
        [newImageUri.split(',')[1], 'new picture'],
      ]);
      const modelPictures = userInput.flatMap(message => message.parts ?? [])
        .flatMap(part => part.type === 'image' ? [pictureLabels.get(part.data) ?? 'unrecognized picture'] : []);
      expect(modelPictures).toEqual(['new picture']);
    } finally {
      mount.abort();
      disposeBridge?.();
      await call.close();
    }
  });

  it('answers a new marked question while a send is open and retires the picture for the next turn', async () => {
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installVoicePictureCanvas } = await import('@/dev/testkit/harness/voicePictureCanvas');
    const { EventEmitter } = await import('node:events');
    const { createGeminiLlm } = await import('../../../../../packages/voice-realtime-bridge/src/adapters');
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
    const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
    const raster = await installVoicePictureCanvas();
    const speaker = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => speaker as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const mount = new AbortController();
    const replies: { type: string; fields?: object }[] = [];
    type GeminiPart = { functionResponse?: { id?: string }; inlineData?: { data: string }; text?: string };
    const requests: { contents: { parts: GeminiPart[] }[] }[] = [];
    const holdAnswer = 'Name the largest planet.';
    const retryQuestion = 'What is below the new mark?';
    const releaseAnswer = createDeferred<void>();
    const nextFetch = globalThis.fetch;
    const gemini = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (new URL(input instanceof Request ? input.url : input).hostname !== 'generativelanguage.googleapis.com') {
        return nextFetch(input, init);
      }
      const request = JSON.parse(String(init?.body)) as (typeof requests)[number];
      requests.push(request);
      const last = request.contents.at(-1)?.parts;
      if (last?.some(part => part.text === holdAnswer)) await releaseAnswer.promise;
      const send = last?.some(part => part.text === 'Send my note to Cedar.') ? 'cedar-send'
        : last?.some(part => part.text === retryQuestion) ? 'retry-send' : null;
      const parts = send ? [{ functionCall: { id: send, name: 'action_execute',
        args: { actionId: 'session.message.send', input: { sessionTitle: 'Cedar', message: 'Please run the checks.' } } } }]
        : [{ text: 'Ready.' }];
      return new Response('data: ' + JSON.stringify({
        candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 },
      }) + '\n\n');
    });
    let stopBridge: (() => void) | undefined;
    const releaseSend = new Map<string, () => void>();
    let nextPictureAcknowledgement: ReturnType<typeof createDeferred<() => void>> | undefined;
    serveHostedVoiceCalls();
    class BridgeSocket extends XaiVoiceWebSocket {
      private wire = new EventEmitter();
      private heldResult: { id: string; frame: string } | undefined;

      override send(frame: string): void {
        super.send(frame);
        const emit = (type: string, fields?: object) => {
          replies.push({ type, fields });
          const data = JSON.stringify({ type, event_id: 'bridge-' + replies.length, ...fields });
          const forward = () => this.emit('message', { data });
          if (type === 'conversation.item.created' && nextPictureAcknowledgement) {
            nextPictureAcknowledgement.resolve(forward);
            nextPictureAcknowledgement = undefined;
          } else {
            forward();
          }
        };
        stopBridge ??= openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'hosted-picture-turn', 'conversation', {
          llm: createGeminiLlm({ model: 'gemini-2.5-flash-lite', apiKey: 'fixture' }),
          stt() { throw new Error('A typed question does not open audio transcription'); },
          tts: { async *synthesize() { yield new Uint8Array(480); } },
        }, defaultVoiceBridgeLimits, emit, code => emit('error', { error: { code } }), undefined, {}, { imageInput: true });
        const deliver = (value: string) => this.wire.emit('message', Buffer.from(value));
        const event = JSON.parse(frame);
        // Keep the tool invocation open at the transport boundary while the person types again.
        if (event.item?.type === 'function_call_output' && ['cedar-send', 'retry-send'].includes(event.item.call_id)) {
          this.heldResult = { id: event.item.call_id, frame };
          return;
        }
        if (this.heldResult && event.type === 'response.create') {
          const result = this.heldResult;
          this.heldResult = undefined;
          releaseSend.set(result.id, () => { deliver(result.frame); deliver(frame); });
          return;
        }
        deliver(frame);
      }
    }
    vi.stubGlobal('WebSocket', BridgeSocket);
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    function Dock() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
    }
    const screen = await renderScreen(React.createElement(React.Fragment, null,
      React.createElement(VoiceSessionRuntime), React.createElement(Dock)));
    const lifecycle = getVoiceSessionLifecycleController();
    try {
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const binding = getVoiceSessionPresentedBinding();
      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime || !binding) throw new Error('Expected the mounted visual attempt');
      const source = { machineId: 'machine', provider: 'cua' as const,
        target: { kind: 'window', displayId: ':1', windowId: 7, pid: 3 } as const };
      const shareWindow = async () => {
        const shared = await feature.reviewComputerShare({ source, access: 'see', processingDestination: 'Happier Voice' },
          { sourceId: 'shared-window', accountLifetime, signal: mount.signal }).share();
        if (!('marks' in shared)) throw new Error('Expected the shared window');
        return shared;
      };
      const shared = await shareWindow();
      const handled = vi.fn(async () => {});
      const blockPendingDelivery = vi.fn(async () => {});
      const submit = (text: string, localId?: string) => sendVoiceSessionComposerText({
        conversationSessionId: binding.conversationSessionId, text, getAdapter: id => getVoiceAdapterRegistry().get(id), localId,
        visualObservation: { accountScope: accountLifetime.scope, label: 'Shared Computer' },
        pendingPort: {
          enqueuePendingMessage: async ({ localId }) => ({ localId, accepted: true, externalHandoffClaimed: true }),
          markPendingDeliveryHandled: handled,
          blockPendingDelivery,
        },
      });
      const waitForModelRequest = (text: string, from: number) => vi.waitFor(() => {
        const request = requests.slice(from).find(request => request.contents.at(-1)?.parts.some(part => part.text === text));
        expect(request).toBeDefined();
        return request!;
      });
      const waitForModelAnswer = (from: number, responseId?: string) => vi.waitFor(() => {
        expect(replies.slice(from)).toContainEqual(expect.objectContaining({ type: 'response.done',
          fields: expect.objectContaining({ response: expect.objectContaining({
            status: 'completed', ...(responseId ? { id: responseId } : {}),
          }) }) }));
      });
      const imagesIn = (request: (typeof requests)[number]) => request.contents.flatMap(content =>
        content.parts.flatMap(part => part.inlineData ? [part.inlineData.data] : []));
      const answerTo = async (question: string, localId?: string) => {
        const from = requests.length;
        const fromReply = replies.length;
        await expect(submit(question, localId)).resolves.toMatchObject({ ok: true, disposition: 'settled' });
        const request = await waitForModelRequest(question, from);
        await waitForModelAnswer(fromReply);
        return imagesIn(request);
      };

      expect(await answerTo('How many seconds are in a minute?')).toHaveLength(0);
      await expect(submit('Send my note to Cedar.')).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      const openSend = async (id: string) => vi.waitFor(() => {
        expect(releaseSend.get(id)).toBeTypeOf('function');
        return releaseSend.get(id)!;
      }, { timeout: 5000 });
      const releaseCedarSend = await openSend('cedar-send');

      const image = { width: 120, height: 80, scale: 1 };
      const picture = { id: 'marked-window', image, uri: raster.noise(image.width, image.height) };
      shared.marks.present(picture);
      shared.marks.update(picture, 'person', [{ id: 'circle', kind: 'step', color: 'red', size: 's', at: { x: 90, y: 58 } }]);
      const firstReply = replies.length;
      const markedAnswer = await answerTo('What is beside my mark?');
      expect(markedAnswer).toEqual([picture.uri.split(',')[1]]);
      expect(replies.slice(firstReply).filter(event => event.type === 'response.created')).toHaveLength(1);
      expect(await answerTo('Which weekday follows Monday?')).toHaveLength(0);

      releaseCedarSend();
      // A model reply that has started, unlike the ordinary send, still owns its turn.
      const fromHold = requests.length;
      const fromHeldReply = replies.length;
      await expect(submit(holdAnswer)).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      await waitForModelRequest(holdAnswer, fromHold);
      const heldReply = replies.slice(fromHeldReply).filter(reply => reply.type === 'response.created').at(-1);
      const heldResponseId = (heldReply?.fields as { response?: { id?: string } } | undefined)?.response?.id;
      expect(heldResponseId).toBeTypeOf('string');
      shared.marks.update(picture, 'person', [{ id: 'updated-mark', kind: 'step', color: 'blue', size: 's', at: { x: 65, y: 30 } }]);
      const requestCount = requests.length;
      const acceptedCount = handled.mock.calls.length;
      await expect(submit(retryQuestion, 'retry-picture')).resolves.toMatchObject({
        ok: false, reason: 'terminal_rejected', errorCode: 'voice_image_turn_started', localId: 'retry-picture',
      });
      expect(blockPendingDelivery).toHaveBeenCalledWith(expect.objectContaining({
        localId: 'retry-picture', reason: 'provider_rejected_before_acceptance',
      }));
      expect(handled).toHaveBeenCalledTimes(acceptedCount);
      expect(requests).toHaveLength(requestCount);
      releaseAnswer.resolve();
      await waitForModelAnswer(fromHeldReply, heldResponseId);
      expect(await answerTo(retryQuestion, 'retry-picture')).toEqual([picture.uri.split(',')[1]]);

      const releaseRetrySend = await openSend('retry-send');
      feature.stopSharing();
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      await vi.waitFor(() => expect(socket.sent.map(frame => JSON.parse(frame).type)).toContain('conversation.image.clear'));
      const fromStop = requests.length;
      const fromContinuation = replies.length;
      releaseRetrySend();
      const continuation = await vi.waitFor(() => {
        const request = requests.slice(fromStop).find(request =>
          request.contents.at(-1)?.parts.some(part => part.functionResponse?.id === 'retry-send'));
        expect(request).toBeDefined();
        return request!;
      });
      expect(imagesIn(continuation)).toHaveLength(0);
      await waitForModelAnswer(fromContinuation);
      await act(async () => {
        for (const source of speaker.sources) source.onended?.();
      });

      const reshared = await shareWindow();
      reshared.marks.present(picture);
      for (const [control, button] of [
        ['Stop', 'voice-glance-transport-cancel-reply'],
        ['End', 'voice-glance-transport-end'],
      ] as const) {
        const localId = `${control}-while-picture-awaits-admission`;
        reshared.marks.update(picture, 'person', [{ id: localId, kind: 'step', color: 'red', size: 's', at: { x: 90, y: 58 } }]);
        // Forward the real bridge acknowledgement only after the person’s control takes effect.
        const acknowledgement = createDeferred<() => void>();
        nextPictureAcknowledgement = acknowledgement;
        const controlsFrom = socket.sent.length;
        const requestsFrom = requests.length;
        const handledBefore = handled.mock.calls.length;
        const sentControls = () => socket.sent.slice(controlsFrom).map(frame => JSON.parse(frame).type);
        let result: Awaited<ReturnType<typeof submit>> | undefined;
        let submission: Promise<void> | undefined;
        let forwardAcknowledgement: (() => void) | undefined;
        try {
          await act(async () => {
            submission = submit('What is inside this mark?', localId).then(outcome => { result = outcome; });
            forwardAcknowledgement = await acknowledgement.promise;
          });
          expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', mode: 'thinking' });
          await vi.waitFor(() => expect(screen.findByTestId(button), control).toBeTruthy());
          await screen.pressByTestIdAsync(button);
          await vi.waitFor(() => {
            // The browser sent the input but has no proof of acceptance or refusal.
            expect(result).toMatchObject({ ok: true, disposition: 'ambiguous', localId });
            if (control === 'Stop') {
              expect(result).toMatchObject({ errorCode: 'turn_aborted' });
              expect(sentControls()).toContain('response.cancel');
            } else {
              expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
              expect(socket.readyState).toBe(XaiVoiceWebSocket.CLOSED);
              expect(browser.micTrack.readyState).toBe('ended');
            }
          });
          expect(handled).toHaveBeenCalledTimes(handledBefore);
          expect(sentControls()).not.toContain('response.create');
          expect(requests).toHaveLength(requestsFrom);
        } finally {
          forwardAcknowledgement?.();
        }
        await submission;
        if (control === 'Stop') {
          reshared.marks.update(picture, 'person', []);
          expect(await answerTo('Which season follows spring?')).toHaveLength(0);
          await act(async () => {
            for (const source of speaker.sources) source.onended?.();
          });
          expect(sentControls().filter(type => type === 'response.create')).toHaveLength(1);
          expect(requests).toHaveLength(requestsFrom + 1);
        } else {
          expect(sentControls()).not.toContain('response.create');
          expect(requests).toHaveLength(requestsFrom);
        }
      }
    } finally {
      releaseAnswer.resolve();
      mount.abort();
      stopBridge?.();
      gemini.mockRestore();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('answers a spoken question without an image notice when a Browser tab is shared with a text-only model', async () => {
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId } = await import('@/voice/session/voiceSessionStore');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
    const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
    const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
    class TextOnlyHostedVoiceSocket extends XaiVoiceWebSocket {
      private announcedSession = false;

      override send(frame: string) {
        super.send(frame);
        if (this.announcedSession || JSON.parse(frame).type !== 'session.update') return;
        this.announcedSession = true;
        this.emit('message', { data: JSON.stringify({
          type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted', happier_image_tool_results: false },
        }) });
      }
    }

    serveHostedVoiceCalls();
    const call = await openHostedVoiceCall(environment, true, TextOnlyHostedVoiceSocket);
    const surface = new AbortController();
    let stopControl: (() => void) | undefined;
    const notices: string[] = [];
    const unsubscribe = subscribeToVoiceSessionSnapshot(() => {
      const notice = getVoiceSessionSnapshot().errorMessage;
      if (notice) notices.push(notice);
    });
    try {
      const attemptId = getVoiceSessionAttemptId();
      const feature = await getRegisteredVoiceVisualFeature(attemptId);
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
      const row = { key: 'tab', browserSessionId: 'browser', viewId: 'tab', navigationGeneration: 3,
        url: 'https://form.example.test/', title: 'Form', platform: 'web' as const };
      const { browserSessionId, viewId, navigationGeneration } = row;
      const state = applyBrowserControlEvent(createBrowserControlState(), {
        kind: 'viewOpened', eventId: 'opened', occurredAt: 1, browserSessionId, viewId, navigationGeneration,
        target: { kind: 'externalUrl', targetId: 'form', url: row.url }, platform: row.platform,
        adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
        adapterCapabilities: buildBrowserAdapterCapabilities({
          adapterKind: 'chromiumSidecar',
          supportedTargetKinds: ['externalUrl'],
          supportedRenderEngines: ['streamedSurface'],
        }),
      });
      stopControl = registerBrowserRuntimeControlAdapter({ browserSessionId, managedAutomationMachineId: 'machine',
        control: { readState: () => state, applyDispatchResult() {}, accountLifetime } });
      expect(feature.mountVoiceBrowserPicker({ machineId: 'machine', accountLifetime, processingDestination: 'Happier Voice',
        listViews: () => [row], readView: () => row,
      }, surface.signal)?.disclose({ key: row.key, access: 'see' })?.share()).toBe(true);
      expect(feature.readVoiceVisualSelection(attemptId)?.imageDestination).toBeUndefined();

      const before = call.replyRequests();
      call.personSays('How many seconds are in an hour?');
      await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 1));
      call.beginReply('reply');
      call.playReply('reply');
      await vi.waitFor(() => expect(call.speaker.sources).toHaveLength(1));
      call.speaker.sources[0]!.onended?.();
      call.endReply('reply');
      await settleHostedVoiceEvents();
      expect(call.replyRequests()).toBe(before + 1);
      expect(notices).toEqual([]);
    } finally {
      unsubscribe();
      stopControl?.();
      surface.abort();
      await call.close();
    }
  });

  it.each(['auto', 'live_watch'] as const)('answers Browser questions in Hosted Voice (%s)', async observationMode => {
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
    const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
    const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
    const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
    const { registerBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/runtimeAnnotationRegistry');
    const { createBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/annotationAdapter');
    const { startBrowserAnnotationDraft } = await import('@/sync/domains/browser/context/annotationDraft');
    const { createBrowserContextState } = await import('@/sync/domains/browser/context/state');
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { BrowserAutomationActionRequestV1Schema } = await import('@happier-dev/protocol/browser/automation/v1');
    installImageAnnotationCanvasBoundary();
    const speaker = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => speaker as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const { EventEmitter } = await import('node:events');
    const { createGeminiLlm } = await import('../../../../../packages/voice-realtime-bridge/src/adapters');
    const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
    const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
    type GeminiPart = { functionResponse?: { id?: string; parts?: { inlineData: { data: string } }[] }; inlineData?: { data: string }; text?: string };
    const requests: { contents: { parts: GeminiPart[] }[] }[] = [];
    const reference = 'What is inside that rectangle?';
    const replies: { type: string; fields?: object }[] = [];
    const disposals: (() => void)[] = [];
    const nextFetch = globalThis.fetch;
    const gemini = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (new URL(input instanceof Request ? input.url : input).hostname !== 'generativelanguage.googleapis.com') {
        return nextFetch(input, init);
      }
      const request = JSON.parse(String(init?.body)) as (typeof requests)[number];
      requests.push(request);
      const last = request.contents.at(-1);
      const refersToMark = last?.parts.some(part => part.text === reference)
        && !last.parts.some(part => part.functionResponse);
      const parts = refersToMark ? [{ functionCall: { id: 'tab-picture', name: 'action_execute',
        args: { actionId: 'browser.automation.snapshot', input: {} } } }] : [{ text: 'Ready.' }];
      return new Response('data: ' + JSON.stringify({
        candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 },
      }) + '\n\n');
    });
    class BridgeSocket extends XaiVoiceWebSocket {
      private wire = new EventEmitter();
      override send(frame: string) {
        super.send(frame);
        if (!this.wire.listenerCount('message')) {
          const emit = (type: string, fields?: object) => {
            replies.push({ type, fields });
            this.emit('message', { data: JSON.stringify({ type, event_id: 'bridge-' + replies.length, ...fields }) });
          };
          disposals.push(openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'hosted-browser-picture', 'conversation', {
            llm: createGeminiLlm({ model: 'gemini-2.5-flash-lite', apiKey: 'fixture' }),
            stt() { throw new Error('A typed question does not open audio transcription'); },
            tts: { async *synthesize() { yield new Uint8Array(480); } },
          }, defaultVoiceBridgeLimits, emit, code => emit('error', { error: { code } }), undefined, {}, { imageInput: true }));
        }
        this.wire.emit('message', Buffer.from(frame));
      }
    }
    vi.stubGlobal('WebSocket', BridgeSocket);
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
      visual: { ...voice.visual, observationMode } });
    const surface = new AbortController();
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    const lifecycle = getVoiceSessionLifecycleController();
    let stopControl: (() => void) | undefined;
    let stopAnnotation: (() => void) | undefined;
    let restoreVoiceHttp: (() => void) | undefined;
    try {
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const binding = getVoiceSessionPresentedBinding();
      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime || !binding) throw new Error('Expected the mounted visual attempt');
      const row = { key: 'tab', browserSessionId: 'browser', viewId: 'tab', navigationGeneration: 3,
        url: 'https://form.example.test/', title: 'Form', platform: 'web' as const };
      const { browserSessionId, viewId, navigationGeneration } = row;
      const { serverUrl } = getActiveServerSnapshot();
      const delivery = await createExternalActionAccountHttpBoundary({
        serverUrl, serverIdentityId: 'srv_realtime_snapshot', accountId: accountLifetime.scope.accountId,
        machineId: OPENAI_CREDENTIAL_MACHINE_ID, actionId: 'browser.automation.snapshot', tokenEpoch: 0,
        requesterInvocation: 'none',
        execute(input) {
          const request = BrowserAutomationActionRequestV1Schema.parse(input);
          return {
            v: 1, automationRequestId: request.automationRequestId, status: 'succeeded', durationMs: 1,
            adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
            navigationGenerationBefore: navigationGeneration, navigationGenerationAfter: navigationGeneration,
            controlEpochBefore: 0, controlEpochAfter: 0,
          };
        },
      });
      const answerVoiceRequest = voiceRequest.getMockImplementation();
      voiceRequest.mockImplementation(async (path, init, url) => {
        if (path === '/v1/machines') return Response.json([delivery.machine]);
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === delivery.machine.id ? delivery.machine : null);
        if (path === `/v1/machines/${delivery.machine.id}`) return Response.json({ machine: delivery.machine });
        return await delivery.handle(new URL(path, serverUrl), init) ?? await answerVoiceRequest?.(path, init, url);
      });
      restoreVoiceHttp = () => {
        if (answerVoiceRequest) voiceRequest.mockImplementation(answerVoiceRequest);
      };
      const opened = applyBrowserControlEvent(createBrowserControlState(), {
        kind: 'sessionCreated', eventId: 'created', browserSessionId, profileId: 'profile', occurredAt: 1,
      });
      const state = applyBrowserControlEvent(opened, {
        kind: 'viewOpened', eventId: 'opened', browserSessionId, viewId, navigationGeneration, occurredAt: 2,
        target: { kind: 'externalUrl', targetId: 'form', url: row.url }, platform: row.platform,
        adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
          adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
        }),
      });
      stopControl = registerBrowserRuntimeControlAdapter({ browserSessionId, managedAutomationMachineId: delivery.machine.id,
        control: { readState: () => state, applyDispatchResult: () => {}, accountLifetime } });
      const image = { width: 120, height: 80, scale: 1 };
      let context = startBrowserAnnotationDraft(createBrowserContextState(), { browserSessionId, viewId, navigationGeneration,
        source: { ...image, uri: 'data:image/png;base64,AQID' }, nowMs: 3,
        capture: { mediaId: 'picture', mediaKind: 'image', width: image.width, height: image.height, sizeBytes: 1 },
      });
      const annotation = createBrowserContextAnnotationAdapter({
        resolveBinding: () => ({ state: context, view: state.viewsById[viewId], browserContextEnabled: true,
          contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserAnnotation'],
            supportedAdapterKinds: ['chromiumSidecar'], screenshot: { supported: true, requiresAttachmentUploads: true },
            text: { maxSelectionChars: 20, maxSummaryChars: 20 }, disabledReasons: [], policyDeniedReasons: [] } }),
        onStateChange: next => { context = next; },
      });
      stopAnnotation = registerBrowserContextAnnotationAdapter({ browserSessionId, viewId, scope: accountLifetime.scope, adapter: annotation });
      expect(feature.mountVoiceBrowserPicker({ machineId: delivery.machine.id, accountLifetime, processingDestination: 'Happier Voice',
        listViews: () => [row], readView: () => row,
      }, surface.signal)?.disclose({ key: row.key, access: 'see' })?.share()).toBe(true);
      const mark = async (id: string, x: number) => await annotation.applyOperations?.({ operations: [{
        kind: 'mark.add', mark: { id, kind: 'rectangle', rect: { x, y: 13, width: 24, height: 20 }, color: 'red', size: 's' },
      }] });
      const type = (text: string) => sendVoiceSessionComposerText({
        conversationSessionId: binding.conversationSessionId, text, getAdapter: id => getVoiceAdapterRegistry().get(id),
        visualObservation: { accountScope: accountLifetime.scope, label: 'Shared Browser' },
        pendingPort: {
          enqueuePendingMessage: async ({ localId }) => ({ localId, accepted: true, externalHandoffClaimed: true }),
          markPendingDeliveryHandled: async () => {},
          blockPendingDelivery: async () => {},
        },
      });
      const imagesIn = (request: (typeof requests)[number]) => request.contents.flatMap(content =>
        content.parts.flatMap(part => part.inlineData ? [part.inlineData.data]
          : part.functionResponse?.parts?.map(image => image.inlineData.data) ?? []));
      const answerTo = async (question: string, snapshot = false) => {
        const from = requests.length;
        const fromReply = replies.length;
        await act(async () => {
          await expect(type(question)).resolves.toMatchObject({ ok: true, disposition: 'settled' });
        });
        const completedReply = expect.objectContaining({ type: 'response.done',
          fields: expect.objectContaining({ response: expect.objectContaining({ status: 'completed', output: [
            expect.objectContaining({ type: 'message' }),
          ] }) }) });
        await vi.waitFor(() => {
          if (snapshot) expect(replies.slice(fromReply)).toContainEqual(expect.objectContaining({
            type: 'response.function_call_arguments.done', fields: expect.objectContaining({ call_id: 'tab-picture' }),
          }));
          expect(replies.slice(fromReply)).toContainEqual(completedReply);
        });
        await act(async () => { for (const source of speaker.sources) source.onended?.(); });
        return requests.slice(from);
      };

      expect(await mark('first', 10)).toBe(true);
      const original = (await answerTo('What did I draw around?')).flatMap(imagesIn);
      expect(original).toHaveLength(1);
      const followUp = await answerTo(reference, true);
      expect(followUp.some(request => request.contents.at(-1)?.parts.some(part => part.functionResponse?.id === 'tab-picture'))).toBe(true);
      expect(followUp.flatMap(imagesIn)).toEqual(original);
      expect((await answerTo('How many seconds are in a minute?')).flatMap(imagesIn)).not.toContain(original[0]);
      await act(async () => { feature.stopSharing(); });
      expect((await answerTo(reference, true)).flatMap(imagesIn)).toEqual([]);
    } finally {
      surface.abort();
      stopAnnotation?.();
      stopControl?.();
      await act(async () => {
        const sessionId = lifecycle?.getSnapshot().sessionId;
        if (sessionId) await lifecycle?.stop(sessionId);
      });
      await screen.unmount();
      for (const dispose of disposals) dispose();
      restoreVoiceHttp?.();
      capture.mockRestore();
      gemini.mockRestore();
    }
  });

  it('sends an unchanged Browser drawing once across typed and spoken Hosted Voice turns', async () => {
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
    const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
    const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
    const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
    const { registerBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/runtimeAnnotationRegistry');
    const { createBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/annotationAdapter');
    const { startBrowserAnnotationDraft } = await import('@/sync/domains/browser/context/annotationDraft');
    const { createBrowserContextState } = await import('@/sync/domains/browser/context/state');
    installImageAnnotationCanvasBoundary();
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    serveHostedVoiceCalls();
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
      visual: { ...voice.visual, observationMode: 'live_watch' } });
    const surface = new AbortController();
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    const lifecycle = getVoiceSessionLifecycleController();
    let stopControl: (() => void) | undefined;
    let stopAnnotation: (() => void) | undefined;
    try {
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const binding = getVoiceSessionPresentedBinding();
      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime || !binding) throw new Error('Expected the mounted visual attempt');
      const firstSocket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => XaiVoiceWebSocket.instances.at(-1)!.emit('message', { data: JSON.stringify(event) });
      const sent = () => XaiVoiceWebSocket.instances.flatMap(candidate => candidate.sent.map(frame => JSON.parse(frame)));
      const pictures = () => sent().flatMap(event => event.item?.role === 'user'
        ? event.item.content.filter((part: { type: string }) => part.type === 'input_image') : []);
      const row = { key: 'tab', browserSessionId: 'browser', viewId: 'tab', navigationGeneration: 3,
        url: 'https://form.example.test/', title: 'Form', platform: 'web' as const };
      const { browserSessionId, viewId, navigationGeneration } = row;
      const opened = applyBrowserControlEvent(createBrowserControlState(), {
        kind: 'sessionCreated', eventId: 'created', browserSessionId, profileId: 'profile', occurredAt: 1,
      });
      const state = applyBrowserControlEvent(opened, {
        kind: 'viewOpened', eventId: 'opened', browserSessionId, viewId, navigationGeneration, occurredAt: 2,
        target: { kind: 'externalUrl', targetId: 'form', url: row.url }, platform: row.platform,
        adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
          adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
        }),
      });
      stopControl = registerBrowserRuntimeControlAdapter({ browserSessionId, managedAutomationMachineId: 'machine',
        control: { readState: () => state, applyDispatchResult: () => {}, accountLifetime } });
      const image = { width: 120, height: 80, scale: 1 };
      let context = startBrowserAnnotationDraft(createBrowserContextState(), { browserSessionId, viewId, navigationGeneration,
        source: { ...image, uri: 'data:image/png;base64,AQID' }, nowMs: 3,
        capture: { mediaId: 'picture', mediaKind: 'image', width: image.width, height: image.height, sizeBytes: 1 },
      });
      const annotation = createBrowserContextAnnotationAdapter({
        resolveBinding: () => ({ state: context, view: state.viewsById[viewId], browserContextEnabled: true,
          contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserAnnotation'],
            supportedAdapterKinds: ['chromiumSidecar'], screenshot: { supported: true, requiresAttachmentUploads: true },
            text: { maxSelectionChars: 20, maxSummaryChars: 20 }, disabledReasons: [], policyDeniedReasons: [] } }),
        onStateChange: next => { context = next; },
      });
      stopAnnotation = registerBrowserContextAnnotationAdapter({ browserSessionId, viewId, scope: accountLifetime.scope, adapter: annotation });
      expect(feature.mountVoiceBrowserPicker({ machineId: 'machine', accountLifetime, processingDestination: 'Happier Voice',
        listViews: () => [row], readView: () => row,
      }, surface.signal)?.disclose({ key: row.key, access: 'see' })?.share()).toBe(true);
      const mark = async (id: string, x: number) => await annotation.applyOperations?.({ operations: [{
        kind: 'mark.add', mark: { id, kind: 'rectangle', rect: { x, y: 13, width: 24, height: 20 }, color: 'red', size: 's' },
      }] });
      const type = (text: string) => sendVoiceSessionComposerText({
        conversationSessionId: binding.conversationSessionId, text, getAdapter: id => getVoiceAdapterRegistry().get(id),
        visualObservation: { accountScope: accountLifetime.scope, label: 'Shared Browser' },
        pendingPort: {
          enqueuePendingMessage: async ({ localId }) => ({ localId, accepted: true, externalHandoffClaimed: true }),
          markPendingDeliveryHandled: async () => {},
          blockPendingDelivery: async () => {},
        },
      });
      const say = async (id: string, transcript: string) => {
        const start = sent().length;
        emit({ type: 'input_audio_buffer.speech_started', item_id: id, event_id: id + '-start' });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: id, event_id: id + '-stop' });
        emit({ type: 'input_audio_buffer.committed', item_id: id, event_id: id + '-commit' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, event_id: id + '-words', transcript });
        await vi.waitFor(() => expect(sent().slice(start).some(event => event.type === 'response.create')).toBe(true));
      };
      const endReply = async (id: string) => {
        emit({ type: 'response.created', event_id: id + '-responding', response: { id, status: 'in_progress' } });
        emit({ type: 'response.done', event_id: id + '-finished', response: { id, status: 'completed', output: [] } });
        await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));
      };

      expect(await mark('first', 10)).toBe(true);
      const send = firstSocket.send.bind(firstSocket);
      let rejectPicture = true;
      vi.spyOn(firstSocket, 'send').mockImplementation(frame => {
        if (rejectPicture && JSON.parse(frame).item?.role === 'user') {
          rejectPicture = false;
          firstSocket.close();
          throw new Error('test transport refused the input');
        }
        send(frame);
      });
      await expect(type('First attempt')).resolves.toMatchObject({ ok: true, disposition: 'ambiguous' });
      expect(pictures()).toHaveLength(0);
      await waitForTestEvent(XaiVoiceWebSocket.subscribe, () => firstSocket.readyState,
        state => state === XaiVoiceWebSocket.CLOSED);
      await waitForTestEvent(XaiVoiceWebSocket.subscribe, () => XaiVoiceWebSocket.instances.length,
        count => count > 1);
      await expect(type('What did I draw around?')).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      expect(pictures()).toHaveLength(1);
      await endReply('first');
      await expect(type('Where is it?')).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      expect(pictures()).toHaveLength(1);
      await endReply('second');
      await say('third', 'Give me its name.');
      expect(pictures()).toHaveLength(1);
      await endReply('third');
      await mark('second', 50);
      await say('fourth', 'And what is this?');
      expect(pictures()).toHaveLength(2);
      await endReply('fourth');
      await expect(type('Tell me more about it.')).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      expect(pictures()).toHaveLength(2);
      await endReply('more');

      expect(await mark('third', 76)).toBe(true);
      await expect(type('Was ist in meinem Rechteck?')).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      expect(pictures()).toHaveLength(3);
      const capturePrefix = '[captureId of preceding image] ';
      const captureNotes = () => sent().flatMap(event => event.item?.role === 'user'
        ? event.item.content.flatMap((part: { text?: string }) => part.text?.startsWith(capturePrefix) ? [part.text] : []) : []);
      const firstCapture = captureNotes().at(-1)?.slice(capturePrefix.length);
      expect(firstCapture).toBeDefined();
      expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
        scope: accountLifetime.scope, target: { kind: 'capture', captureRef: firstCapture! },
        operations: [{ kind: 'mark.add', mark: { id: 'arrow', kind: 'arrow', from: { x: 700, y: 680 },
          to: { x: 850, y: 900 }, color: 'blue', size: 's' } }],
      } })).toEqual({ status: 'replaced' });
      await endReply('draw');

      await say('move', 'Verschiebe den Pfeil.');
      expect(pictures()).toHaveLength(4);
      expect(captureNotes().at(-1)).toBe(capturePrefix + firstCapture);
      await endReply('moved');
      const moveArrow = (x: number) => feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
        scope: accountLifetime.scope, target: { kind: 'capture', captureRef: firstCapture! },
        operations: [{ kind: 'mark.update', mark: { id: 'arrow', kind: 'arrow', from: { x: 700, y: 680 },
          to: { x, y: 900 }, color: 'blue', size: 's' } }],
      } });
      expect(moveArrow(800)).toEqual({ status: 'replaced' });
      await expect(type('How many seconds are in an hour?')).resolves.toMatchObject({ ok: true, disposition: 'settled' });
      expect(pictures()).toHaveLength(5);
      expect(captureNotes().at(-1)).toBe(capturePrefix + firstCapture);
      await endReply('unrelated-answer');
      await say('third-after-drawing', 'And in a day?');
      expect(pictures()).toHaveLength(5);
      await endReply('third-after-drawing-answer');
      expect(moveArrow(760)).toEqual({ status: 'replaced' });
      const hold = getVoiceAdapterRegistry().get(binding.adapterId)?.beginHoldToTalk?.({ sessionId: binding.controlSessionId });
      expect(hold).toBeTruthy();
      expect(await hold!.ready).toBe(true);
      const beforeRelease = sent().length;
      await hold!.release();
      expect(sent().slice(beforeRelease).map(event => event.type)).toContain('input_audio_buffer.commit');
      expect(pictures()).toHaveLength(6);
      expect(captureNotes().at(-1)).toBe(capturePrefix + firstCapture);
      await endReply('held-reply');

      const missingPicture = (event: ReturnType<typeof sent>[number]) => event.item?.role === 'system'
        && event.item.content.some((part: { text?: string }) => /shared picture.*unavailable/i.test(part.text ?? ''));
      const replyControls = (from: number) => sent().slice(from).flatMap(event =>
        missingPicture(event) ? ['missing picture'] : event.type === 'response.create' ? [event.type] : []);

      expect(moveArrow(780)).toEqual({ status: 'replaced' });
      installImageAnnotationCanvasBoundary({ width: 120, height: 80, pixels: new Uint8ClampedArray(120 * 80 * 4), decodeFailed: true });
      const beforeCaptureFailure = sent().length;
      await say('failed-capture', 'What is beside my arrow?');
      expect(pictures()).toHaveLength(6);
      expect.soft(replyControls(beforeCaptureFailure)).toEqual(['missing picture', 'response.create']);
      await endReply('failed-capture-reply');
      installImageAnnotationCanvasBoundary();

      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const forward = socket.emit.bind(socket);
      let rejectAdmission: ((eventId: string) => void) | undefined;
      const bridge = vi.spyOn(socket, 'emit').mockImplementation((type, payload) => {
        const data = (payload as { data?: string } | undefined)?.data;
        const event = data ? JSON.parse(data) : null;
        if (type === 'message' && event?.type === 'conversation.item.created' && rejectAdmission) {
          rejectAdmission(event.client_event_id);
          return;
        }
        forward(type, payload);
      });
      const refusePicture = (eventId: string) => emit({
        type: 'error', error: { code: 'voice_image_turn_started', event_id: eventId },
      });
      try {
        rejectAdmission = refusePicture;
        const beforeRefusal = sent().length;
        await say('refused-picture', 'What is beside my arrow?');
        expect(pictures()).toHaveLength(7);
        expect.soft(replyControls(beforeRefusal)).toEqual(['missing picture', 'response.create']);
        await endReply('refused-picture-reply');

        rejectAdmission = undefined;
        const beforeRetry = sent().length;
        await say('look-again', 'Please look at my arrow again.');
        expect(pictures()).toHaveLength(8);
        expect(replyControls(beforeRetry)).toEqual(['response.create']);
        await endReply('look-again-reply');

        const beforePlain = sent().length;
        await say('plain', 'How many seconds are in an hour?');
        expect(pictures()).toHaveLength(8);
        expect(replyControls(beforePlain)).toEqual(['response.create']);
        await endReply('plain-reply');

        expect(moveArrow(790)).toEqual({ status: 'replaced' });
        const admission = createDeferred<string>();
        rejectAdmission = admission.resolve;
        const beforeStop = sent().length;
        const speaking = say('stopped-sharing', 'Verschiebe den Pfeil noch einmal.');
        const eventId = await admission.promise;
        expect(replyControls(beforeStop)).toEqual([]);
        feature.stopSharing(feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!);
        refusePicture(eventId);
        await speaking;
        expect(pictures()).toHaveLength(9);
        expect.soft(replyControls(beforeStop)).toEqual(['response.create']);
        await endReply('stopped-sharing-reply');
      } finally {
        bridge.mockRestore();
      }

    } finally {
      stopAnnotation?.();
      stopControl?.();
      surface.abort();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('fills a silence of 1.5 s with a soft sound, without a new one for each tool, and none for an answer or over words', async () => {
    const context = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => context as unknown as AudioContext });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const sounds: Array<{ stopped: boolean }> = [];
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('Audio', class {
      stopped = false;
      async play() { sounds.push(this); }
      pause() { this.stopped = true; }
    });
    serveHostedVoiceCalls();
    await environment.configureVoice({
      ...acceptHostedVoiceProcessing(voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1)),
      providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
      audibleWaitingCue: true,
    });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    const lifecycle = getVoiceSessionLifecycleController();
    try {
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const socket = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const sent = () => socket.sent.map(frame => JSON.parse(frame));
      const personSays = async (id: string) => {
        const start = sent().length;
        emit({ type: 'input_audio_buffer.speech_started', item_id: id, event_id: `${id}_start` });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: id, event_id: `${id}_end` });
        emit({ type: 'input_audio_buffer.committed', item_id: id, event_id: `${id}_commit` });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, event_id: `${id}_text`, transcript: 'Look it up.' });
        await vi.waitFor(() => expect(sent().slice(start).map(event => event.type)).toContain('response.create'));
      };
      const begins = (id: string) => emit({ type: 'response.created', event_id: `${id}_created`, response: { id, status: 'in_progress' } });
      const speaks = async (id: string) => {
        emit({ type: 'response.output_audio.delta', event_id: `${id}_audio`, response_id: id, item_id: `${id}_words`,
          delta: Buffer.from(new Int16Array(2_400).fill(8_000).buffer).toString('base64') });
        await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
      };
      const isHeard = async (mode: string) => await vi.waitFor(() => {
        for (const source of context.sources) source.onended?.();
        expect(getVoiceSessionSnapshot().mode).toBe(mode);
      });
      const ends = (id: string, output: readonly unknown[] = []) =>
        emit({ type: 'response.done', event_id: `${id}_done`, response: { id, status: 'completed', output } });
      const usesTool = async (id: string) => {
        ends(id, [{ type: 'function_call', call_id: `${id}_call`, name: 'searchActionSpecs', arguments: JSON.stringify({ query: 'sessions' }) }]);
        await vi.waitFor(() => expect(sent().some(event => event.item?.call_id === `${id}_call`)).toBe(true), { timeout: 20_000 });
      };

      await personSays('question');
      begins('answer');
      await speaks('answer');
      ends('answer');
      await isHeard('listening');
      expect(sounds).toHaveLength(0);

      // Two steps in the same silence are one wait.
      const stoppedAt = Date.now();
      await personSays('request');
      begins('first');
      await usesTool('first');
      begins('second');
      await usesTool('second');
      await vi.waitFor(() => expect(sounds).toHaveLength(1), { timeout: 5_000 });
      expect(Date.now() - stoppedAt).toBeGreaterThanOrEqual(1_400);
      begins('told');
      await usesTool('told');
      begins('said');
      expect(sounds).toHaveLength(1);
      await speaks('said');
      expect(sounds[0]!.stopped).toBe(true);
      // It has said something: the work after it stays quiet.
      await usesTool('said');
      await isHeard('thinking');
      expect(getVoiceSessionSnapshot().silentSince).toBeUndefined();
      begins('done');
      await speaks('done');
      ends('done');
      await isHeard('listening');

      await personSays('another');
      begins('third');
      await usesTool('third');
      await vi.waitFor(() => expect(sounds).toHaveLength(2), { timeout: 8_000 });
      emit({ type: 'input_audio_buffer.speech_started', item_id: 'interruption', event_id: 'interruption_start' });
      await vi.waitFor(() => expect(sounds[1]!.stopped).toBe(true));
      expect(getVoiceSessionSnapshot().silentSince).toBeUndefined();
    } finally {
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('resumes the same depleted Hosted Voice conversation after its Pack receipt settles', async () => {
    const { TestVoiceAudioContext } = await import('@/dev/testkit/harness/voiceWebRtcHarness');
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const { Modal } = await import('@/modal');
    const { HappierVoiceMinutesSheet } = await import('@/voice/minutes/HappierVoiceMinutesSheet');
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const { refreshHostedVoiceBalance } = await import('@/sync/domains/voice/hostedVoiceBalanceResource');
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { getVoiceSessionPresentedAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
    const { t } = await import('@/text');
    const externalBrowser = await import('@/utils/url/openExternalUrl');
    const checkoutId = '9e6d11a5-a9e1-4f2c-8d55-300a20f21746';
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    const openCheckout = vi.spyOn(externalBrowser, 'openExternalUrl').mockResolvedValue(true);
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const person = createModalModuleMock({ confirmResult: true });
    const show = vi.spyOn(Modal, 'show').mockImplementation(person.spies.show);
    const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(person.spies.confirm);
    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    let remainingSeconds = 55;
    let lease = 0;
    const limits = { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
      pinnedSessions: null, artifactStorageBytes: null };
    voiceRequest.mockImplementation(path => {
      switch (path) {
        case '/v1/features':
        case '/v1/features/authenticated':
          return Response.json({ features: { voice: { enabled: true, happierVoice: { enabled: true } },
            plans: { enabled: true, paid: { enabled: true } } }, capabilities: {} });
        case '/v1/voice/token':
          if (remainingSeconds === 0) return Response.json({ allowed: false, reason: 'voice_balance_depleted' }, { status: 403 });
          lease += 1;
          return Response.json({ allowed: true, token: `hosted-token-${lease}`, leaseId: `hosted-lease-${lease}`,
            bindingNonce: `hosted-binding-${lease}`, expiresAtMs: Date.now() + 55_000,
            endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
        case '/v1/voice/session/complete':
          remainingSeconds = Math.max(0, remainingSeconds - 55);
          return Response.json({ ok: true });
        case '/v1/voice/session/release':
          return Response.json({ ok: true });
        case '/v1/voice/balance':
          return Response.json({ remainingSeconds, monthlyIncludedSeconds: 60, packRemainingSeconds: remainingSeconds > 55 ? remainingSeconds : 0,
            resetsAt: '2027-01-01T00:00:00.000Z', planId: null, status: remainingSeconds === 0 ? 'depleted' : 'ready',
            canPurchaseTopUp: true, packOffers: [{ minutes: 60, amountMinor: 300, currency: 'USD' }] });
        case '/v1/billing/checkout':
          return Response.json({ url: 'https://polar.example.test/checkout/voice', checkoutId });
        case '/v1/account/plan':
          return Response.json({ plan: null, limits, usage: { pinnedSessions: 0, artifactStorageBytes: null },
            supporter: { active: false, since: null, number: null, recurringSince: null }, supporterRing: false,
            offers: { baseLimits: limits, graceDays: 0, plans: [], teams: null, supporter: null, portalUrl: null, billingReference: 'account' } });
        case '/v1/billing/refresh':
          remainingSeconds = 3600;
          return Response.json({ ok: true, checkoutReceipt: { status: 'settled', purchasedMinutes: 60 } });
      }
    });
    resetServerFeaturesClientForTests();
    const providerId = openAiEntry().providerId;
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    const provider = voice.providers[providerId]!;
    await environment.configureVoice({ ...voice, providers: { ...voice.providers, [providerId]: {
      ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode: 'happier' },
    } } });
    function Dock() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
    }
    const runtime = await renderScreen(React.createElement(VoiceSessionRuntime));
    let dock: Awaited<ReturnType<typeof renderScreen>> | null = null;
    let sheet: Awaited<ReturnType<typeof renderScreen>> | null = null;
    const button = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
      screen.findAllByTestId(testID).find(node => typeof node.props.onPress === 'function');
    async function press(testID: string) {
      if (!sheet) throw new Error('The minutes sheet is not mounted');
      const target = button(sheet, testID);
      if (!target) throw new Error(`The minutes sheet did not show ${testID}`);
      await act(async () => { await target.props.onPress(); });
    }
    try {
      await act(async () => { await getVoiceSessionLifecycleController()?.toggle(null); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
      const originalAttempt = getVoiceSessionPresentedAttemptId();
      const originalBinding = getVoiceSessionPresentedBinding();
      expect(originalBinding?.conversationSessionAddress).toEqual({ serverId: getActiveServerSnapshot().serverId,
        sessionId: environment.historySessionId });
      await act(async () => {
        const socket = XaiVoiceWebSocket.instances.at(-1)!;
        socket.emit('message', { data: JSON.stringify({ type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted' } }) });
        socket.emit('close', { code: 4001, reason: 'voice_balance_depleted' });
        await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'error', errorCode: 'voice_balance_depleted' }));
      });
      expect(getVoiceSessionPresentedAttemptId()).toBe(originalAttempt);
      dock = await renderScreen(React.createElement(Dock));
      await act(async () => { await refreshHostedVoiceBalance(); });
      const addMinutes = button(dock, 'voice-glance-add-minutes');
      if (!addMinutes) throw new Error(`The stopped dock did not offer minutes: ${dock.getTextContent()}`);
      await act(async () => { addMinutes.props.onPress(); });
      const sheetConfig = show.mock.calls.map(([config]) => config).find(config => config.component === HappierVoiceMinutesSheet);
      expect(sheetConfig?.props).toMatchObject({ onResume: expect.any(Function) });
      if (!sheetConfig) throw new Error('The stopped dock did not open the minutes sheet');
      await dock.unmount();
      dock = null;
      const onClose = vi.fn();
      sheet = await renderScreen(React.createElement(sheetConfig.component, { ...sheetConfig.props, onClose }));
      await vi.waitFor(() => expect(button(sheet!, 'voice-minutes-pay')).toBeDefined());
      await press('voice-minutes-pay');
      expect(openCheckout).toHaveBeenCalledWith('https://polar.example.test/checkout/voice');
      await vi.waitFor(() => expect(button(sheet!, 'voice-minutes-check-again')).toBeDefined());
      await press('voice-minutes-check-again');
      expect(sheet.getTextContent()).toContain(t('voicePresence.resumeConversation'));
      voiceRequest.mockClear();
      await press('voice-minutes-finish');
      expect(onClose).toHaveBeenCalled();
      await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected' }));
      expect(getVoiceSessionPresentedAttemptId()).not.toBe(originalAttempt);
      expect(getVoiceSessionPresentedBinding()).toMatchObject({
        conversationSessionAddress: originalBinding!.conversationSessionAddress, targetSessionAddress: originalBinding!.targetSessionAddress,
      });
      expect(lease).toBe(2);
      expect(voiceRequest).not.toHaveBeenCalledWith('/v2/sessions/lookup-by-tags');
    } finally {
      await sheet?.unmount();
      await dock?.unmount();
      await runtime.unmount();
      show.mockRestore();
      confirm.mockRestore();
      openCheckout.mockRestore();
      capture.mockRestore();
      browser.restore();
    }
  });

  it.each([
    { completionStatus: 200, code: HOSTED_VOICE_LLM_PROVIDER_UNAVAILABLE, copy: 'errors.voiceServiceUnavailable' },
    { completionStatus: 200, code: 'voice_tts_provider_payment_required', copy: 'settingsVoice.local.machineErrors.hosted_out_of_credit' },
    { completionStatus: 503, code: 'voice_tts_provider_configuration_invalid', copy: 'voice.readiness.hosted_voice_unconfigured' },
    { completionStatus: 200, code: 'voice_audio_buffer_limit', copy: 'settingsVoice.local.machineErrors.audio_buffer_limit' },
  ] as const)('shows $code in the mounted Voice dock after completion HTTP $completionStatus', async ({ completionStatus, code, copy }) => {
    const { TestVoiceAudioContext } = await import('@/dev/testkit/harness/voiceWebRtcHarness');
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const { t } = await import('@/text');
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    const mint = vi.fn(() => Response.json({ allowed: true, token: 'hosted-test-token',
      leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
      endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' }));
    const complete = vi.fn(() => Response.json({ ok: completionStatus === 200 }, { status: completionStatus }));
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/voice/token') return mint();
      if (path === '/v1/voice/session/complete') return complete();
      if (path === '/v1/voice/session/release') return Response.json({ ok: true });
    });
    const providerId = openAiEntry().providerId;
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    const provider = voice.providers[providerId]!;
    await environment.configureVoice({ ...voice, providers: { ...voice.providers, [providerId]: {
      ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode: 'happier' },
    } } });
    const composed = await environment.createRuntime(browser);
    const lifecycle = createVoiceSessionLifecycleController({ getRegistry: getVoiceAdapterRegistry });
    lifecycle.setConfiguredProviderId(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    setVoiceSessionLifecycleController(lifecycle);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    function Dock() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
    }
    const dock = await renderScreen(React.createElement(Dock));
    const speech = vi.spyOn(await import('expo-speech'), 'speak')
      .mockImplementation((_text, options) => { options?.onDone?.(); });
    try {
      await act(async () => { await lifecycle.toggle(null); });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected', hostedLeaseWarningMinutes: 1 });

      await act(async () => {
        const socket = XaiVoiceWebSocket.instances.at(-1)!;
        socket.emit('message', { data: JSON.stringify({ type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted' } }) });
        if (code === 'voice_audio_buffer_limit') {
          socket.emit('message', { data: JSON.stringify({ type: 'error', event_id: 'bridge-stop', error: { code } }) });
        }
        // A terminal control frame can be discarded when the SDK immediately reports the remote close.
        socket.emit('close', { code: 1008, reason: code });
        await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({
          status: 'error', errorCode: code, errorMessage: code, errorRecoveryAction: 'none',
        }));
      });
      if (code === HOSTED_VOICE_LLM_PROVIDER_UNAVAILABLE) {
        await vi.waitFor(() => expect(speech).toHaveBeenCalledExactlyOnceWith(t(copy), expect.any(Object)));
      } else {
        expect(speech).not.toHaveBeenCalled();
      }
      expect(dock.findByType(VoiceGlance).props.model).toMatchObject({ subtitle: t(copy) });
      expect(dock.findByTestId('voice-glance-quota-low')).toBeNull();
      expect(mint).toHaveBeenCalledOnce();
      expect(complete).toHaveBeenCalledOnce();
    } finally {
      speech.mockRestore();
      await dock.unmount();
      unsubscribe();
      await lifecycle.dispose();
      setVoiceSessionLifecycleController(null);
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { billingMode: 'happier', opening: 'listen', recipient: 'unique', invalidRecipient: null },
    { billingMode: 'happier', opening: 'context', recipient: 'unique', invalidRecipient: null },
    { billingMode: 'byo', opening: 'welcome', recipient: 'unique', invalidRecipient: null },
    { billingMode: 'byo', opening: 'listen', recipient: 'unique', invalidRecipient: null },
    { billingMode: 'byo', opening: 'welcome', recipient: 'ambiguous', invalidRecipient: null },
    { billingMode: 'happier', opening: 'listen', recipient: 'ambiguous', invalidRecipient: null },
    { billingMode: 'happier', opening: 'listen', recipient: 'unique', invalidRecipient: 'missing title' },
    { billingMode: 'byo', opening: 'listen', recipient: 'unique', invalidRecipient: 'ID and Home' },
    { billingMode: 'byo', opening: 'listen', recipient: 'unique', invalidRecipient: 'title and selector' },
    { billingMode: 'byo', opening: 'listen', recipient: 'unique', invalidRecipient: 'Home without a title' },
  ] as const)('admits Session sends only after person input during a $billingMode $opening opening ($recipient recipient, invalid recipient: $invalidRecipient)', async ({
    billingMode, opening, recipient, invalidRecipient,
  }) => {
    const { TestVoiceAudioContext } = await import('@/dev/testkit/harness/voiceWebRtcHarness');
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    const recipientId = 'coding-realtime-checks';
    const title = 'Realtime checks';
    const { serverId, serverUrl } = getActiveServerSnapshot();
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
    const execute = vi.fn((_input: unknown) => ({ status: 'accepted', localId: 'realtime-checks-send' }));
    const delivery = await createExternalActionAccountHttpBoundary({
      serverUrl, serverIdentityId: 'srv_realtime_send', accountId: 'openai-composed-account',
      machineId: OPENAI_CREDENTIAL_MACHINE_ID, tokenEpoch: 0, actionId: 'session.message.send', execute,
    });
    const boundId = 'coding-realtime-web';
    const sessionIds = recipient === 'ambiguous' ? [boundId] : invalidRecipient ? [boundId, recipientId] : [recipientId];
    for (const id of sessionIds) {
      const metadata = { path: id === recipientId ? '/tmp/backend' : '/tmp/web', host: 'happier.test',
        machineId: OPENAI_CREDENTIAL_MACHINE_ID, summary: { text: invalidRecipient && id === boundId ? 'Current coding work' : title, updatedAt: 1 } };
      sessionHttp.replaceSession(id, createPlainSessionCurrentProjectionRecordFixture({
        id, active: true, activeAt: Date.now(), metadata,
      }));
      storage.getState().applySessions([createSessionFixture({ id, serverId, active: true, presence: 'online',
        encryptionMode: 'plain', metadata })]);
    }
    if (billingMode === 'happier') {
      vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
      voiceRequest.mockImplementation(path => {
        if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
          leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
          endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
        if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
      });
    }
    const answerVoiceRequest = voiceRequest.getMockImplementation();
    voiceRequest.mockImplementation(async (path, init, url) => {
      if (path === '/v1/machines') return Response.json([delivery.machine]);
      if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === delivery.machine.id ? delivery.machine : null);
      if (path === `/v1/machines/${delivery.machine.id}`) return Response.json({ machine: delivery.machine });
      return await delivery.handle(new URL(path, serverUrl), init) ?? await answerVoiceRequest?.(path, init, url);
    });
    const providerId = openAiEntry().providerId;
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    const provider = voice.providers[providerId]!;
    const hosted = billingMode === 'happier' && (recipient === 'ambiguous' || invalidRecipient === 'missing title');
    await environment.configureVoice({ ...(hosted ? acceptHostedVoiceProcessing(voice) : voice),
      providerId: hosted ? HAPPIER_HOSTED_VOICE_PROVIDER_ID : providerId,
      privacy: { ...voice.privacy, shareSessionSummary: true, shareFilePaths: true },
      welcome: { ...voice.welcome, enabled: opening !== 'listen', mode: 'immediate' },
      providers: { ...voice.providers, [providerId]: {
        ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode },
      } } });
    const { connectRealtimeVoiceRecipientHome } = await import('@/dev/testkit/harness/realtimeVoiceRecipientHome');
    const otherHome = recipient === 'ambiguous' ? await connectRealtimeVoiceRecipientHome({
      callingServerId: serverId, sessionId: recipientId, title, execute,
    }) : null;
    const composed = await environment.createRuntime(browser);
    try {
      const starting = composed.adapter.start({
        sessionId: otherHome || invalidRecipient ? boundId : '',
        requestedTargetSessionAddress: otherHome || invalidRecipient ? { serverId, sessionId: boundId } : null,
        initialContext: 'Current screen context',
      });
      const peer = billingMode === 'byo' ? await browser.peerCreated() : null;
      await peer?.dataChannelCreated;
      peer?.channel.open();
      if (hosted) {
        await waitForTestEvent(XaiVoiceWebSocket.subscribe, () => XaiVoiceWebSocket.instances.at(-1), candidate =>
          candidate?.readyState === XaiVoiceWebSocket.OPEN);
        XaiVoiceWebSocket.instances.at(-1)!.emit('message', { data: JSON.stringify({
          type: 'session.created', session: { id: 'sess_hosted_recipient' },
        }) });
      }
      await starting;
      expect(composed.adapter.getSnapshot()).toMatchObject({ status: 'connected',
        adapterId: billingMode === 'happier' ? HAPPIER_HOSTED_VOICE_PROVIDER_ID : providerId });
      const socket = billingMode === 'happier' ? XaiVoiceWebSocket.instances.at(-1)! : null;
      const channel = peer?.channel;
      const transport = socket ?? channel;
      if (!transport) throw new Error('Expected the selected provider transport');
      const subscribe = socket ? XaiVoiceWebSocket.subscribe : channel!.subscribe;
      const responseRequests = () => transport.sent.filter(raw => JSON.parse(raw).type === 'response.create').length;
      const responseRequestsAtOpen = responseRequests();
      const emit = (event: Readonly<Record<string, unknown>>) => {
        const data = JSON.stringify(event);
        if (socket) socket.emit('message', { data });
        else channel!.message(data);
      };
      const responseCreated = (id: string) => emit({ type: 'response.created', event_id: `${id}_created`,
        response: { id, status: 'in_progress' } });
      const toolCall = (responseId: string, callId: string, name: string, args: object) => emit({
        type: 'response.done', event_id: `${responseId}_done`, response: { id: responseId, status: 'completed', output: [{
          type: 'function_call', call_id: callId, name, arguments: JSON.stringify(args),
        }] },
      });
      const result = async (callId: string) => {
        const sent = await waitForTestEvent(subscribe, () => transport.sent,
          raw => readOpenAiFunctionCallOutputIds(raw).includes(callId));
        return JSON.parse(sent.map(raw => JSON.parse(raw)).find(event => event.item?.call_id === callId).item.output);
      };

      if (opening === 'context') {
        expect(composed.adapter.sendContextText).toBeTypeOf('function');
        composed.adapter.sendContextText?.({ sessionId: composed.controlSessionId, text: 'Current Session selection' });
        await waitForTestEvent(subscribe, () => transport.sent, () => responseRequests() >= 1);
      }
      if (opening !== 'listen') {
        expect(responseRequests()).toBe(1);
        responseCreated('opening');
        toolCall('opening', 'opening-write', 'sendSessionMessage', { sessionTitle: null, message: 'Unexpected startup message' });
        expect(await result('opening-write')).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
        await waitForTestEvent(subscribe, () => transport.sent, () => responseRequests() === 2);
        responseCreated('opening_followup');
        emit({ type: 'response.done', event_id: 'opening_followup_done', response: { id: 'opening_followup', status: 'completed', output: [] } });
      }

      emit({ type: 'input_audio_buffer.committed', event_id: 'person_committed', item_id: 'person_input' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'person_final', item_id: 'person_input',
        transcript: 'Send a message to Realtime checks' });
      if (invalidRecipient === 'missing title') {
        const requestCount = responseRequests();
        responseCreated('missing_recipient');
        toolCall('missing_recipient', 'unaddressed-write', 'action_execute', {
          actionId: 'session.message.send', input: { message: 'plan to check the crimson envelope' },
        });
        expect(await result('unaddressed-write')).toMatchObject({
          ok: false, errorCode: 'invalid_tool_call', details: { issues: [expect.objectContaining({ path: ['sessionTitle'] })] },
        });
        expect(execute).not.toHaveBeenCalled();
        await waitForTestEvent(subscribe, () => transport.sent, () => responseRequests() > requestCount);
      } else if (invalidRecipient) {
        const targets = {
          'ID and Home': { sessionTitle: null, sessionId: recipientId, serverId },
          'title and selector': { sessionTitle: title, sessionId: { selector: 'sessions', addresses: [{ sessionId: recipientId, serverId }] } },
          'Home without a title': { sessionTitle: null, serverId },
        };
        let requestCount = responseRequests();
        responseCreated('invalid_recipient');
        toolCall('invalid_recipient', 'invalid-write', 'action_execute', {
          actionId: 'session.message.send', input: { ...targets[invalidRecipient], message: 'Hello' },
        });
        const refusal = await result('invalid-write');
        await waitForTestEvent(subscribe, () => transport.sent, () => responseRequests() > requestCount);
        requestCount = responseRequests();
        responseCreated('retry_invalid');
        toolCall('retry_invalid', 'unnamed-retry', 'sendSessionMessage', { sessionTitle: null, message: 'Hello' });
        expect(await result('unnamed-retry')).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
        expect(refusal).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
          details: { nextStep: expect.stringMatching(/ask which Session/i) } });
        expect(execute).not.toHaveBeenCalled();
        await waitForTestEvent(subscribe, () => transport.sent, () => responseRequests() > requestCount);
        responseCreated('recipient_question');
        emit({ type: 'response.done', event_id: 'recipient_question_done',
          response: { id: 'recipient_question', status: 'completed', output: [] } });
        emit({ type: 'input_audio_buffer.committed', event_id: 'answer_committed', item_id: 'answer_input' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'answer_final', item_id: 'answer_input',
          transcript: 'I mean Realtime checks' });
      }
      responseCreated('reply');
      toolCall('reply', 'person-write', 'sendSessionMessage', { sessionTitle: title, message: 'Hello' });
      const sent = await result('person-write');
      if (recipient === 'ambiguous') {
        expect(sent).toMatchObject({ ok: false, errorCode: 'session_id_ambiguous', details: { candidates: [
          expect.objectContaining({ title }), expect.objectContaining({ title }),
        ] } });
        expect(execute).not.toHaveBeenCalled();
        const backend = sent.details.candidates.find((candidate: { serverName: string }) => candidate.serverName === 'Backend');
        expect(backend, JSON.stringify(sent.details)).toMatchObject({ serverId: otherHome!.serverId, sessionId: recipientId });
        await waitForTestEvent(subscribe, () => transport.sent, () => responseRequests() >= 1);
        responseCreated('question');
        emit({ type: 'response.output_audio_transcript.done', event_id: 'question_text', response_id: 'question',
          item_id: 'question_item', transcript: 'The web or backend one?' });
        emit({ type: 'response.done', event_id: 'question_done', response: { id: 'question', status: 'completed', output: [] } });
        emit({ type: 'input_audio_buffer.committed', event_id: 'answer_committed', item_id: 'answer_input' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'answer_final', item_id: 'answer_input',
          transcript: 'the backend one' });
        responseCreated('answer');
        toolCall('answer', 'clarified-write', 'action_execute', { actionId: 'session.message.send', input: {
          sessionTitle: title, sessionId: backend.sessionId, serverId: backend.serverId,
          message: 'Hello',
        } });
        expect(await result('clarified-write')).toMatchObject({ ok: true, result: { status: 'accepted' } });
      } else {
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, status: 'accepted', title,
          summary: expect.stringContaining(title) });
      }
      expect(execute).toHaveBeenCalledOnce();
      expect(SessionSendMessageInputSchema.parse(execute.mock.calls[0]?.[0])).toMatchObject({
        sessionId: recipientId, message: 'Hello',
      });
      if (opening === 'listen') expect(responseRequestsAtOpen).toBe(0);
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      await otherHome?.dispose();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    'after readout', 'after an overtaken readout is spoken', 'after an overtaken readout fails',
    'after a held send is refused', 'after a held send is refused following Stop',
    'while waiting', 'beside an independent question', 'after a lost Session receipt',
    'after a lost Session receipt without a committed reply', 'with a reply during lost receipt recovery',
    'with a reply after uncertainty was spoken', 'with a Local reply during lost receipt recovery',
    'while waiting on two Sessions with one uncertain', 'then a new question',
    'with an interruption', 'with spoken Stop', 'with the Stop control', 'when the call ends', 'with Ready first',
    'after reconnect', 'with Stop after reconnect', 'with audio interruption after reconnect',
  ] as const)('admits Session sends from one request %s', async order => {
    const { openHostedVoiceCall, settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { DELIVERY_MUTE_HTTP_PATHS_V1 } = await import('@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1');
    const { getVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const { voiceHooks } = await import('@/voice/context/voiceHooks');
    const { useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore');
    const { getActionSpec, SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
    const { deriveActionRequestPendingLocalId } = await import('@happier-dev/protocol/sessions/pending/pendingLocalId');
    const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
    const { serverId, serverUrl } = getActiveServerSnapshot();
    const heldReply = createDeferred<void>();
    const machineAnswered = createDeferred<void>();
    const local = order === 'with a Local reply during lost receipt recovery';
    const splitReceipt = order === 'while waiting on two Sessions with one uncertain';
    const wait = order === 'while waiting' || splitReceipt;
    const stoppedBeforeRefusal = order === 'after a held send is refused following Stop';
    const heldRefusal = order === 'after a held send is refused' || stoppedBeforeRefusal;
    const overtakenReadout = order === 'after an overtaken readout is spoken' || order === 'after an overtaken readout fails';
    const mixed = order !== 'after readout' && !wait && !overtakenReadout && !heldRefusal;
    // LIVE-14/r1h.json stores frame types and transcript/argument labels, with carrier IDs omitted.
    const live = {
      send: 'Please send the copper note to Willow Plan.',
      tool: 'sendSessionMessage',
      weather: 'What is the weather like?',
      forecast: 'The weather is sunny.',
      ask: 'What became of the copper note?',
      refusal: 'No. The copper note was not sent.',
    };

    const lateReply = order === 'with a reply during lost receipt recovery' || local;
    const replyAfterUncertainty = order === 'with a reply after uncertainty was spoken';
    const losesReceipt = order === 'after a lost Session receipt' || order === 'after a lost Session receipt without a committed reply'
      || lateReply || replyAfterUncertainty || splitReceipt;
    const hasCommittedReply = order === 'after a lost Session receipt';
    const settlesWithoutAnswer = order === 'after a lost Session receipt without a committed reply';
    const releaseReplyRead = createDeferred<void>();
    const recoveryReads: string[] = [];
    type ExactReply = { sessionId: string; localId: string; messageId: string };
    const inputsByReplyPath = new Map<string, ExactReply>();
    let committedReply: ExactReply | undefined;
    const requests: unknown[] = [];
    const scope = { serverUrl, serverIdentityId: 'srv_realtime_send', accountId: 'openai-composed-account',
      machineId: OPENAI_CREDENTIAL_MACHINE_ID, tokenEpoch: 0 };
    const describeSend = await createExternalActionAccountHttpBoundary({ ...scope, actionId: 'action.spec.get',
      execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'),
        { surface: 'ui', includeOutputSchema: true }) }) });
    const refusal = { errorCode: 'target_unavailable', error: 'Willow Plan is unavailable.' };
    const send = await createExternalActionAccountHttpBoundary({ ...scope, actionId: 'session.message.send',
      failure: result => result === refusal ? refusal : null,
      async execute(input, { requestId }) {
        const message = SessionSendMessageInputSchema.parse(input);
        if (!('message' in message) || typeof message.sessionId !== 'string' || !requestId) {
          throw new Error('Expected a text send with an exact Session ID and an Action request ID');
        }
        requests.push(message);
        const localId = losesReceipt ? message.localId ?? deriveActionRequestPendingLocalId(requestId) : requestId;
        const sessionId = message.sessionId;
        const inputReply = { sessionId, localId, messageId: `${sessionId}-answer` };
        inputsByReplyPath.set(`/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(localId)}/reply`, inputReply);
        if (order === 'after readout') return { status: 'accepted', localId };
        await heldReply.promise;
        if (heldRefusal) return refusal;
        if (overtakenReadout) return { status: 'accepted', localId };
        machineAnswered.resolve();
        if (hasCommittedReply || (splitReceipt && sessionId === 'willow-plan')) committedReply = inputReply;
        return { status: 'replied', localId, outcome: { kind: 'answer',
          text: sessionId === 'willow-plan' ? 'Build passed' : 'Tests passed',
          messageRef: { kind: 'session', session: { serverId, sessionId }, messageId: `${sessionId}-answer` } } };
      },
    });
    const machine = { ...send.machine, operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] } } };
    for (const [id, title] of [['cedar-plan', 'Cedar Plan'], ['willow-plan', 'Willow Plan']] as const) {
      const metadata = { path: '/tmp/project', host: 'happier.test', machineId: machine.id,
        summary: { text: title, updatedAt: 1 } };
      sessionHttp.replaceSession(id, createPlainSessionCurrentProjectionRecordFixture({
        id, active: true, activeAt: Date.now(), metadata,
      }));
      storage.getState().applySessions([createSessionFixture({ id, serverId, active: true, presence: 'online',
        encryptionMode: 'plain', metadata,
        ...(mixed && id === 'cedar-plan' ? { latestTurnStatus: 'in_progress' } : {}),
      })]);
    }
    voiceRequest.mockImplementation(async (path, init, url) => {
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        return Response.json(createRootLayoutFeaturesResponse({ features: { voice: { enabled: true, happierVoice: { enabled: true } } } }));
      }
      if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
        leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
        endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
      if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
      if (path === DELIVERY_MUTE_HTTP_PATHS_V1.account) return Response.json({ scopes: [] });
      if (path === '/v1/machines') return Response.json([machine]);
      if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? machine : null);
      const inputReply = inputsByReplyPath.get(url.pathname);
      if (losesReceipt && inputReply) {
        recoveryReads.push(inputReply.sessionId);
        const waitsForSettlement = url.searchParams.get('wait') === 'settled';
        if (waitsForSettlement && (lateReply || settlesWithoutAnswer)) await releaseReplyRead.promise;
        if (lateReply && waitsForSettlement) committedReply = inputReply;
        const { sessionId, messageId } = inputReply;
        const reply = committedReply === inputReply
          ? { v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'inline',
            outcome: { kind: 'answer', result: { sessionId, messageId } } } }
          : { v: 1, status: 'none' };
        return Response.json(waitsForSettlement && !hasCommittedReply ? { v: 1, settled: 'reply', reply } : reply);
      }
      if (committedReply) {
        const { sessionId, messageId } = committedReply;
        if (path === `/v1/sessions/${sessionId}/messages` && url.searchParams.get('messageId') === messageId) {
          const answer = sessionId === 'willow-plan' ? 'Build passed' : 'Tests passed';
          return Response.json({ hasMore: false, nextBeforeSeq: null, nextAfterSeq: null, messages: [{
            id: messageId, localId: null, seq: 2, createdAt: 2, sidechainId: null, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: answer } } },
          }] });
        }
      }
      const sent = await send.handle(url, init);
      if (losesReceipt && url.pathname === '/v1/actions/session.message.send' && sent?.ok) {
        if (hasCommittedReply) expect(committedReply).toBeDefined();
        return new Response('', { status: 502 });
      }
      return sent ?? await describeSend.handle(url, init) ?? undefined;
    });
    if (local) {
      const { runVoiceAgentTurnWithTools } = await import('@/voice/local/runVoiceAgentTurnWithTools');
      const { attachVoiceAgentActionEffectId } = await import('@/voice/agent/types');
      const sendAction = attachVoiceAgentActionEffectId({ t: 'sendSessionMessage',
        args: { sessionTitle: 'Cedar Plan', message: 'What is the test status?', reply: 'wait' },
      }, 'local-lost-receipt-send');
      const sendTurn = vi.fn()
        .mockResolvedValueOnce({ assistantText: '', actions: [sendAction] })
        .mockResolvedValueOnce({ assistantText: 'Cedar Plan says the tests passed.' });
      let earlyLocalResults: unknown;
      const turn = runVoiceAgentTurnWithTools({
        sessionId: 'local-voice-composed',
        userText: 'Ask Cedar Plan for the test status and tell me what it says.',
        durableLocalId: 'local-voice-lost-receipt',
        currentToolSessionAddress: { serverId, sessionId: 'cedar-plan' },
        voiceAgentSessions: { sendTurn },
        onToolResults: ({ toolResults }) => { earlyLocalResults = toolResults; },
      });
      try {
        heldReply.resolve();
        await vi.waitFor(() => expect(recoveryReads, JSON.stringify(earlyLocalResults)).toEqual(['cedar-plan']));
        releaseReplyRead.resolve();
        const completed = await turn;
        expect(completed.toolResultBatches.flat()).toEqual([expect.objectContaining({ result: expect.objectContaining({
          status: 'replied', outcome: expect.objectContaining({ text: 'Tests passed' }),
        }) })]);
        expect(requests).toHaveLength(1);
      } finally {
        releaseReplyRead.resolve();
        await turn;
      }
      return;
    }
    let elapsedMs = 0;
    const readClock = Date.now.bind(Date);
    const clock = order === 'with an interruption'
      ? vi.spyOn(Date, 'now').mockImplementation(() => readClock() + elapsedMs) : undefined;
    if (clock) {
      hostedVadBoundary.options = null;
      if (typeof window === 'undefined') {
        vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: globalThis.localStorage }));
      }
      if (typeof document === 'undefined') {
        vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
      }
    }
    const spokenByBridge: string[] = [];
    const capturedSpeech: string[] = [];
    let disposeBridge: (() => void) | undefined;
    let socketType: typeof XaiVoiceWebSocket | undefined;
    if (heldRefusal) {
      const { randomUUID } = await import('node:crypto');
      const { EventEmitter } = await import('node:events');
      const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
      const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
      socketType = class extends XaiVoiceWebSocket {
        private readonly wire = new EventEmitter();

        override send(frame: string) {
          super.send(frame);
          disposeBridge ??= openVoiceSession(this.wire as Parameters<typeof openVoiceSession>[0], 'live-14', 'conversation', {
            async *llm(messages) {
              const question = messages.filter(message => message.role === 'user').at(-1)?.content;
              if (question === live.send) {
                yield { calls: [{ id: 'copper-send', type: 'function', function: {
                  name: live.tool, arguments: JSON.stringify({ sessionTitle: 'Willow Plan', message: 'Copper note' }),
                } }] };
              } else if (question === live.weather) {
                yield { text: live.forecast };
              } else {
                expect(messages.find(message => message.role === 'tool' && message.tool_call_id === 'copper-send')?.content)
                  .toContain('"errorCode":"target_unavailable"');
                yield { text: live.refusal };
              }
              yield { usage: { input: 20, output: 5, cached: 0 } };
            },
            stt(emit, options) {
              const finish = () => {
                const text = capturedSpeech.shift();
                if (text) emit({ type: 'final', text });
              };
              return { append: () => { if (options?.detectTurns) finish(); }, commit: finish, close() {} };
            },
            tts: { async *synthesize() { yield Buffer.alloc(4800); } },
          }, defaultVoiceBridgeLimits, (type, fields) => {
            if (type === 'response.output_audio_transcript.done' && fields && 'transcript' in fields) {
              spokenByBridge.push(String(fields.transcript));
            }
            this.emit('message', { data: JSON.stringify({ ...fields, type, event_id: randomUUID() }) });
          }, code => { throw new Error(code); });
          this.wire.emit('message', Buffer.from(frame));
        }
      };
    }
    const call = await openHostedVoiceCall(environment, true, socketType).catch(error => {
      disposeBridge?.();
      clock?.mockRestore();
      throw error;
    });
    const previousTarget = useVoiceTargetStore.getState().primaryActionSessionAddress;
    try {
      const { settings } = storage.getState();
      storage.setState({ settings: { ...settings, voice: { ...settings.voice,
        spokenReplies: 'always', privacy: { ...settings.voice.privacy, shareSessionSummary: true, shareRecentMessages: true } } } });
      if (heldRefusal) {
        const playReply = async (texts: string[]) => {
          const index = texts.length - 1;
          await vi.waitFor(() => {
            expect(spokenByBridge).toEqual(texts);
            expect(call.speaker.sources[index]?.start).toHaveBeenCalled();
          });
          call.speaker.sources[index]!.onended?.();
        };
        const speak = (words: string) => {
          capturedSpeech.push(words);
          call.speaker.emitInput(Float32Array.from({ length: 2400 }, (_, index) => 0.19 * Math.sin(index / 10)));
        };
        await vi.waitFor(() => expect(call.speaker.processor.onaudioprocess).not.toBeNull());
        speak(live.send);
        await vi.waitFor(() => expect(requests).toEqual([
          expect.objectContaining({ sessionId: 'willow-plan', message: 'Copper note' }),
        ]));
        if (stoppedBeforeRefusal) {
          const lifecycle = getVoiceSessionLifecycleController()!;
          await lifecycle.interrupt(lifecycle.getSnapshot().sessionId!);
        }
        speak(live.weather);
        await playReply([live.forecast]);

        heldReply.resolve();
        await vi.waitFor(() => {
          const output = call.sent().find(event => event.item?.call_id === 'copper-send')?.item.output;
          expect(output && JSON.parse(output)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        });
        if (stoppedBeforeRefusal) {
          await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));
          expect(spokenByBridge).toEqual([live.forecast]);
          speak(live.ask);
        }
        await playReply([live.forecast, live.refusal]);
        await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));
        await settleHostedVoiceEvents();
        expect(spokenByBridge).toEqual([live.forecast, live.refusal]);
        expect(requests).toHaveLength(1);
        return;
      }
      const replyRequests = call.replyRequests();
      const words = wait
        ? 'Ask Willow Plan for the build status and Cedar Plan for the test status.'
        : mixed ? 'Tell Cedar Plan to check ticket number 962, and tell me what is the capital of France.'
          : overtakenReadout ? 'Tell Cedar Plan to check the build.'
            : 'Tell Cedar Plan to check the build and Willow Plan to check the tests.';
      call.emit({ type: 'input_audio_buffer.speech_started', item_id: 'person_audio' });
      call.emit({ type: 'input_audio_buffer.committed', item_id: 'person_audio' });
      call.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'person_audio', transcript: words });
      call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'person_audio' });
      await vi.waitFor(() => expect(call.replyRequests()).toBe(replyRequests + 1));
      const first = { sessionTitle: wait ? 'Willow Plan' : 'Cedar Plan',
        message: wait ? 'What is the build status?' : mixed ? 'Check ticket number 962' : 'Check the build',
        ...(wait || mixed ? { reply: 'wait' } : {}) };
      const second = { sessionTitle: wait ? 'Cedar Plan' : 'Willow Plan', message: wait ? 'What is the test status?' : 'Check the tests', ...(wait ? { reply: 'wait' } : {}) };
      const tool = (id: string, input: typeof first) => ({
        type: 'function_call', id: id + '_item', call_id: id, name: 'sendSessionMessage', arguments: JSON.stringify(input),
      });
      const finish = (id: string, tools: readonly ReturnType<typeof tool>[]) => {
        for (const [output_index, item] of tools.entries()) {
          call.emit({ ...item, type: 'response.function_call_arguments.done', response_id: id, item_id: item.id, output_index });
        }
        call.endReply(id, tools);
      };
      const result = (id: string) => {
        const output = call.sent().find(event => event.item?.call_id === id)?.item.output;
        return output === undefined ? undefined : JSON.parse(output);
      };
      call.beginReply('person_turn');
      finish('person_turn', wait ? [tool('first', first), tool('second', second)] : [tool('first', first)]);
      if (wait) {
        await vi.waitFor(() => expect(call.forcedWords()).toContainEqual(expect.stringContaining('Willow Plan')));
        await call.playForcedWords();
        await vi.waitFor(() => expect(requests).toEqual([
          expect.objectContaining({ sessionId: 'willow-plan', message: first.message, reply: 'wait' }),
          expect.objectContaining({ sessionId: 'cedar-plan', message: second.message, reply: 'wait' }),
        ]));
        heldReply.resolve();
        await vi.waitFor(() => {
          expect(JSON.stringify(result('first'))).toContain('Build passed');
          if (splitReceipt) expect(result('second')).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
          else expect(JSON.stringify(result('second'))).toContain('Tests passed');
        });
        if (splitReceipt) expect(recoveryReads).toEqual(['willow-plan', 'cedar-plan']);
        return;
      }
      if (mixed) {
        await vi.waitFor(() => {
          expect(requests).toEqual([expect.objectContaining({ sessionId: 'cedar-plan', message: first.message, reply: 'wait' })]);
          expect(call.forcedWords()).toContainEqual(expect.stringContaining('Cedar Plan'));
        });
        await call.playForcedWords();
        await vi.waitFor(() => expect(call.replyRequests(), 'answer the person before Cedar unblocks').toBe(replyRequests + 2));
        if (order === 'beside an independent question') {
          expect(call.spokenTexts()).not.toContainEqual(expect.stringContaining('before you answered it'));
        }
        expect(result('first')).toMatchObject({ status: 'awaiting_reply' });
        const spoken = async (id: string, transcript: string) => {
          const firstSource = call.speaker.sources.length;
          call.beginReply(id);
          call.playReply(id);
          call.emit({ type: 'response.output_audio_transcript.done', response_id: id, item_id: id + '_item', transcript });
          call.endReply(id);
          await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(firstSource));
          for (const source of call.speaker.sources.slice(firstSource)) source.onended?.();
          await settleHostedVoiceEvents();
        };
        const nextUtterance = (itemId: string, transcript: string) => {
          call.emit({ type: 'input_audio_buffer.speech_started', item_id: itemId });
          call.emit({ type: 'input_audio_buffer.committed', item_id: itemId });
          call.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: itemId, transcript });
          call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: itemId });
        };
        if (order === 'with an interruption') {
          const firstSource = call.speaker.sources.length;
          call.beginReply('independent_question');
          call.playReply('independent_question');
          await vi.waitFor(() => expect(call.speaker.sources[firstSource]?.start).toHaveBeenCalled());
          await vi.waitFor(() => expect(readAttachedVad()).toBeTruthy());
          elapsedMs += 1_500;
          call.speaker.currentTime += 0.25;
          readAttachedVad()!.onSpeechStart();
          nextUtterance('interruption', 'What is two plus two?');
          await vi.waitFor(() => {
            expect(call.sent()).toContainEqual(expect.objectContaining({ type: 'response.cancel' }));
            expect(call.speaker.sources[firstSource]!.stop).toHaveBeenCalled();
          });
          call.emit({ type: 'response.done', response: { id: 'independent_question', status: 'cancelled', output: [] } });
        } else {
          await spoken('independent_question', 'The capital of France is Paris.');
          if (order === 'then a new question') nextUtterance('another_question', 'What is two plus two?');
        }
        if (order === 'then a new question' || order === 'with an interruption') {
          await vi.waitFor(() => expect(call.replyRequests()).toBe(replyRequests + 3));
          await spoken('next_question', 'Four.');
        }
        const beforeSettlement = call.replyRequests();
        const address = { serverId, sessionId: 'cedar-plan' };
        useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
        const ready = () => voiceHooks.onReady(address, [{ kind: 'agent-text', id: 'cedar-plan-answer', localId: null,
          text: 'Tests passed', createdAt: Date.now() }]);
        const lifecycle = getVoiceSessionLifecycleController()!;
        const reconnects = order === 'after reconnect' || order === 'with Stop after reconnect' || order === 'with audio interruption after reconnect';
        if (reconnects) await call.reconnect();
        const stopped = order === 'with spoken Stop' || order === 'with the Stop control' || order === 'with Stop after reconnect';
        if (order === 'with audio interruption after reconnect') {
          const firstSource = call.speaker.sources.length;
          // An independent answer is already playing on the replacement connection.
          call.beginReply('new_connection_speech');
          call.playReply('new_connection_speech');
          await vi.waitFor(() => expect(call.speaker.sources[firstSource]?.start).toHaveBeenCalled());
          await getVoiceAdapterRegistry().get(HAPPIER_HOSTED_VOICE_PROVIDER_ID)!.interrupt({
            sessionId: lifecycle.getSnapshot().sessionId!, replyOnly: true,
          });
          expect(call.speaker.sources[firstSource]!.stop).toHaveBeenCalled();
          call.emit({ type: 'response.done', response: { id: 'new_connection_speech', status: 'cancelled', output: [] } });
        } else if (order === 'with spoken Stop') {
          nextUtterance('spoken_stop', 'Stop.');
          await vi.waitFor(() => expect(call.sent().some(event => event.type === 'response.cancel')).toBe(true));
        } else if (order === 'with the Stop control' || order === 'with Stop after reconnect') {
          await lifecycle.interrupt(lifecycle.getSnapshot().sessionId!);
        } else if (order === 'when the call ends') {
          await lifecycle.stop(lifecycle.getSnapshot().sessionId!);
        } else if (order === 'with Ready first') {
          await ready();
          await settleHostedVoiceEvents();
        }
        expect(call.spokenTexts().filter(text => text.includes('Tests passed')), 'speech before the Action settles').toHaveLength(0);
        heldReply.resolve();
        await machineAnswered.promise;
        if (stopped || order === 'when the call ends') {
          await settleHostedVoiceEvents();
          await ready();
          await settleHostedVoiceEvents();
          expect(call.spokenTexts().filter(text => text.includes('Tests passed'))).toHaveLength(0);
          expect(call.replyRequests()).toBe(beforeSettlement);
          expect(requests).toHaveLength(1);
          return;
        }
        if (lateReply || settlesWithoutAnswer) {
          await vi.waitFor(() => expect(recoveryReads).toEqual(['cedar-plan']));
          releaseReplyRead.resolve();
        }
        await vi.waitFor(() => expect(call.replyRequests()).toBe(beforeSettlement + 1));
        if (losesReceipt && !hasCommittedReply && !lateReply) {
          expect(call.spokenTexts().at(-1)).toContain('"errorCode":"outcome_unknown"');
          if (replyAfterUncertainty) {
            await spoken('uncertain_delivery', "I couldn't confirm delivery.");
            committedReply = inputsByReplyPath.values().next().value;
            await ready();
            await vi.waitFor(() => expect(call.replyRequests()).toBe(beforeSettlement + 2));
            expect(call.spokenTexts().filter(text => text.includes('Tests passed'))).toHaveLength(1);
            await spoken('late_cedar_answer', 'Cedar Plan says the tests passed.');
          } else {
            expect(call.spokenTexts().filter(text => text.includes('Tests passed'))).toHaveLength(0);
          }
          expect(call.spokenTexts().filter(text => text.includes('"errorCode":"outcome_unknown"'))).toHaveLength(1);
          expect(requests).toHaveLength(1);
          expect(recoveryReads).toEqual(['cedar-plan']);
          return;
        }
        expect(call.spokenTexts().filter(text => text.includes('Tests passed')), call.spokenTexts().at(-1)).toHaveLength(1);
        await spoken('cedar_answer', 'Cedar Plan says the tests passed.');
        if (order !== 'with Ready first') await ready();
        await settleHostedVoiceEvents();
        expect(call.sent().filter(event => event.item?.type === 'function_call_output' && event.item.call_id === 'first')).toHaveLength(1);
        expect(requests).toHaveLength(1);
        expect(call.replyRequests()).toBe(beforeSettlement + 1);
        return;
      }
      const cedarQueued = t('voiceSurface.sessionSendQueued', { title: 'Cedar Plan' });
      if (overtakenReadout) {
        await vi.waitFor(() => expect(requests).toEqual([
          expect.objectContaining({ sessionId: 'cedar-plan', message: first.message }),
        ]));
        call.personSays('What is the weather like?');
        await vi.waitFor(() => expect(call.replyRequests()).toBe(replyRequests + 2));
        const weather = { type: 'message', id: 'weather_item', role: 'assistant' };
        const firstWeatherSource = call.speaker.sources.length;
        call.beginReply('weather', weather.id);
        call.playReply('weather');
        call.emit({ type: 'response.output_audio_transcript.done', response_id: 'weather', item_id: weather.id,
          transcript: 'It is sunny.' });
        call.endReply('weather', [weather]);
        await vi.waitFor(() => expect(call.speaker.sources[firstWeatherSource]?.start).toHaveBeenCalled());
        call.speaker.sources[firstWeatherSource]!.onended?.();
        expect(call.forcedWords()).toEqual([]);
        heldReply.resolve();
        await vi.waitFor(() => expect(result('first')).toMatchObject({ ok: true, status: 'accepted', title: 'Cedar Plan' }));
        await vi.waitFor(() => expect(call.forcedWords()).toEqual([cedarQueued]));
        const fails = order === 'after an overtaken readout fails';
        if (fails) {
          const itemId = call.sent().find(event => event.item?.type === 'force_message')!.item.id;
          call.beginReply('readout', itemId);
          call.emit({ type: 'response.done', response: { id: 'readout', status: 'failed', output: [],
            status_details: { error: { code: 'voice_upstream_failed' } } } });
          await vi.waitFor(() => expect(call.replyRequests()).toBe(replyRequests + 3));
        } else {
          await call.playForcedWords();
        }
        await settleHostedVoiceEvents();
        expect(call.forcedWords()).toEqual([cedarQueued]);
        expect(call.spokenTexts().filter(text => text.includes('Finish that request now'))).toHaveLength(fails ? 1 : 0);
        expect(call.replyRequests()).toBe(replyRequests + (fails ? 3 : 2));
        expect(requests).toHaveLength(1);
        return;
      }
      await vi.waitFor(() => expect(call.forcedWords()).toEqual([cedarQueued]));
      // Sync reports the first Agent's answer before the app finishes speaking its receipt.
      const address = { serverId, sessionId: 'cedar-plan' };
      useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
      await voiceHooks.onReady(address, [{ kind: 'agent-text', id: 'cedar-answer', localId: null,
        text: 'The build is clean.', createdAt: Date.now() }]);
      expect(call.replyRequests()).toBe(replyRequests + 1);
      await call.playForcedWords();
      await vi.waitFor(() => expect(call.replyRequests()).toBe(replyRequests + 2));
      call.beginReply('continued_turn');
      finish('continued_turn', [tool('second', second)]);
      await vi.waitFor(() => expect(result('second'), JSON.stringify(result('second')))
        .toMatchObject({ ok: true, status: 'accepted', title: 'Willow Plan' }));
      await vi.waitFor(() => expect(call.forcedWords()).toEqual([cedarQueued, t('voiceSurface.sessionSendQueued', { title: 'Willow Plan' })]));
      await call.playForcedWords();
      await vi.waitFor(() => expect(call.replyRequests()).toBe(replyRequests + 3));
      call.beginReply('final_reply');
      call.endReply('final_reply');
      await settleHostedVoiceEvents();
      await vi.waitFor(() => expect(call.replyRequests()).toBe(replyRequests + 4));
      expect(call.spokenTexts().at(-1)).toContain('The build is clean.');
      call.beginReply('unrequested_reply');
      finish('unrequested_reply', [tool('unrequested', second)]);
      await vi.waitFor(() => expect(result('unrequested')).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' }));
      // Nobody asked for it, so nothing is announced either.
      expect(call.forcedWords()).toHaveLength(2);
      expect(requests).toHaveLength(2);
    } finally {
      useVoiceTargetStore.getState().setPrimaryActionSessionAddress(previousTarget);
      heldReply.resolve();
      releaseReplyRead.resolve();
      clock?.mockRestore();
      try { await call.close(); } finally { disposeBridge?.(); }
    }
  });

  it(ACCOUNT_RETIREMENT_CASE, async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    // The real web Home mutation owner also reaches the browser Web Locks API.
    const webLocks = installWebLockManagerMock();
    storage.setState((current) => ({
      localSettings: { ...current.localSettings, voiceHoldToTalkEnabled: true },
      settings: {
        ...current.settings,
        experiments: true,
        featureToggles: { ...current.settings.featureToggles, voice: true },
      },
    }));
    // This composed test mounts the real AppShell runtime in the Node runner.
    // Keep its real web path while supplying only the browser-owned boundaries
    // that the runner cannot select through platform file resolution.
    vi.stubGlobal('window', Object.freeze({}));
    vi.stubGlobal('document', Object.freeze({}));
    vi.spyOn(realtimeMicSession, 'createRealtimeMicSession')
      .mockImplementation(browser.createMicSession);
    const openSurface = vi.fn(async () => ({ ok: true as const }));
    const navigationBinding = createPluginSurfaceDestinationNavigationBinding({
      placements: [composedCurrentUiPlacement],
      targetKind: 'app',
      runtimeAdmission: { platform: 'web', formFactor: 'tablet' },
    });
    const unregisterNavigationOwner = navigationBinding.registerOwner({
      container: 'appPage',
      handler: openSurface,
    });
    let accountB: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
    const readerRef: { current: CurrentUiContextReader | null } = { current: null };
    const holdControl: { begin?: ReturnType<typeof useVoiceAttemptControl>['beginHoldToTalk'] } = {};
    function HoldControl() {
      const { beginHoldToTalk } = useVoiceAttemptControl({ kind: 'global' });
      React.useLayoutEffect(() => { holdControl.begin = beginHoldToTalk; }, [beginHoldToTalk]);
      return null;
    }
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;

    try {
      screen = await renderScreen(renderAccountRetirementVoiceComposition({
        label: 'Account A',
        credentials: accountConnection!.credentials,
        navigationBinding,
        onReader: (next) => { readerRef.current = next; },
        children: React.createElement(HoldControl),
      }));
      await waitForTestEvent(screen!.subscribe, () => expect(readerRef.current?.readCurrentUiContext()?.entity?.label).toBe('Account A'));
      const commandA = readerRef.current?.readCurrentUiContext()?.commands[0]?.id ?? '';
      expect(commandA).toMatch(/^current-ui-command:/);

      await waitForTestEvent(subscribeExternalVoiceProviderRegistrations, () => expect(
        getExternalVoiceProviderRegistration(openAiEntry().providerId)?.adapter,
      ).not.toBeNull());
      const configuredVoice = voiceSettingsParse(storage.getState().settings.voiceSettingsV1);
      expect(configuredVoice.providerId).toBe(openAiEntry().providerId);
      await waitForTestEvent(subscribeToVoiceSessionSnapshot, () => expect(
        getVoiceSessionLifecycleController()?.getConfiguredProviderId(),
      ).toBe(openAiEntry().providerId));
      voiceSessionBindingStore.getState().bind({
        adapterId: openAiEntry().providerId,
        controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
        conversationSessionId: OPENAI_HISTORY_SESSION_ID,
        conversationSessionAddress: {
          serverId: getActiveServerSnapshot().serverId,
          sessionId: OPENAI_HISTORY_SESSION_ID,
        },
        lifetime: 'runtime_attempt',
        transcriptMode: 'synthetic',
        targetSessionAddress: null,
        updatedAt: 1,
      });
      const controller = getVoiceSessionLifecycleController();
      if (!controller) throw new Error('Expected the real Voice lifecycle controller.');
      const tools = getCurrentBundledConversationRuntimeHost()?.getRealtimeClientToolDefinitions({
        exposure: 'voice_assistant',
      }) ?? [];
      expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
        'readCurrentUiContext',
        'invokeCurrentUiCommand',
      ]));
      const starting = controller.toggle(null);
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(browser.peer.createDataChannel).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      // The real assembly advertised both tools. This prevents the test from
      // passing merely because a mock or privacy branch never bound them.
      expect(openAiSessionUpdates(browser.peer.channel.sent)).toEqual(expect.arrayContaining([
        expect.objectContaining({
          session: expect.objectContaining({
            tools: expect.arrayContaining([
              expect.objectContaining({ name: 'readCurrentUiContext' }),
              expect.objectContaining({ name: 'invokeCurrentUiCommand' }),
            ]),
          }),
        }),
      ]));

      // Establish the live side of the contract through the same incoming
      // provider transport before retiring its Account. Tool advertisement
      // alone would also pass if the real handlers were inert.
      sendOpenAiCurrentUiToolCalls({
        channel: browser.peer.channel,
        responseId: 'active-account-a',
        commandId: commandA,
      });
      await waitForTestEvent(browser.peer.channel.subscribe, () => {
        expect(readOpenAiFunctionCallOutputIds(browser.peer.channel.sent)).toEqual(
          expect.arrayContaining(['active-account-a:read', 'active-account-a:invoke']),
        );
      });
      expect(openSurface).toHaveBeenCalledTimes(1);
      const functionCallOutputIdsBeforeRetirement = readOpenAiFunctionCallOutputIds(
        browser.peer.channel.sent,
      );
      openSurface.mockClear();

      await act(async () => { await controller.setMuted(VOICE_AGENT_GLOBAL_SESSION_ID, true); });
      expect(browser.micTrack.enabled).toBe(false);
      const held = holdControl.begin?.();
      await act(async () => { expect(await held?.ready).toBe(true); });
      expect(browser.micTrack.enabled).toBe(true);

      // This is the deciding synchronous window: do not rerender or yield
      // before the old attempt receives real provider tool calls.
      retireActiveServerAccountScopeLifetime();
      sendOpenAiCurrentUiToolCalls({
        channel: browser.peer.channel,
        responseId: 'retired-account-a',
        commandId: commandA,
      });

      await act(async () => {
        await Promise.resolve();
      });
      expect(readOpenAiFunctionCallOutputIds(browser.peer.channel.sent))
        .toEqual(functionCallOutputIdsBeforeRetirement);
      expect(openSurface).not.toHaveBeenCalled();
      // AppShell may replace its retired controller. Observe the published
      // Voice state rather than the disposed controller's retained snapshot.
      await waitForTestEvent(subscribeToVoiceSessionSnapshot, () => {
        expect(browser.micTrack.stop).toHaveBeenCalledTimes(1);
        expect(getVoiceSessionSnapshot().status).toBe('disconnected');
      });

      accountB = await restoreServerAccountForTest({
        serverUrl: 'https://openai-composed-account-b.example.test',
        accountId: 'openai-composed-account-b',
        activation: 'switch',
        additionalRequestOrigins: [accountConnection.home.serverUrl],
        request: async (input, init) => {
          const url = new URL(String(input));
          if (url.origin === new URL(accountConnection.home.serverUrl).origin) return homeRequest(input, init);
          if (url.pathname === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'openai-composed-account-b' }));
          if (url.pathname === '/v1/machines') return Response.json([createPlainMachineRowFixture({ id: OPENAI_CREDENTIAL_MACHINE_ID, accountId: 'openai-composed-account-b' })]);
          if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
            id => id === OPENAI_CREDENTIAL_MACHINE_ID ? createPlainMachineRowFixture({ id, accountId: 'openai-composed-account-b' }) : null);
          if (url.pathname === `/v1/machines/${OPENAI_CREDENTIAL_MACHINE_ID}`) return Response.json({ machine: createPlainMachineRowFixture({ id: OPENAI_CREDENTIAL_MACHINE_ID, accountId: 'openai-composed-account-b' }) });
          return homeRequest(input, init);
        },
      });
      await sync.refreshProfile();
      expect(storage.getState().profileScope).toEqual({ serverId: accountB.home.id, accountId: 'openai-composed-account-b' });
      expect(storage.getState().profile.id).toBe('openai-composed-account-b');
      await screen.update(renderAccountRetirementVoiceComposition({
        label: 'Account B',
        credentials: accountB.credentials,
        navigationBinding,
        onReader: (next) => { readerRef.current = next; },
      }));
      await waitForTestEvent(screen!.subscribe, () => expect(readerRef.current?.readCurrentUiContext()?.entity?.label).toBe('Account B'));
      const commandB = readerRef.current?.readCurrentUiContext()?.commands[0]?.id ?? '';
      expect(commandB).toMatch(/^current-ui-command:/);
      await held!.release().catch(() => undefined);
      expect(browser.peer.channel.sent.some(value => JSON.parse(value).type === 'input_audio_buffer.commit')).toBe(false);

      // The same real provider transport still has the late attempt event,
      // but no former handler can follow the stable port into Account B.
      sendOpenAiCurrentUiToolCalls({
        channel: browser.peer.channel,
        responseId: 'retired-account-b',
        commandId: commandB,
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(readOpenAiFunctionCallOutputIds(browser.peer.channel.sent))
        .toEqual(functionCallOutputIdsBeforeRetirement);
      expect(openSurface).not.toHaveBeenCalled();
    } finally {
      unregisterNavigationOwner();
      const retiringController = getVoiceSessionLifecycleController();
      if (screen) await screen.unmount();
      await retiringController?.dispose();
      await accountB?.dispose();
      retireActiveServerAccountScopeLifetime();
      expect(getVoiceSessionLifecycleController()).toBeNull();
      webLocks.restore();
      browser.restore();
    }
  });

  it('rehydrates a persisted history carrier missing from local state before reusing it for a new runtime attempt', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    // The persisted plain owner tuple remains present at the Home boundary.
    // Eviction exercises real rehydration without inventing an E2EE→plain transition.
    storage.setState((current) => {
      const sessions = { ...current.sessions };
      delete sessions[OPENAI_HISTORY_SESSION_ID];
      return { ...current, sessions };
    });

    try {
      await expect(composed.hostLease.host.acquireDirectMediaConversation({
        adapterId: 'happier.voice.openai/realtime-openai',
        controlSessionId: composed.controlSessionId,
        requestedTargetSessionAddress: null,
      })).resolves.toEqual({
        conversationSessionId: OPENAI_HISTORY_SESSION_ID,
      });
      expect(storage.getState().sessions[OPENAI_HISTORY_SESSION_ID]?.encryptionMode).toBe('plain');
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('runs approved SavedSecret through public activation and reuses the canonical no-daemon history carrier', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      expect(composed.requestAccountOperation).toHaveBeenCalledTimes(1);
      expect(Object.keys(storage.getState().sessions)).toEqual([
        OPENAI_HISTORY_SESSION_ID,
      ]);
      const binding = voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      );
      expect(binding).toMatchObject({
        adapterId: 'happier.voice.openai/realtime-openai',
        controlSessionId: composed.controlSessionId,
        lifetime: 'runtime_attempt',
        targetSessionAddress: null,
        transcriptMode: 'synthetic',
      });
      expect(binding?.conversationSessionId).toBe(OPENAI_HISTORY_SESSION_ID);
      expect(storage.getState().sessions[binding!.conversationSessionId]).toMatchObject({
        id: OPENAI_HISTORY_SESSION_ID,
        active: false,
      });
      await expect(voiceSessionBindingManager.ensureBoundForOpenConversation({
        openConversationSessionId: binding!.conversationSessionId,
        fallbackControlSessionId: composed.controlSessionId,
        activeAdapterId: 'happier.voice.openai/realtime-openai',
        providerId: 'happier.voice.openai/realtime-openai',
        requestedTargetSessionId: null,
      })).resolves.toEqual({
        conversationSessionId: binding!.conversationSessionAddress.sessionId,
        conversationServerId: binding!.conversationSessionAddress.serverId,
      });

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'saved-secret-user-final',
        item_id: 'saved-secret-user',
        content_index: 0,
        transcript: 'hello without a daemon',
        usage: { type: 'duration', seconds: 1 },
      }));
      await waitForTestEvent(storage.subscribe, () => expect(
        readCanonicalVoiceTranscriptSnapshot(binding!.conversationSessionId),
      ).toEqual([
        expect.objectContaining({
          role: 'user',
          text: 'hello without a daemon',
        }),
      ]));

      await composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      });

      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toBeNull();
      expect(readCanonicalVoiceTranscriptSnapshot(
        binding!.conversationSessionId,
      )).toEqual([]);
      expect(storage.getState().sessions[OPENAI_HISTORY_SESSION_ID])
        .toBeDefined();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it.each(['same Home', 'earlier Home'] as const)('scopes retained Hosted replay to its recipient (%s)', async recipient => {
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    XaiVoiceWebSocket.instances.length = 0;
    voiceRequest.mockImplementation(path => {
      if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
        leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
        endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
      if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
    });
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
    let composed = await environment.createRuntime(browser);
    const selection = {
      kind: 'continue' as const,
      conversationSessionAddress: { sessionId: OPENAI_HISTORY_SESSION_ID, serverId: environment.accountConnection.serverId },
    };
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { serverAccountScopeKeySuffix } = await import('@/sync/domains/scope/serverAccountScope');
    const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
    const { readVoiceReplayStretch, writeVoiceReplayStretch } = await import('@/voice/persistence/voiceProviderConversationMetadata');
    const home = getActiveServerAccountScope();
    if (!home) throw new Error('Expected the Hosted Account to be mounted');
    try {
      for (let index = 0; index < 3; index += 1) {
        if (index === 2) {
          if (recipient === 'earlier Home') {
            await sync.patchSessionMetadataWithRetry(OPENAI_HISTORY_SESSION_ID, metadata => {
              const stretch = readVoiceReplayStretch(metadata);
              if (!stretch) throw new Error('Expected a retained Hosted conversation');
              const previous = { ...home, accountId: 'earlier-hosted-account' };
              return writeVoiceReplayStretch(metadata, { ...stretch,
                credentialIdentity: `happier-hosted:${serverAccountScopeKeySuffix(previous)}` });
            });
          }
          await composed.runtime.dispose();
          composed.hostLease.revoke();
          storage.setState(state => {
            const sessions = { ...state.sessions };
            delete sessions[OPENAI_HISTORY_SESSION_ID];
            return { sessions, sessionMessages: {} };
          });
          composed = await environment.createRuntime(browser);
        }
        const starting = composed.adapter.start({
          sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
          ...(index === 1 ? {} : { conversationSelection: selection }),
        });
        await waitForTestEvent(XaiVoiceWebSocket.subscribe, () => XaiVoiceWebSocket.instances[index]?.readyState,
          state => state === XaiVoiceWebSocket.OPEN);
        const socket = XaiVoiceWebSocket.instances[index]!;
        socket.emit('message', { data: JSON.stringify({ type: 'session.created', session: { id: 'sess_hosted' } }) });
        await starting;

        const carrier = storage.getState().sessions[OPENAI_HISTORY_SESSION_ID];
        expect(readVoiceReplayStretch(readSessionOwnerMetadataView(carrier))?.credentialIdentity)
          .toBe(`happier-hosted:${serverAccountScopeKeySuffix(home)}`);

        if (index > 0) {
          const replayed = socket.sent.map(frame => JSON.parse(frame)).filter(frame => frame.type === 'conversation.item.create');
          if (recipient === 'earlier Home' && index === 2) expect(replayed).toEqual([]);
          else expect(replayed).toEqual(expect.arrayContaining([expect.objectContaining({
            item: expect.objectContaining({ content: [expect.objectContaining({ text: 'committed first Hosted turn' })] }),
          })]));
        } else {
          socket.emit('message', { data: JSON.stringify({
            type: 'conversation.item.input_audio_transcription.completed',
            event_id: 'cold-hosted-user-final', item_id: 'cold-hosted-user', transcript: 'committed first Hosted turn',
          }) });
          await waitForTestEvent(storage.subscribe, () => expect(
            readCanonicalVoiceTranscriptSnapshot(OPENAI_HISTORY_SESSION_ID),
          ).toEqual([expect.objectContaining({ role: 'user', text: 'committed first Hosted turn' })]));
        }
        await composed.adapter.stop({ sessionId: composed.controlSessionId });
      }
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each(['ready', 'voice and instructions changed', 'unreadable', 'late', 'new', 'forget', 'shared credential changed', 'colleague shared credential', 'memory off', 'mixed services', 'oversize'] as const)(
    'sends committed OpenAI words only if retained Home context is %s', async mode => {
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    if (mode === 'shared credential changed' || mode === 'colleague shared credential') {
      await environment.installSavedSecretSettings();
    }
    let composed = await environment.createRuntime(browser, { useProductionAccountOperations: true });
    const selection = {
      kind: 'continue' as const,
      conversationSessionAddress: { sessionId: OPENAI_HISTORY_SESSION_ID, serverId: environment.accountConnection.serverId },
    };
    const words = mode === 'oversize' ? 'large prior OpenAI turn '.repeat(6_000) : 'committed first OpenAI turn';
    const lateRead = createDeferred<void>();
    let openedHomeTranscript = createDeferred<void>();
    const transcriptPath = `/v1/sessions/${OPENAI_HISTORY_SESSION_ID}/messages`;
    onTranscriptPageRead = path => {
      if (path.split('/')[3] === OPENAI_HISTORY_SESSION_ID) openedHomeTranscript.resolve();
    };
    const defaultVoiceRequest = voiceRequest.getMockImplementation();
    const mixed = mode === 'mixed services';
    const reconfigured = mode === 'voice and instructions changed';
    const initialInstructions = 'Use the fictional phrase Indigo Kite.';
    const configureOpenAi = async (voiceName: string, instructions: string) => {
      const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
      const providerId = openAiEntry().providerId;
      const provider = voice.providers[providerId]!;
      await environment.configureVoice({ ...voice, providers: { ...voice.providers, [providerId]: {
        ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, voice: voiceName, instructions },
      } } });
    };
    const newStretchWords = 'words spoken only after switching back to OpenAI';
    try {
      if (reconfigured) await configureOpenAi('marin', initialInstructions);
      for (let index = 0; index < 3; index += 1) {
        if (index === 2) {
          await composed.runtime.dispose();
          composed.hostLease.revoke();
          storage.setState(state => {
            const sessions = { ...state.sessions };
            delete sessions[OPENAI_HISTORY_SESSION_ID];
            return { sessions };
          });
          composed = await environment.createRuntime(browser, { useProductionAccountOperations: true });
        }
        if (index === 1 && (mode === 'unreadable' || mode === 'late')) {
          voiceRequest.mockImplementation(async (path, init, url) => {
            if (path === transcriptPath && (init?.method ?? 'GET') === 'GET') {
              if (mode === 'late') await lateRead.promise;
              else return Response.json({ messages: [{ id: 'opaque-turn', seq: 2, localId: null,
                createdAt: 1, content: { t: 'encrypted', c: 'unopenable' } }], hasMore: false });
            }
            return await defaultVoiceRequest?.(path, init, url);
          });
        }
        openedHomeTranscript = createDeferred<void>();
        const starting = composed.runtime.adapter.start({
          sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
          ...(mode === 'new' && index === 1 ? { conversationSelection: { kind: 'new', creationKey: 'fresh-openai-conversation' } as const }
            : index === 1 ? {} : { conversationSelection: selection }),
        });
        const peer = await browser.peerCreated(index);
        await peer.remoteDescriptionSet;
        if (index > 0 && mode !== 'late' && mode !== 'new') {
          await Promise.race([openedHomeTranscript.promise, starting.then(() => {
            throw new Error('Voice finished connecting before the Home page was read');
          })]);
          // Deliver the provider's channel-open event after the Home response
          // has had its ordinary microtask turn for authentication and decoding.
          await new Promise<void>(resolve => setImmediate(resolve));
        }
        peer.channel.open();
        await starting;

        if (index > 0) {
          const frames = peer.channel.sent.map(frame => JSON.parse(String(frame)));
          const replayed = frames.filter(frame => frame.type === 'conversation.item.create');
          expect(JSON.stringify(frames)).not.toContain('local words stay in History');
          expect(JSON.stringify(frames)).not.toContain('words spoken only to Hosted');
          if (mode === 'ready' || reconfigured || (mixed && index === 2)) {
            const expected = mixed ? newStretchWords : words;
            expect(replayed, `cold OpenAI Start ${index + 1}`).toEqual(expect.arrayContaining([expect.objectContaining({
              item: expect.objectContaining({ content: [expect.objectContaining({ text: expected })] }),
            })]));
            if (mixed) expect(JSON.stringify(frames)).not.toContain(words);
            if (reconfigured) {
              const { readVoiceReplayStretch } = await import('@/voice/persistence/voiceProviderConversationMetadata');
              const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
              const carrier = storage.getState().sessions[OPENAI_HISTORY_SESSION_ID];
              const metadata = carrier && readSessionOwnerMetadataView(carrier);
              expect(readVoiceReplayStretch(metadata)?.endpoint).toBe('https://api.openai.com/v1/realtime/calls');
              expect(JSON.stringify(metadata)).not.toContain(initialInstructions);
            }
          } else {
            expect(replayed, `cold OpenAI Start ${index + 1}`).toEqual([]);
            lateRead.resolve();
            if (mode !== 'new') {
              const expectedNote = t('voiceSurface.earlierConversationUnavailable', { service: 'OpenAI Realtime Voice' });
              await vi.waitFor(() => expect(selectVoiceTranscriptEntriesForConversationSession(storage.getState(), OPENAI_HISTORY_SESSION_ID)
                .filter(row => row.kind === 'note' && row.text === expectedNote)).toHaveLength(1));
            }
            if (!mixed) break;
            peer.channel.message(JSON.stringify({
              type: 'conversation.item.input_audio_transcription.completed',
              event_id: 'back-on-openai-final', item_id: 'back-on-openai', content_index: 0,
              transcript: newStretchWords, usage: { type: 'duration', seconds: 1 },
            }));
            await waitForTestEvent(storage.subscribe, () => expect(
              readCanonicalVoiceTranscriptSnapshot(OPENAI_HISTORY_SESSION_ID),
            ).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'user', text: newStretchWords })])));
          }
        } else {
          peer.channel.message(JSON.stringify({
            type: 'conversation.item.input_audio_transcription.completed',
            event_id: 'cold-openai-user-final', item_id: 'cold-openai-user', content_index: 0,
            transcript: words, usage: { type: 'duration', seconds: 1 },
          }));
          await waitForTestEvent(storage.subscribe, () => expect(
            readCanonicalVoiceTranscriptSnapshot(OPENAI_HISTORY_SESSION_ID),
          ).toEqual([expect.objectContaining({ role: 'user', text: words })]));
        }
        await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
        if (index === 0) {
          if (reconfigured) {
            await configureOpenAi('cedar', 'Speak in shorter sentences.');
          } else if (mode === 'forget') {
            const { invalidatePersistentVoiceTranscript } = await import('@/voice/persistence/invalidatePersistentVoiceTranscript');
            await invalidatePersistentVoiceTranscript(storage.getState().settingsScope);
          } else if (mode === 'mixed services') {
            await composed.runtime.dispose();
            composed.hostLease.revoke();
            vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
            XaiVoiceWebSocket.instances.length = 0;
            voiceRequest.mockImplementation(path => {
              if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
                leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
                endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
              if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
            });
            const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
            await environment.configureVoice({ ...voice, providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
            const hosted = await environment.createRuntime(browser);
            try {
              const starting = hosted.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '', conversationSelection: selection });
              await vi.waitFor(() => expect(XaiVoiceWebSocket.instances[0]?.readyState).toBe(XaiVoiceWebSocket.OPEN));
              const socket = XaiVoiceWebSocket.instances[0]!;
              socket.emit('message', { data: JSON.stringify({ type: 'session.created', session: { id: 'sess_hosted' } }) });
              await starting;
              const firstRequest = await vi.waitFor(() => {
                const frame = socket.sent.map(raw => JSON.parse(raw)).find(frame => frame.type === 'session.update');
                expect(frame).toBeDefined();
                return frame;
              });
              expect(JSON.stringify(firstRequest)).not.toContain(words);
              expect(socket.sent.join('')).not.toContain(words);
              socket.emit('message', { data: JSON.stringify({
                type: 'conversation.item.input_audio_transcription.completed',
                event_id: 'mixed-hosted-final', item_id: 'mixed-hosted-user', transcript: 'words spoken only to Hosted',
              }) });
              await vi.waitFor(async () => {
                const response = await homeRequest(new URL(transcriptPath, 'https://voice-test.invalid'));
                const payload = JSON.stringify(await response?.json());
                expect(payload).toContain('words spoken only to Hosted');
                expect(payload).toContain(words);
              });
              await hosted.adapter.stop({ sessionId: hosted.controlSessionId });
            } finally {
              await hosted.runtime.dispose();
              hosted.hostLease.revoke();
            }
            voiceRequest.mockImplementation(defaultVoiceRequest ?? (() => undefined));
            storage.setState(state => {
              const sessions = { ...state.sessions };
              delete sessions[OPENAI_HISTORY_SESSION_ID];
              return { sessions, sessionMessages: {} };
            });
            await environment.configureVoice(voice);
            composed = await environment.createRuntime(browser, { useProductionAccountOperations: true });
          } else if (mode === 'shared credential changed') {
            // Rotate the approved Shared Secret resource, including its catalog revision.
            await environment.replaceSavedSecretMaterial('sk_source_composed');
          } else if (mode === 'colleague shared credential') {
            await environment.selectColleagueSavedSecret();
          } else if (mode === 'memory off') {
            await sync.patchSessionMetadataWithRetry(OPENAI_HISTORY_SESSION_ID, metadata => ({
              ...metadata, work: { ...(metadata.work as object | undefined), memoryEnabled: false },
            }));
          } else if (mode === 'ready') {
            const { persistVoiceConversationSpokenAssistantText } = await import('@/voice/transcript/voiceConversationTranscript');
            await persistVoiceConversationSpokenAssistantText({
              conversationSessionId: OPENAI_HISTORY_SESSION_ID, text: 'local words stay in History',
            });
          }
        }
      }
    } finally {
      lateRead.resolve();
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it.each([
    ['NotFoundError', 'mic_unavailable', 'retry'],
    ['NotAllowedError', 'mic_permission_denied', 'open_settings'],
  ] as const)('presents the WebRTC microphone recovery for %s', async (name, errorCode, errorRecoveryAction) => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser, { useProductionAccountOperations: true });
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('Microphone unavailable', name));
    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null }).catch(error => {
        expect(error).toMatchObject({ code: errorCode });
      });
      expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
        status: 'error', errorCode, errorRecoveryAction,
      });
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('declines a missing SavedSecret before microphone or WebRTC admission', async () => {
    removeOpenAiSavedSecret();
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    const peerConstructor = vi.mocked(globalThis.RTCPeerConnection);
    const getUserMedia = vi.mocked(
      globalThis.navigator.mediaDevices.getUserMedia,
    );
    const providerFetch = environment.providerFetch;

    try {
      await composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });

      expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
        status: 'error',
        errorCode: 'provider_auth_invalid',
        errorMessage: 'credential_unavailable',
        errorRecoveryAction: 'review_credentials',
        errorPresentation: 'error',
      });
      expect(browser.micSession.ensureActive).not.toHaveBeenCalled();
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(peerConstructor).not.toHaveBeenCalled();
      expect(browser.peers).toEqual([]);
      expect(providerFetch).not.toHaveBeenCalled();
      expect(composed.requestAccountOperation).toHaveBeenCalledOnce();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('reports an indeterminate selected Connected Account binding before microphone or WebRTC admission', async () => {
    await environment.installConnectedAccountSettings();
    // Invalid stored selection is indeterminate, unlike an acknowledged source removal.
    environment.persistedAccountSettings = storage.getState().settings;
    purposes.replace({ v: 1, bindings: [] });
    await purposes.hydrate({ serverId: getActiveServerSnapshot().serverId, accountId: 'openai-composed-account' });
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    const peerConstructor = vi.mocked(globalThis.RTCPeerConnection);
    const getUserMedia = vi.mocked(
      globalThis.navigator.mediaDevices.getUserMedia,
    );
    const providerFetch = environment.providerFetch;

    try {
      await expect(composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      })).rejects.toMatchObject({ code: 'service_temporarily_unavailable' });

      expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
        status: 'error',
        errorCode: 'service_temporarily_unavailable',
        errorMessage: 'service_temporarily_unavailable',
      });
      expect(browser.micSession.ensureActive).not.toHaveBeenCalled();
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(peerConstructor).not.toHaveBeenCalled();
      expect(browser.peers).toEqual([]);
      expect(providerFetch).not.toHaveBeenCalled();
      expect(composed.requestAccountOperation).toHaveBeenCalledOnce();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it.each([
    ['switches', 'account-b' as string | null],
    ['deletes', null],
  ] as const)(
    'retains an admitted client-auth failure when its Connected Account %s and uses the next selection on Start',
    async (_change, invalidatedBinding) => {
      await environment.installConnectedAccountSettings();
      await environment.selectConnectedAccount('account-a');
      let binding: string | null = 'account-a';
      const authorityInvalidation = createDeferredVoid();
      const watchReady = createDeferredVoid();
      const request = vi.fn(async (packet: Parameters<OpenAiMintTransport>[0]) => {
        const admittedBinding = readMintRequestAccount(packet);
        if (admittedBinding === 'account-b') {
          return Object.freeze({
            status: 200,
            finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
            headers: Object.freeze({}),
            body: new TextEncoder().encode(JSON.stringify(
              createOpenAiClientAuthProviderResponse(
                'ek_source_composed',
                Math.floor(Date.now() / 1_000) + 60,
              ),
            )),
          });
        }
        watchReady.resolve();
        await authorityInvalidation.promise;
        throw new Error('unreachable_connected_account_authority');
      });
      const peerCreated = createDeferredVoid();
      const browser = installVoiceWebRtcBrowserBoundary({ onCreatePeer: () => peerCreated.resolve() });
      const composed = await environment.createRuntime(browser, {
        respondToDaemonAccountOperation: request,
      });
      const peerConstructor = vi.mocked(globalThis.RTCPeerConnection);
      const getUserMedia = vi.mocked(
        globalThis.navigator.mediaDevices.getUserMedia,
      );

      try {
        const firstStart = composed.runtime.adapter.start({
          sessionId: '',
          requestedTargetSessionAddress: null,
          initialContext: '',
        }).then(() => null, (error: unknown) => error);
        await watchReady.promise;
        binding = invalidatedBinding;
        await environment.selectConnectedAccount(binding);
        authorityInvalidation.reject(Object.assign(
          new Error('credential_unavailable'),
          { code: 'credential_unavailable' },
        ));
        await expect(firstStart).resolves.toMatchObject({ code: 'service_temporarily_unavailable' });

        expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
          status: 'error',
          errorCode: 'service_temporarily_unavailable',
          errorMessage: 'service_temporarily_unavailable',
        });
        expect(browser.micSession.ensureActive).not.toHaveBeenCalled();
        expect(getUserMedia).not.toHaveBeenCalled();
        expect(peerConstructor).not.toHaveBeenCalled();
        expect(browser.peers).toEqual([]);
        expect(request).toHaveBeenCalledOnce();
        expect(environment.providerFetch).not.toHaveBeenCalled();

        binding = 'account-b';
        await environment.selectConnectedAccount(binding);
        const secondStart = composed.runtime.adapter.start({
          sessionId: '',
          requestedTargetSessionAddress: null,
          initialContext: '',
        });
        await Promise.race([peerCreated.promise, secondStart]);
        await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
          browser.peer.createDataChannel,
        ).toHaveBeenCalledWith('oai-events'));
        expect(request).toHaveBeenCalledTimes(2);
        expect(openAiSessionUpdates(browser.peer.channel.sent)).toEqual([]);
        browser.peer.channel.open();
        await secondStart;

        expect(openAiSessionUpdates(browser.peer.channel.sent)).toHaveLength(1);
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
      }
    },
  );

  it.each([
    ['switches', 'account-b' as string | null],
    ['deletes', null],
  ] as const)(
    'admits the minted OpenAI authority when its Connected Account %s before media and applies the change to the next attempt',
    async (_change, nextBinding) => {
      await environment.installConnectedAccountSettings();
      await environment.selectConnectedAccount('account-a');
      let binding: string | null = 'account-a';
      const firstResourcePreparationEntered = createDeferredVoid();
      const releaseFirstResourcePreparation = createDeferredVoid();
      const secondResourcePreparationEntered = createDeferredVoid();
      const releaseSecondResourcePreparation = createDeferredVoid();
      let resourcePreparationCount = 0;
      const requestBindings: Array<string | null> = [];
      const request = vi.fn(async (packet: Parameters<OpenAiMintTransport>[0]) => {
        const admittedBinding = readMintRequestAccount(packet);
        requestBindings.push(admittedBinding);
        return Object.freeze({
          status: 200,
          finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
          headers: Object.freeze({}),
          body: new TextEncoder().encode(JSON.stringify(
            createOpenAiClientAuthProviderResponse(
              'ek_source_composed',
              Math.floor(Date.now() / 1_000) + 60,
            ),
          )),
        });
      });
      const browser = installVoiceWebRtcBrowserBoundary();
      const composed = await environment.createRuntime(browser, {
        respondToDaemonAccountOperation: request,
      });
      const peerConstructor = vi.mocked(globalThis.RTCPeerConnection);
      const getUserMedia = vi.mocked(
        globalThis.navigator.mediaDevices.getUserMedia,
      );
      const acquireMedia = getUserMedia.getMockImplementation();
      if (!acquireMedia) throw new Error('Browser capture boundary is missing');
      getUserMedia.mockImplementation(async constraints => {
        resourcePreparationCount += 1;
        if (resourcePreparationCount === 1) {
          firstResourcePreparationEntered.resolve();
          await releaseFirstResourcePreparation.promise;
        } else {
          secondResourcePreparationEntered.resolve();
          await releaseSecondResourcePreparation.promise;
        }
        return acquireMedia(constraints);
      });

      try {
        const firstStart = composed.runtime.adapter.start({
          sessionId: '',
          requestedTargetSessionAddress: null,
          initialContext: '',
        });
        await firstResourcePreparationEntered.promise;
        expect(requestBindings).toEqual(['account-a']);
        expect(request).toHaveBeenCalledOnce();
        expect(environment.providerFetch).not.toHaveBeenCalled();
        expect(browser.micSession.ensureActive).toHaveBeenCalledOnce();
        expect(getUserMedia).toHaveBeenCalledOnce();
        expect(peerConstructor).not.toHaveBeenCalled();

        binding = nextBinding;
        await environment.selectConnectedAccount(binding);
        releaseFirstResourcePreparation.resolve();
        await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
          browser.peer.createDataChannel,
        ).toHaveBeenCalledWith('oai-events'));
        browser.peer.channel.open();
        await firstStart;

        expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
          status: 'connected',
        });
        expect(browser.micSession.ensureActive).toHaveBeenCalledTimes(1);
        expect(peerConstructor).toHaveBeenCalledTimes(1);
        expect(openAiSessionUpdates(browser.peer.channel.sent)).toHaveLength(1);

        await composed.runtime.adapter.stop({
          sessionId: composed.controlSessionId,
        });
        const secondStart = composed.runtime.adapter.start({
          sessionId: '',
          requestedTargetSessionAddress: null,
          initialContext: '',
        });
        if (nextBinding === null) {
          await secondStart;
          expect(requestBindings).toEqual(['account-a']);
          expect(request).toHaveBeenCalledOnce();
          expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
            status: 'error',
            errorCode: 'provider_auth_invalid',
          });
        } else {
          await secondResourcePreparationEntered.promise;
          expect(requestBindings).toEqual(['account-a', 'account-b']);
          expect(request).toHaveBeenCalledTimes(2);
          const stopping = composed.runtime.adapter.stop({
            sessionId: composed.controlSessionId,
          });
          releaseSecondResourcePreparation.resolve();
          await Promise.all([secondStart, stopping]);
        }

        expect(browser.micSession.ensureActive).toHaveBeenCalledTimes(nextBinding === null ? 1 : 2);
        expect(peerConstructor).toHaveBeenCalledTimes(1);
      } finally {
        releaseFirstResourcePreparation.resolve();
        releaseSecondResourcePreparation.resolve();
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
      }
    },
  );

  describe(CONNECTED_ACCOUNT_CREDENTIAL_SUITE, () => {
    const codexService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const clientAuthUrl = 'https://api.openai.com/v1/realtime/client_secrets';
    const callsUrl = 'https://api.openai.com/v1/realtime/calls';

    async function installCodexAccountExecutable() {
      const { PLUGIN_MANIFEST } = await import('../../../../../packages/plugins/codex/src/manifest');
      const { activate } = await import('../../../../../packages/plugins/codex/src/connectedAccounts/account');
      const { projectBundledPluginUiDeclaration } = await import('../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
      const { installBundledPluginUiDeclarationsForTest } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
      const { createPortableAccountExecutableArtifact, installPortableAccountPluginForTest } =
        await import('@/dev/testkit/harness/portableAccountPlugin');
      const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
      const { ensureBundledPluginUiDeclarationsLoaded, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
      const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.[0] as Readonly<{
        authentication: { account?: Parameters<typeof createPortableAccountExecutableArtifact>[0] };
      }> | undefined;
      const target = descriptor?.authentication.account;
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!target || !accountLifetime) throw new Error('Expected the bundled Account executable and an active Account');
      const manifest = await projectBundledPluginUiDeclaration({
        packageName: '@happier-dev/plugins-codex', packageVersion: PLUGIN_MANIFEST.version, manifest: PLUGIN_MANIFEST,
        artifactGraphs: [createPortableAccountExecutableArtifact(target)],
      });
      installBundledPluginUiDeclarationsForTest([manifest]);
      await ensureBundledPluginUiDeclarationsLoaded();
      const { scope } = accountLifetime;
      replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
      const reader = readPluginAccountAvailability(scope);
      const available = await reader.ensureCurrentAccountExecution(PLUGIN_MANIFEST.id);
      const projection = reader.readAccountUiProjection();
      if (available.kind !== 'available' || !projection) throw new Error('Expected admitted Account projection');
      return installPortableAccountPluginForTest({ manifest: PLUGIN_MANIFEST, activate, accountLifetime, projection,
        origin: { ...scope, custodyId: available.custodyId, sourceCustody: available.sourceCustody } });
    }

    async function prepareAppOwnedAccount(machineOnline: boolean) {
      await environment.installConnectedAccountSettings();
      await environment.selectConnectedAccount('account-a');
      if (!machineOnline) storage.getState().applyMachines([], true, { sourceServerId: getActiveServerSnapshot().serverId });
      const { resolveVoiceExecutionMachineId } = await import('@/voice/settings/executionMachine');
      expect(resolveVoiceExecutionMachineId()).toBe(machineOnline ? environment.credentialMachineId : null);
      const service = codexService;
      const ref = { service, accountId: 'account-a' };
      const credential = { ref, authenticationModeId: 'device', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null };
      voiceRequest.mockImplementation(path => {
        if (path === '/v1/machines' && !machineOnline) return Response.json([]);
        if (path === '/v4/connect/qualified/accounts') return Response.json({ service, accounts: [{ ...credential,
          status: 'connected', configurationReady: true, scopes: [] }] });
        if (path === '/v4/connect/qualified/credential') return Response.json({ ...credential,
          content: { t: 'plain', v: { v: 1, values: { accessToken: 'sk_source_composed' } } }, metadata: { scopes: [] } });
        if (path === '/v4/connect/qualified/configuration') return Response.json({ error: 'connect_configuration_not_found' }, { status: 404 });
      });
      return installCodexAccountExecutable();
    }

    it.each([false, true])('starts and receives a spoken sentence with an App-held Connected Account (Machine online: %s)', async (machineOnline) => {
      const accountExecutable = await prepareAppOwnedAccount(machineOnline);
      const browser = installVoiceWebRtcBrowserBoundary();
      const composed = await environment.createRuntime(browser, { useProductionAccountOperations: true });
      try {
        const starting = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
        const outcome = await Promise.race([
          starting.then(() => 'settled', (error: unknown) => error),
          browser.peerCreated().then(peer => peer.dataChannelCreated).then(() => 'peer-ready'),
        ]);
        expect(outcome).toBe('peer-ready');
        browser.peer.channel.open();
        await starting;
        expect(composed.adapter.getSnapshot()).toMatchObject({ status: 'connected' });
        expect(browser.peer.addTrack).toHaveBeenCalledWith(browser.micTrack, browser.micStream);
        const audio = { srcObject: null as MediaStream | null, play: vi.fn(async () => {}), pause: vi.fn(), remove: vi.fn() };
        vi.stubGlobal('document', Object.assign(new EventTarget(), {
          visibilityState: 'visible',
          createElement: vi.fn(() => audio),
        }));
        const remoteAudio = browser.allocateCapture();
        browser.peer.remoteTrack(remoteAudio.track, [remoteAudio.stream]);
        expect(audio.srcObject).toBe(remoteAudio.stream);
        expect(audio.play).toHaveBeenCalledOnce();
        browser.peer.channel.message(JSON.stringify({ type: 'response.created', event_id: 'connected-reply-start',
          response: { id: 'connected-reply', status: 'in_progress' } }));
        browser.peer.channel.message(JSON.stringify({ type: 'response.output_audio_transcript.done', event_id: 'connected-reply-final',
          item_id: 'connected-reply-item', response_id: 'connected-reply', transcript: 'Speech works without a Machine.' }));
        await waitForTestEvent(storage.subscribe, () => expect(readCanonicalVoiceTranscriptSnapshot(composed.historySessionId))
          .toContainEqual(expect.objectContaining({ role: 'assistant', text: 'Speech works without a Machine.' })));
        expect(environment.providerFetch.mock.calls.map(([url]) => String(url))).toEqual([clientAuthUrl, callsUrl]);
        expect(voiceRequest.mock.calls.filter(([path]) => path === '/v4/connect/qualified/credential')).toHaveLength(1);
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
        await accountExecutable.dispose();
      }
    });

    it('replays earlier words only to the same OpenAI API-key Connected Account', async () => {
      const { OPENAI_CONNECTED_ACCOUNT_SERVICE } = await import('../../../../../packages/plugins/openai/src/auth/service');
      await environment.installConnectedAccountSettings();
      const select = (accountId: string) => environment.selectConnectedAccount({
        kind: 'account', account: { service: OPENAI_CONNECTED_ACCOUNT_SERVICE, accountId },
      });
      await select('machine-key-a');
      const browser = installVoiceWebRtcBrowserBoundary();
      const composed = await environment.createRuntime(browser, {
        useProductionAccountOperations: true,
        respondToDaemonAccountOperation: async () => ({
          status: 200, finalUrl: clientAuthUrl, headers: {},
          body: new TextEncoder().encode(JSON.stringify(environment.createClientAuthProviderResponse(
            'ek_source_composed', Math.floor(Date.now() / 1000) + 60,
          ))),
        }),
      });
      const words = 'Earlier words for my first Connected Account';
      try {
        for (const index of [0, 1, 2]) {
          if (index === 2) await select('machine-key-b');
          const pageRead = createDeferred<void>();
          onTranscriptPageRead = path => {
            if (path.split('/')[3] === OPENAI_HISTORY_SESSION_ID) pageRead.resolve();
          };
          const starting = composed.adapter.start({
            sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
            conversationSelection: { kind: 'continue', conversationSessionAddress: {
              sessionId: OPENAI_HISTORY_SESSION_ID, serverId: accountConnection.serverId,
            } },
          });
          const peer = await browser.peerCreated(index);
          await peer.remoteDescriptionSet;
          if (index > 0) {
            await Promise.race([pageRead.promise, starting.then(() => {
              throw new Error('Voice finished connecting before the Home page was read');
            })]);
            await new Promise<void>(resolve => setImmediate(resolve));
          }
          peer.channel.open();
          await starting;
          if (index === 0) {
            peer.channel.message(JSON.stringify({
              type: 'conversation.item.input_audio_transcription.completed',
              event_id: 'connected-account-words', item_id: 'connected-account-user', content_index: 0,
              transcript: words, usage: { type: 'duration', seconds: 1 },
            }));
            await waitForTestEvent(storage.subscribe, () => expect(
              readCanonicalVoiceTranscriptSnapshot(OPENAI_HISTORY_SESSION_ID),
            ).toEqual([expect.objectContaining({ role: 'user', text: words })]));
          } else {
            const replay = peer.channel.sent.map(frame => JSON.parse(String(frame)))
              .filter(frame => frame.type === 'conversation.item.create');
            if (index === 1) {
              expect(replay).toEqual(expect.arrayContaining([expect.objectContaining({
                item: expect.objectContaining({ content: [expect.objectContaining({ text: words })] }),
              })]));
            } else {
              expect(replay).toEqual([]);
            }
          }
          await composed.adapter.stop({ sessionId: composed.controlSessionId });
        }
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
      }
    });

    it('sends a Machine-only OpenAI API-key Connected Account to the Machine', async () => {
      const { OPENAI_CONNECTED_ACCOUNT_SERVICE } = await import('../../../../../packages/plugins/openai/src/auth/service');
      const selection = { kind: 'account', account: { service: OPENAI_CONNECTED_ACCOUNT_SERVICE, accountId: 'machine-key' } } as const;
      await environment.installConnectedAccountSettings();
      await environment.selectConnectedAccount(selection);
      const request = vi.fn<OpenAiMintTransport>(async () => ({
        status: 200, finalUrl: clientAuthUrl, headers: {},
        body: new TextEncoder().encode(JSON.stringify(environment.createClientAuthProviderResponse(
          'ek_source_composed', Math.floor(Date.now() / 1000) + 60,
        ))),
      }));
      const browser = installVoiceWebRtcBrowserBoundary();
      const composed = await environment.createRuntime(browser, {
        useProductionAccountOperations: true, respondToDaemonAccountOperation: request,
      });
      try {
        const starting = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
        const outcome = await Promise.race([
          starting.then(() => 'settled', (error: unknown) => error),
          browser.peerCreated().then(peer => peer.dataChannelCreated).then(() => 'peer-ready'),
        ]);
        expect(outcome).toBe('peer-ready');
        browser.peer.channel.open();
        await starting;
        expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedSelection: selection }));
        expect(environment.providerFetch.mock.calls.map(([url]) => String(url))).toEqual([callsUrl]);
        expect(voiceRequest.mock.calls.some(([path]) => path === '/v4/connect/qualified/credential')).toBe(false);
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
      }
    });

    it('starts through the Machine when the active Connected Account pool member needs to sign in again', async () => {
      const selection = { kind: 'group', service: codexService, groupId: 'own-pool' } as const;
      const accountIds = ['signed-out', 'healthy'];
      await environment.installConnectedAccountSettings();
      await environment.selectConnectedAccount(selection);
      voiceRequest.mockImplementation(path => {
        if (path === '/v4/connect/qualified/group') return Response.json({ group: {
          v: 1, ref: { service: codexService, groupId: selection.groupId }, displayName: null,
          incarnation: 'own-pool:1', generation: 1, runtimeStateRevision: 1, policy: {},
          activeConnectedAccountId: 'signed-out', state: {}, createdAt: 0, updatedAt: 0,
          members: accountIds.map((connectedAccountId, priority) => ({
            v: 1, connectedAccountId, enabled: true, priority, state: {}, createdAt: 0, updatedAt: 0,
          })),
        } });
        if (path === '/v4/connect/qualified/accounts') return Response.json({ service: codexService,
          accounts: accountIds.map(accountId => ({
            ref: { service: codexService, accountId }, authenticationModeId: 'device', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
            status: accountId === 'signed-out' ? 'needs_reauth' : 'connected', configurationReady: true, scopes: [],
          })),
        });
      });
      const accountExecutable = await installCodexAccountExecutable();
      const request = vi.fn<OpenAiMintTransport>(async () => ({
        status: 200, finalUrl: clientAuthUrl, headers: {},
        body: new TextEncoder().encode(JSON.stringify(environment.createClientAuthProviderResponse(
          'ek_source_composed', Math.floor(Date.now() / 1000) + 60,
        ))),
      }));
      const browser = installVoiceWebRtcBrowserBoundary();
      const composed = await environment.createRuntime(browser, {
        useProductionAccountOperations: true, respondToDaemonAccountOperation: request,
      });
      try {
        const starting = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
        const outcome = await Promise.race([
          starting.then(() => composed.adapter.getSnapshot(), (error: unknown) => error),
          browser.peerCreated().then(peer => peer.dataChannelCreated).then(() => 'peer-ready'),
        ]);
        expect(outcome).toBe('peer-ready');
        browser.peer.channel.open();
        await starting;
        expect(composed.adapter.getSnapshot()).toMatchObject({ status: 'connected' });
        expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedSelection: selection }));
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
        await accountExecutable.dispose();
      }
    });

    it('keeps the Machine permission refusal for a borrowed Team credential in the speaker’s pool', async () => {
      const selection = { kind: 'group', service: codexService, groupId: 'borrowed-pool' } as const;
      await environment.installConnectedAccountSettings();
      await environment.selectConnectedAccount(selection);
      voiceRequest.mockImplementation(path => {
        if (path === '/v4/connect/qualified/group') return Response.json({ group: {
          v: 1, ref: { service: codexService, groupId: selection.groupId }, displayName: null,
          incarnation: 'borrowed-pool:1', generation: 1, runtimeStateRevision: 1, policy: {},
          activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'borrowed', state: {}, createdAt: 0, updatedAt: 0,
          members: [{ v: 1, teamCredential: { teamId: 'another-team', resourceId: 'shared-by-another-person' },
            memberKey: 'borrowed', enabled: true, priority: 1, state: {}, createdAt: 0, updatedAt: 0 }],
        } });
      });
      const accountExecutable = await installCodexAccountExecutable();
      const request = vi.fn<OpenAiMintTransport>(async () => ({
        status: 403, finalUrl: clientAuthUrl, headers: {}, body: new Uint8Array(),
      }));
      const browser = installVoiceWebRtcBrowserBoundary();
      const composed = await environment.createRuntime(browser, {
        useProductionAccountOperations: true, respondToDaemonAccountOperation: request,
      });
      try {
        await composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
        expect(composed.adapter.getSnapshot()).toMatchObject({
          status: 'error', errorCode: 'provider_auth_invalid', errorMessage: 'plugin_voice_credential_access_unavailable',
        });
        expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedSelection: selection }));
        expect(voiceRequest.mock.calls.some(([path]) => path === '/v4/connect/qualified/credential')).toBe(false);
        expect(environment.providerFetch).not.toHaveBeenCalled();
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
        await accountExecutable.dispose();
      }
    });

    it.each([
      ['provider refusal', () => Response.json({}, { status: 401 })],
      ['echoed long-lived token', () => Response.json(
        createOpenAiClientAuthProviderResponse('sk_source_composed', Math.floor(Date.now() / 1000) + 60),
      )],
    ] as const)('stops for %s on the App path without retrying on the Machine', async (scenario, response) => {
      const accountExecutable = await prepareAppOwnedAccount(true);
      const request = vi.fn<OpenAiMintTransport>(async () => { throw new Error('Unexpected Machine fallback'); });
      const browser = installVoiceWebRtcBrowserBoundary();
      const composed = await environment.createRuntime(browser, {
        useProductionAccountOperations: true, respondToDaemonAccountOperation: request,
      });
      environment.providerFetch.mockResolvedValueOnce(response());
      try {
        const starting = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
        if (scenario === 'provider refusal') {
          await starting;
          expect(composed.adapter.getSnapshot()).toMatchObject({
            status: 'error', errorCode: 'provider_auth_invalid', errorMessage: 'credential_unavailable',
          });
        } else {
          await expect(starting).rejects.toMatchObject({ code: 'provider_response_invalid' });
        }
        expect(environment.providerFetch.mock.calls.map(([url]) => String(url))).toEqual([clientAuthUrl]);
        expect(request).not.toHaveBeenCalled();
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
        await accountExecutable.dispose();
      }
    });

    it.each([
      ['switches', 'account-b' as string | null],
      ['deletes', null],
    ] as const)(
      'keeps the exact minted OpenAI authority when its Connected Account %s during a forced reconnect and applies the change only to the next Start',
      async (_change, nextBinding) => {
        await environment.installConnectedAccountSettings();
        await environment.selectConnectedAccount('account-a');
        let binding: string | null = 'account-a';
        const requestBindings: Array<string | null> = [];
        const request = vi.fn(async (packet: Parameters<OpenAiMintTransport>[0]) => {
          const admittedBinding = readMintRequestAccount(packet);
          requestBindings.push(admittedBinding);
          return Object.freeze({
            status: 200,
            finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
            headers: Object.freeze({}),
            body: new TextEncoder().encode(JSON.stringify(
              createOpenAiClientAuthProviderResponse(
                `ek_${admittedBinding}`,
                Math.floor(Date.now() / 1_000) + 60,
              ),
            )),
          });
        });
        const callAuthorizations: string[] = [];
        environment.providerFetch.mockImplementation(async (
          input: URL | RequestInfo,
          init?: RequestInit,
        ) => {
          const url = String(input);
          if (!url.endsWith('/v1/realtime/calls')) {
            throw new Error(`unexpected OpenAI fetch: ${url}`);
          }
          callAuthorizations.push(new Headers(init?.headers).get('authorization') ?? '');
          return new Response('v=0\r\na=openai-answer\r\n', { status: 201 });
        });
        const releaseNextOffer = createDeferredVoid();
        let peerNumber = 0;
        const browser = installVoiceWebRtcBrowserBoundary({ onCreatePeer: peer => {
          peerNumber += 1;
          if (peerNumber === 3) peer.createOffer.mockImplementation(async () => {
            await releaseNextOffer.promise;
            return { type: 'offer', sdp: 'v=0\r\na=next-attempt-offer\r\n' };
          });
        } });
        const composed = await environment.createRuntime(browser, {
          respondToDaemonAccountOperation: request,
        });

        try {
          const firstStart = composed.runtime.adapter.start({
            sessionId: '',
            requestedTargetSessionAddress: null,
            initialContext: '',
          });
          await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
            browser.peer.createDataChannel,
          ).toHaveBeenCalledWith('oai-events'));
          browser.peer.channel.open();
          await firstStart;
          const firstPeer = browser.peer;
          const firstTrack = browser.micTrack;
          const firstStream = browser.micStream;

          expect(requestBindings).toEqual(['account-a']);
          expect(callAuthorizations).toEqual(['Bearer ek_account-a']);
          const question = 'Which branch contains the fixtures?';
          const item_id = 'unanswered-audio';
          const openAiEvents = (peer: TestVoiceWebRtcPeer) => peer.channel.sent.map(frame => JSON.parse(frame));
          const replyCount = (peer: TestVoiceWebRtcPeer) => openAiEvents(peer).filter(event => event.type === 'response.create').length;
          const beforeQuestion = replyCount(firstPeer);
          for (const [sequence, type] of [
            'input_audio_buffer.speech_started',
            'input_audio_buffer.speech_stopped',
            'input_audio_buffer.committed',
            'conversation.item.input_audio_transcription.completed',
          ].entries()) {
            firstPeer.channel.message(JSON.stringify({ type, item_id, event_id: `unanswered-${sequence}`, transcript: question }));
          }
          await vi.waitFor(() => expect(replyCount(firstPeer)).toBe(beforeQuestion + 1));
          binding = nextBinding;
          await environment.selectConnectedAccount(binding);
          const reconnect = composed.requestReconnect();
          await Promise.resolve(browser.peerCreated(1)).then(() => expect(browser.peers).toHaveLength(2));
          const reconnectPeer = browser.peers[1]!;
          await Promise.resolve(reconnectPeer.dataChannelCreated).then(() => expect(
            reconnectPeer.createDataChannel,
          ).toHaveBeenCalledWith('oai-events'));
          expect(reconnectPeer).not.toBe(firstPeer);
          await reconnectPeer.remoteDescriptionSet;
          expect(reconnectPeer.channel).not.toBe(firstPeer.channel);
          expect(firstPeer.close).toHaveBeenCalledOnce();
          expect(requestBindings).toEqual(['account-a']);
          expect(callAuthorizations).toEqual([
            'Bearer ek_account-a',
            'Bearer ek_account-a',
          ]);
          reconnectPeer.channel.open();
          await expect(reconnect).resolves.toBe(true);
          await waitForTestEvent(composed.runtime.adapter.subscribe!, () => expect(
            composed.runtime.adapter.getSnapshot().status,
          ).toBe('connected'));
          expect(openAiEvents(reconnectPeer).filter(event =>
            event.type === 'response.create' || event.item?.content?.some((part: { text?: string }) => part.text === question),
          )).toMatchObject([
            { type: 'conversation.item.create', item: { role: 'user' } },
            { type: 'response.create' },
          ]);

          await composed.runtime.adapter.stop({
            sessionId: composed.controlSessionId,
          });
          expect(firstTrack.readyState).toBe('ended');
          const nextStart = composed.runtime.adapter.start({
            sessionId: '',
            requestedTargetSessionAddress: null,
            initialContext: '',
          }).then(
            () => null,
            (error: unknown) => error,
          );
          if (nextBinding === null) {
            await expect(nextStart).resolves.toBeNull();
            expect(requestBindings).toEqual(['account-a']);
            expect(callAuthorizations).toEqual([
              'Bearer ek_account-a',
              'Bearer ek_account-a',
            ]);
            expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
              status: 'error',
              errorCode: 'provider_auth_invalid',
            });
          } else {
            await waitForTestEvent(environment.subscribeNetwork, () => expect(requestBindings).toEqual([
              'account-a',
              'account-b',
            ]));
            await Promise.resolve(browser.peerCreated(2)).then(() => expect(browser.peers).toHaveLength(3));
            expect(browser.micStream).not.toBe(firstStream);
            expect(browser.micTrack).not.toBe(firstTrack);
            expect(browser.micTrack.readyState).toBe('live');
            expect(requestBindings).toEqual(['account-a', 'account-b']);
            expect(callAuthorizations).toEqual([
              'Bearer ek_account-a',
              'Bearer ek_account-a',
            ]);
            const stopping = composed.runtime.adapter.stop({
              sessionId: composed.controlSessionId,
            });
            releaseNextOffer.resolve();
            await Promise.all([nextStart, stopping]);
          }
        } finally {
          releaseNextOffer.resolve();
          await composed.runtime.dispose();
          composed.hostLease.revoke();
          browser.restore();
        }
      },
    );

    it('keeps official auth expiry during microphone preparation as voice_auth_expired', async () => {
      const initialNow = 1_800_000_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(initialNow);
      await environment.selectConnectedAccount('account-a');
      const request = vi.fn(async (_packet: Parameters<OpenAiMintTransport>[0]) => Object.freeze({
        status: 200,
        finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
        headers: Object.freeze({}),
        body: new TextEncoder().encode(JSON.stringify(
          createOpenAiClientAuthProviderResponse('ek_account-a', Math.floor((Date.now() + 60_000) / 1_000)),
        )),
      }));
      const browser = installVoiceWebRtcBrowserBoundary();
      vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(async () => {
        nowSpy.mockReturnValue(initialNow + 59_500);
        return browser.allocateCapture().stream;
      });
      const composed = await environment.createRuntime(browser, { respondToDaemonAccountOperation: request });
      try {
        await expect(composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' }))
          .rejects.toMatchObject({ code: 'voice_auth_expired' });
        expect(request).toHaveBeenCalledOnce();
        expect(environment.providerFetch).not.toHaveBeenCalled();
        const snapshot = composed.runtime.adapter.getSnapshot();
        expect(snapshot).toMatchObject({ status: 'error', errorCode: 'voice_auth_expired' });
        expect(snapshot).not.toHaveProperty('hostedQuotaRecovery');
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        nowSpy.mockRestore();
        browser.restore();
      }
    });

    it('fails typed before OpenAI signaling when admitted auth expires during offer creation and requires a new Start', async () => {
      const initialNow = 1_800_000_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(initialNow);
      await environment.selectConnectedAccount('account-a');
      let binding = 'account-a';
      const requestBindings: string[] = [];
      const request = vi.fn(async (packet: Parameters<OpenAiMintTransport>[0]) => {
        const admittedBinding = readMintRequestAccount(packet);
        requestBindings.push(admittedBinding);
        return Object.freeze({
          status: 200,
          finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
          headers: Object.freeze({}),
          body: new TextEncoder().encode(JSON.stringify(
            createOpenAiClientAuthProviderResponse(
              `ek_${admittedBinding}`,
              Math.floor((Date.now() + 60_000) / 1_000),
            ),
          )),
        });
      });
      const callAuthorizations: string[] = [];
      environment.providerFetch.mockImplementation(async (
        input: URL | RequestInfo,
        init?: RequestInit,
      ) => {
        const url = String(input);
        if (!url.endsWith('/v1/realtime/calls')) {
          throw new Error(`unexpected OpenAI fetch: ${url}`);
        }
        callAuthorizations.push(new Headers(init?.headers).get('authorization') ?? '');
        return new Response('v=0\r\na=openai-answer\r\n', { status: 201 });
      });
      let resolveOffer!: (offer: { type: 'offer'; sdp: string }) => void;
      const delayedOffer = new Promise<{ type: 'offer'; sdp: string }>((resolve) => {
        resolveOffer = resolve;
      });
      let resolveNextOffer!: (offer: { type: 'offer'; sdp: string }) => void;
      const nextOffer = new Promise<{ type: 'offer'; sdp: string }>((resolve) => {
        resolveNextOffer = resolve;
      });
      let offerNumber = 0;
      const offerEntered = createDeferredVoid();
      const browser = installVoiceWebRtcBrowserBoundary({ onCreatePeer: peer => {
        offerNumber += 1;
        const offer = offerNumber === 1 ? delayedOffer : nextOffer;
        peer.createOffer.mockImplementation(async () => { offerEntered.resolve(); return await offer; });
      } });
      const composed = await environment.createRuntime(browser, {
        respondToDaemonAccountOperation: request,
      });

      try {
        const firstStart = composed.runtime.adapter.start({
          sessionId: '',
          requestedTargetSessionAddress: null,
          initialContext: '',
        });
        await offerEntered.promise;
        expect(browser.peer.createOffer).toHaveBeenCalledTimes(1);
        const failedPeer = browser.peer;
        const failedStream = browser.micStream;
        const failedTrack = browser.micTrack;
        expect(requestBindings).toEqual(['account-a']);
        expect(callAuthorizations).toEqual([]);

        binding = 'account-b';
        await environment.selectConnectedAccount(binding);
        nowSpy.mockReturnValue(initialNow + 59_500);
        browser.peer.channel.open();
        resolveOffer({ type: 'offer', sdp: 'v=0\r\na=delayed-offer\r\n' });

        await expect(firstStart).rejects.toMatchObject({ code: 'voice_auth_expired' });
        expect(failedPeer.close).toHaveBeenCalledOnce();
        expect(failedTrack.readyState).toBe('ended');
        expect(requestBindings).toEqual(['account-a']);
        expect(callAuthorizations).toEqual([]);
        expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
          status: 'error',
          errorCode: 'voice_auth_expired',
        });

        const nextStart = composed.runtime.adapter.start({
          sessionId: '',
          requestedTargetSessionAddress: null,
          initialContext: '',
        }).then(
          () => null,
          (error: unknown) => error,
        );
        await waitForTestEvent(environment.subscribeNetwork, () => expect(requestBindings).toEqual([
          'account-a',
          'account-b',
        ]));
        await Promise.resolve(browser.peerCreated(1)).then(() => expect(browser.peers).toHaveLength(2));
        expect(browser.peer).not.toBe(failedPeer);
        expect(browser.peer.channel).not.toBe(failedPeer.channel);
        expect(browser.micStream).not.toBe(failedStream);
        expect(browser.micTrack).not.toBe(failedTrack);
        expect(browser.micTrack.readyState).toBe('live');
        expect(requestBindings).toEqual(['account-a', 'account-b']);
        expect(callAuthorizations).toEqual([]);
        const stopping = composed.runtime.adapter.stop({
          sessionId: composed.controlSessionId,
        });
        resolveNextOffer({ type: 'offer', sdp: 'v=0\r\na=cancelled-next-offer\r\n' });
        await Promise.all([nextStart, stopping]);
      } finally {
        resolveNextOffer({ type: 'offer', sdp: 'v=0\r\na=cleanup-next-offer\r\n' });
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
      }
    });
  });

  it('persists both finals of a turn whose payloads carry fields the adapter never reads', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      const binding = voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      );
      expect(binding).not.toBeNull();

      // Billing, positional and diagnostic fields are provider-owned and never
      // read here. A live turn that omits one, or adds one this pin has never
      // seen, must still reach Voice History with the provider's exact words.
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'evolving-user-final',
        item_id: 'evolving-user',
        transcript: 'hello, please reply out loud',
        unreleased_provider_field: { shape: 'unknown' },
      }));
      browser.peer.channel.message(JSON.stringify({
        type: 'response.output_audio_transcript.done',
        event_id: 'evolving-assistant-final',
        response_id: 'evolving-response',
        item_id: 'evolving-assistant',
        transcript: 'voice canary alpha seven confirmed',
        unreleased_provider_field: 7,
      }));

      await waitForTestEvent(storage.subscribe, () => expect(
        readCanonicalVoiceTranscriptSnapshot(binding!.conversationSessionId),
      ).toEqual([
        expect.objectContaining({ role: 'user', text: 'hello, please reply out loud' }),
        expect.objectContaining({ role: 'assistant', text: 'voice canary alpha seven confirmed' }),
      ]));

      await waitForTestEvent(storage.subscribe, () => {
        const state = storage.getState();
        const storedMessages = Object.keys(state.sessionMessages)
          .flatMap((sessionId) => readStoredSessionMessages(state, sessionId));
        expect(storedMessages).toEqual(expect.arrayContaining([
          expect.objectContaining({
            kind: 'user-text',
            text: 'hello, please reply out loud',
          }),
        ]));
      });
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it.each(['manual', 'server_vad'] as const)('submits captured input only for the admitted %s turn mode without ending Voice', async (turnDetection) => {
    const browser = installVoiceWebRtcBrowserBoundary();
    storage.setState((current) => {
      const voice = voiceSettingsParse(current.settings.voiceSettingsV1);
      const providerId = openAiEntry().providerId;
      const selected = voice.providers[providerId]!;
      const config = selected.config as Readonly<Record<string, unknown>>;
      const updatedVoice = { ...voice, providers: { ...voice.providers, [providerId]: {
        ...selected, config: { ...config, turnDetection },
      } } };
      return { ...current, settings: { ...current.settings, voiceSettingsV1: updatedVoice,
        voice: { ...updatedVoice, credentialBindings: current.settings.voice.credentialBindings } } };
    });
    const composed = await environment.createRuntime(browser);
    try {
      const starting = composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(browser.peer.createDataChannel).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;
      expect(composed.runtime.adapter.getSnapshot().canCommitInput).toBe(turnDetection === 'manual');
      const sentBefore = browser.peer.channel.sent.length;
      await composed.runtime.adapter.commitInput?.({ sessionId: composed.controlSessionId });
      const submitted = browser.peer.channel.sent.slice(sentBefore).map((value) => JSON.parse(value));
      expect(submitted).toEqual(turnDetection === 'manual'
        ? [{ type: 'input_audio_buffer.commit' }, { type: 'response.create' }]
        : []);
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
      expect(browser.micSession.teardown).not.toHaveBeenCalled();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it.each([
    [false, 'manual'], [true, 'manual'], [false, 'server_vad'], [true, 'server_vad'],
  ] as const)('temporarily opens held capture and restores prior user Mute (%s, %s)', async (userMuted, turnDetection) => {
    const browser = installVoiceWebRtcBrowserBoundary();
    storage.setState((current) => {
      const voice = voiceSettingsParse(current.settings.voiceSettingsV1);
      const providerId = openAiEntry().providerId;
      const selected = voice.providers[providerId]!;
      const updatedVoice = { ...voice, providers: { ...voice.providers, [providerId]: {
        ...selected, config: { ...selected.config as Readonly<Record<string, unknown>>, turnDetection },
      } } };
      return { ...current, settings: { ...current.settings, voiceSettingsV1: updatedVoice,
        voice: { ...updatedVoice, credentialBindings: current.settings.voice.credentialBindings } } };
    });
    const composed = await environment.createRuntime(browser);
    let lifecycle: ReturnType<typeof createVoiceSessionLifecycleController> | null = null;
    try {
      const starting = composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(browser.peer.createDataChannel).toHaveBeenCalled());
      browser.peer.channel.open();
      await starting;
      await composed.runtime.adapter.setMuted({ sessionId: composed.controlSessionId, muted: userMuted });
      expect(composed.runtime.adapter.getSnapshot().canHoldToTalk).toBe(true);
      // At rest an open microphone hears the person; a closed one never claims to.
      expect(composed.runtime.adapter.getSnapshot().mode).toBe(userMuted ? 'idle' : 'listening');
      const send = browser.peer.channel.send.bind(browser.peer.channel);
      browser.peer.channel.send = (value: string) => {
        const event = JSON.parse(value);
        if (event.type === 'input_audio_buffer.clear' || event.type === 'input_audio_buffer.commit') {
          expect(browser.micTrack.enabled).toBe(false);
        }
        if (event.type === 'input_audio_buffer.commit') {
          expect(browser.micSession.setMuted).toHaveBeenLastCalledWith(true);
        }
        send(value);
      };
      const sentBefore = browser.peer.channel.sent.length;
      const held = composed.runtime.adapter.beginHoldToTalk?.({ sessionId: composed.controlSessionId });
      expect(held).toBeTruthy();
      expect(await held!.ready).toBe(true);
      expect(browser.micSession.setMuted).toHaveBeenLastCalledWith(false);
      expect(composed.runtime.adapter.getSnapshot().micMuted ?? false).toBe(userMuted);
      await held!.release();
      await held!.release();
      expect(browser.micSession.setMuted).toHaveBeenLastCalledWith(userMuted);
      expect(composed.runtime.adapter.getSnapshot().micMuted ?? false).toBe(userMuted);
      const sent = browser.peer.channel.sent.slice(sentBefore).map((value) => JSON.parse(value));
      expect(sent.filter(event => event.type !== 'session.update')).toEqual([
        { type: 'input_audio_buffer.clear' }, { type: 'input_audio_buffer.commit' }, { type: 'response.create' },
      ]);
      // One held turn ends when the person lets go; the hands-free turn detection returns after it.
      expect(sent.map(event => event.type === 'session.update' ? event.session.audio.input.turn_detection?.type ?? null : event.type))
        .toEqual(turnDetection === 'manual'
          ? ['input_audio_buffer.clear', 'input_audio_buffer.commit', 'response.create']
          : [null, 'input_audio_buffer.clear', 'input_audio_buffer.commit', 'response.create', 'server_vad']);
      if (userMuted) {
        lifecycle = createVoiceSessionLifecycleController({ getRegistry: getVoiceAdapterRegistry });
        lifecycle.setConfiguredProviderId(composed.runtime.adapter.id);
        const nextHold = composed.runtime.adapter.beginHoldToTalk?.({ sessionId: composed.controlSessionId });
        expect(await nextHold!.ready).toBe(true);
        const suspension = await lifecycle.suspendInput(composed.controlSessionId);
        expect(suspension).not.toBeNull();
        await nextHold!.release();
        expect(browser.peer.channel.sent.filter((value) => JSON.parse(value).type === 'input_audio_buffer.commit')).toHaveLength(1);
        expect(browser.micTrack.enabled).toBe(false);
        await suspension!.release();
      }
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
    } finally {
      await lifecycle?.dispose();
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it.each(['cancel', 'stale', 'early_release', 'stopped', 'pending_capture', 'reconnected'] as const)(
    'retires held capture without committing a cancelled turn through the real owner (%s)', async (outcome) => {
      const browser = installVoiceWebRtcBrowserBoundary();
      storage.setState(current => {
        const voice = voiceSettingsParse(current.settings.voiceSettingsV1);
        const providerId = openAiEntry().providerId;
        const selected = voice.providers[providerId]!;
        const updated = { ...voice, providers: { ...voice.providers, [providerId]: {
          ...selected, config: { ...selected.config as Readonly<Record<string, unknown>>, turnDetection: 'manual' },
        } } };
        return { ...current, settings: { ...current.settings, voiceSettingsV1: updated,
          voice: { ...updated, credentialBindings: current.settings.voice.credentialBindings } } };
      });
      const composed = await environment.createRuntime(browser);
      const captureOpening = createDeferredVoid();
      try {
        const starting = composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
        await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(browser.peer.createDataChannel).toHaveBeenCalledWith('oai-events'));
        browser.peer.channel.open();
        await starting;
        await composed.runtime.adapter.setMuted({ sessionId: composed.controlSessionId, muted: true });
        const attemptPeer = browser.peer;
        const attemptTrack = browser.micTrack;
        expect(attemptTrack.enabled).toBe(false);
        const sentBefore = attemptPeer.channel.sent.length;

        if (outcome === 'pending_capture') {
          // Observe the physical track write without replacing WebMicSession.
          // Release runs in the following browser microtask, before the real
          // async hold-admission operation has acknowledged capture readiness.
          let enabled = attemptTrack.enabled;
          Object.defineProperty(attemptTrack, 'enabled', {
            configurable: true,
            get: () => enabled,
            set: (value: boolean) => { enabled = value; if (value) captureOpening.resolve(); },
          });
        }
        if (outcome === 'early_release') {
          attemptPeer.channel.bufferedAmount = VOICE_WEBRTC_LIMITS.outboundBufferedBytes;
        }
        const held = composed.runtime.adapter.beginHoldToTalk?.({ sessionId: composed.controlSessionId });
        expect(held).toBeTruthy();
        if (outcome === 'early_release') {
          await waitForTestEvent(attemptPeer.channel.subscribe, () => expect(attemptPeer.channel.bufferedAmountLowThreshold).toBeGreaterThan(0));
          const release = held!.release();
          attemptPeer.channel.drainTo(0);
          await release;
          expect(await held!.ready).toBe(false);
        } else if (outcome === 'pending_capture') {
          await captureOpening.promise;
          await held!.release();
          expect(await held!.ready).toBe(false);
        } else {
          expect(await held!.ready).toBe(true);
          expect(attemptTrack.enabled).toBe(true);
          if (outcome === 'cancel') await held!.cancel();
          if (outcome === 'stale') {
            storage.setState(current => {
              const voice = voiceSettingsParse(current.settings.voiceSettingsV1);
              const updated = { ...voice, providerId: null };
              return { ...current, settings: { ...current.settings, voiceSettingsV1: updated,
                voice: { ...updated, credentialBindings: current.settings.voice.credentialBindings } } };
            });
          }
          if (outcome === 'stopped') await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
          if (outcome === 'reconnected') {
            const reconnect = composed.requestReconnect();
            await Promise.resolve(browser.peerCreated(1)).then(() => expect(browser.peers).toHaveLength(2));
            const reconnectPeer = browser.peers[1]!;
            await Promise.resolve(reconnectPeer.dataChannelCreated).then(() => expect(reconnectPeer.createDataChannel).toHaveBeenCalledWith('oai-events'));
            expect(reconnectPeer).not.toBe(attemptPeer);
            expect(reconnectPeer.channel).not.toBe(attemptPeer.channel);
            reconnectPeer.channel.open();
            await expect(reconnect).resolves.toBe(true);
          }
          await held!.release();
        }
        await held!.release();
        await held!.cancel();
        const heldControls = attemptPeer.channel.sent.slice(sentBefore).map(value => JSON.parse(value));
        expect(heldControls.length).toBeGreaterThanOrEqual(1);
        expect(heldControls.every(event => event.type === 'input_audio_buffer.clear')).toBe(true);
        expect(browser.peers.slice(1).flatMap(peer => peer.channel.sent).map(value => JSON.parse(value)).filter(event => (
          event.type === 'input_audio_buffer.commit' || event.type === 'response.create'
        ))).toEqual([]);
        if (outcome === 'stopped') {
          expect(browser.micSession.getStream()).toBeNull();
          // MediaStreamTrack.stop ends capture; its enabled flag may remain
          // true and is not an activity oracle once the owning stream is gone.
          expect(attemptTrack.stop).toHaveBeenCalledOnce();
          expect(attemptTrack.readyState).toBe('ended');
          expect(attemptPeer.close).toHaveBeenCalledOnce();
        } else {
          expect(attemptTrack.enabled).toBe(false);
          expect(composed.runtime.adapter.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
          expect(browser.micSession.getStream()).not.toBeNull();
          expect(browser.peer.channel.readyState).toBe('open');
        }
      } finally {
        browser.peers.forEach(peer => peer.channel.drainTo(0));
        await composed.runtime.dispose();
        composed.hostLease.revoke();
        browser.restore();
      }
    },
  );

  it('transcribes and answers a committed user turn taken while the assistant is idle', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      // Without a configured transcription model the provider keeps every
      // committed input item at `transcript: null`, so Happier never receives
      // the user side of the conversation.
      expect(composed.requestAccountOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          operationId: 'client-auth',
          parameters: expect.objectContaining({
            body: expect.objectContaining({
              session: expect.objectContaining({
                audio: expect.objectContaining({
                  input: expect.objectContaining({
                    transcription: { model: expect.stringMatching(/^\S+$/u) },
                  }),
                }),
              }),
            }),
          }),
        }),
      );

      browser.peer.channel.message(JSON.stringify({
        type: 'input_audio_buffer.speech_started',
        event_id: 'idle-turn-speech-started',
        item_id: 'idle-turn-user',
        audio_start_ms: 0,
      }));
      browser.peer.channel.message(JSON.stringify({
        type: 'input_audio_buffer.speech_stopped',
        event_id: 'idle-turn-speech-stopped',
        item_id: 'idle-turn-user',
        audio_end_ms: 1_200,
      }));

      // Response creation is client-owned for this provider, so a plain turn
      // that interrupts nothing is answered only if the host creates it.
      await waitForTestEvent(browser.peer.channel.subscribe, () => expect(browser.peer.channel.sent.map(
        (value) => (JSON.parse(value) as Readonly<{ type?: unknown }>).type,
      )).toContain('response.create'));
      expect(browser.peer.channel.sent.filter(
        (value) => (JSON.parse(value) as Readonly<{ type?: unknown }>).type === 'response.create',
      )).toHaveLength(1);
      const send = (event: Record<string, unknown>) => browser.peer.channel.message(JSON.stringify(event));
      const requests = () => browser.peer.channel.sent.filter(frame => JSON.parse(frame).type === 'response.create');
      await composed.runtime.adapter.sendContextText!({ sessionId: composed.controlSessionId, text: 'The Session finished its check.' });
      expect(requests()).toHaveLength(1);
      send({ type: 'response.created', event_id: 'idle-answer-start', response: { id: 'idle-answer', status: 'in_progress' } });
      send({ type: 'output_audio_buffer.started', event_id: 'idle-answer-audio', response_id: 'idle-answer' });
      await vi.waitFor(() => expect(composed.runtime.adapter.getSnapshot().mode).toBe('speaking'));
      send({ type: 'response.done', event_id: 'idle-answer-done', response: { id: 'idle-answer', status: 'completed', output: [] } });
      expect(requests()).toHaveLength(1);
      send({ type: 'output_audio_buffer.stopped', event_id: 'idle-answer-heard', response_id: 'idle-answer' });
      await vi.waitFor(() => expect(requests()).toHaveLength(2));
      send({ type: 'response.created', event_id: 'idle-report-start', response: { id: 'idle-report', status: 'in_progress' } });
      send({ type: 'response.done', event_id: 'idle-report-done', response: { id: 'idle-report', status: 'completed', output: [] } });
      await vi.waitFor(() => expect(composed.runtime.adapter.getSnapshot().mode).toBe('listening'));
      expect(requests()).toHaveLength(2);
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('persists every final of a live-shaped OpenAI session across two turns', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      const binding = voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      );
      expect(binding).not.toBeNull();

      // The real `oai-events` channel opens with `session.created` and then
      // streams a full ladder per turn. Replay that exact ordering, including
      // the epoch reset the session boundary performs, so the composed gate
      // exercises the sequence a live conversation actually produces.
      for (const event of buildLiveShapedOpenAiTurnEvents()) {
        browser.peer.channel.message(JSON.stringify(event));
      }

      await waitForTestEvent(storage.subscribe, () => expect(
        readCanonicalVoiceTranscriptSnapshot(binding!.conversationSessionId),
      ).toEqual([
        expect.objectContaining({
          role: 'user',
          final: true,
          text: 'Please reply out loud with exactly these words: History Canary Delta 92.',
        }),
        expect.objectContaining({
          role: 'assistant',
          final: true,
          text: 'History canary delta 9 2',
        }),
        expect.objectContaining({
          role: 'user',
          final: true,
          text: 'Say it one more time.',
        }),
        expect.objectContaining({
          role: 'assistant',
          final: true,
          text: 'History canary delta 9 2 again',
        }),
      ]));

      await waitForTestEvent(storage.subscribe, () => expect(readStoredSessionMessages(
        storage.getState(),
        OPENAI_HISTORY_SESSION_ID,
      )).toEqual([
        expect.objectContaining({
          kind: 'user-text',
          text: 'Please reply out loud with exactly these words: History Canary Delta 92.',
        }),
        expect.objectContaining({ kind: 'agent-text' }),
        expect.objectContaining({
          kind: 'user-text',
          text: 'Say it one more time.',
        }),
        expect.objectContaining({ kind: 'agent-text' }),
      ]));
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('settles an admitted final before End Voice releases the direct-media carrier', async () => {
    const writeStarted = createDeferredVoid();
    const releaseWrite = createDeferredVoid();
    let transcriptSequence = 0;
    transcriptRequest.mockImplementation(async (
      input: URL | RequestInfo,
      init?: RequestInit,
    ) => {
      const url = String(input);
      const homeResponse = await homeRequest(input, init);
      if (homeResponse) return homeResponse;
      if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) {
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(url).toBe(
        `https://openai-composed.example.test/v2/sessions/${OPENAI_HISTORY_SESSION_ID}/messages`,
      );
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body)) as Readonly<{
        localId: string;
      }>;
      transcriptSequence += 1;
      writeStarted.resolve();
      await releaseWrite.promise;
      return new Response(JSON.stringify({
        didWrite: true,
        message: {
          id: `openai-history-settled-${transcriptSequence}`,
          seq: transcriptSequence,
          localId: body.localId,
          createdAt: Date.now(),
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'end-voice-settlement-final',
        item_id: 'end-voice-settlement-turn',
        content_index: 0,
        transcript: 'survive immediate End Voice',
        usage: { type: 'duration', seconds: 1 },
      }));
      await writeStarted.promise;

      let stopSettled = false;
      const stopping = composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      }).then(() => {
        stopSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(stopSettled).toBe(false);
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).not.toBeNull();

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'late-after-end-final',
        item_id: 'late-after-end-turn',
        content_index: 0,
        transcript: 'must stay fenced',
        usage: { type: 'duration', seconds: 1 },
      }));
      releaseWrite.resolve();
      await stopping;

      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toBeNull();
      expect(readStoredSessionMessages(
        storage.getState(),
        OPENAI_HISTORY_SESSION_ID,
      )).toEqual([
        expect.objectContaining({
          kind: 'user-text',
          text: 'survive immediate End Voice',
        }),
      ]);
      expect(transcriptRequest.mock.calls.filter(
        ([input]) => String(input).endsWith(
          `/v2/sessions/${OPENAI_HISTORY_SESSION_ID}/messages`,
        ),
      )).toHaveLength(1);
    } finally {
      releaseWrite.resolve();
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('marks an interrupted assistant turn only after its authoritative transcript row is persisted', async () => {
    const assistantWriteStarted = createDeferredVoid();
    const releaseAssistantWrite = createDeferredVoid();
    let transcriptSequence = 0;
    transcriptRequest.mockImplementation(async (
      input: URL | RequestInfo,
      init?: RequestInit,
    ) => {
      const url = String(input);
      const homeResponse = await homeRequest(input, init);
      if (homeResponse) return homeResponse;
      if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) {
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(url).toBe(
        `https://openai-composed.example.test/v2/sessions/${OPENAI_HISTORY_SESSION_ID}/messages`,
      );
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body)) as Readonly<{
        localId: string;
      }>;
      if (transcriptSequence === 0) {
        assistantWriteStarted.resolve();
        await releaseAssistantWrite.promise;
      }
      transcriptSequence += 1;
      return new Response(JSON.stringify({
        didWrite: true,
        message: {
          id: `openai-history-interrupted-${transcriptSequence}`,
          seq: transcriptSequence,
          localId: body.localId,
          createdAt: Date.now(),
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser, {
      readPlaybackCursorMs: () => 250,
    });

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      const cancellationSent = createDeferredVoid();
      const send = browser.peer.channel.send.bind(browser.peer.channel);
      vi.spyOn(browser.peer.channel, 'send').mockImplementation(value => {
        send(value);
        if ((JSON.parse(value) as Readonly<{ type?: unknown }>).type === 'response.cancel') {
          cancellationSent.resolve();
        }
      });
      browser.peer.channel.message(JSON.stringify({
        type: 'output_audio_buffer.started',
        event_id: 'interrupted-audio-started',
        response_id: 'interrupted-response',
      }));
      browser.peer.channel.message(JSON.stringify({
        type: 'response.output_audio_transcript.done',
        event_id: 'interrupted-assistant-final',
        response_id: 'interrupted-response',
        item_id: 'interrupted-assistant',
        output_index: 0,
        content_index: 0,
        transcript: 'This response was interrupted.',
      }));
      await assistantWriteStarted.promise;
      await new Promise((resolve) => setTimeout(resolve, 900));

      browser.peer.channel.message(JSON.stringify({
        type: 'input_audio_buffer.speech_started',
        event_id: 'interrupted-user-speech-started',
        item_id: 'interrupted-user',
        audio_start_ms: 250,
      }));
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'interrupted-user-final',
        item_id: 'interrupted-user',
        content_index: 0,
        transcript: 'Please stop and answer this question.',
        usage: { type: 'duration', seconds: 1 },
      }));

      await cancellationSent.promise;
      expect(
        browser.peer.channel.sent.some((value) => (
          (JSON.parse(value) as Readonly<{ type?: unknown }>).type === 'response.cancel'
        )),
      ).toBe(true);
      expect(readStoredSessionMessages(
        storage.getState(),
        OPENAI_HISTORY_SESSION_ID,
      )).toEqual([]);

      releaseAssistantWrite.resolve();
      await waitForTestEvent(storage.subscribe, () => expect(
        readStoredSessionMessages(
          storage.getState(),
          OPENAI_HISTORY_SESSION_ID,
        ),
      ).toHaveLength(2));
      await waitForTestEvent(storage.subscribe, () => expect(selectVoiceTranscriptEntriesForConversationSession(
        storage.getState(),
        OPENAI_HISTORY_SESSION_ID,
      )).toEqual([
        expect.objectContaining({
          kind: 'assistant',
          text: 'This response was interrupted.',
          interrupted: true,
        }),
        expect.objectContaining({
          kind: 'user',
          text: 'Please stop and answer this question.',
        }),
      ]));
    } finally {
      releaseAssistantWrite.resolve();
      await composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      }).catch(() => {});
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('clears the active carrier without ending the retained Voice attempt', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    let discoveredSessionId: string | null = OPENAI_HISTORY_SESSION_ID;
    const deleteSession = vi.fn(async (sessionId: string) => {
      expect(sessionId).toBe(discoveredSessionId);
      discoveredSessionId = null;
    });
    const consumer = createVoiceHistoryConsumer({
      readScopeKey: () => 'server/account',
      captureScope: async () => ({ key: 'server/account' }),
      discoverHistorySession: async () => discoveredSessionId,
      refreshSessionMessages: async () => undefined,
      loadOlderMessages: async () => ({
        loaded: 0,
        hasMore: false,
        status: 'no_more',
      }),
      readMessages: (sessionId) =>
        readStoredSessionMessages(storage.getState(), sessionId),
      readMessagesRevision: (sessionId) =>
        storage.getState().sessionMessages[sessionId]?.messagesVersion ?? 0,
      subscribeHistorySources: (listener) => storage.subscribe(() => { listener(); }),
      resolveProviderLabel: () => 'OpenAI Realtime',
      retireLocalSession: (sessionId) =>
        storage.getState().deleteSession(sessionId),
      runCarrierOperation: runVoiceTranscriptHistoryCarrierOperation,
      now: () => new Date('2026-07-29T12:34:56.000Z'),
    });

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      await consumer.open();
      await expect(consumer.clear(deleteSession)).resolves.toEqual({ cleared: true });
      expect(deleteSession).toHaveBeenCalledTimes(1);
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )?.conversationSessionId).toBe(OPENAI_HISTORY_SESSION_ID);
      expect(storage.getState().sessions[OPENAI_HISTORY_SESSION_ID])
        .toBeUndefined();

      await composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      });
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toBeNull();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('lets a cross-device carrier deletion win without ending Voice and binds only later finals to a recreated carrier', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    const recreatedSessionId = 'voice-history-openai-cross-device-recreated';
    const oldWriteStarted = createDeferredVoid();
    const releaseOldWrite = createDeferredVoid();
    const rebindStarted = createDeferredVoid();
    const releaseRebind = createDeferredVoid();
    const transcriptWrites: Array<Readonly<{
      sessionId: string;
      localId: string;
    }>> = [];
    let nextTranscriptSeq = 100;
    const ensureHistorySession = vi.fn(async (init: RequestInit) => {
        rebindStarted.resolve();
        await releaseRebind.promise;
        return sessionHttp.createSessionFromPost(recreatedSessionId, init);
      });
    environment.historySessionPost = ensureHistorySession;

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'cross-device-committed-before-delete',
        item_id: 'cross-device-committed-before-delete',
        content_index: 0,
        transcript: 'delete this committed history',
        usage: { type: 'duration', seconds: 1 },
      }));
      await waitForTestEvent(storage.subscribe, () => expect(
        readStoredSessionMessages(
          storage.getState(),
          OPENAI_HISTORY_SESSION_ID,
        ),
      ).toEqual([
        expect.objectContaining({
          kind: 'user-text',
          text: 'delete this committed history',
        }),
      ]));

      transcriptRequest.mockImplementation(async (
        input: URL | RequestInfo,
        init?: RequestInit,
      ) => {
      const url = String(input);
      const homeResponse = await homeRequest(input, init);
      if (homeResponse) return homeResponse;
      if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) {
          return new Response('{}', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const match = url.match(/\/v2\/sessions\/([^/]+)\/messages$/u);
        if (!match) throw new Error(`unexpected transcript request: ${url}`);
        const sessionId = decodeURIComponent(match[1]!);
        const body = JSON.parse(String(init?.body)) as Readonly<{
          localId: string;
        }>;
        transcriptWrites.push({ sessionId, localId: body.localId });
        if (sessionId === OPENAI_HISTORY_SESSION_ID) {
          oldWriteStarted.resolve();
          await releaseOldWrite.promise;
          nextTranscriptSeq += 1;
          return new Response(JSON.stringify({
            didWrite: true,
            message: {
              id: `openai-history-deleted-late-ack-${nextTranscriptSeq}`,
              seq: nextTranscriptSeq,
              localId: body.localId,
              createdAt: Date.now(),
            },
          }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        expect(sessionId).toBe(recreatedSessionId);
        nextTranscriptSeq += 1;
        return new Response(JSON.stringify({
          didWrite: true,
          message: {
            id: `openai-history-cross-device-${nextTranscriptSeq}`,
            seq: nextTranscriptSeq,
            localId: body.localId,
            createdAt: Date.now(),
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'cross-device-admitted-before-delete',
        item_id: 'cross-device-admitted-before-delete',
        content_index: 0,
        transcript: 'do not retry this admitted final',
        usage: { type: 'duration', seconds: 1 },
      }));
      await oldWriteStarted.promise;

      handleDeleteSessionSocketUpdate({
        sessionId: OPENAI_HISTORY_SESSION_ID,
        serverId: null,
        deleteSession: (sessionId, serverId) => storage.getState().deleteSession(sessionId, serverId),
        removeSessionEncryption: vi.fn(),
        removeProjectManagerSession: vi.fn(),
        clearScmStatusForSession: vi.fn(),
        log: { log: vi.fn() },
      });

      sessionHttp.replaceSession(OPENAI_HISTORY_SESSION_ID);
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
      expect(browser.micSession.teardown).not.toHaveBeenCalled();
      expect(storage.getState().sessions[OPENAI_HISTORY_SESSION_ID]).toBeUndefined();
      expect(storage.getState().sessionMessages[OPENAI_HISTORY_SESSION_ID]).toBeUndefined();

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'cross-device-final-after-delete-1',
        item_id: 'cross-device-final-after-delete-1',
        content_index: 0,
        transcript: 'persist first after the deletion boundary',
        usage: { type: 'duration', seconds: 1 },
      }));
      await rebindStarted.promise;
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'cross-device-final-after-delete-2',
        item_id: 'cross-device-final-after-delete-2',
        content_index: 0,
        transcript: 'persist second after the deletion boundary',
        usage: { type: 'duration', seconds: 1 },
      }));
      expect(ensureHistorySession).toHaveBeenCalledTimes(1);
      releaseRebind.resolve();
      releaseOldWrite.resolve();

      await waitForTestEvent(environment.subscribeNetwork, () => expect(ensureHistorySession).toHaveBeenCalledTimes(1));
      await waitForTestEvent(voiceSessionBindingStore.subscribe, () => expect(
        voiceSessionBindingStore.getState().getByControlSessionId(
          composed.controlSessionId,
        )?.conversationSessionId,
      ).toBe(recreatedSessionId));
      await waitForTestEvent(storage.subscribe, () => expect(
        readStoredSessionMessages(storage.getState(), recreatedSessionId),
      ).toEqual([
        expect.objectContaining({
          kind: 'user-text',
          text: 'persist first after the deletion boundary',
        }),
        expect.objectContaining({
          kind: 'user-text',
          text: 'persist second after the deletion boundary',
        }),
      ]));
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'cross-device-final-after-delete-2',
        item_id: 'cross-device-final-after-delete-2',
        content_index: 0,
        transcript: 'persist second after the deletion boundary',
        usage: { type: 'duration', seconds: 1 },
      }));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(transcriptWrites.filter(
        ({ sessionId }) => sessionId === OPENAI_HISTORY_SESSION_ID,
      )).toHaveLength(1);
      expect(transcriptWrites.filter(
        ({ sessionId }) => sessionId === recreatedSessionId,
      )).toHaveLength(2);
      expect(storage.getState().sessions[OPENAI_HISTORY_SESSION_ID]).toBeUndefined();
      expect(storage.getState().sessionMessages[OPENAI_HISTORY_SESSION_ID]).toBeUndefined();
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
    } finally {
      releaseOldWrite.resolve();
      releaseRebind.resolve();
      await composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      }).catch(() => {});
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('drains an admitted final through End Voice without leaving its recreated carrier bound', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    const recreatedSessionId = 'voice-history-openai-stop-during-rebind';
    const recreatedTranscriptMessageUrl = transcriptMessageUrl(recreatedSessionId);
    const ensureStarted = createDeferredVoid();
    const releaseEnsure = createDeferredVoid();
    environment.historySessionPost = async (init: RequestInit) => {
      ensureStarted.resolve();
      await releaseEnsure.promise;
      return sessionHttp.createSessionFromPost(recreatedSessionId, init);
    };

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      handleDeleteSessionSocketUpdate({
        sessionId: OPENAI_HISTORY_SESSION_ID,
        serverId: null,
        deleteSession: (sessionId, serverId) => storage.getState().deleteSession(sessionId, serverId),
        removeSessionEncryption: vi.fn(),
        removeProjectManagerSession: vi.fn(),
        clearScmStatusForSession: vi.fn(),
        log: { log: vi.fn() },
      });
      sessionHttp.replaceSession(OPENAI_HISTORY_SESSION_ID);
      allowedTranscriptMessageUrls.add(recreatedTranscriptMessageUrl);
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'cross-device-stop-race-final',
        item_id: 'cross-device-stop-race-final',
        content_index: 0,
        transcript: 'drain through End Voice',
        usage: { type: 'duration', seconds: 1 },
      }));
      await ensureStarted.promise;

      let stopSettled = false;
      const stopping = composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      }).then(() => {
        stopSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(stopSettled).toBe(false);
      releaseEnsure.resolve();
      await stopping;
      await waitForTestEvent(storage.subscribe, () => expect(
        storage.getState().sessions[recreatedSessionId],
      ).toBeDefined());

      await waitForTestEvent(storage.subscribe, () => expect(readStoredSessionMessages(
        storage.getState(),
        recreatedSessionId,
      )).toEqual([
        expect.objectContaining({
          kind: 'user-text',
          text: 'drain through End Voice',
        }),
      ]));
      expect(transcriptRequest.mock.calls.filter(
        ([input]) => String(input) === recreatedTranscriptMessageUrl,
      )).toHaveLength(1);
      expect(transcriptRequest.mock.calls.filter(
        ([input]) => String(input) === transcriptMessageUrl(OPENAI_HISTORY_SESSION_ID),
      )).toHaveLength(0);
      expect(storage.getState().sessions[OPENAI_HISTORY_SESSION_ID]).toBeUndefined();
      expect(storage.getState().sessionMessages[OPENAI_HISTORY_SESSION_ID]).toBeUndefined();
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toBeNull();
      expect(voiceSessionBindingStore.getState().getByConversationSessionId(
        recreatedSessionId,
      )).toBeNull();
    } finally {
      releaseEnsure.resolve();
      await composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      }).catch(() => {});
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('persists a final and its correction in order when both arrive before typed-turn acceptance', async () => {
    const carrierId = 'voice-history-openai-typed-barrier-final-correction';
    storage.setState((current) => ({
      ...current,
      sessions: {
        ...current.sessions,
        [carrierId]: createSessionFixture({
          id: carrierId,
          serverId: getActiveServerSnapshot().serverId,
          active: false,
          encryptionMode: 'plain',
          metadata: {
            path: '/voice-transcript-history',
            host: 'happier.test',
            ...buildVoiceTranscriptHistorySessionMetadata(),
          },
        }),
      },
    }) as never);
    allowedTranscriptMessageUrls.add(transcriptMessageUrl(carrierId));
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser, {
      initialConversationSessionId: carrierId,
    });
    const acceptanceStarted = createDeferredVoid();
    const releaseAcceptance = createDeferredVoid();
    let typedTurn: Promise<void> | null = null;

    try {
      const starting = composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      typedTurn = composed.runtime.adapter.prepareTextTurn!({ controlSessionId: composed.controlSessionId, conversationSessionId: carrierId, text: 'hold final and correction until accepted' })({ localId: 'typed-barrier-final-correction', deliveryCommand: 'interrupt_and_send', onAccepted: async () => {
          acceptanceStarted.resolve();
          await releaseAcceptance.promise;
        } });
      await acceptanceStarted.promise;

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-chain-final',
        item_id: 'typed-chain-item',
        content_index: 0,
        transcript: 'provider final A',
        usage: { type: 'duration', seconds: 1 },
      }));
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-chain-correction',
        item_id: 'typed-chain-item',
        content_index: 0,
        transcript: 'provider corrected B before acceptance',
        usage: { type: 'duration', seconds: 1 },
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(transcriptRequest.mock.calls.filter(
        ([input]) => String(input) === transcriptMessageUrl(carrierId),
      )).toHaveLength(0);

      releaseAcceptance.resolve();
      await typedTurn;
      await waitForTestEvent(environment.subscribeNetwork, () => expect(transcriptRequest.mock.calls.filter(
        ([input]) => String(input) === transcriptMessageUrl(carrierId),
      )).toHaveLength(2));
      const writes = transcriptRequest.mock.calls
        .filter(([input]) => String(input) === transcriptMessageUrl(carrierId))
        .map(([, init]) => JSON.parse(String(init?.body)) as Readonly<{
          content: Readonly<{
            t: 'plain';
            v: Readonly<{ content: Readonly<{ text: string }> }>;
          }>;
        }>);
      expect(writes.map((write) => write.content.v.content.text)).toEqual([
        'provider final A',
        'provider corrected B before acceptance',
      ]);
      expect(readCanonicalVoiceTranscriptSnapshot(carrierId)).toEqual([
        expect.objectContaining({
          itemId: 'typed-chain-item',
          text: 'provider corrected B before acceptance',
          revision: 2,
          corrected: true,
        }),
      ]);
    } finally {
      releaseAcceptance.resolve();
      await typedTurn?.catch(() => {});
      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId }).catch(() => {});
      await composed.runtime.dispose().catch(() => {});
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('surfaces a real offline Home transcript refusal through the existing failure owner', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(browser.peer.createDataChannel).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      const home = getActiveServerSnapshot();
      const beforeRows = readStoredSessionMessages(storage.getState(), OPENAI_HISTORY_SESSION_ID);
      const beforeLogs = log.getCount();
      const beforeWrites = transcriptRequest.mock.calls.length;
      // A genuine HTTP transport failure drives the real supervisor/storage
      // projection; neither scoped admission nor transcript persistence is mocked.
      setRuntimeFetch(async () => { throw new TypeError('offline Home boundary'); });
      await expect(runtimeFetchWithServerReachability({
        serverUrl: home.serverUrl,
        token: accountConnection!.credentials.token,
        url: `${home.serverUrl}/v1/artifacts`,
        init: { method: 'GET' },
      })).rejects.toThrow('offline Home boundary');
      await waitForTestEvent(storage.subscribe, () => expect(storage.getState().endpointStatus).toBe('offline'));

      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'offline-final',
        item_id: 'offline-final',
        content_index: 0,
        transcript: 'private offline words',
        usage: { type: 'duration', seconds: 1 },
      }));
      await waitForTestEvent(notify => log.onChange(notify), () => {
        const failures = log.getLogs().slice(beforeLogs)
          .filter(line => line.startsWith('[voiceRuntimeFailure] '))
          .map(line => JSON.parse(line.slice('[voiceRuntimeFailure] '.length)) as unknown);
        expect(failures).toContainEqual(expect.objectContaining({
          outcome: 'transcript_dropped',
          kind: 'transcript_persist_failed',
        }));
      });
      expect(log.getLogs().slice(beforeLogs).join('\n')).not.toContain('private offline words');
      expect(transcriptRequest.mock.calls.length).toBe(beforeWrites);
      expect(readStoredSessionMessages(storage.getState(), OPENAI_HISTORY_SESSION_ID)).toEqual(beforeRows);
    } finally {
      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId }).catch(() => {});
      await composed.runtime.dispose().catch(() => {});
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('commits an A final admitted before a typed acceptance barrier after B replaces its carrier authority', async () => {
    const recreatedCarrierId = 'voice-history-openai-typed-barrier-recreated';
    storage.setState((current) => ({
      ...current,
      sessions: {
        ...current.sessions,
        [recreatedCarrierId]: createSessionFixture({
          id: recreatedCarrierId,
          serverId: getActiveServerSnapshot().serverId,
          active: false,
          encryptionMode: 'plain',
          metadata: {
            path: '/voice-transcript-history',
            host: 'happier.test',
            ...buildVoiceTranscriptHistorySessionMetadata(),
          },
        }),
      },
    }) as never);
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser, {
      initialConversationSessionId: recreatedCarrierId,
    });
    const typedAcceptanceStarted = createDeferredVoid();
    const releaseTypedAcceptance = createDeferredVoid();
    const aWriteStarted = createDeferredVoid();
    const releaseAWrite = createDeferredVoid();
    const transcriptWrites: string[] = [];
    let nextTranscriptSequence = 800;
    let replacementAssembly: Awaited<ReturnType<typeof createBuiltinVoiceAdapterAssembly>> | null = null;
    let replacementAdapter: Awaited<ReturnType<typeof createBuiltinVoiceAdapterAssembly>>['adapters'][number] | null = null;
    let replacementBrowser: ReturnType<typeof installVoiceWebRtcBrowserBoundary> | null = null;
    let typedTurn: Promise<void> | null = null;

    transcriptRequest.mockImplementation(async (
      input: URL | RequestInfo,
      init?: RequestInit,
    ) => {
      const url = String(input);
      const homeResponse = await homeRequest(input, init);
      if (homeResponse) return homeResponse;
      if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) {
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const match = url.match(/\/v2\/sessions\/([^/]+)\/messages$/u);
      if (!match) throw new Error(`unexpected transcript request: ${url}`);
      expect(decodeURIComponent(match[1]!)).toBe(recreatedCarrierId);
      const body = JSON.parse(String(init?.body)) as Readonly<{ localId: string }>;
      transcriptWrites.push(body.localId);
      if (transcriptWrites.length === 1) {
        aWriteStarted.resolve();
        await releaseAWrite.promise;
      }
      nextTranscriptSequence += 1;
      return new Response(JSON.stringify({
        didWrite: true,
        message: {
          id: `openai-history-typed-barrier-${nextTranscriptSequence}`,
          seq: nextTranscriptSequence,
          localId: body.localId,
          createdAt: Date.now(),
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      // Concurrent Sync domain reads must be HTTP responses, not synthetic
      // network failures that revoke this fixture Home's transcript admission.
      const home = getActiveServerSnapshot();
      const response = await runtimeFetchWithServerReachability({
        serverUrl: home.serverUrl,
        token: accountConnection!.credentials.token,
        url: `${home.serverUrl}/v1/artifacts`,
        init: { method: 'GET' },
      });
      expect(response.status).toBe(404);
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      typedTurn = composed.runtime.adapter.prepareTextTurn!({ controlSessionId: composed.controlSessionId, conversationSessionId: recreatedCarrierId, text: 'hold canonical projection until acceptance' })({ localId: 'typed-barrier-a', deliveryCommand: 'interrupt_and_send', onAccepted: async () => {
          typedAcceptanceStarted.resolve();
          await releaseTypedAcceptance.promise;
        } });
      await typedAcceptanceStarted.promise;

      // This final is current and authoritative in A, but its visible projection
      // must remain after the typed turn's `onAccepted` boundary.
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-barrier-a-final',
        item_id: 'typed-barrier-a-final',
        content_index: 0,
        transcript: 'persist admitted A final once',
        usage: { type: 'duration', seconds: 1 },
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(transcriptWrites).toEqual([]);

      // B replaces A through the registered OpenAI adapter, with a separate
      // peer and microphone fixture, but receives the same recreated carrier.
      replacementBrowser = installVoiceWebRtcBrowserBoundary();
      vi.stubGlobal('window', Object.freeze({}));
      vi.stubGlobal('document', Object.freeze({}));
      vi.spyOn(realtimeMicSession, 'createRealtimeMicSession')
        .mockImplementation(replacementBrowser.createMicSession);
      replacementAssembly = (await createBuiltinVoiceAdapterAssembly());
      const replacementHost = getCurrentBundledConversationRuntimeHost();
      if (!replacementHost) throw new Error('replacement Voice generation did not become current');
      replacementAdapter = getExternalVoiceProviderRegistration(
        openAiEntry().providerId,
      )?.adapter ?? null;
      if (!replacementAdapter) throw new Error('replacement OpenAI adapter did not register');
      expect(replacementAssembly.adapters).toContain(replacementAdapter);

      const replacementStarting = replacementAdapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(replacementBrowser!.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        replacementBrowser!.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      const replacementPeer = replacementBrowser.peer;
      replacementPeer.channel.open();
      await replacementStarting;

      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toMatchObject({
        conversationSessionId: recreatedCarrierId,
        adapterId: openAiEntry().providerId,
      });
      expect(replacementAdapter.getSnapshot()).toMatchObject({
        sessionId: composed.controlSessionId,
        status: 'connected',
      });
      expect(replacementHost.machine.getSnapshot()).toMatchObject({
        controlSessionId: composed.controlSessionId,
        adapterId: openAiEntry().providerId,
        state: 'connected',
      });

      // A final arriving after B owns the generation must never inherit the
      // custody captured for the exact prior A event.
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-barrier-a-late-final',
        item_id: 'typed-barrier-a-late-final',
        content_index: 0,
        transcript: 'late A final must stay fenced',
        usage: { type: 'duration', seconds: 1 },
      }));

      releaseTypedAcceptance.resolve();
      // OpenAI sends `response.create` after the durable user-row boundary.
      // B correctly owns the live connection by then, so A's trailing control
      // fails; that must not discard the final A admitted before the boundary.
      await expect(typedTurn).rejects.toThrow('voice_service_unavailable');
      await aWriteStarted.promise;
      expect(transcriptWrites).toHaveLength(1);

      replacementPeer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-barrier-b-final',
        item_id: 'typed-barrier-b-final',
        content_index: 0,
        transcript: 'persist B final once',
        usage: { type: 'duration', seconds: 1 },
      }));
      await waitForTestEvent(environment.subscribeNetwork, () => expect(transcriptWrites).toHaveLength(2));

      let oldDisposalSettled = false;
      const oldDisposal = composed.runtime.dispose().then(() => {
        oldDisposalSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(oldDisposalSettled).toBe(false);

      releaseAWrite.resolve();
      await oldDisposal;
      await waitForTestEvent(storage.subscribe, () => expect(readStoredSessionMessages(
        storage.getState(),
        recreatedCarrierId,
      )).toEqual(expect.arrayContaining([
        expect.objectContaining({
          kind: 'user-text',
          text: 'persist admitted A final once',
        }),
        expect.objectContaining({
          kind: 'user-text',
          text: 'persist B final once',
        }),
      ])));
      expect(transcriptWrites).toHaveLength(2);
      expect(readCanonicalVoiceTranscriptSnapshot(recreatedCarrierId)).toEqual([
        expect.objectContaining({
          itemId: 'typed-barrier-b-final',
          text: 'persist B final once',
        }),
      ]);
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toMatchObject({
        conversationSessionId: recreatedCarrierId,
        adapterId: openAiEntry().providerId,
      });
      expect(replacementHost.machine.getSnapshot()).toMatchObject({
        controlSessionId: composed.controlSessionId,
        adapterId: openAiEntry().providerId,
        state: 'connected',
      });
      expect(browser.micTrack.stop).toHaveBeenCalledTimes(1);
      expect(replacementBrowser.micTrack.stop).not.toHaveBeenCalled();
      expect(replacementBrowser.micTrack.enabled).toBe(true);

      await replacementAdapter.stop({
        sessionId: composed.controlSessionId,
      });
      expect(replacementBrowser.micTrack.stop).toHaveBeenCalledTimes(1);
      replacementAdapter = null;
    } finally {
      releaseTypedAcceptance.resolve();
      releaseAWrite.resolve();
      await typedTurn?.catch(() => {});
      await composed.runtime.dispose().catch(() => {});
      await replacementAdapter?.stop({
        sessionId: composed.controlSessionId,
      }).catch(() => {});
      await replacementAssembly?.dispose();
      composed.hostLease.revoke();
      replacementBrowser?.restore();
      browser.restore();
    }
  });

  it('commits an A correction admitted before a typed acceptance barrier after B replaces its carrier authority', async () => {
    const recreatedCarrierId = 'voice-history-openai-typed-barrier-correction-recreated';
    const initialTranscript = 'persist initial A final once';
    const correctedTranscript = 'persist admitted A correction once';
    const aItemId = 'typed-barrier-a-correction-item';
    storage.setState((current) => ({
      ...current,
      sessions: {
        ...current.sessions,
        [recreatedCarrierId]: createSessionFixture({
          id: recreatedCarrierId,
          serverId: getActiveServerSnapshot().serverId,
          active: false,
          encryptionMode: 'plain',
          metadata: {
            path: '/voice-transcript-history',
            host: 'happier.test',
            ...buildVoiceTranscriptHistorySessionMetadata(),
          },
        }),
      },
    }) as never);
    const carrier = storage.getState().sessions[recreatedCarrierId]!;
    sessionHttp.replaceSession(recreatedCarrierId, createPlainSessionCurrentProjectionRecordFixture({
      id: carrier.id, seq: carrier.seq, createdAt: carrier.createdAt, updatedAt: carrier.updatedAt,
      active: carrier.active, activeAt: carrier.activeAt, metadata: carrier.metadata,
      metadataVersion: carrier.metadataVersion, agentStateVersion: carrier.agentStateVersion,
    }));
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser, {
      initialConversationSessionId: recreatedCarrierId,
    });
    const typedAcceptanceStarted = createDeferredVoid();
    const releaseTypedAcceptance = createDeferredVoid();
    const aCorrectionWriteStarted = createDeferredVoid();
    const releaseACorrectionWrite = createDeferredVoid();
    const transcriptWrites: string[] = [];
    const persistedCorrectionRow = {
      id: 'openai-history-typed-barrier-correction',
      seq: 901,
      createdAt: 1_700_000_000_000,
    } as const;
    let replacementAssembly: Awaited<ReturnType<typeof createBuiltinVoiceAdapterAssembly>> | null = null;
    let replacementAdapter: Awaited<ReturnType<typeof createBuiltinVoiceAdapterAssembly>>['adapters'][number] | null = null;
    let replacementBrowser: ReturnType<typeof installVoiceWebRtcBrowserBoundary> | null = null;
    let typedTurn: Promise<void> | null = null;
    let oldStopping: Promise<void> | null = null;

    transcriptRequest.mockImplementation(async (
      input: URL | RequestInfo,
      init?: RequestInit,
    ) => {
      const url = String(input);
      const homeResponse = await homeRequest(input, init);
      if (homeResponse) return homeResponse;
      if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) {
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const match = url.match(/\/v2\/sessions\/([^/]+)\/messages$/u);
      if (!match) throw new Error(`unexpected transcript request: ${url}`);
      expect(decodeURIComponent(match[1]!)).toBe(recreatedCarrierId);
      const body = JSON.parse(String(init?.body)) as Readonly<{ localId: string }>;
      transcriptWrites.push(body.localId);
      if (transcriptWrites.length === 2) {
        aCorrectionWriteStarted.resolve();
        await releaseACorrectionWrite.promise;
      }
      const isCorrection = transcriptWrites.length > 1;
      return new Response(JSON.stringify({
        didWrite: !isCorrection,
        ...(isCorrection ? { didUpdate: true } : {}),
        message: {
          ...persistedCorrectionRow,
          localId: body.localId,
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;

      // Establish the durable row that the same-item correction must replace.
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-barrier-a-correction-final',
        item_id: aItemId,
        content_index: 0,
        transcript: initialTranscript,
        usage: { type: 'duration', seconds: 1 },
      }));
      await waitForTestEvent(environment.subscribeNetwork, () => expect(transcriptWrites).toHaveLength(1));
      await waitForTestEvent(storage.subscribe, () => expect(readStoredSessionMessages(
        storage.getState(),
        recreatedCarrierId,
      )).toEqual(expect.arrayContaining([
        expect.objectContaining({
          kind: 'user-text',
          text: initialTranscript,
        }),
      ])));

      typedTurn = composed.runtime.adapter.prepareTextTurn!({ controlSessionId: composed.controlSessionId, conversationSessionId: recreatedCarrierId, text: 'hold correction projection until acceptance' })({ localId: 'typed-barrier-a-correction', deliveryCommand: 'interrupt_and_send', onAccepted: async () => {
          typedAcceptanceStarted.resolve();
          await releaseTypedAcceptance.promise;
        } });
      await typedAcceptanceStarted.promise;

      // OpenAI emits a repeated completed event for the same item when its
      // transcript is corrected. It must be admitted synchronously while A
      // still owns the generation, then drain after the typed boundary.
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-barrier-a-correction',
        item_id: aItemId,
        content_index: 0,
        transcript: correctedTranscript,
        usage: { type: 'duration', seconds: 1 },
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(transcriptWrites).toHaveLength(1);

      // B replaces A through the registered OpenAI adapter with a distinct
      // peer and microphone fixture, while retaining the same carrier.
      replacementBrowser = installVoiceWebRtcBrowserBoundary();
      vi.stubGlobal('window', Object.freeze({}));
      vi.stubGlobal('document', Object.freeze({}));
      vi.spyOn(realtimeMicSession, 'createRealtimeMicSession')
        .mockImplementation(replacementBrowser.createMicSession);
      replacementAssembly = (await createBuiltinVoiceAdapterAssembly());
      const replacementHost = getCurrentBundledConversationRuntimeHost();
      if (!replacementHost) throw new Error('replacement Voice generation did not become current');
      replacementAdapter = getExternalVoiceProviderRegistration(
        openAiEntry().providerId,
      )?.adapter ?? null;
      if (!replacementAdapter) throw new Error('replacement OpenAI adapter did not register');
      expect(replacementAssembly.adapters).toContain(replacementAdapter);

      const replacementStarting = replacementAdapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(replacementBrowser!.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        replacementBrowser!.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      const replacementPeer = replacementBrowser.peer;
      replacementPeer.channel.open();
      await replacementStarting;

      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toMatchObject({
        conversationSessionId: recreatedCarrierId,
        adapterId: openAiEntry().providerId,
      });
      expect(replacementAdapter.getSnapshot()).toMatchObject({
        sessionId: composed.controlSessionId,
        status: 'connected',
      });
      expect(replacementHost.machine.getSnapshot()).toMatchObject({
        controlSessionId: composed.controlSessionId,
        adapterId: openAiEntry().providerId,
        state: 'connected',
      });

      // An A event arriving only after B becomes current has no captured
      // custody and must remain fenced.
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'typed-barrier-a-late-after-correction',
        item_id: 'typed-barrier-a-late-after-correction',
        content_index: 0,
        transcript: 'late A final must stay fenced',
        usage: { type: 'duration', seconds: 1 },
      }));

      releaseTypedAcceptance.resolve();
      await expect(typedTurn).rejects.toThrow('voice_service_unavailable');
      // The response is intentionally held: its completion notification cannot
      // announce arrival. Observe the existing HTTP boundary's write signal.
      await aCorrectionWriteStarted.promise;
      expect(transcriptWrites).toHaveLength(2);

      let oldStopSettled = false;
      oldStopping = composed.runtime.adapter.stop({
        sessionId: composed.controlSessionId,
      }).then(() => {
        oldStopSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(oldStopSettled).toBe(false);

      releaseACorrectionWrite.resolve();
      await oldStopping;
      await waitForTestEvent(storage.subscribe, () => {
        const aRows = readStoredSessionMessages(
          storage.getState(),
          recreatedCarrierId,
        ).filter((message) => (
          message.kind === 'user-text'
          && (message.text === initialTranscript || message.text === correctedTranscript)
        ));
        expect(aRows).toEqual([
          expect.objectContaining({ text: correctedTranscript }),
        ]);
      });
      expect(transcriptWrites).toHaveLength(2);
      expect(new Set(transcriptWrites).size).toBe(1);
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toMatchObject({
        conversationSessionId: recreatedCarrierId,
        adapterId: openAiEntry().providerId,
      });
      expect(replacementAdapter.getSnapshot()).toMatchObject({
        sessionId: composed.controlSessionId,
        status: 'connected',
      });
      expect(replacementHost.machine.getSnapshot()).toMatchObject({
        controlSessionId: composed.controlSessionId,
        adapterId: openAiEntry().providerId,
        state: 'connected',
      });
      expect(browser.micTrack.stop).toHaveBeenCalledTimes(1);
      expect(replacementBrowser.micTrack.stop).not.toHaveBeenCalled();
      expect(replacementBrowser.micTrack.enabled).toBe(true);

      await replacementAdapter.stop({
        sessionId: composed.controlSessionId,
      });
      expect(replacementBrowser.micTrack.stop).toHaveBeenCalledTimes(1);
      replacementAdapter = null;
    } finally {
      releaseTypedAcceptance.resolve();
      releaseACorrectionWrite.resolve();
      await typedTurn?.catch(() => {});
      await oldStopping?.catch(() => {});
      await composed.runtime.dispose().catch(() => {});
      await replacementAdapter?.stop({
        sessionId: composed.controlSessionId,
      }).catch(() => {});
      await replacementAssembly?.dispose();
      composed.hostLease.revoke();
      replacementBrowser?.restore();
      browser.restore();
    }
  });

  it('drains an admitted targetless final across generation replacement without letting retirement mutate the new binding', async () => {
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    const recreatedCarrierId = 'voice-history-openai-generation-drain-recreated';
    const carrierEnsureStarted = createDeferredVoid();
    const releaseCarrierEnsure = createDeferredVoid();
    const persistenceStarted = createDeferredVoid();
    const releasePersistence = createDeferredVoid();
    const transcriptWrites: Array<Readonly<{
      sessionId: string;
      localId: string;
    }>> = [];
    let nextTranscriptSequence = 700;
    let replacementAssembly: Awaited<ReturnType<typeof createBuiltinVoiceAdapterAssembly>> | null = null;
    let replacementAdapter: Awaited<ReturnType<typeof createBuiltinVoiceAdapterAssembly>>['adapters'][number] | null = null;
    let replacementBrowser: ReturnType<typeof installVoiceWebRtcBrowserBoundary> | null = null;
    let oldDisposalSettled = false;

    environment.historySessionPost = async (init: RequestInit) => {
      carrierEnsureStarted.resolve();
      await releaseCarrierEnsure.promise;
      return sessionHttp.createSessionFromPost(recreatedCarrierId, init);
    };
    transcriptRequest.mockImplementation(async (
      input: URL | RequestInfo,
      init?: RequestInit,
    ) => {
      const url = String(input);
      const homeResponse = await homeRequest(input, init);
      if (homeResponse) return homeResponse;
      if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) {
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const match = url.match(/\/v2\/sessions\/([^/]+)\/messages$/u);
      if (!match) throw new Error(`unexpected transcript request: ${url}`);
      const sessionId = decodeURIComponent(match[1]!);
      expect(sessionId).toBe(recreatedCarrierId);
      const body = JSON.parse(String(init?.body)) as Readonly<{ localId: string }>;
      transcriptWrites.push({ sessionId, localId: body.localId });
      persistenceStarted.resolve();
      await releasePersistence.promise;
      nextTranscriptSequence += 1;
      return new Response(JSON.stringify({
        didWrite: true,
        message: {
          id: `openai-history-generation-drain-${nextTranscriptSequence}`,
          seq: nextTranscriptSequence,
          localId: body.localId,
          createdAt: Date.now(),
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      const starting = composed.runtime.adapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      browser.peer.channel.open();
      await starting;
      const admittedBinding = voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      );
      if (!admittedBinding) throw new Error('old Voice generation did not own its initial carrier');
      const replacementBindingUpdatedAt = admittedBinding.updatedAt;
      vi.spyOn(Date, 'now').mockReturnValue(replacementBindingUpdatedAt);

      handleDeleteSessionSocketUpdate({
        sessionId: OPENAI_HISTORY_SESSION_ID,
        serverId: null,
        deleteSession: (sessionId, serverId) => storage.getState().deleteSession(sessionId, serverId),
        removeSessionEncryption: vi.fn(),
        removeProjectManagerSession: vi.fn(),
        clearScmStatusForSession: vi.fn(),
        log: { log: vi.fn() },
      });
      sessionHttp.replaceSession(OPENAI_HISTORY_SESSION_ID);
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'generation-drain-admitted-final',
        item_id: 'generation-drain-admitted-final',
        content_index: 0,
        transcript: 'persist this admitted final exactly once',
        usage: { type: 'duration', seconds: 1 },
      }));
      await carrierEnsureStarted.promise;

      // A new assembly becomes the live singleton synchronously. Its registered
      // OpenAI adapter begins through the real lifecycle while A still owns the
      // carrier-operation slot; it must acquire the carrier and establish its
      // own opaque runtime binding rather than receiving either by test setup.
      replacementBrowser = installVoiceWebRtcBrowserBoundary();
      // The source-composed gate runs in a Node test process. Establish the
      // browser host boundary so B follows the real web audio-mode branch
      // instead of asking the unavailable native coordinator for a lease.
      vi.stubGlobal('window', Object.freeze({}));
      vi.stubGlobal('document', Object.freeze({}));
      // B still goes through the registered adapter and bundled host. Supply
      // only its browser microphone boundary from the canonical WebRTC testkit;
      // the Node runner otherwise selects the native capture implementation.
      // Its fixture is intentionally distinct from A's so A disposal cannot
      // make this replacement survive merely by sharing capture ownership.
      vi.spyOn(realtimeMicSession, 'createRealtimeMicSession')
        .mockImplementation(replacementBrowser.createMicSession);
      replacementAssembly = (await createBuiltinVoiceAdapterAssembly());
      const replacementHost = getCurrentBundledConversationRuntimeHost();
      if (!replacementHost) throw new Error('replacement Voice generation did not become current');
      replacementAdapter = getExternalVoiceProviderRegistration(
        openAiEntry().providerId,
      )?.adapter ?? null;
      if (!replacementAdapter) throw new Error('replacement OpenAI adapter did not register');
      expect(replacementAssembly.adapters).toContain(replacementAdapter);
      expect(getCurrentBundledConversationRuntimeHost()).toBe(replacementHost);

      const replacementStarting = replacementAdapter.start({
        sessionId: '',
        requestedTargetSessionAddress: null,
        initialContext: '',
      });
      expect(replacementBrowser.peers).toEqual([]);
      releaseCarrierEnsure.resolve();
      await persistenceStarted.promise;
      await Promise.resolve(replacementBrowser!.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        replacementBrowser!.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      const replacementPeer = replacementBrowser.peer;
      replacementPeer.channel.open();
      await replacementStarting;

      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toMatchObject({
        conversationSessionId: recreatedCarrierId,
        adapterId: openAiEntry().providerId,
        updatedAt: replacementBindingUpdatedAt,
      });
      expect(replacementAdapter.getSnapshot()).toMatchObject({
        sessionId: composed.controlSessionId,
        status: 'connected',
      });
      expect(replacementHost.machine.getSnapshot()).toMatchObject({
        controlSessionId: composed.controlSessionId,
        adapterId: openAiEntry().providerId,
        state: 'connected',
      });

      // Replacement is already the sole live generation, even though its old
      // predecessor has not begun disposal yet. A late final must not join A's
      // admitted carrier rebind merely because that rebind remains pending,
      // while B's real provider final still persists exactly once.
      browser.peer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'generation-drain-retired-final',
        item_id: 'generation-drain-retired-final',
        content_index: 0,
        transcript: 'this post-retirement final must stay fenced',
        usage: { type: 'duration', seconds: 1 },
      }));
      replacementPeer.channel.message(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'generation-drain-replacement-final',
        item_id: 'generation-drain-replacement-final',
        content_index: 0,
        transcript: 'persist this replacement final exactly once',
        usage: { type: 'duration', seconds: 1 },
      }));
      // Let the real control-event pump admit or fence the message while A is
      // still undisposed; disposal must not be the fence that makes this pass.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const oldDisposal = composed.runtime.dispose().then(() => {
        oldDisposalSettled = true;
      });

      releaseCarrierEnsure.resolve();
      // B is current, connected, and has admitted its own final while A's
      // earlier write remains awaiting its ACK. Both canonical persistence
      // attempts may therefore be pending together; the late retired-A final
      // must not add a third write.
      await waitForTestEvent(environment.subscribeNetwork, () => expect(transcriptWrites).toHaveLength(2));
      await persistenceStarted.promise;

      expect(oldDisposalSettled).toBe(false);
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toMatchObject({
        conversationSessionId: recreatedCarrierId,
        adapterId: openAiEntry().providerId,
        updatedAt: replacementBindingUpdatedAt,
      });
      expect(replacementHost.machine.getSnapshot()).toMatchObject({
        controlSessionId: composed.controlSessionId,
        adapterId: openAiEntry().providerId,
        state: 'connected',
      });

      releasePersistence.resolve();
      await oldDisposal;
      await waitForTestEvent(storage.subscribe, () => expect(readStoredSessionMessages(
        storage.getState(),
        recreatedCarrierId,
      )).toEqual([
        expect.objectContaining({
          kind: 'user-text',
          text: 'persist this admitted final exactly once',
        }),
        expect.objectContaining({
          kind: 'user-text',
          text: 'persist this replacement final exactly once',
        }),
      ]));
      expect(transcriptWrites).toHaveLength(2);
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toMatchObject({
        conversationSessionId: recreatedCarrierId,
        adapterId: openAiEntry().providerId,
        updatedAt: replacementBindingUpdatedAt,
      });
      expect(replacementHost.machine.getSnapshot()).toMatchObject({
        controlSessionId: composed.controlSessionId,
        adapterId: openAiEntry().providerId,
        state: 'connected',
      });
      expect(browser.micTrack.stop).toHaveBeenCalledTimes(1);
      expect(replacementBrowser.micTrack.stop).not.toHaveBeenCalled();
      expect(replacementBrowser.micTrack.enabled).toBe(true);

      await replacementAdapter.stop({
        sessionId: composed.controlSessionId,
      });
      expect(replacementBrowser.micTrack.stop).toHaveBeenCalledTimes(1);
      replacementAdapter = null;
    } finally {
      releaseCarrierEnsure.resolve();
      releasePersistence.resolve();
      await composed.runtime.dispose().catch(() => {});
      await replacementAdapter?.stop({
        sessionId: composed.controlSessionId,
      }).catch(() => {});
      await replacementAssembly?.dispose();
      composed.hostLease.revoke();
      replacementBrowser?.restore();
      browser.restore();
    }
  });

  it('ends a connected call with visible setup copy when OpenAI rejects its session.update', async () => {
    const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
    const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
    const { t } = await import('@/text');
    const personalInstructions = 'Say 1+2. '.repeat(900).trim();
    const providerId = openAiEntry().providerId;
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    const provider = voice.providers[providerId]!;
    await environment.configureVoice({ ...voice, providers: { ...voice.providers, [providerId]: {
      ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, instructions: personalInstructions },
    } } });
    const browser = installVoiceWebRtcBrowserBoundary();
    const composed = await environment.createRuntime(browser);
    const lifecycle = createVoiceSessionLifecycleController({ getRegistry: getVoiceAdapterRegistry });
    lifecycle.setConfiguredProviderId(composed.runtime.adapter.id);
    setVoiceSessionLifecycleController(lifecycle);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    function Dock() {
      const model = useVoiceSurfaceModel({ variant: 'sidebar', sessionId: null });
      return model ? React.createElement(VoiceGlance, { model, presentation: 'companion' }) : null;
    }
    const dock = await renderScreen(React.createElement(Dock));
    try {
      await act(async () => {
        const starting = lifecycle.toggle(null);
        await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated));
        browser.peer.channel.open();
        await starting;
      });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected' });
      const update = browser.peer.channel.sent.map(frame => JSON.parse(frame) as Readonly<Record<string, unknown>>)
        .find(frame => frame.type === 'session.update');
      expect(update?.event_id).toEqual(expect.any(String));
      const { parameters: { body: { session: { instructions } } } } = z.object({
        parameters: z.object({ body: z.object({ session: z.object({ instructions: z.string() }) }) }),
      }).parse(composed.requestAccountOperation.mock.calls[0]?.[0]);
      const { session: { tools } } = z.object({ session: z.object({ tools: z.array(z.unknown()) }) }).parse(update);
      expect(instructions).toContain(personalInstructions);
      const encoding = getEncoding('o200k_base');
      expect(encoding.encode(instructions).length + encoding.encode(JSON.stringify(tools)).length).toBeGreaterThan(16_384);

      // A rejection of another client event keeps the call connected.
      await act(async () => {
        browser.peer.channel.message(JSON.stringify({ type: 'error', event_id: 'server-other-rejection',
          error: { type: 'invalid_request_error', code: 'invalid_value', message: 'other', event_id: 'happier-other-event' } }));
      });
      expect(getVoiceSessionSnapshot()).toMatchObject({ status: 'connected' });

      // OpenAI's documented error.event_id names the rejected session.update (for example over its instructions + tools ceiling).
      await act(async () => {
        browser.peer.channel.message(JSON.stringify({ type: 'error', event_id: 'server-update-rejection',
          error: { type: 'invalid_request_error', code: 'invalid_value', message: 'private instructions',
            param: 'session.instructions', event_id: update?.event_id } }));
        await vi.waitFor(() => expect(getVoiceSessionSnapshot()).toMatchObject({
          status: 'error', errorCode: 'provider_setup_required', errorMessage: 'voice_session_config_rejected',
          errorRecoveryAction: 'review_credentials',
        }));
      });
      expect(browser.peer.close).toHaveBeenCalled();
      expect(dock.findByType(VoiceGlance).props.model).toMatchObject({
        subtitle: t('settingsVoice.local.machineErrors.session_config_rejected'),
      });
      expect(dock.getTextContent()).toContain(t('settingsVoice.local.machineErrors.session_config_rejected'));
      expect(dock.getTextContent()).not.toContain('private instructions');
    } finally {
      await dock.unmount();
      unsubscribe();
      await lifecycle.dispose();
      setVoiceSessionLifecycleController(null);
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('awaits real session.update send acceptance before publishing connected', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({ onCreatePeer: peer => {
      setBufferedAmount(peer.channel, VOICE_WEBRTC_LIMITS.outboundBufferedBytes);
    } });
    const composed = await environment.createRuntime(browser);

    try {
      const starting = composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(
        browser.peer.createDataChannel,
      ).toHaveBeenCalledWith('oai-events'));
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connecting');

      browser.peer.channel.open();
      await waitForTestEvent(browser.peer.channel.subscribe, () => expect(
        (browser.peer.channel as unknown as RTCDataChannel).bufferedAmountLowThreshold,
      ).toBeGreaterThan(0));

      await expect(Promise.race([
        starting.then(() => 'settled' as const),
        new Promise<'pending'>((resolve) => {
          setTimeout(() => resolve('pending'), 50);
        }),
      ])).resolves.toBe('pending');
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connecting');
      expect(openAiSessionUpdates(browser.peer.channel.sent)).toEqual([]);

      (browser.peer.channel as unknown as { bufferedAmount: number }).bufferedAmount = 0;
      browser.peer.channel.dispatchEvent(new Event('bufferedamountlow'));
      await starting;

      expect(openAiSessionUpdates(browser.peer.channel.sent)).toEqual([
        expect.objectContaining({ type: 'session.update' }),
      ]);
      const update = browser.peer.channel.sent.find((frame) => JSON.parse(frame).type === 'session.update');
      if (!update) throw new Error('Expected accepted OpenAI tool catalog');
      expect(new TextEncoder().encode(update).byteLength).toBeLessThanOrEqual(VOICE_WEBRTC_LIMITS.outboundControlBytes);
      const { parameters: { body: { session: { instructions } } } } = z.object({
        parameters: z.object({ body: z.object({ session: z.object({ instructions: z.string().check(z.minLength(1)) }) }) }),
      }).parse(composed.requestAccountOperation.mock.calls[0]?.[0]);
      const { session: { tools } } = z.object({ session: z.object({ tools: z.array(z.looseObject({ name: z.string() })) }) }).parse(JSON.parse(update));
      // OpenAI's published ceiling: "The session instructions plus tools can have a maximum length of 16,384 tokens."
      // https://developers.openai.com/blog/realtime-api#long-conversations-and-context-handling
      // These encodings estimate Happier's fixed cost. Keep room for personal instructions
      // and the combined Account, Project, Profile and Session prompt Docs. The fixture
      // enforces a catalog budget; OpenAI decides whether the person's full setup fits.
      const openAiInstructionsPlusToolsCeiling = 16_384;
      const personalInstructionHeadroom = 3_000;
      const measurements = (['o200k_base', 'cl100k_base'] as const).map((encoding) => {
        const tokenizer = getEncoding(encoding);
        const instructionTokens = tokenizer.encode(instructions).length;
        const toolTokens = tokenizer.encode(JSON.stringify(tools)).length;
        return { encoding, instructionTokens, toolTokens, combined: instructionTokens + toolTokens,
          tools: tools.map((tool) => ({ name: tool.name, tokens: tokenizer.encode(JSON.stringify(tool)).length })) };
      });
      console.info('OPENAI_DEFAULT_TOKEN_BUDGET', JSON.stringify({
        frameBytes: new TextEncoder().encode(update).byteLength, openAiInstructionsPlusToolsCeiling, measurements,
      }));
      for (const measurement of measurements) {
        expect(measurement.combined, measurement.encoding).toBeLessThanOrEqual(openAiInstructionsPlusToolsCeiling - personalInstructionHeadroom);
      }
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('closes the peer and never publishes connected when session.update is rejected', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({ onCreatePeer: peer => {
      vi.spyOn(peer.channel, 'send').mockImplementation(() => {
        throw new Error('data channel rejected session.update');
      });
    } });
    const composed = await environment.createRuntime(browser);
    const statuses: string[] = [];
    const unsubscribe = composed.runtime.adapter.subscribe?.(() => {
      statuses.push(composed.runtime.adapter.getSnapshot().status);
    }) ?? (() => {});

    try {
      const starting = composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(browser.peer.createDataChannel).toHaveBeenCalledTimes(1));
      browser.peer.channel.open();

      await expect(starting).rejects.toThrow();
      expect(browser.peer.close).toHaveBeenCalledTimes(1);
      expect(statuses).not.toContain('connected');
      expect(composed.runtime.adapter.getSnapshot().status).not.toBe('connected');
    } finally {
      unsubscribe();
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });

  it('closes the peer and never publishes connected when aborted at the session.update barrier', async () => {
    const browser = installVoiceWebRtcBrowserBoundary({ onCreatePeer: peer => {
      setBufferedAmount(peer.channel, VOICE_WEBRTC_LIMITS.outboundBufferedBytes);
    } });
    const composed = await environment.createRuntime(browser);
    const statuses: string[] = [];
    const unsubscribe = composed.runtime.adapter.subscribe?.(() => {
      statuses.push(composed.runtime.adapter.getSnapshot().status);
    }) ?? (() => {});

    try {
      const starting = composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      await Promise.resolve(browser.peerCreated().then(peer => peer.dataChannelCreated)).then(() => expect(browser.peer.createDataChannel).toHaveBeenCalledTimes(1));
      browser.peer.channel.open();
      await waitForTestEvent(browser.peer.channel.subscribe, () => expect(
        (browser.peer.channel as unknown as RTCDataChannel).bufferedAmountLowThreshold,
      ).toBeGreaterThan(0));

      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
      await starting;

      expect(browser.peer.close).toHaveBeenCalledTimes(1);
      expect(statuses).not.toContain('connected');
      expect(composed.runtime.adapter.getSnapshot().status).not.toBe('connected');
    } finally {
      unsubscribe();
      await composed.runtime.dispose();
      composed.hostLease.revoke();
      browser.restore();
    }
  });


  it.each(['preparing', 'written', 'accepted'] as const)('answers a shared Browser question after a line cut during picture delivery: %s', async stage => {
    const { settleHostedVoiceEvents } = await import('@/voice/visual/hostedVoiceCall.testkit');
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId } = await import('@/voice/session/voiceSessionStore');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
    const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
    const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
    const { registerBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/runtimeAnnotationRegistry');
    const { createBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/annotationAdapter');
    const { startBrowserAnnotationDraft } = await import('@/sync/domains/browser/context/annotationDraft');
    const { createBrowserContextState } = await import('@/sync/domains/browser/context/state');
    const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
    installImageAnnotationCanvasBoundary();
    const browser = installVoiceWebRtcBrowserBoundary({
      createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext,
    });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    const pictureWrites: Array<{ socket: XaiVoiceWebSocket; event: Record<string, any> }> = [];
    let rejectResponse = false;
    class ControlledHostedVoiceSocket extends XaiVoiceWebSocket {
      private announcedSession = false;

      override emit(type: string, event?: unknown): void {
        if (type === 'message' && this.readyState === XaiVoiceWebSocket.CLOSED) {
          for (const listener of this.listeners.get(type) ?? []) listener(event);
          return;
        }
        super.emit(type, event);
      }

      override send(frame: string) {
        const event = JSON.parse(frame) as Record<string, any>;
        if (rejectResponse && event.type === 'response.create') {
          rejectResponse = false;
          this.emit('close', { code: 1006, reason: '' });
          return;
        }
        super.send(frame);
        if (event.item?.role === 'user' && event.item.content?.some((part: { type: string }) => part.type === 'input_image')) {
          pictureWrites.push({ socket: this, event });
        }
        if (this.announcedSession || event.type !== 'session.update') return;
        this.announcedSession = true;
        this.emit('message', { data: JSON.stringify({
          type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted', happier_image_tool_results: true },
        }) });
      }
    }
    serveHostedVoiceCalls();
    vi.stubGlobal('WebSocket', ControlledHostedVoiceSocket);
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
      visual: { ...voice.visual, observationMode: 'live_watch' } });
    const surface = new AbortController();
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    let stopControl: (() => void) | undefined;
    let stopAnnotation: (() => void) | undefined;
    try {
      const lifecycle = getVoiceSessionLifecycleController();
      if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
      await act(async () => { await lifecycle.toggle(null); });
      const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
      const row = { key: 'tab', browserSessionId: 'browser', viewId: 'tab', navigationGeneration: 3,
        url: 'https://form.example.test/', title: 'Form', platform: 'web' as const };
      const opened = applyBrowserControlEvent(createBrowserControlState(), {
        kind: 'sessionCreated', eventId: 'created', browserSessionId: row.browserSessionId, profileId: 'profile', occurredAt: 1,
      });
      const state = applyBrowserControlEvent(opened, {
        kind: 'viewOpened', eventId: 'opened', browserSessionId: row.browserSessionId, viewId: row.viewId,
        navigationGeneration: row.navigationGeneration, occurredAt: 2,
        target: { kind: 'externalUrl', targetId: 'form', url: row.url }, platform: row.platform,
        adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
          adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
        }),
      });
      stopControl = registerBrowserRuntimeControlAdapter({ browserSessionId: row.browserSessionId, managedAutomationMachineId: 'machine',
        control: { readState: () => state, applyDispatchResult: () => {}, accountLifetime } });
      let context = startBrowserAnnotationDraft(createBrowserContextState(), { browserSessionId: row.browserSessionId, viewId: row.viewId,
        navigationGeneration: row.navigationGeneration, source: { width: 120, height: 80, scale: 1, uri: 'data:image/png;base64,AQID' }, nowMs: 3,
        capture: { mediaId: 'picture', mediaKind: 'image', width: 120, height: 80, sizeBytes: 1 },
      });
      const annotation = createBrowserContextAnnotationAdapter({
        resolveBinding: () => ({ state: context, view: state.viewsById[row.viewId], browserContextEnabled: true,
          contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserAnnotation'],
            supportedAdapterKinds: ['chromiumSidecar'], screenshot: { supported: true, requiresAttachmentUploads: true },
            text: { maxSelectionChars: 20, maxSummaryChars: 20 }, disabledReasons: [], policyDeniedReasons: [] } }),
        onStateChange: next => { context = next; },
      });
      stopAnnotation = registerBrowserContextAnnotationAdapter({ browserSessionId: row.browserSessionId, viewId: row.viewId,
        scope: accountLifetime.scope, adapter: annotation });
      expect(feature.mountVoiceBrowserPicker({ machineId: 'machine', accountLifetime, processingDestination: 'Happier Voice',
        listViews: () => [row], readView: () => row,
      }, surface.signal)?.disclose({ key: row.key, access: 'see' })?.share()).toBe(true);
      expect(await annotation.applyOperations?.({ operations: [{ kind: 'mark.add', mark: {
        id: 'mark', kind: 'rectangle', rect: { x: 10, y: 13, width: 24, height: 20 }, color: 'red', size: 's',
      } }] })).toBe(true);

      let preparing = stage === 'preparing';
      const preparation = createDeferred<void>();
      const started = createDeferred<void>();
      const originalPrepare = feature.prepareSharedSpokenTurn.bind(feature);
      const prepare = vi.spyOn(feature, 'prepareSharedSpokenTurn').mockImplementation(async (...args) => {
        started.resolve();
        if (preparing) await preparation.promise;
        return originalPrepare(...args);
      });
      const first = XaiVoiceWebSocket.instances.at(-1)!;
      const emit = (socket: XaiVoiceWebSocket, event: Readonly<Record<string, unknown>>) => socket.emit('message', {
        data: JSON.stringify(event),
      });
      const speak = (socket: XaiVoiceWebSocket) => {
        emit(socket, { type: 'input_audio_buffer.speech_started', item_id: 'question', event_id: 'question-start' });
        emit(socket, { type: 'input_audio_buffer.speech_stopped', item_id: 'question', event_id: 'question-stop' });
        emit(socket, { type: 'input_audio_buffer.committed', item_id: 'question', event_id: 'question-commit' });
        emit(socket, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'question',
          event_id: 'question-words', transcript: 'What do you see on the page?' });
      };
      speak(first);
      await settleHostedVoiceEvents();
      if (stage === 'preparing') await started.promise;
      else await vi.waitFor(() => expect(pictureWrites).toHaveLength(1));
      if (stage === 'accepted') {
        rejectResponse = true;
        const write = pictureWrites[0]!;
        emit(write.socket, { type: 'conversation.item.created', client_event_id: write.event.event_id });
      }
      first.emit('close', { code: 1006, reason: '' });
      await settleHostedVoiceEvents();
      if (stage === 'written') {
        const write = pictureWrites[0]!;
        emit(write.socket, { type: 'conversation.item.created', client_event_id: write.event.event_id });
      }
      preparing = false;
      preparation.resolve();
      await settleHostedVoiceEvents();
      await vi.waitFor(() => expect(XaiVoiceWebSocket.instances.length).toBeGreaterThan(1));
      const replacement = XaiVoiceWebSocket.instances.at(-1)!;
      await vi.waitFor(() => expect(pictureWrites.some(write => write.socket === replacement)).toBe(true));
      const replacementWrite = pictureWrites.find(write => write.socket === replacement);
      expect(replacementWrite).toBeDefined();
      emit(replacement, {
        type: 'conversation.item.created', client_event_id: replacementWrite!.event.event_id,
      });
      await vi.waitFor(() => expect(XaiVoiceWebSocket.instances.flatMap(socket => socket.sent.map(frame => JSON.parse(frame)))
        .filter(event => event.type === 'response.create')).toHaveLength(1));
      const events = replacement.sent.map(frame => JSON.parse(frame));
      const pictures = events.filter(event => event.item?.content?.some((part: { type: string }) => part.type === 'input_image'));
      expect(pictures).toHaveLength(1);
      expect(events.findIndex(event => event.item?.content?.some((part: { type: string }) => part.type === 'input_image')))
        .toBeLessThan(events.findIndex(event => event.type === 'response.create'));
      emit(replacement, { type: 'response.created', event_id: 'answer-created', response: { id: 'answer', status: 'in_progress' } });
      emit(replacement, { type: 'response.done', event_id: 'answer-done', response: { id: 'answer', status: 'completed', output: [] } });
      await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));
      prepare.mockRestore();
    } finally {
      stopAnnotation?.();
      stopControl?.();
      surface.abort();
      const lifecycle = getVoiceSessionLifecycleController();
      await screen.unmount();
      await lifecycle?.dispose();
      setVoiceSessionLifecycleController(null);
      capture.mockRestore();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

});
