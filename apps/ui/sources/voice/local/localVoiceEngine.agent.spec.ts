import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { afterAll } from 'vitest';
import { localVoiceHomeId, warmLocalVoiceEngineHarnessGraph } from './localVoiceEngine.testHarness';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { DEFAULT_TEXTUAL_ECHO_GUARD } from '@/voice/runtime/echo/textualEchoGuard';
import { createDeferred, createSessionFixture, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { t } from '@/text';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';

import {
    nativeMicRequestPermissionsAsync,
    emitSpeechRecEvent,
    expoSpeechSpeak,
    flushMicrotasks,
    getStorage,
    createVoiceConversationSessionFixture,
    loadLocalVoiceEngineWithCompatState,
    installLocalVoiceAccountHarness,
    applyLocalVoiceSessionAgentState,
    setLocalVoiceHttpResponder,
    registerLocalVoiceEngineHarnessHooks,
    sessionRpcWithServerScope,
    speechRecStart,
    speechRecStop,
    audioSessionRelease,
    machineRpcWithServerScope,
    localVoicePendingEnqueue,
    publishLocalVoiceAssistantMessage,
    publishLocalVoiceSubmittedUserMessage,
    publishLocalVoiceSocketUpdate,
    publishLocalVoiceTranscriptMessage,
    localVoiceSpeechTranscription,
    setRecorderUri,
    localVoiceSpeechOutputBoundary,
    localVoiceRouteState,
    switchLocalVoiceAccount,
    readLocalVoiceMachinePrerequisites,
    routerNavigate,
    localVoiceMetadataHttpObserver,
    waitForLocalVoiceBoundaryEvent,
    waitForLocalVoiceState,
} from './localVoiceEngine.testHarness';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionUserActionAnswerRpcParamsV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { DaemonVoiceInferenceModelsWarmResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { parseVoiceToolResultsFollowUp, VOICE_TOOL_RESULTS_JSON_PREFIX } from '@happier-dev/protocol/voice/toolResultsChannel';
import { type VoiceAssistantAction } from '@happier-dev/protocol/voice/actions';
import { ExecutionRunEnsureOrStartRequestSchema, ExecutionRunEnsureOrStartResponseSchema, ExecutionRunActionResponseSchema, ExecutionRunListResponseSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/index';
import { ExecutionRunTurnStreamReadRequestSchema, ExecutionRunTurnStreamReadResponseSchema, ExecutionRunTurnStreamStartRequestSchema } from '@happier-dev/protocol/execution/runs/streaming';
import { VoiceAssistantActionSchema } from '@happier-dev/protocol/voice/actions';
import type { CurrentUiContextMountedEnrichment } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { CurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import {
    attachVoiceAgentActionEffectId,
} from '@/voice/agent/types';

type SessionRequest = Parameters<typeof sessionRpcWithServerScope>[0];
type VoiceRunStartAck = ReturnType<typeof ExecutionRunEnsureOrStartResponseSchema.parse>;
const ensureAgentRpc = vi.fn<(request: SessionRequest) => Promise<unknown>>();
const startTurnRpc = vi.fn<(request: SessionRequest) => Promise<unknown>>();
const readTurnRpc = vi.fn<(request: SessionRequest) => Promise<unknown>>();
const cancelTurnRpc = vi.fn<(request: SessionRequest) => Promise<unknown>>();
const welcomeActionRpc = vi.fn<(request: SessionRequest) => Promise<unknown>>();

// The genuine Socket responder receives full wire requests. No private client
// methods, streaming parser, run cache, acceptance or lifecycle owner is replaced.
function configureSessionRpcObservers() {
  const incumbent = sessionRpcWithServerScope.getMockImplementation();
  if (!incumbent) throw new Error('Missing local Voice Socket RPC boundary');
  for (const responder of [ensureAgentRpc, startTurnRpc, readTurnRpc, cancelTurnRpc, welcomeActionRpc]) {
    responder.mockReset();
    responder.mockImplementation(incumbent);
  }
  ensureAgentRpc.mockResolvedValue(undefined);
  sessionRpcWithServerScope.mockImplementation(async request => {
    if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
      || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) {
      const override = await ensureAgentRpc(request);
      if (override !== undefined) {
        const response = ExecutionRunEnsureOrStartResponseSchema.parse(override);
        // A daemon refusal precedes run creation; do not secretly create a
        // retained run beneath an externally supplied negative wire reply.
        if (!response.ok) return { ...response,
          details: withExecutionRunStartFailureDetails(response.details, 'noRunCreated') };
      }
      const admitted = await incumbent(request);
      return override === undefined ? admitted : ExecutionRunEnsureOrStartResponseSchema.parse({
        ...ExecutionRunEnsureOrStartResponseSchema.parse(admitted),
        ...ExecutionRunEnsureOrStartResponseSchema.parse(override),
      });
    }
    if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
      || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) return startTurnRpc(request);
    if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) return readTurnRpc(request);
    if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL) return cancelTurnRpc(request);
    if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION) return welcomeActionRpc(request);
    return incumbent(request);
  });
}

function holdNextAgentStartAtDaemon() {
    const reached = createDeferred<void>();
    const reply = createDeferred<unknown>();
    ensureAgentRpc.mockImplementationOnce(() => {
        reached.resolve();
        return reply.promise;
    });
    return { reached: reached.promise, reply };
}

function createTurnReadReply(reply: { assistantText: string; actions?: readonly VoiceAssistantAction[]; streamId?: string }) {
  return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId: reply.streamId ?? 'stream-1',
    events: [{ t: 'done', assistantText: reply.assistantText,
      actions: reply.actions?.map(action => VoiceAssistantActionSchema.parse(action)) ?? [] }], nextCursor: 1, done: true });
}

type MachineRequest = Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')['machineRpcWithServerScope']>[0];

function readWarmRequests(): MachineRequest[] {
    return machineRpcWithServerScope.mock.calls
        .map(([request]) => request as MachineRequest)
        .filter(request => request.method === RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM);
}

function configureWarmTransport(reply: (request: MachineRequest) => Promise<unknown>) {
    const incumbent = machineRpcWithServerScope.getMockImplementation();
    machineRpcWithServerScope.mockImplementation((request: MachineRequest) => {
        if (request.method === RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM) return reply(request);
        if (!incumbent) throw new Error('Missing local Voice machine RPC fixture');
        return incumbent(request);
    });
}

type VoiceAgentTurnStreamReadResult = ReturnType<typeof ExecutionRunTurnStreamReadResponseSchema.parse>;

let localVoiceEngine: Awaited<ReturnType<typeof loadLocalVoiceEngineWithCompatState>>;
let useVoiceTargetStore: typeof import('@/voice/runtime/voiceTargetStore').useVoiceTargetStore;

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());
// These are the mounted AppShell owners used by the application. Warm their
// graph during collection; test leaves publish only their authored UI content.
const [
    { InjectedAuthProvider },
    { MainAppTabStateProvider },
    { AppPaneProvider },
    { CurrentUiContextProvider, usePublishCurrentUiContext },
    { PluginSurfaceFocusEligibilityProvider },
    { CurrentUiContextActionHost, useCurrentUiContextVoiceToolPort },
    { TokenStorage },
    { getActiveServerSnapshot },
    { voiceAgentSessions },
] = await Promise.all([
    import('@/auth/context/AuthContext'),
    import('@/components/navigation/mobile/chrome/MainAppTabStateProvider'),
    import('@/components/appShell/panes/AppPaneProvider'),
    import('@/components/appShell/currentUiContext/CurrentUiContextProvider'),
    import('@/components/ui/presentation/PluginSurfaceFocusEligibility'),
    import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort'),
    import('@/auth/storage/tokenStorage'),
    import('@/sync/domains/server/serverRuntime'),
    import('@/voice/agent/voiceAgentSessions'),
]);
const { storage: { getState: storageState } } = await import('@/sync/domains/state/storage');
const mountedUiScreens = new Set<Awaited<ReturnType<typeof renderScreen>>>();

/** The conversation's own message rows, as its page draws them. */
async function mountConversationRows(conversationSessionId: string) {
    const [{ AppSessionTranscriptSourceProvider }, { ChatListMessageRow }, { useSessionTranscriptSource }] = await Promise.all([
        import('@/components/sessions/transcript/source/appSessionTranscriptSource'),
        import('@/components/sessions/transcript/ChatListRows'),
        import('@/components/sessions/transcript/source/SessionTranscriptSourceContext'),
    ]);
    const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
    function Rows() {
        const source = useSessionTranscriptSource();
        const interaction = source.useInteraction();
        return source.useMessageIdsOldestFirst().map(messageId => React.createElement(ChatListMessageRow, {
            key: messageId, messageId, sessionId: conversationSessionId, metadata: null, activeThinkingMessageId: null, interaction,
            messagePins: [], onToggleMessagePin: () => {}, resolveThinkingExpanded: () => false, setThinkingExpanded: () => {},
        }));
    }
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials, children:
        React.createElement(AppSessionTranscriptSourceProvider, { sessionId: conversationSessionId, children: React.createElement(Rows) }) }));
    mountedUiScreens.add(screen);
    return {
        /** The quiet line under the message with this text. */
        line(text: string) {
            const messages = Object.values(storageState().sessionMessages[conversationSessionId]?.messagesById ?? {});
            const message = messages.find(entry => entry.kind === 'agent-text' && entry.text === text);
            if (!message) throw new Error(`No stored answer: ${text}`);
            return screen.findByTestId(`transcript-message-timestamp:${message.id}`)?.props.children;
        },
    };
}

async function mountCurrentUi(enrichment: CurrentUiContextMountedEnrichment, sessionId?: string) {
    localVoiceRouteState.pathname = sessionId ? `/session/${sessionId}` : '/settings/voice';
    localVoiceRouteState.segments = sessionId ? ['(app)', 'session', '[id]'] : ['(app)', 'settings', 'voice'];
    if (sessionId) localVoiceRouteState.params = { id: sessionId };
    const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
    if (!credentials) throw new Error('Mounted AppShell requires restored Account credentials');
    const mountedPort: { current: CurrentUiContextVoiceToolPort | null } = { current: null };
    function Publication(props: { enrichment: CurrentUiContextMountedEnrichment }) {
        usePublishCurrentUiContext(props.enrichment);
        mountedPort.current = useCurrentUiContextVoiceToolPort();
        return null;
    }
    const tree = (next: CurrentUiContextMountedEnrichment, auth = credentials) => {
        const publication = React.createElement(Publication, { enrichment: next });
        const focused = React.createElement(PluginSurfaceFocusEligibilityProvider, {
            active: true, currentUiContextActive: true, children: publication,
        });
        const children = sessionId
            ? React.createElement(React.Fragment, null, React.createElement(CurrentUiContextActionHost), focused)
            : focused;
        const context = React.createElement(CurrentUiContextProvider, { children });
        const panes = React.createElement(AppPaneProvider, { children: context });
        const tabs = React.createElement(MainAppTabStateProvider, { children: panes });
        return React.createElement(InjectedAuthProvider, { credentials: auth, children: tabs });
    };
    const screen = await renderScreen(tree(enrichment));
    mountedUiScreens.add(screen);
    const admittedPort = mountedPort.current;
    if (!admittedPort) throw new Error('Actual mounted Current UI port unavailable');
    return {
        port: admittedPort,
        update: (next: CurrentUiContextMountedEnrichment) => screen.update(tree(next)),
        async switchAccount(accountId: string, next: CurrentUiContextMountedEnrichment) {
            await switchLocalVoiceAccount(accountId);
            const nextCredentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
            if (!nextCredentials) throw new Error('Switched AppShell credentials unavailable');
            await screen.update(tree(next, nextCredentials));
        },
        async unmount() { await screen.unmount(); mountedUiScreens.delete(screen); },
    };
}

describe('local voice engine agent behavior', () => {
    registerLocalVoiceEngineHarnessHooks({ alternateMachineId: 'machine-2' });

    it.each<{ kind: 'question' | 'permission'; bargeInEnabled: boolean; started: boolean; typedTurn?: boolean }>([
        { kind: 'question', bargeInEnabled: false, started: true },
        { kind: 'question', bargeInEnabled: true, started: true },
        { kind: 'question', bargeInEnabled: false, started: false },
        { kind: 'question', bargeInEnabled: true, started: false },
        { kind: 'permission', bargeInEnabled: false, started: true },
        { kind: 'permission', bargeInEnabled: true, started: true },
        { kind: 'permission', bargeInEnabled: false, started: false },
        { kind: 'permission', bargeInEnabled: true, started: false },
        { kind: 'question', bargeInEnabled: false, started: true, typedTurn: true },
    ])('accepts another spoken turn after the $kind card settles (barge-in: $bargeInEnabled, audio started: $started, typed turn: $typedTurn)', async ({
        kind, bargeInEnabled, started, typedTurn,
    }) => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        const storage = await getStorage();
        const { settings } = storage.getState();
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        const sessionId = 's1';
        const target = { serverId: localVoiceHomeId, sessionId };
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: target.serverId, active: true, activeAt: Date.now(), metadataLayoutVersion: 1,
            ownerMetadataView: { host: 'test', flavor: 'claude', machineId: 'machine-1', path: '/project' },
        })]);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', spokenReplies: 'always', canApproveRequests: true,
            welcome: { ...voice.welcome, enabled: false },
            privacy: { ...voice.privacy, sharePermissionRequests: true },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled },
            } } },
        } } });
        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
        const playback = createDeferred<() => void>();
        onTestFinished(async () => {
            await lifecycle.dispose();
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
        });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        await lifecycle.toggle(target);
        await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', canCommitInput: true }));
        const micStarts = speechRecStart.mock.calls.length;
        const micStops = speechRecStop.mock.calls.length;

        const requestId = 'pending-card';
        const question = 'Which revision should the Agent use?';
        const request = kind === 'question'
            ? { kind: 'user_action' as const, tool: 'AskUserQuestion',
                arguments: { questions: [{ question, options: [{ label: 'Blue' }, { label: 'Red' }] }] }, createdAt: Date.now() }
            : { kind: 'permission' as const, tool: 'Write', arguments: { file_path: '/tmp/pending-card' }, createdAt: Date.now() };
        const publishRequest = async (answered: boolean) => {
            const session = storage.getState().sessions[sessionId]!;
            await applyLocalVoiceSessionAgentState({
                ...session, active: true, agentStateVersion: (session.agentStateVersion ?? 0) + 1,
                updatedAt: Math.max(Date.now(), session.updatedAt + 1),
                agentState: answered
                    ? { requests: {}, completedRequests: { [requestId]: { ...request, status: 'approved', completedAt: Date.now() } } }
                    : { requests: { [requestId]: request } },
            });
        };
        const incumbent = sessionRpcWithServerScope.getMockImplementation()!;
        sessionRpcWithServerScope.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.SESSION_USER_ACTION_ANSWER
                && request.method !== RPC_METHODS.SESSION_PERMISSION_RESPOND) return incumbent(request);
            await publishRequest(true);
            return { ok: true };
        });
        expoSpeechSpeak.mockImplementationOnce((_text, options) => {
            if (started) options.onStart?.();
            playback.resolve(() => {
                if (!started) options.onStart?.();
                options.onDone?.();
            });
        });
        await publishRequest(false);
        const finishPlayback = await playback.promise;
        expect(expoSpeechSpeak).toHaveBeenLastCalledWith(expect.stringContaining(kind === 'question' ? question : 'permission'), expect.anything());
        if (started) expect(lifecycle.getSnapshot().mode).toBe('speaking');
        if (!bargeInEnabled) expect(speechRecStop.mock.calls.length).toBeGreaterThan(micStops);
        const card = createAppSessionTranscriptActions(sessionId, target.serverId);
        if (kind === 'question') await card.answerUserAction({ id: requestId, answers: { [question]: ['Blue'] } });
        else await card.respondToPermission({ id: requestId, approved: true });
        expect(storage.getState().sessions[sessionId]?.agentState?.completedRequests?.[requestId]).toMatchObject({ status: 'approved' });
        const typedReply = createDeferred<void>();
        let typed: Promise<unknown> | undefined;
        if (typedTurn) {
            const { sendLocalVoiceAgentTextTurn } = await import('@/voice/local/localVoiceEngine');
            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-typed' });
            readTurnRpc.mockImplementationOnce(async () => {
                await typedReply.promise;
                return createTurnReadReply({ streamId: 'stream-typed', assistantText: '' });
            });
            typed = sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'Typed words.');
            await vi.waitFor(() => expect(startTurnRpc).toHaveBeenCalled());
        }
        finishPlayback();
        if (typedTurn) {
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(lifecycle.getSnapshot().mode).toBe('thinking');
            expect(speechRecStart.mock.calls.length).toBe(micStarts);
            typedReply.resolve();
            await typed;
        }

        await vi.waitFor(() => {
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', canCommitInput: true });
            if (!bargeInEnabled) expect(speechRecStart.mock.calls.length).toBeGreaterThan(micStarts);
        });
        const transcript = 'Continue the conversation.';
        startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-after-card' });
        readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId: 'stream-after-card', assistantText: '' }));
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
        await lifecycle.commitInput(VOICE_AGENT_GLOBAL_SESSION_ID);
        const { message } = ExecutionRunTurnStreamStartRequestSchema.parse(startTurnRpc.mock.lastCall?.[0].payload);
        expect(message).toContain(transcript);
        expect(message).not.toContain(requestId);
    });

    it.each(['choice', 'repeated choice', 'free text', 'text only', 'during reply', 'during speech', 'stopped before the first sound'] as const)('presents a pending Agent question and settles the Local turn for %s', async kind => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
        const { resolveVoiceContextSessionFromState } = await import('@/voice/context/resolveVoiceContextSession');
        const { listPendingSessionRequests } = await import('@/sync/domains/session/pending/listPendingSessionRequests');
        const storage = await getStorage();
        const { settings } = storage.getState();
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        const sessionId = 's1';
        const target = { serverId: localVoiceHomeId, sessionId };
        const question = kind === 'free text' ? 'What should the garden be called?' : 'Which route should the Agent use?';
        const choices = kind === 'free text' ? [] : [{ label: 'Yes (Recommended)' }, { label: 'No' }];
        const transcript = kind === 'free text' ? 'Ambergarden' : 'The recommended one';
        const requestId = 'pending-question';
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: target.serverId, active: true, activeAt: Date.now(), metadataLayoutVersion: 1,
            ownerMetadataView: { host: 'test', flavor: 'claude', machineId: 'machine-1', path: '/project' },
        })]);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', spokenReplies: kind === 'text only' ? 'off' : 'always',
            welcome: { ...voice.welcome, enabled: false },
            privacy: { ...voice.privacy, sharePermissionRequests: true },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: kind !== 'during speech' },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
        const firstReply = createDeferred<ReturnType<typeof createTurnReadReply>>();
        onTestFinished(async () => {
            firstReply.resolve(createTurnReadReply({ assistantText: '' }));
            await lifecycle.dispose();
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
        });
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const heard = () => expoSpeechSpeak.mock.calls.map(([text]) => text).join(' ');
        const say = async (text: string) => {
            await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: text, confidence: 0.9 }] });
            return lifecycle.commitInput(control);
        };
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const heardQuestions: string[] = [];
        const firstQuestionQueued = createDeferred<void>();
        expoSpeechSpeak.mockImplementation((text, options) => {
            if (text.includes(question)) {
                if (kind === 'stopped before the first sound' && expoSpeechSpeak.mock.calls.filter(([line]) => line.includes(question)).length === 1) {
                    firstQuestionQueued.resolve();
                    return;
                }
                heardQuestions.push(text);
            }
            options.onStart?.();
            options.onDone?.();
        });
        await lifecycle.toggle(target);

        startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
        readTurnRpc.mockImplementationOnce(() => firstReply.promise);
        const stoppedBeforeQuestion = speechRecStop.mock.calls.length;
        const unrelatedWords = 'How many machines do I have?';
        const firstWords = kind === 'repeated choice' ? transcript : kind === 'during reply' || kind === 'during speech'
            ? unrelatedWords : 'Ask the Agent to work on the garden.';
        if (kind === 'during speech') {
            emitSpeechRecEvent('result', { isFinal: false, results: [{ transcript: 'How many machines', confidence: 0.9 }] });
        }
        let asking = kind === 'during speech' ? undefined : say(firstWords);
        if (asking) await vi.waitFor(() => expect(readTurnRpc).toHaveBeenCalled());
        const binding = voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control });
        expect(binding).toMatchObject({
            transcriptMode: 'native_session', targetSessionAddress: target,
        });
        const session = storage.getState().sessions[sessionId]!;
        await applyLocalVoiceSessionAgentState({
            ...session, active: true, agentStateVersion: (session.agentStateVersion ?? 0) + 1,
            updatedAt: Math.max(Date.now(), session.updatedAt + 1),
            agentState: { requests: { [requestId]: {
                kind: 'user_action', tool: 'AskUserQuestion',
                arguments: { questions: [{ question, options: choices }] }, createdAt: Date.now(),
            } } },
        });
        expect(listPendingSessionRequests(resolveVoiceContextSessionFromState(target, storage.getState())!, [])).toContainEqual(
            expect.objectContaining({ id: requestId, kind: 'user_action', tool: 'AskUserQuestion',
                arguments: { questions: [{ question, options: choices }] } }),
        );
        if (kind === 'during speech') {
            // Sync has delivered the question, but the person's partial still owns the microphone.
            expect(speechRecStop).toHaveBeenCalledTimes(stoppedBeforeQuestion);
            expect(heard()).not.toContain(question);
            asking = say(firstWords);
            await vi.waitFor(() => expect(readTurnRpc).toHaveBeenCalled());
        }
        const answer = kind === 'free text' ? { question, values: [], freeText: transcript } : { question, values: [choices[0]!.label] };
        const sessionAnswer = vi.fn(async (request: SessionRequest) => {
            const payload = SessionUserActionAnswerRpcParamsV1Schema.parse(request.payload);
            const current = storage.getState().sessions[sessionId]!;
            const pending = current.agentState!.requests![requestId]!;
            await applyLocalVoiceSessionAgentState({
                ...current, agentStateVersion: (current.agentStateVersion ?? 0) + 1,
                updatedAt: Math.max(Date.now(), current.updatedAt + 1),
                agentState: { ...current.agentState, requests: {}, completedRequests: {
                    [requestId]: { ...pending, status: 'approved', completedAt: Date.now() },
                } },
            });
            return payload;
        });
        const incumbent = sessionRpcWithServerScope.getMockImplementation()!;
        sessionRpcWithServerScope.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.SESSION_USER_ACTION_ANSWER) return incumbent(request);
            await sessionAnswer(request);
            return { ok: true };
        });
        const answerTool = { t: 'answerUserActionRequest', args: { sessionId, requestId, answers: [answer] } };
        const refused = createDeferred<unknown>();
        if (kind === 'repeated choice') {
            startTurnRpc.mockImplementationOnce(async ({ payload }) => {
                refused.resolve(parseVoiceToolResultsFollowUp(ExecutionRunTurnStreamStartRequestSchema.parse(payload).message));
                readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId: 'stream-refusal', assistantText: '' }));
                return { streamId: 'stream-refusal' };
            });
        }
        const unrelatedReply = 'You have two machines.';
        firstReply.resolve(createTurnReadReply({
            assistantText: kind === 'during reply' || kind === 'during speech' ? unrelatedReply : '',
            actions: kind === 'repeated choice' ? [answerTool] : [],
        }));
        await asking;
        if (kind === 'stopped before the first sound') {
            await firstQuestionQueued.promise;
            expect(heardQuestions).toEqual([]);
            await lifecycle.interrupt(control);
            await vi.waitFor(() => expect(heardQuestions).toEqual([
                expect.stringContaining(question),
            ]));
        }
        if (kind === 'text only') {
            const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
            await vi.waitFor(() => expect(readStoredSessionMessages(storage.getState(), binding!.conversationSessionId)
                .some(message => message.kind === 'agent-text' && message.text.includes(question))).toBe(true));
        } else {
            await vi.waitFor(() => expect(heard()).toContain(question));
            if (choices.length) expect(heard()).toContain(`${question} ${choices[0]!.label}. ${choices[1]!.label}.`);
        }
        if (kind === 'during reply' || kind === 'during speech') {
            expect(heard().split(unrelatedReply)).toHaveLength(2);
            expect(heard().split(question)).toHaveLength(2);
            expect(heard().indexOf(unrelatedReply)).toBeLessThan(heard().indexOf(question));
        }
        if (kind === 'repeated choice') {
            await expect(refused.promise).resolves.toMatchObject({ toolResults: [{
                t: 'answerUserActionRequest', result: { errorCode: 'spoken_decision_required', details: {
                    nextStep: expect.stringContaining(question),
                } },
            }] });
            expect(sessionAnswer).not.toHaveBeenCalled();
        }
        const modelMessage = createDeferred<string>();
        startTurnRpc.mockImplementationOnce(async ({ payload }) => {
            const { message } = ExecutionRunTurnStreamStartRequestSchema.parse(payload);
            modelMessage.resolve(message);
            const sessionIdFromContext = /<session_id>([^<]+)<\/session_id>/.exec(message)?.[1];
            const requestIdFromContext = /<request_id>([^<]+)<\/request_id>/.exec(message)?.[1];
            const actions = sessionIdFromContext && requestIdFromContext
                ? [{ t: 'answerUserActionRequest', args: {
                    sessionId: sessionIdFromContext, requestId: requestIdFromContext, answers: [answer],
                } }]
                : [];
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId: 'stream-answer', assistantText: '', actions }));
            return { streamId: 'stream-answer' };
        });
        startTurnRpc.mockImplementationOnce(async () => {
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId: 'stream-confirmation', assistantText: '' }));
            return { streamId: 'stream-confirmation' };
        });
        await say(transcript);
        expect(await modelMessage.promise).toContain(transcript);
        expect(await modelMessage.promise).toContain(requestId);
        expect(sessionAnswer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId }));
        if (kind === 'text only') expect(expoSpeechSpeak).not.toHaveBeenCalled();
        await expect(sessionAnswer.mock.results[0]?.value).resolves.toMatchObject({
            id: requestId, answers: { [question]: answer.values },
            ...(kind === 'free text' ? { answerDetails: { [question]: { freeText: transcript } } } : {}),
        });
    });

    beforeEach(async () => {
        configureSessionRpcObservers();
        configureWarmTransport(async () => DaemonVoiceInferenceModelsWarmResponseSchema.parse({ ok: true, models: [] }));
        ({ useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore'));
        localVoiceEngine = await loadLocalVoiceEngineWithCompatState();
    }, 180_000);

    afterEach(async () => {
        for (const screen of mountedUiScreens) await screen.unmount();
        mountedUiScreens.clear();
        await localVoiceEngine.stopLocalVoiceSession();
        await localVoiceEngine.stopLocalVoiceAgent('s1');
        await localVoiceEngine.stopLocalVoiceAgent(VOICE_AGENT_GLOBAL_SESSION_ID);

        const [
            { voiceConversationRuntimeMachine },
            { resetVoiceSessionRuntimeStateForTests },
            { voiceSessionBindingStore },
        ] = await Promise.all([
            import('@/voice/runtime/machine/VoiceConversationRuntimeMachine'),
            import('@/voice/session/voiceSessionStore'),
            import('@/voice/binding/voiceConversationBindingStore'),
        ]);
        voiceConversationRuntimeMachine.reset();
        await resetVoiceSessionRuntimeStateForTests();

        for (const binding of voiceSessionBindingStore.getState().list()) {
            voiceSessionBindingStore.getState().unbind(binding.conversationSessionId);
        }
        voiceSessionBindingStore.getState().replacePersistedBindings([]);

        const targetState = useVoiceTargetStore.getState();
        targetState.setScope('global');
        targetState.setPrimaryActionSessionAddress(null);
        targetState.setVoiceLiveContextSessionAddresses([]);
        targetState.setLastFocusedSessionAddress(null);
        vi.restoreAllMocks();
    });









    it('starts the admitted agent while microphone permission is still pending', async () => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent',
                stt: { ...config.stt, provider: 'happier.voice.openai-compat/stt' },
                tts: { ...config.tts, autoSpeakReplies: false },
            } } },
        } } });
        const entered = createDeferred<void>();
        const permission = createDeferred<{ granted: boolean; canAskAgain: boolean }>();
        nativeMicRequestPermissionsAsync.mockImplementation(() => { entered.resolve(); return permission.promise; });
        const starting = localVoiceEngine.toggleLocalVoiceTurn('s1');
        try {
            await entered.promise;
            await vi.waitFor(() => expect(ensureAgentRpc).toHaveBeenCalledTimes(1));
        } finally {
            permission.resolve({ granted: true, canAskAgain: true });
            await starting;
        }
    });

    it('keeps the selected daemon owner retryable when its execution run is unsupported', async () => {
        const storage = await getStorage();
        const readyMachine = {
            ...storage.getState().machines['machine-1'],
            active: true,
            activeAt: Date.now(),
        };
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'session-model', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
            machines: {
                ...storage.getState().machines,
                'machine-1': readyMachine,
            },
            machineListByServerId: {
                ...storage.getState().machineListByServerId,
                [localVoiceHomeId]: [readyMachine],
            },
        });

        const unsupported = ExecutionRunEnsureOrStartResponseSchema.parse({
            ok: false, error: 'unsupported', errorCode: 'VOICE_AGENT_UNSUPPORTED',
        });
        ensureAgentRpc.mockResolvedValue(unsupported);
        const prewarm = holdNextAgentStartAtDaemon();

        const { toggleLocalVoiceTurn, getLocalVoiceState } = localVoiceEngine;
        const beforeCapture = await readLocalVoiceMachinePrerequisites();
        try {
            await toggleLocalVoiceTurn('s1');
            await prewarm.reached;
            // Join the real initializer while its daemon reply is held, then
            // observe the explicit Start refusal before the person retries.
            const settlement = expect(voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID))
                .rejects.toMatchObject({ rpcErrorCode: 'VOICE_AGENT_UNSUPPORTED' });
            prewarm.reply.resolve(unsupported);
            await settlement;
        } finally {
            prewarm.reply.resolve(unsupported);
        }
        await waitForLocalVoiceState(state => state.status === 'idle' && state.error === 'VOICE_AGENT_UNSUPPORTED');
        const afterCapture = await readLocalVoiceMachinePrerequisites();
        await toggleLocalVoiceTurn('s1');
        await waitForLocalVoiceState(state => state.status === 'idle' && state.error === 'VOICE_AGENT_UNSUPPORTED');

        expect(ensureAgentRpc, JSON.stringify({ beforeCapture, afterCapture,
            afterRetry: await readLocalVoiceMachinePrerequisites(), runtime: getLocalVoiceState(),
        })).toHaveBeenCalledTimes(2);
        // Start admission fails before any spoken input is transcribed.
        expect(localVoiceSpeechTranscription).not.toHaveBeenCalled();
        expect(localVoicePendingEnqueue.mock.calls.filter(([request]) => request.sessionId === 's1')).toEqual([]);
        expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).conversationMode).toBe('agent');
        expect(getLocalVoiceState()).toMatchObject({
            status: 'idle',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            error: 'VOICE_AGENT_UNSUPPORTED',
        });
    });

    it('recreates daemon agent handle when daemon reports VOICE_AGENT_NOT_FOUND', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        ensureAgentRpc
            .mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true })
            .mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });
        startTurnRpc.mockRejectedValueOnce(Object.assign(new Error('not found'), { rpcErrorCode: 'VOICE_AGENT_NOT_FOUND' }));
        readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: 'Recovered reply' }));

        localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');

        const { toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        await toggleLocalVoiceTurn('s1');

        expect(ensureAgentRpc).toHaveBeenCalledTimes(2);
        expect(startTurnRpc).toHaveBeenCalledTimes(2);
        expect(readTurnRpc).toHaveBeenCalledTimes(1);
    });

    it('delivers automatic bounded current UI metadata through the active local agent attempt only', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    privacy: {
                        ...storage.getState().settings.voice.privacy,
                        currentUiContextMode: 'automatic',
                    },
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                                prewarmOnConnect: true,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: false,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        const agentStart = {
            resolve: null as ((value: VoiceRunStartAck) => void) | null,
        };
        ensureAgentRpc.mockImplementationOnce(
            () => new Promise<VoiceRunStartAck>((resolve) => {
                agentStart.resolve = resolve;
            }),
        );
        const currentUi = await mountCurrentUi({
            entity: { kind: 'issue', label: 'PRIVATE_ENTITY_SENTINEL' },
            detail: { secret: 'PRIVATE_DETAIL_SENTINEL' },
            commands: [],
        });
        const authoredNavigation = currentUi.port.readCurrentUiContext()?.navigation;
        expect(authoredNavigation).toMatchObject({ area: 'settings', screen: 'settings/voice' });
        expect(authoredNavigation?.title).toBeTruthy();

        const setCurrentUiContextMode = (mode: 'automatic' | 'on_demand' | 'off') => {
            const state = storage.getState();
            storage.__setState({
                settings: {
                    ...state.settings,
                    voice: {
                        ...state.settings.voice,
                        privacy: {
                            ...state.settings.voice.privacy,
                            currentUiContextMode: mode,
                        },
                    },
                },
            });
        };
        const readLastProviderUserText = () => String(
            (startTurnRpc.mock.calls.at(-1)?.[0]?.payload as { message?: unknown } | undefined)?.message ?? '',
        );

        const { voiceSessionBindingManager } = await import('@/voice/binding/voiceConversationBindingRuntime');
        await expect(voiceSessionBindingManager.ensureBound({
            adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            requestedTargetSessionId: null,
        })).resolves.toMatchObject({
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: 'voice-home-session',
        });

        const toggle = localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID, currentUi.port);
        await waitForLocalVoiceBoundaryEvent('agent-start');
        await toggle;
        expect(startTurnRpc).not.toHaveBeenCalled();

        const resolveAgentStart = agentStart.resolve;
        if (!resolveAgentStart) throw new Error('missing local voice agent start resolver');
        resolveAgentStart({ ok: true, runId: 'local-agent-run', created: true });
        await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
        expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID), 'actual local Agent start').toBe(true);

        await localVoiceEngine.sendLocalVoiceAgentTextTurn(
            VOICE_AGENT_GLOBAL_SESSION_ID,
            'What can you see?',
            { localId: 'automatic-current-ui-turn', deliveryCommand: 'interrupt_and_send' },
        );
        const automaticProviderText = readLastProviderUserText();
        expect(automaticProviderText).toContain('CURRENT UI CONTEXT');
        expect(automaticProviderText).toContain('"area":"settings"');
        expect(automaticProviderText).toContain('"screen":"settings/voice"');
        expect(automaticProviderText).toContain(authoredNavigation!.title!);
        expect(automaticProviderText).not.toContain('PRIVATE_ENTITY_SENTINEL');
        expect(automaticProviderText).not.toContain('PRIVATE_DETAIL_SENTINEL');

        // The real mounted owner withdraws its snapshot and publishes retirement.
        await currentUi.unmount();
        expect(currentUi.port.readCurrentUiContext()).toBeNull();
        await localVoiceEngine.sendLocalVoiceAgentTextTurn(
            VOICE_AGENT_GLOBAL_SESSION_ID,
            'Has the screen retired?',
            { localId: 'automatic-current-ui-retirement', deliveryCommand: 'interrupt_and_send' },
        );
        const retirementProviderText = readLastProviderUserText();
        expect(retirementProviderText).toContain('"state":"unavailable"');
        expect(retirementProviderText.match(/CURRENT UI CONTEXT/g)).toHaveLength(1);
        expect(retirementProviderText).not.toContain('PRIVATE_ENTITY_SENTINEL');
        expect(retirementProviderText).not.toContain('PRIVATE_DETAIL_SENTINEL');

        setCurrentUiContextMode('on_demand');
        await localVoiceEngine.sendLocalVoiceAgentTextTurn(
            VOICE_AGENT_GLOBAL_SESSION_ID,
            'Read only when I ask.',
            { localId: 'on-demand-current-ui-turn', deliveryCommand: 'interrupt_and_send' },
        );
        expect(readLastProviderUserText()).toBe('Read only when I ask.');

        setCurrentUiContextMode('off');
        await localVoiceEngine.sendLocalVoiceAgentTextTurn(
            VOICE_AGENT_GLOBAL_SESSION_ID,
            'No current UI context.',
            { localId: 'off-current-ui-turn', deliveryCommand: 'interrupt_and_send' },
        );
        expect(readLastProviderUserText()).toBe('No current UI context.');

        const pendingNativeAudio = {
            release: null as (() => void) | null,
        };
        audioSessionRelease.mockImplementationOnce(
            () => new Promise<void>((resolve) => {
                pendingNativeAudio.release = resolve;
            }),
        );
        const stop = localVoiceEngine.stopLocalVoiceSession();
        await waitForLocalVoiceBoundaryEvent('audio-release');
        expect(currentUi.port.readCurrentUiContext()).toBeNull();
        const releasePendingNativeAudio = pendingNativeAudio.release;
        if (!releasePendingNativeAudio) throw new Error('missing pending native audio release');
        releasePendingNativeAudio();
        await stop;
        const providerCallsAfterStop = readTurnRpc.mock.calls.length;
        setCurrentUiContextMode('automatic');
        expect(readTurnRpc).toHaveBeenCalledTimes(providerCallsAfterStop);

        const retiringAgentStart = {
            resolve: null as ((value: VoiceRunStartAck) => void) | null,
        };
        ensureAgentRpc.mockImplementationOnce(
            () => new Promise<VoiceRunStartAck>((resolve) => {
                retiringAgentStart.resolve = resolve;
            }),
        );
        const retiringCurrentUi = await mountCurrentUi({ detail: { secret: 'LATE_START_CONTEXT_SENTINEL' } });
        const retiringToggle = localVoiceEngine.toggleLocalVoiceTurn(
            VOICE_AGENT_GLOBAL_SESSION_ID,
            retiringCurrentUi.port,
        );
        await waitForLocalVoiceBoundaryEvent('agent-start', 2);
        await retiringToggle;
        const retiringAgentSettled = voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID)
            .then(() => undefined, () => undefined);
        const providerCallsBeforeRetiringStart = startTurnRpc.mock.calls.length;

        const retiringNativeAudio = {
            release: null as (() => void) | null,
        };
        audioSessionRelease.mockImplementationOnce(
            () => new Promise<void>((resolve) => {
                retiringNativeAudio.release = resolve;
            }),
        );
        const retiringStop = localVoiceEngine.stopLocalVoiceSession();
        await waitForLocalVoiceBoundaryEvent('audio-release', 2);
        const resolveRetiringAgentStart = retiringAgentStart.resolve;
        if (!resolveRetiringAgentStart) throw new Error('missing retiring local voice agent start resolver');
        resolveRetiringAgentStart({ ok: true, runId: 'local-agent-run', created: true });
        await retiringAgentSettled;
        await retiringCurrentUi.update({ detail: { secret: 'LATE_START_CONTEXT_SENTINEL' } });
        expect(startTurnRpc).toHaveBeenCalledTimes(providerCallsBeforeRetiringStart);
        const releaseRetiringNativeAudio = retiringNativeAudio.release;
        if (!releaseRetiringNativeAudio) throw new Error('missing retiring native audio release');
        releaseRetiringNativeAudio();
        await retiringStop;
        expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'idle' });
        expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(false);
    });

    it('does not read or invoke Account B after Account A capture retires during transcription', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    executionMachine: { mode: 'fixed', machineId: 'machine-1' },
                    privacy: {
                        ...storage.getState().settings.voice.privacy,
                        currentUiContextMode: 'on_demand',
                    },
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                provider: 'happier.voice.openai-compat/stt',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: false,
                            },
                        } },
                    },
                },
            },
        });
        // This keeper deliberately holds recorded-provider transcription.
        // Provider URL/consent are already authored in the canonical root
        // provider config; an obsolete inline URL is not an STT selection.
        expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).stt.provider)
            .toBe('happier.voice.openai-compat/stt');

        const invokedAccounts: string[] = [];
        const uiForAccount = (accountId: string): CurrentUiContextMountedEnrichment => ({
            entity: { kind: 'issue', label: `${accountId}_CURRENT_UI_SENTINEL` },
            commands: [{ title: `${accountId} visible command`, command: { kind: 'hostLocal',
                invoke: () => { invokedAccounts.push(accountId); return { ok: true }; },
            } }],
        });
        const currentUi = await mountCurrentUi(uiForAccount('account-a'));

        let resolveTranscription!: (value: string) => void;
        let markTranscriptionStarted!: () => void;
        const transcriptionStarted = new Promise<void>(resolve => { markTranscriptionStarted = resolve; });
        localVoiceSpeechTranscription.mockImplementationOnce(() => (
            new Promise<string>((resolve) => {
                resolveTranscription = resolve;
                markTranscriptionStarted();
            })
        ));
        ensureAgentRpc.mockResolvedValue({ ok: true, runId: 'local-agent-run', created: true });
        await act(async () => { await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID, currentUi.port); });
        expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'recording' });
        let pendingTurn!: Promise<void>;
        await act(async () => { pendingTurn = localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID); });
        // Await the genuine held daemon acknowledgement admission. The outer
        // case budget owns this composed operation, not a one-second observer.
        await transcriptionStarted;
        const daemonTurnsBeforeEnd = readTurnRpc.mock.calls.length;
        const providerTurnsBeforeEnd = startTurnRpc.mock.calls.length;

        // VoiceSessionRuntime invokes this exact local stop when Account A's
        // active-scope lifetime retires. The raw AppShell port then follows the
        // next render and would otherwise expose Account B after transcription.
        await act(async () => { await localVoiceEngine.stopLocalVoiceSession(); });
        await currentUi.switchAccount('account-b', uiForAccount('account-b'));
        const accountBSnapshot = currentUi.port.readCurrentUiContext();
        expect(accountBSnapshot?.entity?.label).toBe('account-b_CURRENT_UI_SENTINEL');
        const accountBCommand = accountBSnapshot?.commands.find(command => command.title === 'account-b visible command');
        if (!accountBCommand) throw new Error('Mounted Account B command unavailable');
        readTurnRpc.mockResolvedValueOnce(createTurnReadReply({
            assistantText: 'Checking the current interface.',
            actions: [{ t: 'readCurrentUiContext', args: {} }, attachVoiceAgentActionEffectId({
                t: 'invokeCurrentUiCommand', args: { commandId: accountBCommand.id },
            }, 'account-retired-current-ui-effect')],
        }));
        resolveTranscription('What is on the screen now?');
        await pendingTurn;

        expect(readTurnRpc).toHaveBeenCalledTimes(daemonTurnsBeforeEnd);
        expect(startTurnRpc).toHaveBeenCalledTimes(providerTurnsBeforeEnd);
        expect(invokedAccounts).toEqual([]);
        // Positive control: B's real mounted command is reachable now, but the
        // old captured/transcribing attempt was unable to read or invoke it.
        await act(async () => {
            await expect(currentUi.port.invokeCurrentUiCommand?.({ commandId: accountBCommand.id })).resolves.toMatchObject({ ok: true });
        });
        expect(invokedAccounts).toEqual(['account-b']);
    });

    it('suppresses expected daemon-unavailable prewarm errors while still starting the local recording flow', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                                prewarmOnConnect: true,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: false,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        // fireAndForget reports background failures through console.info.
        const consoleInfoSpy = vi.spyOn(console, 'info');
        const prewarm = holdNextAgentStartAtDaemon();
        const unavailable = Object.assign(new Error('RPC method not available'), {
            rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
        // An unavailable runner gets one exact Resume and Start retry (c3344333283);
        // this runner stays unavailable, so the typed refusal settles the prewarm.
        ensureAgentRpc.mockImplementationOnce(async () => ({
            ok: false, error: unavailable.message, errorCode: unavailable.rpcErrorCode,
        }));

        const { getLocalVoiceState, toggleLocalVoiceTurn } = localVoiceEngine;
        try {
            await toggleLocalVoiceTurn('s1');
            await prewarm.reached;
            const settlement = expect(voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID))
                .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
            prewarm.reply.resolve({ ok: false, error: unavailable.message, errorCode: unavailable.rpcErrorCode });
            await settlement;
        } finally {
            prewarm.reply.resolve(undefined);
        }

        expect(ensureAgentRpc).toHaveBeenCalledTimes(2);
        expect(machineRpcWithServerScope.mock.calls.filter(([request]) => request.method === RPC_METHODS.SPAWN_HAPPY_SESSION
            || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)).toHaveLength(1);
        expect(consoleInfoSpy.mock.calls.filter(([tag]) =>
            tag === '[fireAndForget] localVoiceEngine.startLocalVoiceAgentOnConnect',
        )).toEqual([]);
        expect(getLocalVoiceState().status).toBe('recording');
    });

    it.each([
        { mode: 'immediate', prewarmOnConnect: false },
        { mode: 'immediate', prewarmOnConnect: true },
        { mode: 'on_first_turn', prewarmOnConnect: false },
        { mode: 'on_first_turn', prewarmOnConnect: true },
        { mode: 'off', prewarmOnConnect: false },
        { mode: 'off', prewarmOnConnect: true },
    ] as const)('explicit Start acquires one Run and keeps welcome and readiness work opt-in (mode=$mode, prewarm=$prewarmOnConnect)', async ({ mode, prewarmOnConnect }) => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    welcome: { enabled: mode !== 'off', mode: mode === 'on_first_turn' ? mode : 'immediate', templateId: null },
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                provider: 'happier.voice.openai-compat/stt',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                provider: 'device',
                                autoSpeakReplies: true,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                                prewarmOnConnect,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });
        expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).stt.provider)
            .toBe('happier.voice.openai-compat/stt');

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });
        welcomeActionRpc.mockImplementationOnce(async request => {
            const { buildRealtimeConversationRawRecord } = await import('@/voice/transcript/VoiceTranscriptProjector');
            const { sync } = await import('@/sync/sync');
            await sync.persistSessionTranscriptMessage({ sessionId: request.sessionId,
                localId: 'earlier-native-answer', createdAt: Date.now(), messageRole: 'agent',
                rawRecord: buildRealtimeConversationRawRecord({ id: 'earlier-native-answer',
                    role: 'assistant', text: 'Earlier native answer.' }) });
            return ExecutionRunActionResponseSchema.parse({ ok: true, result: { assistantText: 'Welcome!' } });
        });

        const currentUi = await mountCurrentUi({ commands: [] });
        expect(ensureAgentRpc).not.toHaveBeenCalled();
        expect(startTurnRpc).not.toHaveBeenCalled();
        expect(welcomeActionRpc).not.toHaveBeenCalled();

        const { toggleLocalVoiceTurn } = localVoiceEngine;
        const welcomePlayback = mode === 'immediate'
            ? localVoiceSpeechOutputBoundary.holdNextPlayback('device') : null;
        await act(async () => { await toggleLocalVoiceTurn('s1', currentUi.port); });

        if (mode === 'immediate') {
            await welcomePlayback!.started;
            expect(localVoiceEngine.getLocalVoiceState().status).toBe('speaking');
            welcomePlayback!();
            await vi.waitFor(() => expect(localVoiceEngine.getLocalVoiceState().status).toBe('recording'));
            const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
            const conversationSessionId = welcomeActionRpc.mock.calls[0]?.[0].sessionId;
            expect(conversationSessionId).toBeTypeOf('string');
            const messages = readStoredSessionMessages(storage.getState(), conversationSessionId!);
            expect(messages.filter(message => message.kind === 'agent-text' && message.text === 'Welcome!'))
                .toEqual([expect.objectContaining({ seq: expect.any(Number) })]);
            expect(messages.filter(message => message.kind === 'agent-text' && message.text === 'Earlier native answer.'))
                .toEqual([expect.objectContaining({ seq: expect.any(Number) })]);
        } else {
            await waitForLocalVoiceBoundaryEvent('agent-start');
        }
        await flushMicrotasks();

        expect(ensureAgentRpc).toHaveBeenCalledTimes(1);
        const acquisition = ExecutionRunEnsureOrStartRequestSchema.parse(ensureAgentRpc.mock.calls[0]?.[0].payload);
        // Wave 3: prewarm no longer adds a discarded LLM turn before Start.
        expect(acquisition.start?.bootstrapMode).toBe('none');
        expect(startTurnRpc).not.toHaveBeenCalled();
        expect(welcomeActionRpc).toHaveBeenCalledTimes(mode === 'immediate' ? 1 : 0);
        expect(expoSpeechSpeak).toHaveBeenCalledTimes(mode === 'immediate' ? 1 : 0);

        if (!prewarmOnConnect && mode !== 'immediate') {
            localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');
            await act(async () => { await toggleLocalVoiceTurn('s1'); });
            expect(startTurnRpc).toHaveBeenCalledTimes(1);
            expect(startTurnRpc.mock.calls[0]?.[0].payload).toMatchObject({
                runId: 'local-agent-run',
                message: expect.stringContaining('hello world'),
            });
            expect(ensureAgentRpc).toHaveBeenCalledTimes(1);
        }
    });

    it.each([
        { code: 'usage_limit', recovery: 'review_credentials' },
        { code: 'agent_signed_out', recovery: 'connect_agent' },
        { code: 'execution_run_failed', recovery: 'retry' },
    ])('surfaces a $code refusal from the immediate greeting', async ({ code, recovery }) => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation',
            welcome: { ...voice.welcome, enabled: true, mode: 'immediate' },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent',
                tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
            } } },
        } } });
        welcomeActionRpc.mockResolvedValueOnce(ExecutionRunActionResponseSchema.parse({
            ok: false, errorCode: code, error: code,
        }));
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        await vi.waitFor(() => expect(welcomeActionRpc).toHaveBeenCalled());

        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        await vi.waitFor(() => expect(deriveLocalVoiceSessionSnapshot(
            'local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot(),
        )).toMatchObject({ errorMessage: code, errorRecoveryAction: recovery, canStop: false }));
    });

    it('keeps the first spoken turn in charge when the greeting arrives after early speech', async () => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation',
            welcome: { ...voice.welcome, enabled: true, mode: 'immediate' },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent', handsFree: { ...config.handsFree, enabled: false },
                stt: { ...config.stt, provider: 'device' },
                tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
            } } },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const startup = holdNextAgentStartAtDaemon();
        const replyEntered = createDeferred<void>();
        const reply = createDeferred<ReturnType<typeof createTurnReadReply>>();
        welcomeActionRpc.mockResolvedValueOnce({ ok: true, result: { assistantText: 'A late greeting.' } });
        readTurnRpc.mockImplementationOnce(async () => { replyEntered.resolve(); return await reply.promise; });
        let turn: Promise<void> | undefined;
        try {
            await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
            await startup.reached;
            expect(localVoiceEngine.getLocalVoiceState().status).toBe('recording');
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Please say purple zebra', confidence: 0.9 }] });
            turn = localVoiceEngine.commitLocalVoiceInput(VOICE_AGENT_GLOBAL_SESSION_ID);
            await waitForLocalVoiceState(state => state.status === 'sending');
            startup.reply.resolve(undefined);
            await replyEntered.promise;
            const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
            const conversationSessionId = welcomeActionRpc.mock.calls[0]?.[0].sessionId;
            if (!conversationSessionId) throw new Error('Welcome conversation boundary missing');
            await vi.waitFor(() => expect(readStoredSessionMessages(storage.getState(), conversationSessionId)
                .some(message => message.kind === 'agent-text' && message.text === 'A late greeting.')).toBe(true));
            await flushMicrotasks();

            expect(startTurnRpc.mock.calls[0]?.[0].payload).toMatchObject({
                message: expect.stringContaining('Please say purple zebra'),
            });
            expect(expoSpeechSpeak).not.toHaveBeenCalled();
            expect(localVoiceEngine.getLocalVoiceState().status).toBe('sending');
            reply.resolve(createTurnReadReply({ assistantText: 'Purple zebra.' }));
            await turn;
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Purple zebra.']);
        } finally {
            startup.reply.resolve(undefined);
            reply.resolve(createTurnReadReply({ assistantText: 'Purple zebra.' }));
            await turn;
        }
    }, 180_000);

    it('retains a delayed welcome transcript without replacing newer Say playback', async () => {
        const storage = await getStorage();
        const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...storage.getState().settings.voice, providerId: 'local_conversation',
            welcome: { ...storage.getState().settings.voice.welcome, enabled: true, mode: 'immediate' },
            providers: { ...storage.getState().settings.voice.providers,
                local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
                    stt: { ...local.stt, provider: 'device' },
                    tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
                } },
            },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const welcomeEntered = createDeferred<void>();
        const releaseWelcome = createDeferred<void>();
        welcomeActionRpc.mockImplementationOnce(async () => {
            welcomeEntered.resolve(); await releaseWelcome.promise;
            return ExecutionRunActionResponseSchema.parse({ ok: true, result: { assistantText: 'Retain this delayed welcome.' } });
        });
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        await welcomeEntered.promise;
        const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
        const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
        const { localVoiceSpeechOutputBoundary } = await import('./localVoiceEngine.testHarness');
        const playback = localVoiceSpeechOutputBoundary.holdNextPlayback('device');
        const saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Keep the selected answer playing.' });
        try {
            await playback.started;
            releaseWelcome.resolve();
            const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
            const conversationSessionId = welcomeActionRpc.mock.calls[0]?.[0].sessionId;
            if (!conversationSessionId) throw new Error('Welcome conversation boundary missing');
            await vi.waitFor(() => expect(readStoredSessionMessages(storage.getState(), conversationSessionId)
                .some(message => message.kind === 'agent-text' && message.text === 'Retain this delayed welcome.')).toBe(true));
            await flushMicrotasks();
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Keep the selected answer playing.']);
            expect(localVoiceTtsController.readSay()).toBe('speaking');
        } finally { releaseWelcome.resolve(); playback(); localVoiceTtsController.stopSay(); await saying; }
    });

    it.each([false, true])('retains an explicit Start runtime refusal and releases capture (welcome=%s)', async welcome => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation',
            welcome: { ...voice.welcome, enabled: welcome, mode: 'immediate' },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent',
                agent: { ...config.agent, prewarmOnConnect: false },
                tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
            } } },
        } } });
        const startup = holdNextAgentStartAtDaemon();
        try {
            await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
            await startup.reached;
            expect(localVoiceEngine.getLocalVoiceState().status).toBe('recording');
            startup.reply.resolve(ExecutionRunEnsureOrStartResponseSchema.parse({
                ok: false, errorCode: 'SOURCE_RUNTIME_RELOAD_REQUIRED', error: 'PRIVATE_SOURCE_PATH closure_changed',
            }));
            const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
            await vi.waitFor(() => expect(voiceConversationRuntimeMachine.getSnapshot().error).toMatchObject({
                kind: 'provider_error', reason: 'SOURCE_RUNTIME_RELOAD_REQUIRED',
            }));
            const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
            expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot()))
                .toMatchObject({ errorCode: 'provider_error', errorMessage: 'SOURCE_RUNTIME_RELOAD_REQUIRED', errorRecoveryAction: 'retry' });
            const { voiceCaptureAdmissionController } = await import('@/voice/runtime/input/VoiceCaptureAdmissionController');
            const dictation = voiceCaptureAdmissionController.acquire('dictation');
            if (dictation.status === 'acquired') dictation.lease.release();
            expect(dictation.status).toBe('acquired');
            expect(startTurnRpc).not.toHaveBeenCalled();
            expect(expoSpeechSpeak).not.toHaveBeenCalled();
        } finally {
            startup.reply.resolve(undefined);
        }
    });

    /** A call whose computer can restart: the Session's process ends with its Run, and only the computer's records answer for them. */
    async function startCallOnRestartingComputer() {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation',
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent', tts: { ...config.tts, autoSpeakReplies: false },
            } } },
        } } });
        const computer = sessionRpcWithServerScope.getMockImplementation()!;
        const machine = machineRpcWithServerScope.getMockImplementation()!;
        const scope = { sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, serverId: localVoiceHomeId };
        const resumed = createDeferred<void>();
        const resumes: string[] = [];
        const heard: string[] = [];
        let hasProcess = true;
        let endedRun: ReturnType<typeof ExecutionRunPublicStateSchema.parse> | null = null;
        let runsStarted = 0;
        let homeAway = false;
        const noProcess = { ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable', effectAttempted: false };
        sessionRpcWithServerScope.mockImplementation(async request => {
            if (homeAway) return { ok: false, error: 'Socket not connected', errorCode: 'RPC_TRANSPORT_UNAVAILABLE' };
            if (!hasProcess && !request.fromRecords) {
                if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START) {
                    // The receiving Action knows it refused before any Run was created.
                    return { ...noProcess, details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
                }
                return noProcess;
            }
            const { runs } = ExecutionRunListResponseSchema.parse(await computer({ ...request, method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST, payload: {} }));
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) return { runs: [...runs, ...(endedRun ? [endedRun] : [])] };
            const input = request.payload as { runId?: string; message?: string; start?: unknown };
            if (runs.length === 0 && endedRun && input.runId === endedRun.runId) {
                return request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET ? { run: endedRun }
                    : { ok: false, error: 'Not running', errorCode: 'execution_run_not_allowed' };
            }
            if (runs.length === 0 && input.runId) return { ok: false, error: 'Run not found', errorCode: 'execution_run_not_found' };
            if (input.start) runsStarted += 1;
            if (input.message) heard.push(input.message);
            return await computer(request);
        });
        machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
            if (request.method !== RPC_METHODS.SPAWN_HAPPY_SESSION && request.method !== RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) return await machine(request);
            resumes.push((request.payload as { sessionId: string }).sessionId);
            await resumed.promise;
            hasProcess = true;
            return await machine(request);
        });
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
        return {
            resumed, resumes, heard, readRunsStarted: () => runsStarted,
            async say(words: string) {
                const { File } = await import('expo-file-system');
                const uri = `file:///spoken-${heard.length}-${words.length}.m4a`;
                await new File(uri).write(new Uint8Array([1, 2, 3]));
                setRecorderUri(uri);
                localVoiceSpeechTranscription.mockResolvedValueOnce(words);
                // A failed turn also shows on the call, which is what the tests read.
                await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID).catch(() => undefined);
            },
            setHomeAway(away: boolean) { homeAway = away; },
            /** How the Run ended, or 'forgotten' when the computer has no record of it. */
            async restart(record: 'failed' | 'cancelled' | 'forgotten') {
                const { runs } = ExecutionRunListResponseSchema.parse(await computer({ ...scope, method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST, payload: {} }));
                await computer({ ...scope, method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP, payload: { runId: runs[0]!.runId } });
                endedRun = record === 'forgotten' ? null : ExecutionRunPublicStateSchema.parse({ ...runs[0], status: record, finishedAtMs: 2 });
                hasProcess = false;
            },
        };
    }

    it.each(['failed', 'forgotten'] as const)('listens after Retry only when the restarted computer can answer again (%s)', async record => {
        const { toggleLocalVoiceTurn, getLocalVoiceState } = localVoiceEngine;
        const computer = await startCallOnRestartingComputer();
        try {
            computer.setHomeAway(true);
            await computer.say('Lost with the connection');
            expect(getLocalVoiceState()).toMatchObject({ status: 'idle', error: expect.any(String) });
            await computer.restart(record);
            computer.setHomeAway(false);

            const retry = toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
            void retry.catch(() => undefined);
            await vi.waitFor(() => expect(computer.resumes).toHaveLength(1));
            expect(getLocalVoiceState().status).not.toBe('recording');
            computer.resumed.resolve();
            await retry;
            expect(getLocalVoiceState().status).toBe('recording');
            expect(computer.readRunsStarted()).toBe(2);

            await computer.say('After the restart');
            expect(computer.heard.filter(words => words.includes('After the restart'))).toHaveLength(1);
            expect(computer.resumes).toHaveLength(1);
            expect(computer.readRunsStarted()).toBe(2);
        } finally {
            computer.resumed.resolve();
        }
    });

    it.each(['failed', 'cancelled'] as const)('brings words to the resumed Session once, unless somebody stopped its Run (%s)', async record => {
        const computer = await startCallOnRestartingComputer();
        computer.resumed.resolve();
        await computer.restart(record);
        await computer.say('Said while it starts');

        const answered = record === 'failed';
        expect(computer.heard.filter(words => words.includes('Said while it starts'))).toHaveLength(answered ? 1 : 0);
        expect(computer.resumes).toHaveLength(answered ? 1 : 0);
        expect(computer.readRunsStarted()).toBe(answered ? 2 : 1);
        expect(localVoiceEngine.getLocalVoiceState().error === null).toBe(answered);
    });

    it('prewarmOnConnect warms daemon inference when voice home becomes active', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                provider: 'local_neural',
                                localNeural: {
                                    assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
                                    language: 'en',
                                    execution: 'daemon',
                                },
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                provider: 'local_neural',
                                autoSpeakReplies: true,
                                localNeural: {
                                    model: 'kokoro',
                                    assetId: 'kokoro-82m-v1.0-onnx-q8-wasm',
                                    voiceId: 'af_heart',
                                    speed: 1,
                                    execution: 'daemon',
                                },
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                                prewarmOnConnect: true,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: false,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });

        const { toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');

        await waitForLocalVoiceBoundaryEvent(`rpc:${RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM}`);
        expect(readWarmRequests()).toMatchObject([
            { machineId: 'machine-1', payload: { packIds: ['sherpa-onnx-streaming-zipformer-en-20M-2023-02-17'] } },
            { machineId: 'machine-1', payload: { packIds: ['kokoro-82m-v1.0-onnx-q8-wasm'] } },
        ]);
    }, 60_000);

    it.each([
        { status: 429, code: 'model_not_installed' },
        { status: 503, code: 'model_not_installed' },
        { status: 503, code: 'runtime_unavailable' },
    ])('surfaces a selected recognizer warm failure ($code, $status)', async ({ status, code }) => {
        let rejectWarm!: (error: unknown) => void;
        configureWarmTransport(() =>
            new Promise<unknown>((_resolve, reject) => {
                rejectWarm = reject;
            }),
        );
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                provider: 'local_neural',
                                localNeural: {
                                    assetId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
                                    language: 'en',
                                    execution: 'daemon',
                                },
                            },
                        } },
                    },
                },
            },
        });

        const { getLocalVoiceState, toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        expect(getLocalVoiceState().status).toBe('recording');
        await waitForLocalVoiceBoundaryEvent(`rpc:${RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM}`);
        expect(rejectWarm).toBeTypeOf('function');

        const failureCause = projectActionFailureCauseV1(Object.assign(new TypeError('private warm response'), { status }), 'voice.prewarm');
        rejectWarm(Object.assign(new Error('private warm response'), { code, failureCause }));
        const reason = `daemon_voice_inference_${code}`;
        await waitForLocalVoiceState(state => state.status === 'idle'
            && state.error === reason);
        expect(getLocalVoiceState()).toMatchObject({
            status: 'idle',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            error: reason,
        });
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const error = voiceConversationRuntimeMachine.getSnapshot().error!;
        expect(error).toMatchObject({ failureCause });
        if (code === 'runtime_unavailable') {
            const { resolveVoiceMachineErrorTranslationKey } = await import('@/voice/runtime/machine/voiceMachineErrorCopy');
            expect(error.recoveryAction).toBe('retry');
            expect(resolveVoiceMachineErrorTranslationKey(error.kind, error.reason))
                .toBe('settingsVoice.local.daemonInference.states.runtimeUnavailable');
        }
    }, 60_000);

    it('does not revive a stopped Voice session when its attach-time warm fails late', async () => {
        let rejectWarm!: (error: unknown) => void;
        configureWarmTransport(() =>
            new Promise<unknown>((_resolve, reject) => {
                rejectWarm = reject;
            }),
        );

        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: { ...config,
                    conversationMode: 'agent',
                    tts: { ...config.tts, provider: 'local_neural', autoSpeakReplies: true,
                        localNeural: { ...config.tts.localNeural, execution: 'daemon',
                            assetId: 'kokoro-82m-v1.0-onnx-q8-wasm' } },
                } },
            },
        } }, sessions: { ...storage.getState().sessions,
            'voice-warm-cancelled': createSessionFixture({
                id: 'voice-warm-cancelled', serverId: localVoiceHomeId, active: true,
                metadata: { machineId: 'machine-1', path: '/workspace/voice-warm-cancelled', host: 'voice.test', flavor: 'claude',
                    agentRuntimeCapabilitiesV1: { localControl: { supported: true } } },
            }),
        } });

        const {
            getLocalVoiceState,
            stopLocalVoiceSession,
            toggleLocalVoiceTurn,
        } = localVoiceEngine;
        await toggleLocalVoiceTurn('voice-warm-cancelled');
        await waitForLocalVoiceBoundaryEvent(`rpc:${RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM}`);
        expect(readWarmRequests()).toHaveLength(1);
        // Stop must settle while the real RPC acknowledgement remains held;
        // its private AbortSignal is not part of the daemon's wire contract.
        await stopLocalVoiceSession();

        rejectWarm(Object.assign(
            new Error('daemon_voice_inference_runtime_unavailable'),
            { code: 'runtime_unavailable' },
        ));
        await flushMicrotasks(4);

        expect(getLocalVoiceState()).toMatchObject({
            status: 'idle',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            error: null,
        });
    }, 60_000);

    it.each([true, false])('rejects a text turn and publishes its typed daemon cause without private prose (already admitted: %s)', async (admitted) => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: true,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });
        startTurnRpc.mockRejectedValueOnce(
            Object.assign(new Error('Private provider response at /Users/private/repository'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }),
        );

        localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');

        const { getLocalVoiceState, toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        const onAccepted = vi.fn(async () => {});
        const turn = localVoiceEngine.sendLocalVoiceAgentTextTurn('s1', 'hello world', admitted ? {
            localId: 'typed-text-failure', deliveryCommand: 'interrupt_and_send',
        } : undefined, onAccepted);
        await expect(turn).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });

        expect(startTurnRpc, JSON.stringify({
            runtime: getLocalVoiceState(),
            settings: readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
            start: ensureAgentRpc.mock.calls,
            send: readTurnRpc.mock.calls,
        })).toHaveBeenCalledTimes(1);
        expect(readTurnRpc).not.toHaveBeenCalled();
        expect(getLocalVoiceState()).toMatchObject({
            status: 'idle',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            error: RPC_ERROR_CODES.METHOD_NOT_FOUND,
        });
        expect(onAccepted).not.toHaveBeenCalled();
        const { voiceCaptureAdmissionController } = await import('@/voice/runtime/input/VoiceCaptureAdmissionController');
        const dictation = voiceCaptureAdmissionController.acquire('dictation');
        if (dictation.status === 'acquired') dictation.lease.release();
        expect(dictation.status).toBe('acquired');
    });

    it('offers the existing account reconnect action for the RUN62H R2 failed startup Run', async () => {
        const { ConnectedServiceUxDiagnosticV1Schema } = await import('@happier-dev/protocol/connect/connectedServiceUxDiagnostics');
        const { ExecutionRunGetResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
        const { resolveConnectedServiceUxDiagnosticPresentation } = await import('@/components/sessions/connectedServices/diagnostics/connectedServiceUxDiagnostics');
        const { t } = await import('@/text');
        // final62h/r-proof.json records a failed Run with code/message/uxDiagnostic.
        // Its collector omits diagnostic values; complete them using the owner's schema.
        const uxDiagnostic = ConnectedServiceUxDiagnosticV1Schema.parse({
            code: 'connected_service_credential_reconnect_required', source: 'spawn_resume',
            failurePhase: 'materialization', serviceId: 'happier.agent.codex/openai-codex',
            profileId: '705530f2-81e8-4ba2-bc7b-7929a4b95b5a', retryable: false,
            suggestedActions: ['reconnect_profile', 'open_connected_accounts'],
            diagnostics: { reconnectCause: 'listed_needs_reauth' },
        });
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: {
                    ...readLocalConversationVoiceSettings(voice), conversationMode: 'agent',
                    tts: { ...readLocalConversationVoiceSettings(voice).tts, autoSpeakReplies: false },
                } },
            },
        } } });
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        const incumbent = sessionRpcWithServerScope.getMockImplementation();
        if (!incumbent) throw new Error('Missing daemon transport');
        sessionRpcWithServerScope.mockImplementation(async request => {
            const response = await incumbent(request);
            if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET) return response;
            const parsed = ExecutionRunGetResponseSchema.safeParse(response);
            if (!parsed.success) return response;
            return ExecutionRunGetResponseSchema.parse({ run: { ...parsed.data.run, status: 'failed',
                error: { code: uxDiagnostic.code, message: 'PRIVATE_PROVIDER_BODY', uxDiagnostic } } });
        });
        // No durableDispatch argument: take the actual enqueue/block/result conversion path.
        await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'hello'))
            .rejects.toMatchObject({ uxDiagnostic });
        const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
        expect(snapshot).toMatchObject({ errorConnectedServiceDiagnostic: uxDiagnostic, errorRecoveryAction: 'connect_agent' });
        expect(snapshot.errorProviderError).toMatchObject({ code: uxDiagnostic.code, action: 'review_connection' });
        const { resolveVoiceConnectRecoveryTarget } = await import('@/components/voice/surface/resolveVoiceConnectRecoveryTarget');
        const { executeVoiceAttemptRecovery, resolveVoiceAttemptRecoveryAvailable } = await import('@/components/voice/attempt/voiceAttemptRecovery');
        const { resolveVoiceSurfaceRecovery } = await import('@/components/voice/surface/resolveVoiceSurfaceRecovery');
        const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
        const { buildConnectedServiceSetupRoute } = await import('@/sync/domains/connectedServices/connectedAccountSettingsRoute');
        const recoveryContext = { providerError: snapshot.errorProviderError, connectRecoveryTarget: resolveVoiceConnectRecoveryTarget({
            uxDiagnostic: snapshot.errorConnectedServiceDiagnostic, agentRuntime: null, bindingScope: 'global',
            runtimeTarget: null, provider: null, providerConfig: null, sessionMetadata: null, connectedServiceEntries: [],
        }), runtimeRecoveryTarget: null, attemptSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            startSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, globalStartAuthorized: false };
        // R2 has no admitted Start; reconnect must still be an actionable recovery.
        const control = resolveVoiceAttemptControl({ status: 'disconnected', startAdmitted: false,
            canStop: false, muted: false, capturing: false, surfaceState: 'error', tone: 'error',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, canDismissFailedAttempt: true,
            hasRecovery: resolveVoiceAttemptRecoveryAvailable(resolveVoiceSurfaceRecovery(snapshot.errorRecoveryAction), recoveryContext) });
        expect(control).toMatchObject({ canStart: false, recoveryAvailable: true, primaryAction: 'recover' });
        const presentation = projectVoiceAttemptPresentation({
            control,
            attemptId: 'run62h', ended: false, ...snapshot, recoveryAction: snapshot.errorRecoveryAction ?? null,
            recoveryContext, serviceTitle: 'Voice', agentTitle: 'Codex', agentMachineLabel: 'Dev machine',
        });
        expect(presentation.failureMessage).toBe(t(resolveConnectedServiceUxDiagnosticPresentation(uxDiagnostic)!.bodyKey));
        expect(presentation.recovery).toMatchObject({ action: 'connect_agent', label: t('connectedServices.detail.actions.reconnect') });
        const destinations: unknown[] = [];
        await expect(executeVoiceAttemptRecovery({ recoveryAction: presentation.recovery!.action,
            setupIncomplete: false, context: recoveryContext, navigate: href => { destinations.push(href); } })).resolves.toBe(true);
        expect(destinations).toEqual([buildConnectedServiceSetupRoute({ kind: 'reconnect',
            serviceKey: uxDiagnostic.serviceId!, accountId: uxDiagnostic.profileId! })]);
        expect(JSON.stringify(presentation)).not.toContain('PRIVATE_PROVIDER_BODY');
    });

    it('rethrows a known before-effect streamed-turn rejection for durable delivery', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: true,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });
        startTurnRpc.mockRejectedValueOnce(
            Object.assign(new Error('Method not found'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }),
        );
        const onAccepted = vi.fn(async () => {});

        await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn(
            's1',
            'durable turn',
            { localId: 'voice-local-before-effect', deliveryCommand: 'interrupt_and_send' },
            onAccepted,
        )).rejects.toMatchObject({
            message: 'Method not found',
            code: 'VOICE_TEXT_TURN_REJECTED_BEFORE_EFFECT',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
        });

        expect(startTurnRpc).toHaveBeenCalledTimes(1);
        expect(readTurnRpc).not.toHaveBeenCalled();
        expect(onAccepted).not.toHaveBeenCalled();
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        expect(voiceConversationRuntimeMachine.getSnapshot().error).toHaveProperty('cause', expect.objectContaining({
            code: 'VOICE_TEXT_TURN_REJECTED_BEFORE_EFFECT',
            cause: expect.objectContaining({ rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }),
        }));
    });

    it('cancels the stream and rejects the text caller with the typed read failure', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: true,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });
        startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
        readTurnRpc.mockRejectedValueOnce(
            Object.assign(new Error('Method not found'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }),
        );

        localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');

        const { getLocalVoiceState, toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'hello world', {
            localId: 'typed-read-failure', deliveryCommand: 'interrupt_and_send',
        }, async () => {})).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });

        expect(cancelTurnRpc).toHaveBeenCalledTimes(1);
        expect(getLocalVoiceState()).toMatchObject({
            status: 'idle',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            error: RPC_ERROR_CODES.METHOD_NOT_FOUND,
        });
    });

    it.each([
        { code: 'acp_turn_failed', message: 'Cannot connect to API: Unable to connect. https://user:PRIVATE_PASSWORD@example.test/v1?api_key=PRIVATE_API_KEY token=PRIVATE_TOKEN /home/alice/private/model',
            reason: 'Cannot connect to API', recovery: 'retry' },
        { code: 'usage_limit', message: 'Codex usage limit reached. Try another connected account or try again after your limit resets.',
            reason: 'usage limit', recovery: 'review_credentials' },
    ])('shows the $code reason and recovery from the live turn stream without leaking provider credentials', async ({ code, message, reason, recovery }) => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: {
                    ...local, conversationMode: 'agent',
                    tts: { ...local.tts, autoSpeakReplies: false },
                } },
            },
        } } });
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        readTurnRpc.mockResolvedValueOnce(ExecutionRunTurnStreamReadResponseSchema.parse({
            streamId: 'stream-1', nextCursor: 1, done: true,
            events: [{ t: 'error', errorCode: code, error: message }],
        }));
        await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'SAY READY', {
            localId: 'run71-acp-failure', deliveryCommand: 'interrupt_and_send',
        }, async () => {})).rejects.toMatchObject({ rpcErrorCode: code });
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
        const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
        const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
        const presentation = projectVoiceAttemptPresentation({
            ...snapshot, attemptId: 'run71-acp', ended: false,
            control: resolveVoiceAttemptControl({ status: snapshot.status, startAdmitted: false,
                canStop: snapshot.canStop, muted: false, capturing: false, surfaceState: 'error', tone: 'error',
                sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, hasRecovery: true }),
            recoveryAction: snapshot.errorRecoveryAction ?? null,
            recoveryContext: { connectRecoveryTarget: { kind: 'default' }, runtimeRecoveryTarget: null,
                attemptSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, startSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                globalStartAuthorized: false },
            serviceTitle: 'Voice', agentTitle: 'ACP agent', agentMachineLabel: 'Dev machine',
        });
        expect(snapshot.errorMessage).toBe(code);
        expect(presentation.failureMessage).toContain(reason);
        expect(presentation.recovery?.action).toBe(recovery);
        expect(presentation.failureMessage).not.toBe('Voice provider failed.');
        expect(JSON.stringify(presentation)).not.toMatch(/PRIVATE_PASSWORD|PRIVATE_API_KEY|PRIVATE_TOKEN|\/home\/alice/);
    });

    it.each([
        ['during a turn', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE, 'settingsPlugins.targetSelection.unreachableThisHome'],
        ['while recognition starts', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE, 'settingsPlugins.targetSelection.unreachableThisHome'],
        ['while recognition starts', RPC_ERROR_CODES.OUTCOME_UNKNOWN, 'errors.scmOutcomeUnknown'],
    ] as const)('says why when the Home is lost %s (%s)', async (moment, rpcErrorCode, message) => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        const lost = Object.assign(new Error('Socket not connected'), { rpcErrorCode });
        const recognitionStarts = moment === 'while recognition starts';
        if (recognitionStarts) configureWarmTransport(() => Promise.reject(lost));
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: {
                    ...local, conversationMode: 'agent',
                    tts: { ...local.tts, autoSpeakReplies: false },
                    ...(recognitionStarts ? { stt: { ...local.stt, provider: 'local_neural', localNeural: {
                        assetId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', language: 'en', execution: 'daemon',
                    } } } : {}),
                } },
            },
        } } });
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        if (!recognitionStarts) {
            readTurnRpc.mockRejectedValueOnce(lost);
            await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'hello', {
                localId: 'home-lost-in-turn', deliveryCommand: 'interrupt_and_send',
            }, async () => {})).rejects.toMatchObject({ rpcErrorCode });
        }
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
        const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
        await vi.waitFor(() => expect(voiceConversationRuntimeMachine.getSnapshot().error).toBeTruthy());
        const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
        expect(projectVoiceAttemptPresentation({
            ...snapshot, attemptId: 'home-lost', ended: false,
            control: resolveVoiceAttemptControl({ status: snapshot.status, startAdmitted: false,
                canStop: snapshot.canStop, muted: false, capturing: false, surfaceState: 'error', tone: 'error',
                sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, hasRecovery: true }),
            recoveryAction: snapshot.errorRecoveryAction ?? null,
            recoveryContext: { connectRecoveryTarget: { kind: 'default' }, runtimeRecoveryTarget: null,
                attemptSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, startSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                globalStartAuthorized: false },
            serviceTitle: 'Voice', agentTitle: null, agentMachineLabel: null,
        }).failureMessage).toBe(t(message));
    });

    it('tells how a tapped request ended after the running reply, and drops it when nobody wants it any more', async () => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice, providerId: 'local_conversation',
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', tts: { ...local.tts, autoSpeakReplies: false },
            } } } } } });
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        let finishReply = () => {};
        const running = new Promise<void>(resolve => { finishReply = resolve; });
        readTurnRpc.mockImplementation(async ({ payload }: SessionRequest) => {
            const { streamId } = ExecutionRunTurnStreamReadRequestSchema.parse(payload);
            await running;
            return { streamId, events: [{ t: 'done', assistantText: 'All right.', actions: [] }], nextCursor: 1, done: true };
        });
        const started = startTurnRpc.mock.calls.length;
        const reply = localVoiceEngine.sendLocalVoiceAgentTextUpdate(VOICE_AGENT_GLOBAL_SESSION_ID, 'What is new?');
        await waitForLocalVoiceBoundaryEvent(`rpc:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ}`);
        let ending = 'The request goes on.';
        const report = localVoiceEngine.sendLocalVoiceAgentTextUpdate(VOICE_AGENT_GLOBAL_SESSION_ID,
            () => ({ text: ending, continuesPersonTurn: true }), undefined, () => true);
        const unwanted = localVoiceEngine.sendLocalVoiceAgentTextUpdate(VOICE_AGENT_GLOBAL_SESSION_ID, 'Never said.', undefined, () => false);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(startTurnRpc.mock.calls.length).toBe(started + 1);
        expect(cancelTurnRpc).not.toHaveBeenCalled();
        // What happens while the words wait is in the words that go out.
        ending = 'The request has ended.';
        finishReply();
        await Promise.all([reply, report, unwanted]);
        expect(startTurnRpc.mock.calls.length).toBe(started + 2);
        expect(JSON.stringify(startTurnRpc.mock.calls.at(-1))).toContain('The request has ended.');
    });

    it('reads the spoken Session title and plays typed and spoken answers when the optional visual package is missing', async () => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { getRegisteredVoiceVisualFeature, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { setFocusedSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
        const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
        const { sync } = await import('@/sync/sync');
        const storage = await getStorage();
        const { profileScope: scope, settings } = storage.getState();
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        const title = 'Copper Finch Observatory';
        // Keep the routed Session's title in the Home's metadata as well as in the mounted App.
        const { sessionId } = await sync.ensureHostedSystemSession({
            tag: 'copper-finch',
            metadata: { name: title, flavor: 'claude', host: 'test', machineId: 'machine-1', path: '/project' },
        });
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', spokenReplies: 'always',
            welcome: { ...voice.welcome, enabled: false },
            privacy: { ...voice.privacy, currentUiContextMode: 'on_demand', shareSessionSummary: true },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        const missingVisualPackage = vi.fn(() => { throw new Error('Optional visual module not installed'); });
        setFocusedSessionId(sessionId, localVoiceHomeId);
        const ui = await mountCurrentUi({ commands: [] }, sessionId);
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const adapter = createLocalConversationVoiceAdapter({ currentUiContext: ui.port });
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        lifecycle.setCurrentUiContextToolSetEnabled(true);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(
            lifecycle.getSnapshot(), null, { accountScope: scope, conversationScope: null }));
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); options.onDone?.(); });

        try {
            vi.doMock('../../../../../packages/voice-visual/src/index.ts', missingVisualPackage);
            expect(ui.port.readCurrentUiContext()?.navigation).toMatchObject({ area: 'session', title });
            await lifecycle.toggle(null);
            await lifecycle.setMuted(control, true);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', sessionId: control, micMuted: true });
            expect(await getRegisteredVoiceVisualFeature()).toMatchObject({ available: false });
            expect(missingVisualPackage).toHaveBeenCalled();
            await lifecycle.setMuted(control, false);
            await vi.waitFor(() => {
                expect(lifecycle.getSnapshot().micMuted).not.toBe(true);
                expect(lifecycle.getSnapshot().canCommitInput).toBe(true);
            });

            const binding = voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control });
            if (!binding) throw new Error('Expected the App to bind a Local Voice conversation');
            const typed = 'Tell me when you are ready.';
            const typedReply = 'I am ready to help.';
            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: typedReply }));
            await expect(sendVoiceSessionComposerText({ conversationSessionId: binding.conversationSessionId,
                text: typed, getAdapter: () => adapter })).resolves.toMatchObject({ ok: true });
            await vi.waitFor(() => expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual([typedReply]));
            expect(startTurnRpc.mock.lastCall?.[0].payload).toMatchObject({ message: expect.stringContaining(typed) });

            const question = 'Which Session is this?';
            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({
                assistantText: '', actions: [{ t: 'readCurrentUiContext', args: {} }],
            }));
            const toolResult = createDeferred<unknown>();
            startTurnRpc.mockImplementationOnce(async ({ payload }) => {
                const { message } = ExecutionRunTurnStreamStartRequestSchema.parse(payload);
                const result = parseVoiceToolResultsFollowUp(message);
                toolResult.resolve(result);
                const entries = result as { toolResults?: Array<{ result?: { navigation?: { title?: string } } }> } | null;
                const receivedTitle = entries?.toolResults?.[0]?.result?.navigation?.title;
                readTurnRpc.mockResolvedValueOnce(createTurnReadReply({
                    assistantText: receivedTitle ? `This Session is ${receivedTitle}.` : 'I could not find the Session title.',
                }));
                return { streamId: 'stream-1' };
            });
            await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: question, confidence: 0.9 }] });
            await lifecycle.commitInput(control);
            await expect(toolResult.promise).resolves.toMatchObject({ toolResults: [{
                t: 'readCurrentUiContext', result: { navigation: { area: 'session', title } },
            }] });
            expect(startTurnRpc.mock.calls[1]?.[0].payload).toMatchObject({ message: expect.stringContaining(question) });
            await vi.waitFor(() => expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual([typedReply, `This Session is ${title}.`]));
            await lifecycle.stop(control);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', adapterId: null });
            expect(lifecycle.getSnapshot().canCommitInput).not.toBe(true);
            expect(voiceAgentSessions.isActive(control)).toBe(false);
        } finally {
            await lifecycle.dispose();
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
            await ui.unmount();
            setFocusedSessionId(null);
            vi.doUnmock('../../../../../packages/voice-visual/src/index.ts');
        }
    });

    it.each(['available', 'missing'] as const)('opens a Session by spoken title in a bound call with the optional visual package %s', async (visualPackage) => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { isVoiceVisualFeatureAvailable } = await import('@/voice/visual/registerVoiceVisualFeature');
        const { setFocusedSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
        const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
        const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
        const { sync } = await import('@/sync/sync');
        const storage = await getStorage();
        const { profileScope: scope, settings } = storage.getState();
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        const title = 'Copper Finch Observatory';
        const destinationTitle = 'Visit R Action destination';
        const createSession = (tag: string, name: string) => sync.ensureHostedSystemSession({
            tag, metadata: { name, summary: { text: name, updatedAt: Date.now() }, flavor: 'claude',
                host: 'test', machineId: 'machine-1', path: '/project' },
        });
        const { sessionId } = await createSession('visit-r-source', title);
        const { sessionId: destinationId } = await createSession('visit-r-destination', destinationTitle);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', spokenReplies: 'always',
            welcome: { ...voice.welcome, enabled: false },
            privacy: { ...voice.privacy, currentUiContextMode: 'on_demand', shareSessionSummary: true },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        const missingVisualPackage = vi.fn(() => { throw new Error('Optional visual module not installed'); });
        setFocusedSessionId(sessionId, localVoiceHomeId);
        const ui = await mountCurrentUi({ commands: [] }, sessionId);
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const adapter = createLocalConversationVoiceAdapter({ currentUiContext: ui.port });
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        lifecycle.setCurrentUiContextToolSetEnabled(true);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(
            lifecycle.getSnapshot(), voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control }), {
                accountScope: scope, conversationScope: null, targetSessionAddress: lifecycle.getAttemptTargetSessionAddress(),
            }));
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); options.onDone?.(); });

        try {
            if (visualPackage === 'missing') {
                vi.doMock('../../../../../packages/voice-visual/src/index.ts', missingVisualPackage);
            }
            expect(await isVoiceVisualFeatureAvailable()).toBe(visualPackage === 'available');
            expect(ui.port.readCurrentUiContext()?.navigation).toMatchObject({ area: 'session', title });
            await lifecycle.toggle({ serverId: localVoiceHomeId, sessionId });
            await lifecycle.setMuted(control, true);
            expect(lifecycle.getSnapshot(), JSON.stringify(lifecycle.getSnapshot())).toMatchObject({ status: 'connected', sessionId: control, micMuted: true });
            if (visualPackage === 'missing') expect(missingVisualPackage).toHaveBeenCalled();
            await lifecycle.setMuted(control, false);
            await vi.waitFor(() => {
                expect(lifecycle.getSnapshot().micMuted).not.toBe(true);
                expect(lifecycle.getSnapshot().canCommitInput).toBe(true);
            });

            const binding = voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control });
            if (!binding) throw new Error('Expected the App to bind a Local Voice conversation');
            expect(binding.targetSessionAddress).toEqual({ serverId: localVoiceHomeId, sessionId });
            const typed = 'Tell me when you are ready.';
            const typedReply = 'I am ready to help.';
            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: typedReply }));
            await expect(sendVoiceSessionComposerText({ conversationSessionId: binding.conversationSessionId,
                text: typed, getAdapter: () => adapter })).resolves.toMatchObject({ ok: true });
            await vi.waitFor(() => expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual([typedReply]));
            expect(startTurnRpc.mock.lastCall?.[0].payload).toMatchObject({ message: expect.stringContaining(typed) });

            const openRequest = `Open the Session named ${destinationTitle}.`;
            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
            const narration = 'I will look up that Session.';
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: narration, actions: [attachVoiceAgentActionEffectId({
                t: 'openSession', args: { sessionTitle: destinationTitle },
            }, 'open-visit-r-destination')] }));
            const openResult = createDeferred<unknown>();
            startTurnRpc.mockImplementationOnce(async ({ payload }) => {
                const { message } = ExecutionRunTurnStreamStartRequestSchema.parse(payload);
                const marker = message.indexOf(VOICE_TOOL_RESULTS_JSON_PREFIX);
                openResult.resolve(marker < 0 ? message : parseVoiceToolResultsFollowUp(message.slice(marker)));
                readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: '' }));
                return { streamId: 'stream-1' };
            });
            await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));
            const metadataReadsBeforeOpen = localVoiceMetadataHttpObserver.mock.calls.length;
            const playback = localVoiceSpeechOutputBoundary.holdNextPlayback('device');
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: openRequest, confidence: 0.9 }] });
            const commit = lifecycle.commitInput(control);
            try {
                await playback.started;
                expect(expoSpeechSpeak).toHaveBeenLastCalledWith(narration, expect.any(Object));
                await vi.waitFor(() => expect(routerNavigate).toHaveBeenCalled(), { timeout: 1_000 });
            } finally {
                playback();
                await commit;
            }
            expect(await openResult.promise).toMatchObject({ toolResults: [{
                t: 'openSession', result: { ok: true, sessionId: destinationId },
            }] });
            expect(localVoiceMetadataHttpObserver.mock.calls.slice(metadataReadsBeforeOpen)).toContainEqual([
                { method: 'GET', path: `/v2/sessions/${sessionId}`, status: 200 },
            ]);
            const navigation = routerNavigate.mock.lastCall?.[0];
            expect(navigation).toEqual(expect.any(String));
            const destination = new URL(String(navigation), 'https://app.example.test');
            expect(destination.pathname).toBe(`/session/${destinationId}`);
            expect(areServerProfileIdentifiersEquivalent(destination.searchParams.get('serverId'), localVoiceHomeId)).toBe(true);
            await lifecycle.stop(control);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', adapterId: null });
            expect(lifecycle.getSnapshot().canCommitInput).not.toBe(true);
            expect(voiceAgentSessions.isActive(control)).toBe(false);
        } finally {
            await lifecycle.dispose();
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
            await ui.unmount();
            setFocusedSessionId(null);
            vi.doUnmock('../../../../../packages/voice-visual/src/index.ts');
        }
    });

    it.each(['direct actions', 'spoken decisions'] as const)('uses a second signed-in Home from a bound Local Voice Run for %s', async mode => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { executeOwnMachineApprovalDecisionBoundary } = await import('@/dev/testkit/harness/approvalInbox');
        const { createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { getActionSpec, SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
        const { SESSION_MESSAGE_SEND_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { ApprovalRequestSchema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { SessionMessageSendResultV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
        const { createSessionListSourceFixture } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        const { isSessionListQueryHomeOnline } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
        const { loadEffectiveHomeViewState, updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const serverUrl = 'https://local-voice-second-home.test';
        const serverIdentityId = 'srv_local_voice_second_home';
        const accountId = 'account-b';
        const machineId = 'machine-b';
        const destinationId = 'voice-cross-home-destination';
        const destinationTitle = 'Copper Finch Laboratory';
        const otherArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
        const deliveries: Array<{ sessionId: string; message: string }> = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId, machineId,
            tokenEpoch: 0, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
            execute(input, { requestId }) {
                const send = SessionSendMessageInputSchema.parse(input);
                if (!('message' in send) || typeof send.sessionId !== 'string') throw new Error('Expected addressed Voice message');
                deliveries.push({ sessionId: send.sessionId, message: send.message });
                return SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId: send.localId ?? requestId });
            },
        });
        const describe = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId, machineId,
            tokenEpoch: 0, actionId: 'action.spec.get',
            execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
                surface: 'ui', includeOutputSchema: false,
            }) }),
        });
        const destination = createSessionFixture({ id: destinationId, serverId: serverIdentityId, active: true,
            metadata: { ...createSessionFixture().metadata!, machineId, name: destinationTitle,
                summary: { text: destinationTitle, updatedAt: 1 } },
        });
        setLocalVoiceHttpResponder(async request => {
            if (request.home !== 'second-voice') return undefined;
            if (request.accountId !== accountId) return Response.json({ error: 'Unauthenticated' }, { status: 401 });
            const init = { method: request.method, headers: request.headers, signal: request.signal,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init.body,
                id => id === machineId ? boundary.projectMachineRow(init) : null);
            if (request.path === `/v2/sessions/${destinationId}`) return Response.json(createPlainSessionByIdResponseFixture(destination));
            if (request.path === '/v2/sessions' || request.path === '/v2/sessions/active') return Response.json(createSessionListSourceFixture({
                sessions: [createPlainSessionByIdResponseFixture(destination).session], hasNext: false, nextCursor: null,
            }));
            if (request.path === '/v1/actions/approval.request.decide') return Response.json(await executeOwnMachineApprovalDecisionBoundary({
                serverId: serverIdentityId, machineId, body: request.body, signal: request.signal,
                async sessionSendMessage({ sessionId, message, localId }) {
                    deliveries.push({ sessionId, message });
                    return SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId });
                },
            }));
            return await boundary.handle(request.url, init) ?? await describe.handle(request.url, init)
                ?? otherArtifacts.handle(`${request.path}${request.url.search}`, init) ?? undefined;
        });
        const storage = await getStorage();
        const { machines, machineListByServerId, sessions, settings } = storage.getState();
        const { ['second-voice']: second } = await (await installLocalVoiceAccountHarness()).setup(undefined, [
            { key: 'second-voice', serverUrl, serverIdentityId, accountId, currentAccount: true,
                ...(mode === 'spoken decisions' ? { settings: {
                    voice: { ...settings.voice, canApproveRequests: true },
                    actionsSettingsV1: { v: 1, actions: { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: { approvalRequiredSurfaces: ['voice'] } } },
                } } : {}) },
        ]);
        if (!second) throw new Error('Expected the second signed-in Home');
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { getRegisteredVoiceVisualFeature, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { setFocusedSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
        const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
        const sessionId = 's1';
        storage.__setState({ machines, machineListByServerId, sessions, settings });
        const voice = settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', canApproveRequests: mode === 'spoken decisions',
            welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent', stt: { ...config.stt, provider: 'device' },
                handsFree: { ...config.handsFree, enabled: true },
                tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
                streaming: { ...config.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const scope = storage.getState().profileScope;
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        setFocusedSessionId(sessionId, localVoiceHomeId);
        const ui = await mountCurrentUi({ commands: [] }, sessionId);
        const adapter = createLocalConversationVoiceAdapter({ currentUiContext: ui.port });
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        lifecycle.setCurrentUiContextToolSetEnabled(true);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(
            lifecycle.getSnapshot(), voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control }), {
                accountScope: scope, conversationScope: null, targetSessionAddress: lifecycle.getAttemptTargetSessionAddress(),
            }));
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); options.onDone?.(); });
        onTestFinished(async () => {
            await lifecycle.dispose();
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
            await ui.unmount();
            setFocusedSessionId(null);
        });
        const { readMachineTargetForSession } = await import('@/sync/ops/sessionMachineTarget');
        expect(readMachineTargetForSession(sessionId)).toMatchObject({ machineId: 'machine-1', basePath: '/project' });
        await lifecycle.toggle({ serverId: localVoiceHomeId, sessionId });
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', sessionId: control });
        const binding = voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control });
        if (!binding) throw new Error('Expected the App to bind the Local Voice Run to Home A');
        expect(binding.targetSessionAddress).toEqual({ serverId: localVoiceHomeId, sessionId });
        const previousSelection = loadEffectiveHomeViewState();
        vi.stubEnv('EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT', '1');
        startConcurrentSessionCacheSync();
        onTestFinished(async () => {
            stopConcurrentSessionCacheSync();
            if (previousSelection) await updateEffectiveHomeViewState(() => previousSelection, { scope: 'device' });
            vi.unstubAllEnvs();
        });
        await updateEffectiveHomeViewState(current => ({ ...current,
            groups: [{ id: 'local-voice-cross-home', name: 'Local Voice Homes', serverIds: [localVoiceHomeId, second.id] }],
            activeTargetKind: 'group', activeTargetId: 'local-voice-cross-home',
        }), { scope: 'device' });
        await waitForTestEvent(storage.subscribe, () => isSessionListQueryHomeOnline(second.id), Boolean);
        let nextStream = 0;
        const speak = async (transcript: string, actions: VoiceAssistantAction[]) => {
            const streamId = `cross-home-stream-${++nextStream}`;
            startTurnRpc.mockResolvedValueOnce({ streamId });
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId, assistantText: '', actions }));
            await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));
            await act(async () => {
                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
                await lifecycle.commitInput(control);
            });
        };
        if (mode === 'spoken decisions') {
            const cards = (await getRegisteredVoiceVisualFeature())?.waitingRequests;
            if (!cards) throw new Error('Expected the current Local Voice call to present approvals');
            for (const [decision, transcript, status, message] of [
                ['approve', 'Yes, send it.', 'executed', 'Send the approved message'],
                ['reject', 'No, leave it.', 'rejected', 'Leave this message unsent'],
            ] as const) {
                const speeches = expoSpeechSpeak.mock.calls.length;
                const previousCardIds = new Set(cards.read().map(item => item.artifactId));
                await speak(`Tell the other Session: ${message}.`, [attachVoiceAgentActionEffectId(
                    { t: 'sendSessionMessage', args: { sessionTitle: destinationTitle, message } }, `ask-${decision}`,
                )]);
                const card = cards.read().find(item => !previousCardIds.has(item.artifactId)
                    && item.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && item.guidance === 'spoken_decision');
                if (!card) throw new Error('Expected a new spoken approval on the destination Home');
                expect(card.scope.accountId).toBe(accountId);
                expect(areServerProfileIdentifiersEquivalent(card.scope.serverId, second.id)).toBe(true);
                expect(ApprovalRequestSchema.parse(JSON.parse(otherArtifacts.readPlainBody(card.artifactId) ?? 'null'))).toMatchObject({ status: 'open' });
                await vi.waitFor(() => expect(expoSpeechSpeak.mock.calls.length).toBeGreaterThan(speeches));
                await speak(transcript, [attachVoiceAgentActionEffectId(
                    { t: 'approval_request_decide', args: { artifactId: card.artifactId, decision } }, `decide-${decision}`,
                )]);
                const outcomes = startTurnRpc.mock.calls.flatMap(([{ payload }]) => {
                    const message = ExecutionRunTurnStreamStartRequestSchema.safeParse(payload).data?.message ?? '';
                    const marker = message.indexOf(VOICE_TOOL_RESULTS_JSON_PREFIX);
                    return marker < 0 ? [] : [parseVoiceToolResultsFollowUp(message.slice(marker))];
                });
                expect(ApprovalRequestSchema.parse(JSON.parse(otherArtifacts.readPlainBody(card.artifactId) ?? 'null')),
                    JSON.stringify(outcomes.at(-1))).toMatchObject({ status });
            }
            expect(deliveries).toEqual([{ sessionId: destinationId, message: 'Send the approved message' }]);
            return;
        }
        await speak('Open the other Session and send these messages.', ([
            { t: 'openSession', args: { sessionTitle: destinationTitle } },
            { t: 'sendSessionMessage', args: { sessionTitle: destinationTitle, message: 'Please run the checks.' } },
            { t: 'openSession', args: { sessionId: destinationId, serverId: second.id } },
            { t: 'sendSessionMessage', args: { sessionTitle: destinationTitle, message: 'Please check the logs.' } },
        ] satisfies VoiceAssistantAction[]).map((action, index) => attachVoiceAgentActionEffectId(action, `cross-home-${index}`)));
        expect(deliveries).toEqual([
            { sessionId: destinationId, message: 'Please run the checks.' },
            { sessionId: destinationId, message: 'Please check the logs.' },
        ]);
        expect(routerNavigate).toHaveBeenCalledTimes(2);
        for (const [route] of routerNavigate.mock.calls) {
            const navigation = new URL(String(route), 'https://app.example.test');
            expect(navigation.pathname).toBe(`/session/${destinationId}`);
            expect(areServerProfileIdentifiersEquivalent(navigation.searchParams.get('serverId'), second.id)).toBe(true);
        }
    });

    it('replays the old carrier and sends the next Voice turn to the Machine that actually started', async () => {
        const storage = await getStorage();
        const { settings, machines } = storage.getState();
        const firstMachine = machines['machine-1'];
        if (!firstMachine?.metadata) throw new Error('Expected the first Machine');
        const secondMachineId = 'machine-2';
        const firstCarrier = 'voice-home-session';
        const secondCarrier = 'voice-recovery-session';
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ machines: { ...machines, [secondMachineId]: { ...firstMachine, id: secondMachineId,
            metadata: { ...firstMachine.metadata, host: 'second-computer' } } }, settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', spokenReplies: 'always', executionMachine: { mode: 'auto' },
            welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                agent: { ...local.agent, rootSessionPolicy: 'new', transcript: { persistenceMode: 'persistent', epoch: 0 } },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: false },
            } } },
        } } });
        const machineRpc = machineRpcWithServerScope.getMockImplementation();
        if (!machineRpc) throw new Error('Expected the Machine Socket boundary');
        machineRpcWithServerScope.mockImplementation((request: MachineRequest) => {
            if (request.method === RPC_METHODS.SESSION_SPAWN_NEW
                && SessionSpawnNewInputV2Schema.parse(request.payload).executionTarget.machineId === secondMachineId) {
                return createVoiceConversationSessionFixture(request.payload, secondCarrier);
            }
            return machineRpc(request);
        });
        ensureAgentRpc.mockResolvedValueOnce({ ok: false, error: 'Machine offline', errorCode: 'target_unavailable',
            details: withExecutionRunStartFailureDetails({ machineAvailability: {
                reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine',
            } }, 'noRunCreated') });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); options.onDone?.(); });
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        await localVoiceEngine.toggleLocalVoiceTurn(control);
        await voiceAgentSessions.ensureRunning(control);
        const starts = ensureAgentRpc.mock.calls.map(([request]) => request);
        const { readVoiceAutoTargetMachineId } = await import('@/voice/persistence/voiceAutoTargetMachineSettings');
        expect(readVoiceAutoTargetMachineId(storage.getState())).toBe(secondMachineId);
        expect(machineRpcWithServerScope.mock.calls.flatMap(([request]) => request.method === RPC_METHODS.SESSION_SPAWN_NEW
            ? [SessionSpawnNewInputV2Schema.parse(request.payload).executionTarget.machineId] : [])).toEqual(['machine-1', secondMachineId]);
        expect(starts.map(request => request.sessionId)).toEqual([firstCarrier, secondCarrier]);
        expect(starts[1]?.payload).toMatchObject({ start: { replay: { previousSessionId: firstCarrier } } });

        const answer = 'The second computer answered.';
        readTurnRpc.mockResolvedValue(createTurnReadReply({ assistantText: answer }));
        await localVoiceEngine.sendLocalVoiceAgentTextTurn(control, 'Send this on the recovered computer.');
        expect(localVoicePendingEnqueue.mock.calls.map(([request]) => request.sessionId)).toEqual([secondCarrier]);
        expect(startTurnRpc.mock.calls.map(([request]) => request.sessionId)).toEqual([secondCarrier]);
        expect(expoSpeechSpeak).toHaveBeenCalledWith(answer, expect.anything());
    });

    it.each(['unknown name', 'equal names'] as const)('waits for a new Local person turn after %s', async scenario => {
        const equal = scenario === 'equal names';
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { sync } = await import('@/sync/syncEngine');
        const storage = await getStorage();
        const { settings } = storage.getState();
        const createNamedSession = async (name: string, project: string) => (await sync.ensureHostedSystemSession({
            tag: `recipient-refusal-${project}`,
            metadata: { name, summary: { text: name, updatedAt: 1 }, flavor: 'claude', host: 'test', machineId: 'machine-1', path: `/project/${project}` },
        })).sessionId;
        const cedar = await createNamedSession(equal ? 'Willow Plan' : 'Cedar Plan', 'web');
        const willow = await createNamedSession('Willow Plan', 'backend');
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, privacy: { ...voice.privacy, shareSessionSummary: true, shareFilePaths: true },
            providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                tts: { ...local.tts, provider: 'device' }, streaming: { ...local.streaming, enabled: true },
            } } },
        } } });
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        onTestFinished(async () => {
            await lifecycle.dispose();
            resetVoiceAdapterRegistryForTests();
        });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); options.onDone?.(); });
        await lifecycle.toggle({ serverId: localVoiceHomeId, sessionId: cedar });
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', sessionId: control });

        const message = 'Run the checks.';
        const send = (streamId: string, sessionTitle?: string) => createTurnReadReply({ streamId, assistantText: '',
            actions: [attachVoiceAgentActionEffectId({ t: 'sendSessionMessage',
                args: { sessionTitle: sessionTitle ?? null, message, reply: 'none' } }, streamId)],
        });
        const results: Array<ReturnType<typeof parseVoiceToolResultsFollowUp> | string> = [];
        const followUp = (streamId: string, response: ReturnType<typeof createTurnReadReply>) => {
            startTurnRpc.mockImplementationOnce(async ({ payload }) => {
                const { message } = ExecutionRunTurnStreamStartRequestSchema.parse(payload);
                const marker = message.indexOf(VOICE_TOOL_RESULTS_JSON_PREFIX);
                results.push(marker < 0 ? message : parseVoiceToolResultsFollowUp(message.slice(marker)));
                readTurnRpc.mockResolvedValueOnce(response);
                return { streamId };
            });
        };
        const heardTitle = equal ? 'Willow Plan' : 'Will Opland';
        startTurnRpc.mockResolvedValueOnce({ streamId: 'refused' });
        readTurnRpc.mockResolvedValueOnce(send('refused', heardTitle));
        followUp('unnamed', send('unnamed'));
        followUp('open-title', send('open-title', equal ? 'Willow Plan' : 'Cedar Plan'));
        followUp('ask', createTurnReadReply({ streamId: 'ask',
            assistantText: equal ? 'The web or backend one?' : 'Did you mean Willow Plan?' }));
        await localVoiceEngine.sendLocalVoiceAgentTextTurn(control, `Tell ${heardTitle} to run the checks.`);
        const refused = (results[0] as { toolResults: Array<{ result: unknown }> } | null)?.toolResults[0]?.result;
        expect(refused).toMatchObject({ ok: false, errorCode: equal ? 'session_id_ambiguous' : 'session_not_found' });
        expect(results.slice(1), JSON.stringify(results)).toMatchObject(Array.from({ length: 2 }, () => ({
            toolResults: [{ result: { ok: false, errorCode: 'voice_tool_requires_user_input' } }],
        })));
        expect(localVoicePendingEnqueue.mock.calls.filter(([entry]) => [cedar, willow].includes(entry.sessionId))).toEqual([]);

        startTurnRpc.mockResolvedValueOnce({ streamId: 'right' });
        if (equal) {
            const candidates = (refused as { details: { candidates: Array<{ serverId: string; sessionId: string; locationLabel: string }> } }).details.candidates;
            const backend = candidates.find(candidate => candidate.locationLabel === 'backend');
            expect(backend).toMatchObject({ serverId: localVoiceHomeId, sessionId: willow });
            const { serverId, sessionId } = backend!;
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId: 'right', assistantText: '',
                actions: [attachVoiceAgentActionEffectId({ t: 'action_execute', args: {
                    actionId: 'session.message.send',
                    input: { sessionTitle: heardTitle, sessionId, serverId, message, reply: 'none' },
                } }, 'right')],
            }));
        } else {
            readTurnRpc.mockResolvedValueOnce(send('right', 'Willow Plan'));
        }
        followUp('done', createTurnReadReply({ streamId: 'done', assistantText: '' }));
        await localVoiceEngine.sendLocalVoiceAgentTextTurn(control, equal ? 'the backend one' : 'I meant Willow Plan.');
        expect(results.at(-1)).toMatchObject({ toolResults: [{ result: { ok: true } }] });
        expect(localVoicePendingEnqueue.mock.calls.filter(([entry]) => [cedar, willow].includes(entry.sessionId)).map(([entry]) => entry))
            .toMatchObject([{ sessionId: willow, body: { content: { v: { content: { text: message, type: 'text' } } } } }]);
    });

    it.each([
        { target: 'current', step: 'send and report' },
        { target: 'background', step: 'send and report' },
        { target: 'current', step: 'End before sending' },
        { target: 'current', step: 'watch without alert and End' },
    ] as const)('handles $step from a muted $target Session in Local', async ({ target, step }) => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } =
            await import('@/voice/session/voiceSessionLifecycleControllerStore');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
        const { executeSessionFollowAction } = await import('@/sync/api/session/sessionFollowApi');
        const { sync } = await import('@/sync/syncEngine');
        const { ChangeDeliveryMuteRequestV1Schema, DELIVERY_MUTE_HTTP_PATHS_V1 } =
            await import('@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1');
        const storage = await getStorage();
        const { settings, profileScope: scope } = storage.getState();
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        const { sessionId } = await sync.ensureHostedSystemSession({ tag: 'muted-harbour', metadata: {
            name: 'Harbour', summary: { text: 'Harbour', updatedAt: Date.now() },
            flavor: 'claude', host: 'test', machineId: 'machine-1', path: '/project',
        } });
        const address = { serverId: localVoiceHomeId, sessionId };
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', spokenReplies: 'always',
            welcome: { ...voice.welcome, enabled: false },
            privacy: { ...voice.privacy, shareSessionSummary: true, shareRecentMessages: true },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        let scopes: Array<ReturnType<typeof ChangeDeliveryMuteRequestV1Schema.parse>['scope']> = [];
        setLocalVoiceHttpResponder(request => {
            if (request.path !== DELIVERY_MUTE_HTTP_PATHS_V1.account) return undefined;
            if (request.method === 'PUT') {
                scopes = [ChangeDeliveryMuteRequestV1Schema.parse(request.body).scope];
                return Response.json({ changed: true, disposition: 'muted' });
            }
            if (request.method === 'GET') return Response.json({ scopes });
        });
        expect(await executeSessionFollowAction({ actionId: 'session.delivery.mute.set',
            input: { receiver: { kind: 'account' }, scope: { kind: 'sender_session', sessionId } },
            serverId: address.serverId })).toMatchObject({ kind: 'ok', value: { disposition: 'muted' } });

        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        setVoiceSessionLifecycleController(lifecycle);
        acknowledgeVoiceSessionRuntimeReady(true);
        lifecycle.setConfiguredProviderId(adapter.id);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot(),
            voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control }),
            { accountScope: scope, conversationScope: null, targetSessionAddress: lifecycle.getAttemptTargetSessionAddress() }));
        onTestFinished(async () => {
            await lifecycle.dispose();
            setVoiceSessionLifecycleController(null);
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
        });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); options.onDone?.(); });
        await lifecycle.toggle(target === 'current' ? address : null);
        expect(lifecycle.getAttemptTargetSessionAddress()).toEqual(target === 'current' ? address : null);
        const message = 'What failed?';
        const watch = step === 'watch without alert and End';
        const sendThenEnd = step === 'End before sending';
        const end: VoiceAssistantAction = { t: 'endVoiceCall', args: {} };
        const send: VoiceAssistantAction = { t: 'sendSessionMessage', args: { sessionTitle: 'Harbour', message, reply: 'none' } };
        const actions: VoiceAssistantAction[] = watch ? [
            { t: 'startVoiceWatch', args: { target: { kind: 'session', sessionId, afterCall: 'needs_you' } } }, end,
        ] : sendThenEnd ? [end, send] : [send];
        startTurnRpc.mockResolvedValueOnce({ streamId: 'harbour-send' });
        readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId: 'harbour-send', assistantText: '',
            actions: actions.map((action, index) => attachVoiceAgentActionEffectId(action, `harbour-${index}`)) }));
        const toolResult = createDeferred<unknown>();
        startTurnRpc.mockImplementationOnce(async ({ payload }) => {
            const { message } = ExecutionRunTurnStreamStartRequestSchema.parse(payload);
            const marker = message.indexOf(VOICE_TOOL_RESULTS_JSON_PREFIX);
            toolResult.resolve(marker < 0 ? message : parseVoiceToolResultsFollowUp(message.slice(marker)));
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ streamId: 'stream-followup', assistantText: '' }));
            return { streamId: 'stream-followup' };
        });
        await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));
        const transcript = watch ? 'Notify me if Harbour needs me, then end the call.'
            : sendThenEnd ? 'Ask Harbour what failed, then end the call.' : 'Ask Harbour what failed.';
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
        await lifecycle.commitInput(control);
        if (watch) {
            expect(await toolResult.promise).toMatchObject({ toolResults: [
                { t: 'startVoiceWatch', result: { notification: 'notifications_unavailable', notificationTold: true } },
                { t: 'endVoiceCall', result: { errorCode: 'tool_cancelled' } },
            ] });
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual([t('voiceSurface.followAfterCallUnavailable')]);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
            return;
        }
        const request = localVoicePendingEnqueue.mock.calls.find(([entry]) => entry.sessionId === sessionId)?.[0];
        expect(request).toMatchObject({ sessionId, body: { content: { v: { content: { text: message } } } } });
        if (sendThenEnd) {
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
            return;
        }
        await expect(toolResult.promise).resolves.toMatchObject({ toolResults: [{ result: { status: 'accepted' } }] });
        const answer = 'The migration check failed.';
        // A late answer says whose it is.
        const spokenAnswer = `Harbour: ${answer}`;
        const spokenBefore = expoSpeechSpeak.mock.calls.length;
        const ready = async (id: string) => {
            const event = await publishLocalVoiceTranscriptMessage({ sessionId, id, localId: id,
                messageRole: 'agent', content: { t: 'plain', v: { role: 'agent',
                    content: { type: 'event', id, data: { type: 'ready' } } } }, settlesTurn: false });
            await publishLocalVoiceSocketUpdate({ id: `projection-${id}`, seq: event.seq + 1, createdAt: event.createdAt,
                body: { t: 'update-session', id: sessionId, latestReadyEventSeq: event.seq,
                    latestReadyEventLocalId: event.localId ?? undefined, latestReadyEventAt: event.createdAt } });
            await vi.waitFor(() => expect(storage.getState().sessions[sessionId]?.latestReadyEventSeq).toBe(event.seq));
        };
        await publishLocalVoiceSubmittedUserMessage(request!);
        await publishLocalVoiceAssistantMessage({ sessionId, id: 'harbour-answer', text: answer });
        await ready('harbour-ready');
        if (target === 'background') expect(storage.getState().sessionMessages[sessionId]?.latestReadyEventSeq).toBeFalsy();
        await vi.waitFor(() => expect(expoSpeechSpeak.mock.calls.slice(spokenBefore).map(([text]) => text)).toContain(spokenAnswer));
        await publishLocalVoiceTranscriptMessage({ sessionId, id: 'later-user', localId: 'later-input',
            messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Run another check.' } } } });
        await publishLocalVoiceAssistantMessage({ sessionId, id: 'harbour-later', text: 'An unrelated check finished.' });
        await ready('harbour-later-ready');
        await flushMicrotasks();
        expect(expoSpeechSpeak.mock.calls.slice(spokenBefore).map(([text]) => text)).toEqual([spokenAnswer]);
    });

    it('tells the local Voice agent what is shared on each turn until Stop sharing', async () => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { getRegisteredVoiceVisualFeature, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const storage = await getStorage();
        const scope = storage.getState().profileScope;
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', handsFree: { ...local.handsFree, enabled: false },
                stt: { ...local.stt, provider: 'device' },
                tts: { ...local.tts, autoSpeakReplies: false },
                streaming: { ...local.streaming, enabled: true },
            } } },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));

        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(
            lifecycle.getSnapshot(), null, { accountScope: scope, conversationScope: null }));
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const mounted = new AbortController();
        try {
            await lifecycle.toggle(null);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', sessionId: control, canCommitInput: true });
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the installed visual feature');
            const view = { key: 'tab', title: 'Draft', url: null, browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 1 };
            const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
            const picker = feature.mountVoiceBrowserPicker({
                accountLifetime,
                machineId: 'machine', processingDestination: 'Local conversation',
                listViews: () => [view], readView: () => view,
            }, mounted.signal);
            expect(picker?.disclose({ key: view.key, access: 'see' })?.share()).toBe(true);

            const speak = async (text: string) => {
                if (!lifecycle.getSnapshot().canCommitInput) await adapter.toggle({ sessionId: control });
                const before = startTurnRpc.mock.calls.length;
                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: text, confidence: 0.9 }] });
                await lifecycle.commitInput(control);
                expect(startTurnRpc).toHaveBeenCalledTimes(before + 1);
                const { message } = startTurnRpc.mock.calls[before]![0].payload as { message: string };
                expect(message).toContain(text);
                return message;
            };
            const nothing = 'Nothing is shared with Voice now';
            const first = await speak('What does this page say?');
            // This Agent has no image destination, so it only receives the shared tab description.
            expect(first).toContain(feature.readSharedContext('text_only'));
            expect(first).not.toContain('media.annotation.apply');
            expect(first).not.toContain(nothing);
            expect(await speak('What else is on this page?')).toContain('A Browser tab is shared');
            feature.stopSharing();
            const ended = await speak('Is this page still shared?');
            expect(ended).not.toContain('A Browser tab is shared');
            expect(ended).toContain(nothing);
            for (const [source, target] of [
                ['window', { kind: 'window', displayId: 'screen', pid: 4, windowId: 2 }],
                ['display', { kind: 'display', displayId: 'screen' }],
            ] as const) {
                await feature.reviewComputerShare({
                    source: { machineId: 'machine', target, provider: 'cua' }, access: 'see', processingDestination: 'Local conversation',
                }, { sourceId: source, signal: mounted.signal, accountLifetime }).share();
                const message = await speak(`What does this ${source} say?`);
                expect(message).toContain(`A Computer ${source} is shared`);
                expect(message).toContain('computer.query');
                expect(message).not.toMatch(/screenshot|picture|computer\.capture/i);
                feature.stopSharing();
            }
        } finally {
            mounted.abort();
            await lifecycle.stop(control);
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
        }
    });

    it('does not send the shared Browser in the next question after spoken Stop sharing during preparation', async () => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const storage = await getStorage();
        const { profileScope: scope, settings } = storage.getState();
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true, endpointing: { silenceMs: 0, minSpeechMs: 0 } },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));

        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(
            lifecycle.getSnapshot(), null, { accountScope: scope, conversationScope: null }));
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const mounted = new AbortController();
        const modelReply = createDeferred<ReturnType<typeof createTurnReadReply>>();
        const reachedModel = createDeferred<void>();
        const say = (transcript: string) => emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
        try {
            await lifecycle.toggle(null);
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the installed visual feature');
            const view = { key: 'tab', title: 'Draft', url: null, browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 1 };
            const picker = feature.mountVoiceBrowserPicker({
                accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
                machineId: 'machine', processingDestination: 'Local conversation',
                listViews: () => [view], readView: () => view,
            }, mounted.signal);
            expect(picker?.disclose({ key: view.key, access: 'see' })?.share()).toBe(true);
            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
            readTurnRpc.mockImplementationOnce(() => { reachedModel.resolve(); return modelReply.promise; });
            say('What is in this draft?');
            await reachedModel.promise;
            expect(startTurnRpc.mock.lastCall?.[0].payload).toMatchObject({ message: expect.stringContaining('A Browser tab is shared') });
            await vi.waitFor(() => {
                expect(lifecycle.getSnapshot().mode).toBe('thinking');
                expect(speechRecStart.mock.calls.length).toBeGreaterThan(1);
            });
            say('Stop sharing.');
            await vi.waitFor(() => expect(feature.readVoiceVisualSelection(getVoiceSessionAttemptId()!)).toBeNull());
            modelReply.resolve(createTurnReadReply({ assistantText: 'The draft is open.' }));
            await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));

            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: 'Ready.' }));
            say('Can you still see my screen?');
            await vi.waitFor(() => expect(startTurnRpc).toHaveBeenCalledTimes(2));
            const { message, images } = ExecutionRunTurnStreamStartRequestSchema.parse(startTurnRpc.mock.lastCall?.[0].payload);
            expect(message).toContain('Can you still see my screen?');
            expect(message).not.toContain('A Browser tab is shared');
            expect(message).toContain('Nothing is shared with Voice now');
            expect(images ?? []).toEqual([]);
        } finally {
            modelReply.resolve(createTurnReadReply({ assistantText: '' }));
            mounted.abort();
            await lifecycle.stop(control);
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
        }
    });

    it.each(['listening', 'thinking', 'speaking'] as const)('resumes one paused Browser step for spoken Continue while %s', async phase => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const storage = await getStorage();
        const { profileScope: scope, settings } = storage.getState();
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true, endpointing: { silenceMs: 0, minSpeechMs: 0 } },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
            } } },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const say = (transcript: string) => emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(
            lifecycle.getSnapshot(), null, { accountScope: scope, conversationScope: null }));
        const mounted = new AbortController();
        let finishReply: (() => void) | undefined;
        let playbackStartedAt = 0;
        let queued: Promise<unknown> | undefined;
        try {
            await lifecycle.toggle(null);
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the installed visual feature');
            const view = { key: 'tab', title: 'Draft', url: null, browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 1 };
            const picker = feature.mountVoiceBrowserPicker({
                accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
                machineId: 'machine', processingDestination: 'Local conversation',
                listViews: () => [view], readView: () => view,
            }, mounted.signal);
            expect(picker?.disclose({ key: view.key, access: 'use' })?.share()).toBe(true);
            const selection = feature.readVoiceVisualSelection(getVoiceSessionAttemptId()!);
            if (!selection) throw new Error('Expected the shared Browser');
            const editPage = vi.fn(async () => ({ ok: true, result: {} } as const));
            const execute = feature.bindMountedBrowserTools(selection, editPage);
            const edit = (value: string) => execute('browser.automation.setValue', { payload: { locator: '#date', value } }, value);
            expect(await edit('Monday')).toMatchObject({ ok: true });

            if (phase === 'speaking') {
                expoSpeechSpeak.mockImplementationOnce((_, options) => {
                    finishReply = options.onDone;
                    playbackStartedAt = Date.now();
                    options.onStart?.();
                });
                readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: 'I am working on the draft.' }));
                say('How is the draft coming along?');
                await waitForLocalVoiceState(state => state.status === 'speaking');
            } else if (phase === 'thinking') {
                const reply = createDeferred<ReturnType<typeof createTurnReadReply>>();
                finishReply = () => reply.resolve(createTurnReadReply({ assistantText: 'I am working on the draft.' }));
                readTurnRpc.mockReturnValueOnce(reply.promise);
                say('How is the draft coming along?');
                await vi.waitFor(() => {
                    expect(lifecycle.getSnapshot().mode).toBe('thinking');
                    expect(speechRecStart.mock.calls.length).toBeGreaterThan(1);
                });
            }
            const turnsBeforeContinue = startTurnRpc.mock.calls.length;
            feature.browserWork.pause('voice');
            expect(feature.browserWork.read()?.hold).toBe('paused');
            queued = edit('Tuesday');
            expect(editPage).toHaveBeenCalledOnce();
            const afterEchoGuard = phase === 'speaking'
                ? vi.spyOn(Date, 'now').mockReturnValue(playbackStartedAt + DEFAULT_TEXTUAL_ECHO_GUARD.justStartedGuardMs + 1)
                : undefined;
            try {
                const captureStarts = speechRecStart.mock.calls.length;
                say('Continue.');
                await vi.waitFor(() => expect(editPage).toHaveBeenCalledTimes(2));
                await expect(queued).resolves.toMatchObject({ ok: true });
                expect(feature.browserWork.read()?.hold).toBeNull();
                expect(startTurnRpc).toHaveBeenCalledTimes(turnsBeforeContinue);

                if (phase === 'speaking') {
                    await vi.waitFor(() => expect(speechRecStart.mock.calls.length).toBeGreaterThan(captureStarts));
                    expect(lifecycle.getSnapshot().mode).toBe('speaking');

                    for (const sharing of [true, false]) {
                        if (!sharing) feature.stopSharing(selection);
                        const rearmAfterBackchannel = speechRecStart.mock.calls.length;
                        say('Continue.');
                        await vi.waitFor(() => expect(speechRecStart.mock.calls.length).toBeGreaterThan(rearmAfterBackchannel));
                        expect(lifecycle.getSnapshot().mode).toBe('speaking');
                        expect(startTurnRpc).toHaveBeenCalledTimes(turnsBeforeContinue);
                    }
                }
                finishReply?.();
                await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));
                readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: 'Going on.' }));
                say('Continue.');
                await vi.waitFor(() => expect(startTurnRpc).toHaveBeenCalledTimes(turnsBeforeContinue + 1));
                expect(startTurnRpc.mock.lastCall?.[0].payload).toMatchObject({ message: expect.stringContaining('Continue.') });
                expect(editPage).toHaveBeenCalledTimes(2);
            } finally {
                afterEchoGuard?.mockRestore();
            }
        } finally {
            finishReply?.();
            mounted.abort();
            await lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
            await queued;
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
        }
    });

    it.each([
        { by: 'voice', phase: 'preparing', command: 'Take control' },
        { by: 'tap', phase: 'preparing', command: 'Take control' },
        { by: 'voice', phase: 'speaking', command: 'Take control' },
        { by: 'tap', phase: 'speaking', command: 'Take control' },
        { by: 'voice', phase: 'speaking', command: 'Pause' },
        { by: 'tap', phase: 'speaking', command: 'Pause' },
        { by: 'tap', phase: 'preparing', command: 'Pause' },
        { by: 'voice', phase: 'preparing', command: 'Pause', idleAccess: 'see' },
        { by: 'voice', phase: 'preparing', command: 'Pause', idleAccess: 'use' },
    ] as const)('handles the shared Browser during $phase for $command by $by ($idleAccess)', async ({ by, phase, command, idleAccess }) => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const storage = await getStorage();
        const { profileScope: scope, settings } = storage.getState();
        if (!scope) throw new Error('Expected the signed-in Voice Account');
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true, endpointing: { silenceMs: 0, minSpeechMs: 0 } },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));

        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId(adapter.id);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(
            lifecycle.getSnapshot(), null, { accountScope: scope, conversationScope: null }));
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const mounted = new AbortController();
        const modelReply = createDeferred<ReturnType<typeof createTurnReadReply>>();
        const browserReply = createDeferred<{ ok: false; errorCode: 'human_interrupted'; error: 'human_interrupted' }>();
        const reachedModel = createDeferred<void>();
        const reachedBrowser = createDeferred<void>();
        let browserInput: Promise<unknown> | undefined;
        try {
            await lifecycle.toggle(null);
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the installed visual feature');
            const view = { key: 'tab', title: 'Draft', url: null, browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 1 };
            const picker = feature.mountVoiceBrowserPicker({
                accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
                machineId: 'machine', processingDestination: 'Local conversation',
                listViews: () => [view], readView: () => view,
            }, mounted.signal);
            expect(picker?.disclose({ key: view.key, access: idleAccess ?? 'use' })?.share()).toBe(true);
            const selection = feature.readVoiceVisualSelection(getVoiceSessionAttemptId()!);
            if (!selection) throw new Error('Expected the shared Browser');
            const holds: Array<'paused' | 'taken' | null> = [];
            const unsubscribeWork = feature.browserWork.subscribe(() => holds.push(feature.browserWork.read()?.hold ?? null));
            try {
                const firstText = 'I am working on the draft.';
                const { expoSpeechStop } = await import('./localVoiceEngine.testHarness');
                startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
                if (phase === 'speaking') {
                    expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); });
                    readTurnRpc.mockResolvedValueOnce(ExecutionRunTurnStreamReadResponseSchema.parse({
                        streamId: 'stream-1', events: [{ t: 'voice_output', output: {
                            v: 1, kind: 'speech_segment', turnId: 'stream-1', seq: 0, segmentId: 'stream-1:0', text: firstText,
                        } }], nextCursor: 1, done: false,
                    }));
                }
                readTurnRpc.mockImplementationOnce(() => {
                    reachedModel.resolve();
                    return modelReply.promise;
                });
                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Fill in the date field', confidence: 0.9 }] });
                await reachedModel.promise;
                await vi.waitFor(() => expect(speechRecStart.mock.calls.length).toBeGreaterThan(1));

                if (idleAccess) {
                    await vi.waitFor(() => expect(lifecycle.getSnapshot().mode).toBe('thinking'));
                    const beforePause = speechRecStart.mock.calls.length;
                    emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: command, confidence: 0.9 }] });
                    await vi.waitFor(() => expect(speechRecStart.mock.calls.length).toBeGreaterThan(beforePause));
                    expect(cancelTurnRpc).not.toHaveBeenCalled();
                    emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Stop', confidence: 0.9 }] });
                    await vi.waitFor(() => expect(cancelTurnRpc).toHaveBeenCalledOnce());
                    expect(startTurnRpc).toHaveBeenCalledOnce();
                    return;
                }

                const execute = feature.bindMountedBrowserTools(selection, async () => {
                    reachedBrowser.resolve();
                    return browserReply.promise;
                });
                browserInput = execute('browser.automation.setValue', { payload: { locator: '#date', value: 'Monday' }, timeoutMs: 1000 }, 'edit');
                await reachedBrowser.promise;
                expect(feature.browserWork.read()?.steps[0]?.status).toBe('running');
                await vi.waitFor(() => expect(lifecycle.getSnapshot().mode).toBe(phase === 'speaking' ? 'speaking' : 'thinking'));
                const stopped = expoSpeechStop.mock.calls.length;
                const afterEchoGuard = by === 'voice' && phase === 'speaking'
                    ? vi.spyOn(Date, 'now').mockReturnValue(Date.now() + DEFAULT_TEXTUAL_ECHO_GUARD.justStartedGuardMs + 1)
                    : undefined;
                try {
                    if (by === 'voice') {
                        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: command, confidence: 0.9 }] });
                    } else {
                        const { VoiceBrowserWorkCard } = await import('@/components/voice/presence/VoiceBrowserWorkCard');
                        const card = await renderScreen(React.createElement(VoiceBrowserWorkCard, { onStop: () => feature.browserWork.cancel() }));
                        mountedUiScreens.add(card);
                        const id = command === 'Take control' ? 'take' : 'pause';
                        const button = card.findByTestId(`voice-browser-work-${id}`);
                        expect(button).not.toBeNull();
                        await act(async () => button!.props.onPress({ nativeEvent: {} }));
                    }
                    await vi.waitFor(() => expect(holds).toContain('paused'));
                } finally {
                    afterEchoGuard?.mockRestore();
                }
                await vi.waitFor(() => expect(cancelTurnRpc).toHaveBeenCalledOnce());
                if (phase === 'speaking') expect(expoSpeechStop.mock.calls.length).toBeGreaterThan(stopped);
                modelReply.resolve(createTurnReadReply({ assistantText: 'Superseded reply' }));
                await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));
                expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(phase === 'speaking' ? [firstText] : []);
                expect(startTurnRpc).toHaveBeenCalledOnce();

                const freshWords = 'What time is the appointment?';
                const freshReply = 'The appointment is at noon.';
                expoSpeechSpeak.mockImplementation((_, options) => { options.onStart?.(); options.onDone?.(); });
                startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
                readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: freshReply }));
                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: freshWords, confidence: 0.9 }] });
                await vi.waitFor(() => expect(expoSpeechSpeak.mock.lastCall?.[0]).toBe(freshReply));
                expect(startTurnRpc.mock.lastCall?.[0].payload).toMatchObject({ message: expect.stringContaining(freshWords) });
                await vi.waitFor(() => expect(lifecycle.getSnapshot().canCommitInput).toBe(true));

                const beforeStopSpeaking = speechRecStart.mock.calls.length;
                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Stop speaking', confidence: 0.9 }] });
                await vi.waitFor(() => expect(speechRecStart.mock.calls.length).toBeGreaterThan(beforeStopSpeaking));
                expect(feature.browserWork.read()?.phase).toBe('working');

                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Stop', confidence: 0.9 }] });
                await vi.waitFor(() => expect(feature.browserWork.read()?.phase).toBe('cancelled'));
                expect(startTurnRpc).toHaveBeenCalledTimes(2);
            } finally {
                unsubscribeWork();
            }
        } finally {
            modelReply.resolve(createTurnReadReply({ assistantText: '' }));
            browserReply.resolve({ ok: false, errorCode: 'human_interrupted', error: 'human_interrupted' });
            await browserInput;
            mounted.abort();
            await lifecycle.stop(control);
            unsubscribe();
            resetVoiceAdapterRegistryForTests();
        }
    });

    it.each([{ stops: false }, { stops: true }])('goes on after an approved request only while the person has not stopped the work: $stops', async ({ stops }) => {
        const [{ createLocalConversationVoiceAdapter }, { registerVoiceAdapters, resetVoiceAdapterRegistryForTests },
            { getRegisteredVoiceVisualFeature, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot }] = await Promise.all([
            import('@/voice/adapters/localConversation/localConversationAdapter'), import('@/voice/session/voiceAdapterRegistry'),
            import('@/voice/session/voiceSessionStore'),
        ]);
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice, providerId: 'local_conversation',
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', tts: { ...local.tts, autoSpeakReplies: false },
            } } } } } });
        const adapter = createLocalConversationVoiceAdapter();
        registerVoiceAdapters([adapter]);
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            status: 'connected', mode: 'listening', canStop: true });
        try {
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the installed visual feature');
            let finishReply = () => {};
            const running = new Promise<void>(resolve => { finishReply = resolve; });
            readTurnRpc.mockImplementation(async ({ payload }: SessionRequest) => {
                const { streamId } = ExecutionRunTurnStreamReadRequestSchema.parse(payload);
                await running;
                return { streamId, events: [{ t: 'done', assistantText: 'All right.', actions: [] }], nextCursor: 1, done: true };
            });
            const reply = localVoiceEngine.sendLocalVoiceAgentTextUpdate(VOICE_AGENT_GLOBAL_SESSION_ID, 'What is new?').catch(() => {});
            await waitForLocalVoiceBoundaryEvent(`rpc:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ}`);
            const started = startTurnRpc.mock.calls.length;
            const approved = createDeferred<void>();
            await feature.waitingRequests.follow({ actionId: 'browser.automation.setValue', input: {}, subject: new AbortController().signal,
                async run({ ask }) {
                    ask('request', { serverId: localVoiceHomeId, accountId: 'person' });
                    await approved.promise;
                    return { ok: true, result: { status: 'succeeded' } };
                } });
            approved.resolve();
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(startTurnRpc.mock.calls.length).toBe(started);
            const stopping = stops ? adapter.interrupt({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID }) : undefined;
            finishReply();
            await Promise.all([reply, stopping]);
            await vi.waitFor(() => expect(startTurnRpc.mock.calls.length).toBe(started + 1));
            const told = JSON.stringify(startTurnRpc.mock.calls.at(-1));
            expect(told).toContain('has ended');
            expect(told.includes('go on with what they asked for')).toBe(!stops);
        } finally {
            resetVoiceSessionStoreForTests();
            resetVoiceAdapterRegistryForTests();
        }
    });

    it('interrupts an in-flight local agent text update and surfaces the follow-up assistant reply', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: true,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });

        let resolveFirstRead: (value: VoiceAgentTurnStreamReadResult) => void = () => {
            throw new Error('Expected first stream read resolver');
        };
        const firstReadPromise = new Promise<VoiceAgentTurnStreamReadResult>((resolve) => {
            resolveFirstRead = resolve;
        });
        startTurnRpc
            .mockResolvedValueOnce({ streamId: 'stream-1' })
            .mockResolvedValueOnce({ streamId: 'stream-2' });
        readTurnRpc.mockImplementation(async ({ payload }: SessionRequest) => {
            const { streamId } = ExecutionRunTurnStreamReadRequestSchema.parse(payload);
            if (streamId === 'stream-1') {
                return await firstReadPromise;
            }
            return {
                streamId,
                events: [{ t: 'done', assistantText: 'Permission summary', actions: [] }],
                nextCursor: 1,
                done: true,
            };
        });

        const { voiceSessionBindingManager } = await import('@/voice/binding/voiceConversationBindingRuntime');
        await expect(voiceSessionBindingManager.ensureBound({
            adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            requestedTargetSessionId: null,
        })).resolves.toMatchObject({
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: 'voice-home-session',
        });

        const { sendLocalVoiceAgentTextUpdate } = localVoiceEngine;

        const first = sendLocalVoiceAgentTextUpdate('s1', 'Initial coding request');
        await waitForLocalVoiceBoundaryEvent('stream-start');
        expect(startTurnRpc.mock.calls.length).toBeGreaterThanOrEqual(1);
        // The start request's ingress precedes its ACK and owned stream. Join
        // read admission before asking a second update to interrupt that stream.
        await waitForLocalVoiceBoundaryEvent(`rpc:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ}`);

        const second = sendLocalVoiceAgentTextUpdate('s1', 'Permission required. Ask the human whether to allow it.');
        await waitForLocalVoiceBoundaryEvent(`rpc:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL}`);
        expect(cancelTurnRpc.mock.calls.length).toBeGreaterThanOrEqual(1);

        resolveFirstRead({
            streamId: 'stream-1',
            events: [],
            nextCursor: 0,
            done: false,
        });

        await expect(first).resolves.toBeUndefined();
        await expect(second).resolves.toBeUndefined();

        expect(cancelTurnRpc).toHaveBeenCalledWith({
            sessionId: 'voice-home-session',
            serverId: localVoiceHomeId,
            method: SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL,
            payload: { streamId: 'stream-1', runId: 'local-agent-run' },
        });
        expect(startTurnRpc).toHaveBeenCalledTimes(2);
    });

    it.each(['signed-out', 'created'] as const)('speaks the Session create outcome after an empty streamed follow-up (%s)', async outcome => {
        const storage = await getStorage();
        const settings = storage.getState().settings;
        const config = readLocalConversationVoiceSettings(settings.voice);
        storage.__setState({ settings: { ...settings, voice: { ...settings.voice,
            providers: { ...settings.voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent',
                agent: { ...config.agent, agentSource: 'session', prewarmOnConnect: false },
                tts: { ...config.tts, autoSpeakReplies: true, provider: 'device' },
                streaming: { ...config.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
        rememberLastUsedBackendSelection(storage.getState().settingsScope, {
            lastUsedBackendTarget: null, lastUsedAgent: 'claude',
        });
        expoSpeechSpeak.mockImplementation((_text, options) => {
            options?.onStart?.();
            queueMicrotask(() => options?.onDone?.());
        });
        localVoiceSpeechTranscription.mockResolvedValueOnce('Create a new Session in this project.');
        // Let the real binding create its separate Voice conversation before
        // replacing only the subsequent coding-Session daemon response.
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        const inventory = createReadyMachineAgentInventoryFixture([
            { agentId: 'claude', title: 'Claude' }, { agentId: 'codex', title: 'Codex' },
        ]);
        // Admission selects the ready default. The daemon may then report that
        // its credentials changed before launch; that actual outcome owns speech.
        const incumbent = machineRpcWithServerScope.getMockImplementation();
        const creationInputs: Array<ReturnType<typeof SessionSpawnNewInputV2Schema.parse>> = [];
        const { voiceConversationRuntimeMachine: machine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        let whileCreating: ReturnType<typeof machine.getSnapshot> | null = null;
        machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { protocolVersion: 1, projection: inventory.projection };
            }
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return inventory.capabilities;
            if (request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST) return { jobs: [] };
            if (request.method !== RPC_METHODS.SESSION_SPAWN_NEW) {
                if (!incumbent) throw new Error('Expected Machine daemon boundary');
                return incumbent(request);
            }
            whileCreating = machine.getSnapshot();
            const input = SessionSpawnNewInputV2Schema.parse(request.payload);
            creationInputs.push(input);
            if (outcome === 'signed-out') return SessionSpawnNewResultV1Schema.parse({
                type: 'error', code: 'spawn_failed', retryable: false,
                launchError: { kind: 'launch_error', code: 'agent_startup_failed', message: 'Agent startup failed',
                    failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error',
                        providerErrorMessage: 'Claude is signed out on the selected machine' } },
            });
            storage.getState().applySessions([createSessionFixture({ id: 'created-coding-session', serverId: localVoiceHomeId,
                active: true, activeAt: Date.now(),
                metadata: { machineId: 'machine-1', path: '/project', host: 'test', flavor: 'claude' },
            })]);
            return SessionSpawnNewResultV1Schema.parse({ type: 'success', disposition: 'created',
                sessionId: 'created-coding-session', executionTarget: input.executionTarget,
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
            });
        });
        const { publishMachineContributionRegistryProjectionInvalidation } =
            await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        publishMachineContributionRegistryProjectionInvalidation({ serverId: localVoiceHomeId, machineId: 'machine-1' }, 'authority');
        startTurnRpc.mockResolvedValueOnce({ streamId: 'create-session-action' })
            .mockResolvedValueOnce({ streamId: 'create-session-followup' });
        readTurnRpc.mockImplementation(async request => {
            const { streamId } = ExecutionRunTurnStreamReadRequestSchema.parse(request.payload);
            return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId, events: streamId === 'create-session-action' ? [
                { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 0,
                    effectId: 'create-session-outcome', action: { t: 'spawnSession', args: {
                        executionTarget: { serverId: localVoiceHomeId, machineId: 'machine-1' },
                        directory: { kind: 'path', path: '/project' },
                    } } } },
                { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: 1, text: '' } },
            ] : [{ t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: 0, text: '' } }],
                nextCursor: streamId === 'create-session-action' ? 2 : 1, done: true });
        });

        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);

        // Nothing was said since the person stopped, so a longer wait has the waiting sound.
        expect(whileCreating).toMatchObject({ state: 'thinking', silentSince: expect.any(Number) });
        expect(creationInputs).toHaveLength(1);
        expect(creationInputs[0]?.agentTarget).toEqual({ kind: 'agent',
            identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
        const spoken = expoSpeechSpeak.mock.calls.map(([text]) => text).join(' ');
        if (outcome === 'signed-out') {
            expect(spoken).toMatch(/Claude.*signed out/i);
            expect(spoken).toContain('Codex');
        } else {
            expect(spoken).toBe(t('voiceSurface.sessionCreated'));
        }
    });

    it('reopens the microphone on Interrupt while the reply and binding save are pending', async () => {
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { voiceSessionBindingManager } = await import('@/voice/binding/voiceConversationBindingRuntime');
        const { expoSpeechStop } = await import('./localVoiceEngine.testHarness');
        const { sync } = await import('@/sync/sync');
        const warm = await import('@/voice/runtime/daemonInference/warmDaemonVoiceInferenceOnVoiceHomeAttach');
        const storage = await getStorage();
        const { settings } = storage.getState();
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', spokenReplies: 'always',
            welcome: { ...voice.welcome, enabled: false },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent',
                stt: { ...local.stt, provider: 'happier.voice.openai-compat/stt', baseUrl: 'http://localhost:8000' },
                handsFree: { ...local.handsFree, enabled: false },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
            } } },
        } } });
        const adapter = createLocalConversationVoiceAdapter();
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        const bind = vi.spyOn(voiceSessionBindingManager, 'ensureBound');
        const warmSpeech = vi.spyOn(warm, 'warmDaemonVoiceInferenceOnVoiceHomeAttach');
        const ensureAgent = vi.spyOn(voiceAgentSessions, 'ensureRunning');
        let bindingSaveEntered = false;
        const releaseBindingSave = createDeferred<void>();
        let streamTailEntered = false;
        const streamTail = createDeferred<VoiceAgentTurnStreamReadResult>();
        let playbackStarted = false;
        let finishPlayback = () => {};
        const streamId = 'interrupted-recorded-reply';
        const text = 'The Agent started replying while its work is still in progress.';
        let turn: Promise<void> | undefined;
        let interruption: Promise<void> | undefined;
        let persistence: Promise<void> | undefined;
        try {
            await adapter.start({ sessionId: control, requestedTargetSessionAddress: null });
            expect(localVoiceSpeechOutputBoundary.fileRecording.start).toHaveBeenCalledTimes(1);
            const binding = await bind.mock.results[0]?.value;
            if (!binding) throw new Error('Expected the admitted Voice binding');
            expoSpeechSpeak.mockImplementationOnce((_text, options) => {
                finishPlayback = () => options.onDone?.();
                options.onStart?.();
                playbackStarted = true;
            });
            startTurnRpc.mockResolvedValueOnce({ streamId });
            readTurnRpc.mockResolvedValueOnce(ExecutionRunTurnStreamReadResponseSchema.parse({
                streamId, events: [{ t: 'voice_output', output: {
                    v: 1, kind: 'speech_segment', turnId: streamId, seq: 0, segmentId: `${streamId}:0`, text,
                } }], nextCursor: 1, done: false,
            })).mockImplementationOnce(() => {
                streamTailEntered = true;
                return streamTail.promise;
            });
            localVoiceSpeechTranscription.mockResolvedValueOnce('Keep working.');
            turn = localVoiceEngine.commitLocalVoiceInput(control);
            await vi.waitFor(() => {
                expect(playbackStarted, 'the first reply audio started').toBe(true);
                expect(streamTailEntered, 'the old turn reached the held stream read').toBe(true);
            });
            expect(adapter.getSnapshot()).toMatchObject({ status: 'connected', mode: 'speaking' });
            await sync.patchSessionMetadataWithRetry(binding.conversationSessionId, metadata => {
                const { voiceConversationBindingV1: _, ...rest } = metadata;
                return rest;
            }, { serverId: binding.conversationSessionAddress.serverId });
            setLocalVoiceHttpResponder(async request => {
                if (request.method === 'PATCH' && request.path === `/v2/sessions/${binding.conversationSessionId}`) {
                    bindingSaveEntered = true;
                    await releaseBindingSave.promise;
                }
                return undefined;
            });
            persistence = (await voiceSessionBindingManager.ensureBound({
                adapterId: adapter.id, controlSessionId: control, requestedTargetSessionId: null, deferPersistence: true,
            }))?.persistence;
            expect(persistence).toBeDefined();
            await vi.waitFor(() => expect(bindingSaveEntered, 'the binding save reached HTTP').toBe(true));

            const bindCount = bind.mock.calls.length;
            const warmCount = warmSpeech.mock.calls.length;
            const agentCount = ensureAgent.mock.calls.length;

            const speechStopCount = expoSpeechStop.mock.calls.length;
            interruption = adapter.bargeIn!({ sessionId: control });
            await vi.waitFor(() => expect(adapter.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening' }));
            expect(localVoiceSpeechOutputBoundary.fileRecording.start).toHaveBeenCalledTimes(2);
            expect(expoSpeechStop).toHaveBeenCalledTimes(speechStopCount + 1);
            expect(bind).toHaveBeenCalledTimes(bindCount);
            expect(warmSpeech).toHaveBeenCalledTimes(warmCount);
            expect(ensureAgent).toHaveBeenCalledTimes(agentCount);
            await interruption;
        } finally {
            releaseBindingSave.resolve();
            streamTail.resolve(ExecutionRunTurnStreamReadResponseSchema.parse({
                streamId, events: [{ t: 'voice_output', output: {
                    v: 1, kind: 'turn_final', turnId: streamId, seq: 1, text,
                } }], nextCursor: 2, done: true,
            }));
            finishPlayback();
            await Promise.all([persistence, turn, interruption]);
            setLocalVoiceHttpResponder(null);
            bind.mockRestore();
            warmSpeech.mockRestore();
            ensureAgent.mockRestore();
        }
        await adapter.stop({ sessionId: control });
        expect(adapter.getSnapshot()).toMatchObject({ status: 'disconnected' });
    });

    it('Say discards duplex input and suppresses old live output without cancelling the Agent or Current UI', async () => {
        const storage = await getStorage();
        const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...storage.getState().settings.voice, providerId: 'local_conversation', spokenReplies: 'always',
            welcome: { ...storage.getState().settings.voice.welcome, enabled: false },
            privacy: { ...storage.getState().settings.voice.privacy, currentUiContextMode: 'automatic' },
            providers: { ...storage.getState().settings.voice.providers,
                local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
                    stt: { ...local.stt, provider: 'device' },
                    handsFree: { ...local.handsFree, enabled: true },
                    tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
                    streaming: { ...local.streaming, enabled: true, ttsEnabled: true },
                } },
            },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const ui = await mountCurrentUi({ entity: { kind: 'issue', label: 'Retained context' }, commands: [] });
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        await localVoiceEngine.toggleLocalVoiceTurn(control, ui.port);
        await voiceAgentSessions.ensureRunning(control);
        const liveStarted = createDeferred<void>();
        const sayStarted = createDeferred<void>();
        const finalReply = createDeferred<VoiceAgentTurnStreamReadResult>();
        const firstText = 'The live Agent is still working.';
        const lateText = 'This later chunk must remain silent.';
        const sayText = 'Read this selected transcript answer.';
        let finishLive = () => {};
        let finishSay = () => {};
        expoSpeechSpeak.mockImplementation((text, options) => {
            options.onStart?.();
            if (text === sayText) {
                finishSay = () => options.onDone?.();
                sayStarted.resolve();
            } else if (text === firstText) {
                finishLive = () => options.onDone?.();
                liveStarted.resolve();
            } else {
                options.onDone?.();
            }
        });
        startTurnRpc.mockResolvedValueOnce({ streamId: 'say-takeover-live' });
        readTurnRpc.mockResolvedValueOnce(ExecutionRunTurnStreamReadResponseSchema.parse({
            streamId: 'say-takeover-live', events: [{ t: 'voice_output', output: {
                v: 1, kind: 'speech_segment', turnId: 'say-takeover-live', seq: 0,
                segmentId: 'say-takeover-live:0', text: firstText,
            } }], nextCursor: 1, done: false,
        })).mockImplementationOnce(() => finalReply.promise);
        const turn = localVoiceEngine.sendLocalVoiceAgentTextTurn(control, 'Keep working.', {
            localId: 'say-takeover-input', deliveryCommand: 'interrupt_and_send',
        });
        const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
        const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
        const { expoSpeechStop } = await import('./localVoiceEngine.testHarness');
        let saying: ReturnType<typeof executeVoiceSpeechAction> | undefined;
        const finishAgent = () => finalReply.resolve(ExecutionRunTurnStreamReadResponseSchema.parse({
            streamId: 'say-takeover-live', events: [
                { t: 'voice_output', output: { v: 1, kind: 'speech_segment', turnId: 'say-takeover-live',
                    seq: 1, segmentId: 'say-takeover-live:1', text: lateText } },
                { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: 'say-takeover-live',
                    seq: 2, text: firstText + ' ' + lateText } },
            ], nextCursor: 3, done: true,
        }));
        try {
            await liveStarted.promise;
            emitSpeechRecEvent('result', { isFinal: false, results: [{ transcript: 'Discard this partial', confidence: 0.9 }] });
            const stopsBefore = expoSpeechStop.mock.calls.length;
            saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: sayText });
            await sayStarted.promise;
            expect(expoSpeechStop.mock.calls.length).toBeGreaterThan(stopsBefore);
            expect(speechRecStop).toHaveBeenCalled();
            expect(cancelTurnRpc).not.toHaveBeenCalled();
            expect(voiceAgentSessions.isActive(control)).toBe(true);
            finishAgent();
            await turn;
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual([firstText, sayText]);
            expect(localVoiceTtsController.readSay()).toBe('speaking');
            emitSpeechRecEvent('end');
            expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: control });
            localVoiceTtsController.stopSay();
            expect(await saying).toEqual({ status: 'cancelled' });
            // Unchanged automatic metadata is delivered once per attempt.
            // A real mounted-owner transition proves Say kept its subscription.
            await ui.unmount();
            await localVoiceEngine.sendLocalVoiceAgentTextTurn(control, 'Do you still see this screen?', {
                localId: 'say-retained-context-input', deliveryCommand: 'interrupt_and_send',
            });
            const message = (startTurnRpc.mock.calls.at(-1)?.[0].payload as { message?: string }).message;
            expect(message).toContain('CURRENT UI CONTEXT');
            expect(message).toContain('"state":"unavailable"');
            expect(cancelTurnRpc).not.toHaveBeenCalled();
            // Stop and a later Agent turn do not restore discarded input. A
            // fresh explicit microphone action admits a clean capture again.
            expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: control });
            await localVoiceEngine.toggleLocalVoiceTurn(control);
            expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'recording', sessionId: control });
        } finally {
            finishAgent(); finishLive(); finishSay(); localVoiceTtsController.stopSay();
            await saying;
            await turn;
        }
    });

    it('Say discards duplex input while a delayed nonstream Agent reply remains silent', async () => {
        const storage = await getStorage();
        const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...storage.getState().settings.voice, providerId: 'local_conversation',
            welcome: { ...storage.getState().settings.voice.welcome, enabled: false },
            providers: { ...storage.getState().settings.voice.providers,
                local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
                    stt: { ...local.stt, provider: 'device' },
                    handsFree: { ...local.handsFree, enabled: true },
                    tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
                    streaming: { ...local.streaming, enabled: true, ttsEnabled: false },
                } },
            },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        await localVoiceEngine.toggleLocalVoiceTurn(control);
        await voiceAgentSessions.ensureRunning(control);
        const readEntered = createDeferred<void>();
        const sayStarted = createDeferred<void>();
        const final = createDeferred<VoiceAgentTurnStreamReadResult>();
        startTurnRpc.mockResolvedValueOnce({ streamId: 'say-nonstream-final' });
        readTurnRpc.mockImplementationOnce(async () => { readEntered.resolve(); return await final.promise; });
        const finishAgent = () => final.resolve(ExecutionRunTurnStreamReadResponseSchema.parse({
            streamId: 'say-nonstream-final', events: [{ t: 'voice_output', output: {
                v: 1, kind: 'turn_final', turnId: 'say-nonstream-final', seq: 0, text: 'Retain this late Agent answer.',
            } }], nextCursor: 1, done: true,
        }));
        let finishSay = () => {};
        expoSpeechSpeak.mockImplementation((text, options) => {
            options.onStart?.();
            if (text === 'Keep reading the selected answer.') {
                finishSay = () => options.onDone?.(); sayStarted.resolve();
            } else options.onDone?.();
        });
        const turn = localVoiceEngine.sendLocalVoiceAgentTextTurn(control, 'Finish the work.', {
            localId: 'say-nonstream-input', deliveryCommand: 'interrupt_and_send',
        });
        const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
        const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
        let saying: ReturnType<typeof executeVoiceSpeechAction> | undefined;
        try {
            await readEntered.promise;
            saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Keep reading the selected answer.' });
            await sayStarted.promise;
            finishAgent(); await turn;
            expect(cancelTurnRpc).not.toHaveBeenCalled();
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Keep reading the selected answer.']);
            expect(localVoiceTtsController.readSay()).toBe('speaking');
        } finally {
            finishAgent(); finishSay(); localVoiceTtsController.stopSay(); await saying; await turn;
        }
    });

    it.each(['engine', 'composer'] as const)('keeps newer Say while %s input waits for durable admission', async entry => {
        const storage = await getStorage();
        const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...storage.getState().settings.voice, providerId: 'local_conversation',
            welcome: { ...storage.getState().settings.voice.welcome, enabled: false },
            providers: { ...storage.getState().settings.voice.providers,
                local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
                    stt: { ...local.stt, provider: 'device' },
                    tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
                    streaming: { ...local.streaming, enabled: true, ttsEnabled: false },
                } },
            },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        await localVoiceEngine.toggleLocalVoiceTurn(control);
        await voiceAgentSessions.ensureRunning(control);
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
        const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
        const binding = voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control });
        if (!binding) throw new Error('Expected native Voice conversation');
        const adapter = createLocalConversationVoiceAdapter();
        const enqueueEntered = createDeferred<void>();
        const releaseEnqueue = createDeferred<void>();
        const enqueue = localVoicePendingEnqueue.getMockImplementation();
        if (!enqueue) throw new Error('Expected canonical pending HTTP boundary');
        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            const response = await enqueue(request);
            enqueueEntered.resolve(); await releaseEnqueue.promise; return response;
        });
        const startsBefore = startTurnRpc.mock.calls.length;
        const sending = entry === 'engine'
            ? localVoiceEngine.sendLocalVoiceAgentTextTurn(control, 'Retain this submitted work.')
            : sendVoiceSessionComposerText({ conversationSessionId: binding.conversationSessionId,
                text: 'Retain this submitted work.', getAdapter: () => adapter });
        const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
        const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
        const { localVoiceSpeechOutputBoundary } = await import('./localVoiceEngine.testHarness');
        const playback = localVoiceSpeechOutputBoundary.holdNextPlayback('device');
        let saying: ReturnType<typeof executeVoiceSpeechAction> | undefined;
        try {
            await enqueueEntered.promise;
            saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Keep this newer answer playing.' });
            await playback.started;
            releaseEnqueue.resolve();
            const result = await sending;
            if (entry === 'composer') expect(result).toMatchObject({ ok: true });
            expect(startTurnRpc.mock.calls.length).toBeGreaterThan(startsBefore);
            expect(cancelTurnRpc).not.toHaveBeenCalled();
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Keep this newer answer playing.']);
            expect(localVoiceTtsController.readSay()).toBe('speaking');
        } finally {
            releaseEnqueue.resolve(); playback(); localVoiceTtsController.stopSay(); await saying; await sending;
        }
    });

    it.each([
        { streamsSpeech: true, name: 'spoken piece by piece' },
        { streamsSpeech: false, name: 'spoken in one go' },
    ])('knows its own later words and marks exactly the interrupted answer: $name', async ({ streamsSpeech }) => {
        const storage = await getStorage();
        const { settings } = storage.getState();
        const local = readLocalConversationVoiceSettings(settings.voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...settings.voice, providerId: 'local_conversation', spokenReplies: 'always',
            welcome: { ...settings.voice.welcome, enabled: false },
            providers: { ...settings.voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, conversationMode: 'agent', stt: { ...local.stt, provider: 'device' },
                handsFree: { ...local.handsFree, enabled: true, endpointing: { silenceMs: 0, minSpeechMs: 0 } },
                tts: { ...local.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
                streaming: { ...local.streaming, enabled: true, ttsEnabled: streamsSpeech },
            } } },
        } } });
        speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        const hear = (transcript: string) => emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
        const control = VOICE_AGENT_GLOBAL_SESSION_ID;
        await localVoiceEngine.toggleLocalVoiceTurn(control);
        await voiceAgentSessions.ensureRunning(control);
        const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
        const { selectVoiceTranscriptEntriesForConversationSession } = await import('@/voice/transcript/voiceTranscriptSelectors');
        const { expoSpeechStop } = await import('./localVoiceEngine.testHarness');
        const conversation = voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: control })!.conversationSessionId;
        // The open Voice conversation demands its rows, as its page does.
        const { registerSessionRealtimeTranscriptConsumer } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
        let closeConversation = registerSessionRealtimeTranscriptConsumer(conversation);

        const pieces = ['The weather today is sunny and warm.', 'Tomorrow the harbour opens early for visitors.'];
        const answer = pieces.join(' ');
        const streamId = 'stream-later-words';
        // The computer writes the finished answer before it reports the end of the reply.
        const writeAnswer = (id: string, text: string) => publishLocalVoiceAssistantMessage({
            sessionId: conversation, id: `row-${id}`, localId: `${id}:assistant`, text,
            meta: { sentFrom: 'voice_agent', source: 'cli', happier: { kind: 'voice_agent_turn.v1', payload: {
                v: 1, epoch: 0, role: 'assistant', voiceAgentId: 'voice-agent', runId: 'run', streamId: id, ts: Date.now() } } },
        });
        const held = streamsSpeech ? pieces[1] : answer;
        const heldStarted = createDeferred<void>();
        let stopHeld = () => {};
        expoSpeechSpeak.mockImplementation((text, options) => {
            options.onStart?.();
            if (text !== held) return options.onDone?.();
            stopHeld = () => options.onStopped?.();
            heldStarted.resolve();
        });
        expoSpeechStop.mockImplementation(() => stopHeld());
        startTurnRpc.mockResolvedValueOnce({ streamId });
        readTurnRpc.mockImplementationOnce(async () => {
            await writeAnswer(streamId, answer);
            return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId, nextCursor: 3, done: true, events: [
                ...pieces.map((text, seq) => ({ t: 'voice_output', output: { v: 1, kind: 'speech_segment', turnId: streamId, seq, segmentId: `${streamId}:${seq}`, text } })),
                { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: 2, text: answer } },
            ] });
        });
        const turn = localVoiceEngine.sendLocalVoiceAgentTextTurn(control, 'What is new?', {
            localId: 'later-words-input', deliveryCommand: 'interrupt_and_send' });
        const readClock = Date.now.bind(Date);
        try {
            await heldStarted.promise;
            expect(localVoiceEngine.getLocalVoiceState().status).toBe('speaking');
            vi.spyOn(Date, 'now').mockImplementation(() => readClock() + 5_000);
            const turnsBefore = startTurnRpc.mock.calls.length;
            const capturesBefore = speechRecStart.mock.calls.length;
            hear('tomorrow the harbour opens early');
            await vi.waitFor(() => expect(speechRecStart.mock.calls.length).toBeGreaterThan(capturesBefore));
            expect(expoSpeechStop).not.toHaveBeenCalled();
            expect(startTurnRpc).toHaveBeenCalledTimes(turnsBefore);
            expect(localVoiceEngine.getLocalVoiceState().status).toBe('speaking');

            await writeAnswer('stream-other', 'Another answer that nobody interrupted.');
            const rows = await mountConversationRows(conversation);
            expect(rows.line(answer)).toBe(t('voicePresence.title'));
            startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-1' });
            readTurnRpc.mockResolvedValueOnce(createTurnReadReply({ assistantText: 'Calling her.' }));
            const interruption = 'please cancel that and call my mother instead now';
            hear(interruption);
            await turn;
            expect(expoSpeechStop).toHaveBeenCalled();
            await vi.waitFor(() => expect(startTurnRpc).toHaveBeenCalledTimes(turnsBefore + 1));
            expect(startTurnRpc.mock.lastCall?.[0].payload).toMatchObject({ message: expect.stringContaining(interruption) });
            closeConversation();
            closeConversation = registerSessionRealtimeTranscriptConsumer(conversation);
            const answers = selectVoiceTranscriptEntriesForConversationSession(storage.getState(), conversation)
                .filter(entry => entry.kind === 'assistant');
            expect(answers.filter(entry => entry.interrupted).map(entry => entry.text)).toEqual([answer]);
            expect(answers.map(entry => entry.text)).toContain('Another answer that nobody interrupted.');
            // The person reads the same: only the answer they spoke over says so.
            await vi.waitFor(() => expect(rows.line(answer)).toBe(t('voiceAssistant.interrupted')));
            expect(rows.line('Another answer that nobody interrupted.')).toBe(t('voicePresence.title'));
        } finally {
            stopHeld();
            await turn;
            closeConversation();
        }
    });

    it('streams agent deltas into chunked device TTS playback when enabled', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: true,
                                provider: 'device',
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: true,
                                ttsEnabled: true,
                                ttsChunkChars: 32,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });
        storage.__setState({
            ...storage.getState(),
            settings: {
                ...storage.getState().settings,
                voiceSettingsV1: storage.getState().settings.voice,
            },
        });

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });
        startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-tts-1' });
        // The canonical settings parser may retain the released 200-character
        // chunk size rather than this legacy fixture's smaller override. Keep
        // the stream comfortably above two admitted chunks so this composed
        // test proves queueing instead of depending on a stale threshold.
        const firstStreamedDelta = 'First streamed assistant sentence with enough content to cross the canonical chunk boundary. '.repeat(3).trim();
        const secondStreamedDelta = 'Second streamed assistant sentence continues beyond another canonical chunk boundary. '.repeat(3).trim();
        const finalStreamedText = `${firstStreamedDelta} ${secondStreamedDelta}`;
        readTurnRpc.mockResolvedValueOnce({
            streamId: 'stream-tts-1',
            events: [
                {
                    t: 'voice_output',
                    output: {
                        v: 1,
                        kind: 'speech_segment',
                        turnId: 'stream-tts-1',
                        seq: 0,
                        segmentId: 'stream-tts-1:segment:0',
                        text: firstStreamedDelta,
                    },
                },
                {
                    t: 'voice_output',
                    output: {
                        v: 1,
                        kind: 'speech_segment',
                        turnId: 'stream-tts-1',
                        seq: 1,
                        segmentId: 'stream-tts-1:segment:1',
                        text: secondStreamedDelta,
                    },
                },
                {
                    t: 'voice_output',
                    output: {
                        v: 1,
                        kind: 'turn_final',
                        turnId: 'stream-tts-1',
                        seq: 2,
                        text: finalStreamedText,
                    },
                },
            ],
            nextCursor: 3,
            done: true,
        });
        expoSpeechSpeak.mockImplementation((_text, options) => {
            options?.onStart?.();
            queueMicrotask(() => options?.onDone?.());
        });

        localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');

        const { toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        await toggleLocalVoiceTurn('s1');

        expect(startTurnRpc).toHaveBeenCalledTimes(1);
        await waitForLocalVoiceBoundaryEvent('speech', 2);
        expect(expoSpeechSpeak.mock.calls.length).toBeGreaterThan(1);
    });

    it('keeps single-shot speech playback when streaming speech is disabled', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: true,
                                provider: 'device',
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: true,
                                ttsEnabled: false,
                            },
                        } },
                    },
                },
            },
            sessions: {
                ...storage.getState().sessions,
                s1: { id: 's1', active: true, presence: 'online', modelMode: 'default', metadata: { flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } },
            },
        });

        ensureAgentRpc.mockResolvedValueOnce({ ok: true, runId: 'local-agent-run', created: true });
        startTurnRpc.mockResolvedValueOnce({ streamId: 'stream-tts-2' });
        // The same multi-segment stream that produces several chunks when
        // streaming speech is enabled; only ttsEnabled differs.
        const firstStreamedDelta = 'First streamed assistant sentence with enough content to cross the canonical chunk boundary. '.repeat(3).trim();
        const secondStreamedDelta = 'Second streamed assistant sentence continues beyond another canonical chunk boundary. '.repeat(3).trim();
        const finalStreamedText = `${firstStreamedDelta} ${secondStreamedDelta}`;
        readTurnRpc.mockResolvedValueOnce({
            streamId: 'stream-tts-2',
            events: [
                { t: 'voice_output', output: { v: 1, kind: 'speech_segment', turnId: 'stream-tts-2', seq: 0,
                    segmentId: 'stream-tts-2:segment:0', text: firstStreamedDelta } },
                { t: 'voice_output', output: { v: 1, kind: 'speech_segment', turnId: 'stream-tts-2', seq: 1,
                    segmentId: 'stream-tts-2:segment:1', text: secondStreamedDelta } },
                { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: 'stream-tts-2', seq: 2,
                    text: finalStreamedText } },
            ],
            nextCursor: 3,
            done: true,
        });
        expoSpeechSpeak.mockImplementation((_text, options) => {
            options?.onStart?.();
            queueMicrotask(() => options?.onDone?.());
        });

        localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');

        const { toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        await toggleLocalVoiceTurn('s1');

        expect(startTurnRpc).toHaveBeenCalledTimes(1);
        expect(expoSpeechSpeak).toHaveBeenCalledTimes(1);
        expect(expoSpeechSpeak.mock.calls[0]?.[0]).toBe(finalStreamedText);
    });

    it('retires the real Local Agent context admission synchronously on Account retirement', async () => {
        const storage = await getStorage();
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(activeServerId).not.toBe('');
        storage.__setState({
            ...storage.getState(),
            settings: {
                ...storage.getState().settings,
                experiments: true,
                featureToggles: {
                    ...storage.getState().settings.featureToggles,
                    voice: true,
                },
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    privacy: {
                        ...storage.getState().settings.voice.privacy,
                        currentUiContextMode: 'automatic',
                    },
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(storage.getState().settings.voice),
                            conversationMode: 'agent',
                            stt: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).stt,
                                baseUrl: 'http://localhost:8000',
                            },
                            tts: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).tts,
                                autoSpeakReplies: false,
                            },
                            agent: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                                prewarmOnConnect: true,
                            },
                            streaming: {
                                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming,
                                enabled: false,
                            },
                        } },
                    },
                },
            },
        });
        storage.__setState({
            ...storage.getState(),
            settings: {
                ...storage.getState().settings,
                voiceSettingsV1: storage.getState().settings.voice,
            },
        });

        const invocations: string[] = [];
        const uiForAccount = (accountId: string): CurrentUiContextMountedEnrichment => ({
            entity: { kind: 'issue', label: `${accountId}_CONTEXT` },
            commands: [{ title: `${accountId} command`, command: { kind: 'hostLocal',
                invoke: () => { invocations.push(accountId); return { ok: true }; },
            } }],
        });
        const currentUi = await mountCurrentUi(uiForAccount('account-a'));
        const agentStart = {
            resolve: null as ((value: VoiceRunStartAck) => void) | null,
        };
        ensureAgentRpc.mockImplementationOnce(
            () => new Promise<VoiceRunStartAck>((resolve) => {
                agentStart.resolve = resolve;
            }),
        );

        const {
            captureActiveServerAccountScopeLifetime,
            retireActiveServerAccountScopeLifetime,
        } = await import('@/sync/domains/scope/activeServerAccountScope');
        const admittedAccountLifetime = captureActiveServerAccountScopeLifetime();
        expect(admittedAccountLifetime?.scope).toEqual({
            serverId: activeServerId,
            accountId: 'account-a',
        });
        const { getVoiceAdapterRegistry } = await import('@/voice/session/voiceAdapterRegistry');
        // Exercise the capture admission directly. VoiceSessionRuntime has its
        // own Account-change lifecycle responsibility; mounting it here would
        // add a second retirement writer and would not decide whether the
        // retained Local Voice port itself is fenced.
        const start = localVoiceEngine.toggleLocalVoiceTurn(
            VOICE_AGENT_GLOBAL_SESSION_ID,
            currentUi.port,
        );
        await waitForLocalVoiceBoundaryEvent('agent-start');
        expect(ensureAgentRpc.mock.calls.length >= 1, 'local Agent start admission').toBe(true);
        const resolveAgentStart = agentStart.resolve;
        if (!resolveAgentStart) throw new Error('missing local agent start resolver');
        resolveAgentStart({ ok: true, runId: 'local-agent-run', created: true });
        await start;
        await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
        expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID), 'actual local Agent admission').toBe(true);
        const localAdapter = getVoiceAdapterRegistry().get('local_conversation');
        if (!localAdapter?.prepareTextTurn) throw new Error('local conversation adapter unavailable');
        const settingsBeforeRetirement = storage.getState().settings;

        // Retirement is synchronous at the Account owner. It revokes the exact
        // admitted Current UI port independently from later resource teardown.
        retireActiveServerAccountScopeLifetime();
        expect(admittedAccountLifetime?.isCurrent()).toBe(false);
        const wireTurnsBeforeLateEvents = startTurnRpc.mock.calls.length;
        await currentUi.switchAccount('account-b', uiForAccount('account-b'));
        storage.__setState({ settings: settingsBeforeRetirement });
        const accountBSnapshot = currentUi.port.readCurrentUiContext();
        expect(accountBSnapshot?.entity?.label).toBe('account-b_CONTEXT');
        const accountBCommand = accountBSnapshot?.commands.find(command => command.title === 'account-b command');
        if (!accountBCommand) throw new Error('Mounted Account B command unavailable');
        expect(startTurnRpc).toHaveBeenCalledTimes(wireTurnsBeforeLateEvents);
        expect(invocations).toEqual([]);
        readTurnRpc.mockResolvedValueOnce(createTurnReadReply({
            assistantText: 'This must not reach Account B.',
            actions: [
                { t: 'readCurrentUiContext', args: {} },
                attachVoiceAgentActionEffectId({
                    t: 'invokeCurrentUiCommand',
                    args: { commandId: accountBCommand.id },
                }, 'retired-local-agent-tool'),
            ],
        }));
        const onAccepted = vi.fn(async () => {});
        await expect(localAdapter.prepareTextTurn({ controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: 'voice-home-session', text: 'Run the retained tool.' })({ localId: 'retired-local-agent-turn', deliveryCommand: 'interrupt_and_send', onAccepted })).resolves.toBeUndefined();
        // Account retirement already aborted this run. The existing turn
        // boundary settles cancellation; acceptance and disclosure stay fenced.
        expect(onAccepted).not.toHaveBeenCalled();
        expect(startTurnRpc).toHaveBeenCalledTimes(wireTurnsBeforeLateEvents);

        await act(async () => {
            await Promise.resolve();
        });
        await localVoiceEngine.stopLocalVoiceSession();
        retireActiveServerAccountScopeLifetime();

        expect(invocations).toEqual([]);
        expect(startTurnRpc.mock.calls.slice(wireTurnsBeforeLateEvents)
            .map(([request]) => JSON.stringify(request.payload)).join('\n')).not.toContain('account-b_CONTEXT');
        await currentUi.unmount();
        expect(currentUi.port.readCurrentUiContext()).toBeNull();
    });


});
