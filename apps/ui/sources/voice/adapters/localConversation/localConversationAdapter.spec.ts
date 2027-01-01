import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as React from 'react';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { parseVoiceToolResultsFollowUp } from '@happier-dev/protocol/voice/toolResultsChannel';
import { VOICE_ACTION_FUNCTION_NAME } from '@happier-dev/protocol/voice/actions';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ExecutionRunTurnStreamStartRequestSchema, ExecutionRunTurnStreamStartV2RequestSchema,
  ExecutionRunTurnStreamReadRequestSchema, ExecutionRunTurnStreamReadResponseSchema } from '@happier-dev/protocol/execution/runs/streaming';
import { createDeferred, createSessionFixture, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import type { VoiceCurrentUiToolPort } from '@/voice/tools/currentUiContextToolPort';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import {
  expoSpeechSpeak, getStorage, loadLocalVoiceEngineWithCompatState, localVoiceAgentRpc,
  localVoiceHomeId, localVoiceRouteState, localVoiceSpeechOutputBoundary, registerLocalVoiceEngineHarnessHooks, sessionRpcWithServerScope, warmLocalVoiceEngineHarnessGraph,
  localVoicePendingEnqueue, localVoiceSessionSend, readLocalVoiceHttpRequests, waitForLocalVoiceBoundaryEvent, waitForLocalVoiceState,
} from '@/voice/local/localVoiceEngine.testHarness';

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());
const [
  { InjectedAuthProvider }, { MainAppTabStateProvider }, { AppPaneProvider },
  { CurrentUiContextProvider, usePublishCurrentUiContext }, { PluginSurfaceFocusEligibilityProvider },
  { useCurrentUiContextVoiceToolPort }, { TokenStorage }, { getActiveServerSnapshot },
] = await Promise.all([
  import('@/auth/context/AuthContext'),
  import('@/components/navigation/mobile/chrome/MainAppTabStateProvider'),
  import('@/components/appShell/panes/AppPaneProvider'),
  import('@/components/appShell/currentUiContext/CurrentUiContextProvider'),
  import('@/components/ui/presentation/PluginSurfaceFocusEligibility'),
  import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort'),
  import('@/auth/storage/tokenStorage'),
  import('@/sync/domains/server/serverRuntime'),
]);

function admittedProviderText() {
  const request = [...localVoiceAgentRpc.requests].reverse().find(request =>
    request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
    || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2);
  if (!request) throw new Error('No actual Agent turn was admitted');
  return (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2
    ? ExecutionRunTurnStreamStartV2RequestSchema : ExecutionRunTurnStreamStartRequestSchema).parse(request.input).message;
}

describe('local conversation voice adapter', () => {
  registerLocalVoiceEngineHarnessHooks();
  let adapter: ReturnType<typeof import('./localConversationAdapter')['createLocalConversationVoiceAdapter']>;
  beforeEach(async () => {
    await loadLocalVoiceEngineWithCompatState();
    const storage = await getStorage();
    const state = storage.getState();
    const config = readLocalConversationVoiceSettings(state.settings.voice);
    storage.__setState({ settings: { ...state.settings, voice: { ...state.settings.voice,
      providerId: 'local_conversation', providers: { ...state.settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...config, conversationMode: 'agent',
          agent: { ...config.agent, prewarmOnConnect: false } } } } } } });
    const { createLocalConversationVoiceAdapter } = await import('./localConversationAdapter');
    adapter = createLocalConversationVoiceAdapter();
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    registerVoiceAdapters([adapter]);
  });

  async function send(text: string, localId: string, onAccepted: () => Promise<void> = async () => {}) {
    await adapter.prepareTextTurn?.({ controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: 'voice-home-session', text })({ localId, deliveryCommand: 'interrupt_and_send', onAccepted });
  }

  async function startBoundCall() {
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const lifecycle = createVoiceSessionLifecycleController();
    lifecycle.setConfiguredProviderId(adapter.id);
    onTestFinished(() => lifecycle.dispose());
    await lifecycle.toggle({ sessionId: 's1', serverId: localVoiceHomeId });
  }

  it('toggle starts actual capture for the global Agent conversation', async () => {
    await adapter.toggle({ sessionId: 's1' });
    expect(adapter.getSnapshot()).toMatchObject({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      status: 'connected', mode: 'listening', canStop: true });
    const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
    expect(voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID }))
      .toMatchObject({ conversationSessionId: 'voice-home-session' });
  });

  it('carries the provider-owned current UI port into actual Agent turn input', async () => {
    localVoiceRouteState.pathname = '/settings/voice';
    localVoiceRouteState.segments = ['(app)', 'settings', 'voice'];
    const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
    if (!credentials) throw new Error('Mounted AppShell requires restored Account credentials');
    const storage = await getStorage();
    const state = storage.getState();
    const config = readLocalConversationVoiceSettings(state.settings.voice);
    storage.__setState({ settings: { ...state.settings, voice: { ...state.settings.voice,
      privacy: { ...state.settings.voice.privacy, currentUiContextMode: 'automatic', shareSessionSummary: false },
      providers: { ...state.settings.voice.providers, local_conversation: { schemaVersion: 1,
        config: { ...config, agent: { ...config.agent, prewarmOnConnect: true } } } } } } });
    const mountedPort: { current: VoiceCurrentUiToolPort | null } = { current: null };
    const enrichment = { entity: { kind: 'adapter_ui', label: 'PRIVATE_UI_LABEL_SENTINEL' }, commands: [] };
    function Publication() {
      usePublishCurrentUiContext(enrichment);
      mountedPort.current = useCurrentUiContextVoiceToolPort();
      return null;
    }
    const tree = React.createElement(InjectedAuthProvider, { credentials, children:
      React.createElement(MainAppTabStateProvider, { children: React.createElement(AppPaneProvider, { children:
        React.createElement(CurrentUiContextProvider, { children: React.createElement(PluginSurfaceFocusEligibilityProvider,
          { active: true, currentUiContextActive: true, children: React.createElement(Publication) }) }) }) }) });
    const responder = sessionRpcWithServerScope.getMockImplementation();
    if (!responder) throw new Error('Missing local Voice Socket RPC boundary');
    const screen = await renderScreen(tree);
    const prewarmEntered = createDeferred<void>();
    const prewarmReply = createDeferred<void>();
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
        || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) {
        prewarmEntered.resolve();
        await prewarmReply.promise;
      }
      return responder(request);
    });
    try {
      const currentUiContext = mountedPort.current;
      if (!currentUiContext) throw new Error('Actual mounted Current UI port unavailable');
      const currentUi = currentUiContext.readCurrentUiContext();
      expect(currentUi).toMatchObject({ navigation: { area: 'settings' }, entity: { label: 'PRIVATE_UI_LABEL_SENTINEL' } });
      const { createLocalConversationVoiceAdapter } = await import('./localConversationAdapter');
      adapter = createLocalConversationVoiceAdapter({ currentUiContext });
      const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
      registerVoiceAdapters([adapter]);
      await React.act(async () => {
        await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
        await prewarmEntered.promise;
        const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
        // Join prewarm while its daemon reply is held, so initialization must
        // settle through the real metadata/policy owners before the UI turn.
        const agentReady = voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
        prewarmReply.resolve();
        await agentReady;
        expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID), 'Actual Agent prewarm').toBe(true);
        await send('Read the current screen', 'provider-ui-turn');
      });
      expect(admittedProviderText()).toContain('CURRENT UI CONTEXT');
      expect(admittedProviderText()).toContain('"area":"settings"');
      expect(admittedProviderText()).toContain(`"screen":${JSON.stringify(currentUi?.navigation.screen)}`);
      expect(admittedProviderText()).not.toContain('PRIVATE_UI_LABEL_SENTINEL');
    } finally {
      prewarmReply.resolve();
      await screen.unmount();
    }
  });

  it('owns configured agent capabilities independently of the next provider selection', async () => {
    const storage = await getStorage();
    const selected = storage.getState().settings.voice;
    expect(adapter.resolveSurfaceCapabilities?.(selected)).toEqual({ allowsGlobalStart: true,
      controlSessionScope: 'global', requiresVoiceAgentFeature: true, bargeInEnabled: true, cancelResponse: 'immediate',
      // The default recognizer hears finished recordings, so a reply is stopped with a button.
      hearsWhileSpeaking: false, textReplies: true, canUseBrowserTools: true, holdToTalk: true });
    // A stored `local_direct` id folds into this adapter's own configuration at parse
    // (f5d18447478), so the next selection here is a different provider.
    expect(adapter.resolveSurfaceCapabilities?.({ ...selected, providerId: 'happier.voice.openai/realtime-openai' }))
      .toEqual(adapter.resolveSurfaceCapabilities?.(selected));
  });

  it('publishes the fixed Agent\'s exact runtime identity, and none when the Voice Agent follows the session', async () => {
    const storage = await getStorage();
    const selected = storage.getState().settings.voice;
    const config = readLocalConversationVoiceSettings(selected);
    const withAgent = (agent: Partial<typeof config.agent>) => ({ ...selected, providers: { ...selected.providers,
      local_conversation: { schemaVersion: 1, config: { ...config, agent: { ...config.agent, ...agent } } } } });
    expect(adapter.resolveSurfaceCapabilities?.(withAgent({ agentSource: 'agent', agentId: 'codex' })))
      .toMatchObject({ agentRuntime: { pluginId: 'happier.agent.codex', localId: 'codex' } });
    expect(adapter.resolveSurfaceCapabilities?.(withAgent({ agentSource: 'session', agentId: 'codex' })))
      .not.toHaveProperty('agentRuntime');
  });

  it('another surface toggle commits capture and resumes listening in its global conversation', async () => {
    const storage = await getStorage();
    const current = storage.getState();
    const firstSession = current.sessions.s1;
    if (!firstSession) throw new Error('Missing canonical first Session fixture');
    storage.__setState({ sessions: { ...current.sessions,
      's-next': createSessionFixture({ ...firstSession, id: 's-next', serverId: localVoiceHomeId }) } });
    await adapter.toggle({ sessionId: 's1' });
    expect(adapter.getSnapshot(), JSON.stringify(adapter.getSnapshot())).toMatchObject({
      sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, status: 'connected', mode: 'listening' });
    await adapter.toggle({ sessionId: 's-next' });
    expect(adapter.getSnapshot(), JSON.stringify(adapter.getSnapshot())).toMatchObject({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      status: 'connected', mode: 'listening', canStop: true });
  });

  it('does not retain synchronized Session updates in the actual Agent turn', async () => {
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    adapter.sendContextUpdate({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, update: 'SESSION_CONTEXT_SENTINEL' });
    await send('User request', 'session-context-turn');
    expect(admittedProviderText()).not.toContain('SESSION_CONTEXT_SENTINEL');
    expect(admittedProviderText()).toContain('User request');
  });

  it('admits only current-UI context through the active real Agent binding', async () => {
    const storage = await getStorage();
    const current = storage.getState();
    storage.__setState({ settings: { ...current.settings, voice: { ...current.settings.voice,
      privacy: { ...current.settings.voice.privacy, currentUiContextMode: 'automatic' } } } });
    expect(adapter.resolveContextChannel?.(storage.getState().settings.voice)).toBeNull();
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    await send('Initialize the Agent', 'initial-agent-turn');
    const channel = adapter.resolveContextChannel?.(storage.getState().settings.voice);
    expect(channel).not.toBeNull();
    channel?.sendContextualUpdate('SESSION_CONTEXT_SENTINEL', 'session_context');
    channel?.sendContextualUpdate('CURRENT_UI_SENTINEL', 'current_ui');
    await send('Read context', 'current-ui-turn');
    expect(admittedProviderText()).toContain('CURRENT_UI_SENTINEL');
    expect(admittedProviderText()).not.toContain('SESSION_CONTEXT_SENTINEL');
    await adapter.stop({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    expect(adapter.resolveContextChannel?.(storage.getState().settings.voice)).toBeNull();
  });

  it('reads a Brief through the connected unprewarmed Agent with its actual Inbox context', async () => {
    const { voiceHooks } = await import('@/voice/context/voiceHooks');
    const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
    const attention = { serverId: null, available: false, phase: 'idle' as const, runIds: [], refreshFailed: false,
      knownAt: null, hasMore: false, loadingMore: false, loadMoreFailed: false, retry: async () => {}, loadMore: async () => {} };
    const briefAdmitted = createDeferred<void>();
    const responder = sessionRpcWithServerScope.getMockImplementation();
    if (!responder) throw new Error('Missing local Voice Socket RPC boundary');
    sessionRpcWithServerScope.mockImplementation(async request => {
      const reply = await responder(request);
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
        || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) briefAdmitted.resolve();
      return reply;
    });
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    await adapter.setMuted({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, muted: true });
    setVoiceSessionSnapshot(adapter.getSnapshot());
    expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(false);
    try {
      expect(voiceHooks.onBriefRequested(VOICE_AGENT_GLOBAL_SESSION_ID, {
        source: { isDataReady: true, personalSessionListCoverageComplete: true },
        needsYouShelf: null,
        items: [], openApprovals: [], openUsageNotices: [], actionOperationEntries: [], friendRequests: [],
        sessionPresentation: { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] },
        workGroups: [], automationAttentionItems: [], workflowAttention: attention, automationAttention: attention,
        isLoading: false, showCaughtUp: true,
      })).toBe(true);
      await briefAdmitted.promise;
      expect(admittedProviderText()).toContain('INBOX BRIEF');
      expect(admittedProviderText()).toContain('Voice approvals are enabled');
      expect(admittedProviderText()).toContain('Use the canonical request tools to approve or deny');
    } finally {
      await adapter.stop({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
      setVoiceSessionSnapshot(adapter.getSnapshot());
    }
  });

  it('speaks the Home public Brief request through the connected Local Agent', async () => {
    const { InboxModelBoundary } = await import('@/hooks/inbox/useInboxModel');
    const { useVoiceBriefHomeRequest } = await import('@/components/voice/brief/useVoiceBriefHomeRequest');
    const { useVoiceBriefRequest } = await import('@/components/voice/brief/useVoiceBriefRequest');
    const { executeVoiceBriefOperation } = await import('@/components/voice/brief/voiceBriefActionRuntime');
    const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
    if (!credentials) throw new Error('Home Brief requires restored Account credentials');
    const storage = await getStorage();
    const state = storage.getState();
    const config = readLocalConversationVoiceSettings(state.settings.voice);
    storage.__setState({ settings: { ...state.settings, voice: { ...state.settings.voice,
      providers: { ...state.settings.voice.providers, local_conversation: { schemaVersion: 1,
        config: { ...config, tts: { ...config.tts, provider: 'device', autoSpeakReplies: true } } } } } } });
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    await adapter.setMuted({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, muted: true });
    setVoiceSessionSnapshot(adapter.getSnapshot());
    function HomeBrief() { useVoiceBriefRequest(); return null; }
    function Home() {
      const [open, setOpen] = React.useState(false);
      useVoiceBriefHomeRequest({ available: true, onOpen: () => setOpen(true) });
      return open ? React.createElement(InboxModelBoundary, { children: React.createElement(HomeBrief) }) : null;
    }
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials, children:
      React.createElement(MainAppTabStateProvider, { children: React.createElement(AppPaneProvider, { children:
        React.createElement(Home) }) }) }));
    const briefAdmitted = createDeferred<void>();
    const responder = sessionRpcWithServerScope.getMockImplementation();
    if (!responder) throw new Error('Missing local Voice Socket RPC boundary');
    sessionRpcWithServerScope.mockImplementation(async request => {
      const reply = await responder(request);
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
        || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) briefAdmitted.resolve();
      return reply;
    });
    try {
      await React.act(async () => { expect(executeVoiceBriefOperation('request').ok).toBe(true); });
      await briefAdmitted.promise;
      expect(admittedProviderText()).toContain('INBOX BRIEF');
      const request = [...localVoiceAgentRpc.requests].reverse().find(request =>
        request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2);
      expect(ExecutionRunTurnStreamStartV2RequestSchema.parse(request?.input)).toMatchObject({
        displayMessage: t('voiceMoments.briefMe'), userTranscript: { mode: 'suppress' },
      });
      const pending = readLocalVoiceHttpRequests().filter(request => request.method === 'POST'
        && /^\/v2\/sessions\/[^/]+\/pending$/.test(request.path));
      expect(pending).toHaveLength(1);
      expect(JSON.stringify(pending.map(request => request.body))).toContain(t('voiceMoments.briefMe'));
      expect(JSON.stringify(pending.map(request => request.body))).not.toContain('INBOX BRIEF');
      await waitForLocalVoiceBoundaryEvent('speech');
      expect(expoSpeechSpeak.mock.calls.some(([text]) => typeof text === 'string' && text.includes('Daemon reply'))).toBe(true);
      expect(adapter.getSnapshot()).toMatchObject({ status: 'connected', canStop: true, micMuted: true });
      expect(adapter.getSnapshot().errorMessage).toBeUndefined();
    } finally {
      await screen.unmount();
      await adapter.stop({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
      setVoiceSessionSnapshot(adapter.getSnapshot());
    }
  });

  it.each([
    { mode: 'alone', order: ['brief'], refuseSend: false },
    { mode: 'with a sibling Session send', order: ['send', 'brief'], refuseSend: false },
    { mode: 'after a machine lookup', order: ['lookup', 'brief'], refuseSend: false },
    { mode: 'before a machine lookup', order: ['brief', 'lookup'], refuseSend: false },
    ...([
      ['brief', 'send', 'lookup'], ['brief', 'lookup', 'send'], ['send', 'brief', 'lookup'],
      ['send', 'lookup', 'brief'], ['lookup', 'brief', 'send'], ['lookup', 'send', 'brief'],
    ] as const).map(order => ({ mode: `with an unclear send and lookup in order ${order.join(', ')}`, order, refuseSend: true })),
    { mode: 'with a second send blocked by the unclear first send', order: ['send', 'blockedSend', 'brief', 'lookup'], refuseSend: true },
  ] as const)(
    'reports a native Brief and respects the send outcome $mode', async ({ order, refuseSend }) => {
    const sendMessage = order.some(name => name === 'send');
    const lookup = order.some(name => name === 'lookup');
    const sendIndex = order.findIndex(name => name === 'send');
    const briefRuns = !refuseSend || order.findIndex(name => name === 'brief') < sendIndex;
    const providerInputs: string[] = [];
    const { InboxModelBoundary } = await import('@/hooks/inbox/useInboxModel');
    const { useVoiceBriefHomeRequest } = await import('@/components/voice/brief/useVoiceBriefHomeRequest');
    const { useVoiceBriefRequest } = await import('@/components/voice/brief/useVoiceBriefRequest');
    const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
    if (!credentials) throw new Error('Home Brief requires restored Account credentials');
    const storage = await getStorage();
    const state = storage.getState();
    const config = readLocalConversationVoiceSettings(state.settings.voice);
    storage.__setState({ settings: { ...state.settings, voice: { ...state.settings.voice,
      ...(sendMessage || lookup ? { spokenReplies: 'always' as const } : {}),
      ...(lookup ? { privacy: { ...state.settings.voice.privacy, shareDeviceInventory: true, shareFilePaths: false } } : {}),
      providers: { ...state.settings.voice.providers, local_conversation: { schemaVersion: 1,
        config: { ...config, tts: { ...config.tts, provider: 'device', autoSpeakReplies: true } } } } } } });
    if (sendMessage) await startBoundCall();
    else await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    await adapter.setMuted({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, muted: true });
    setVoiceSessionSnapshot(adapter.getSnapshot());
    function HomeBrief() { useVoiceBriefRequest(); return null; }
    function Home() {
      const [open, setOpen] = React.useState(false);
      useVoiceBriefHomeRequest({ available: true, onOpen: () => setOpen(true) });
      return open ? React.createElement(InboxModelBoundary, { children: React.createElement(HomeBrief) }) : null;
    }
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials, children:
      React.createElement(MainAppTabStateProvider, { children: React.createElement(AppPaneProvider, { children:
        React.createElement(Home) }) }) }));
    const responder = sessionRpcWithServerScope.getMockImplementation();
    if (!responder) throw new Error('Missing local Voice Socket RPC boundary');
    const nativeActionRead = createDeferred<void>();
    const briefAdmitted = createDeferred<void>();
    const streamInputs = new Map<string, string>();
    if (refuseSend) {
      const enqueue = localVoicePendingEnqueue.getMockImplementation();
      if (!enqueue) throw new Error('Missing local Voice Pending boundary');
      localVoicePendingEnqueue.mockImplementation(request => request.sessionId === 's1'
        ? Promise.resolve(Response.json({ pending: {} })) : enqueue(request));
    }
    const tools = {
      send: { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please run the checks.' } },
      blockedSend: { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'This must not go out.' } },
      lookup: { t: 'listMachines', args: {} },
      brief: { t: 'requestVoiceBrief', args: {} },
    };
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
        const { message } = ExecutionRunTurnStreamStartV2RequestSchema.parse(request.payload);
        providerInputs.push(message);
        const streamId = `native-brief-${providerInputs.length}`;
        streamInputs.set(streamId, message);
        if (message.includes('INBOX BRIEF')) briefAdmitted.resolve();
        return { streamId };
      }
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
        const { streamId } = ExecutionRunTurnStreamReadRequestSchema.parse(request.payload);
        if (streamId === 'native-brief-1') nativeActionRead.resolve();
        const actions = streamId === 'native-brief-1' ? order.map(name => tools[name]) : [];
        const events = [
          ...actions.map((action, seq) => ({ t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId,
            seq, effectId: `spoken-brief-test-${seq}`, action } })),
          { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: actions.length,
            text: actions.length ? '' : streamInputs.get(streamId)?.includes('INBOX BRIEF')
              ? 'Your Inbox is caught up.' : refuseSend ? 'I sent the checks request.' : lookup && parseVoiceToolResultsFollowUp(streamInputs.get(streamId))
                ? 'The machine test is available.' : 'The provider repeated both results.' } },
        ];
        return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId, events, nextCursor: events.length, done: true });
      }
      return responder(request);
    });
    try {
      let turn: ReturnType<typeof send> | undefined;
      await React.act(async () => {
        turn = send(refuseSend ? 'Brief me, tell the Session to run the checks, and list the machines'
          : lookup ? 'Tell me which machines are available and brief me'
          : sendMessage ? 'Send the checks request and brief me' : 'Brief me', 'spoken-brief-request');
        await nativeActionRead.promise;
      });
      if (briefRuns) await briefAdmitted.promise;
      await turn;
      if (briefRuns) {
        await waitForTestEvent(localVoiceSpeechOutputBoundary.subscribeSpeech,
          () => expoSpeechSpeak.mock.calls.some(([text]) => text === 'Your Inbox is caught up.'), spoken => spoken);
      }
      const spoken = expoSpeechSpeak.mock.calls.map(([text]) => text);
      if (refuseSend) {
        expect(localVoiceSessionSend.mock.calls).toEqual([[expect.objectContaining({ sessionId: 's1', message: 'Please run the checks.' })]]);
        const results = providerInputs.map(parseVoiceToolResultsFollowUp).filter(result => result !== null);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ toolResults: order.map((name, index) => name === 'send'
          ? { t: tools.send.t, result: { status: 'outcomeUnknown' } } : index > sendIndex
            ? { t: tools[name].t, result: { errorCode: 'tool_cancelled' } } : name === 'lookup'
            ? { t: tools.lookup.t, result: { items: expect.arrayContaining([expect.objectContaining({ label: 'test' })]) } }
            : { t: tools.brief.t }) });
        expect(JSON.stringify(results[0])).not.toContain('/Users/test');
        const speech = spoken.join(' ');
        expect(speech).not.toContain('I sent the checks request.');
        expect(speech.split(t('session.askRecord.unsure'))).toHaveLength(2);
        expect(speech).not.toContain('/Users/test');
      } else if (sendMessage) {
        expect(localVoiceSessionSend.mock.calls).toEqual([[expect.objectContaining({ sessionId: 's1', message: 'Please run the checks.' })]]);
        const queued = t('voiceSurface.sessionSendQueued', {});
        expect(spoken.filter(text => text === queued), JSON.stringify(spoken)).toHaveLength(1);
        expect(spoken.indexOf(queued)).toBeLessThan(spoken.indexOf('Your Inbox is caught up.'));
        const results = providerInputs.map(parseVoiceToolResultsFollowUp).filter(result => result !== null);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ toolResults: [{ t: 'sendSessionMessage' }, { t: 'requestVoiceBrief' }] });
        expect(spoken).not.toContain('The provider repeated both results.');
      } else if (lookup) {
        const results = providerInputs.map(parseVoiceToolResultsFollowUp).filter(result => result !== null);
        expect(results).toHaveLength(1);
        const machineResult = { t: 'listMachines', result: { items: expect.arrayContaining([expect.objectContaining({ label: 'test' })]) } };
        const briefResult = { t: 'requestVoiceBrief' };
        expect(results[0]).toMatchObject({ toolResults: order[0] === 'lookup'
          ? [machineResult, briefResult] : [briefResult, machineResult] });
        expect(JSON.stringify(results[0])).not.toContain('/Users/test');
        expect(spoken.filter(text => text === 'The machine test is available.')).toHaveLength(1);
      } else {
        expect(providerInputs).toHaveLength(2);
        expect(spoken).toHaveLength(2); // Existing Action read-back, then the one Brief answer.
      }
      expect(providerInputs.filter(input => input.includes('INBOX BRIEF'))).toHaveLength(briefRuns ? 1 : 0);
      expect(spoken.filter(text => text === 'Your Inbox is caught up.')).toHaveLength(briefRuns ? 1 : 0);
      expect(adapter.getSnapshot()).toMatchObject({ status: 'connected', canStop: true, micMuted: true });
      expect(adapter.getSnapshot().errorMessage).toBeUndefined();
    } finally {
      await screen.unmount();
      await adapter.stop({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
      setVoiceSessionSnapshot(adapter.getSnapshot());
    }
  });

  it.each(['before', 'after', 'next round', 'no lookup', 'correct missing recipient', 'failed beside', 'failed next', 'titles off',
    'typed automatic', 'speech off', 'unheard approval'] as const)(
    'reports the accepted send and any remaining work (%s)', async lookupOrder => {
    const storage = await getStorage();
    const state = storage.getState();
    const config = readLocalConversationVoiceSettings(state.settings.voice);
    const recipient = createSessionFixture({ ...state.sessions.s1, metadata: { ...state.sessions.s1.metadata,
      host: 'test', path: '/project', name: 'Marigold' } });
    const titlesAllowed = lookupOrder !== 'titles off';
    const failed = lookupOrder === 'failed beside' || lookupOrder === 'failed next';
    const spokenReplies = lookupOrder === 'speech off' ? 'off' : lookupOrder === 'typed automatic' ? 'automatic' : 'always';
    const canSpeak = spokenReplies === 'always';
    storage.__setState({ sessions: { ...state.sessions, s1: recipient },
      settings: { ...state.settings, voice: { ...state.settings.voice, spokenReplies,
        ...(lookupOrder === 'unheard approval' ? { canApproveRequests: true } : {}),
        privacy: { ...state.settings.voice.privacy, shareSessionSummary: titlesAllowed, shareDeviceInventory: !failed },
        providers: { ...state.settings.voice.providers, local_conversation: { schemaVersion: 1,
          config: { ...config, tts: { ...config.tts, provider: 'device', autoSpeakReplies: true } } } } } } });
    const checkMessage = 'Please run the checks.';
    const sent = t('voiceSurface.sessionSendQueued', titlesAllowed ? { title: 'Marigold' } : {});
    const sendAction = { t: 'sendSessionMessage', args: { sessionTitle: null, message: checkMessage } };
    const lookupAction = { t: 'listMachines', args: {} };
    const approvalId = '8743107f-75d2-47a3-847c-39959b805e29';
    const approval = lookupOrder === 'unheard approval' ? ApprovalRequestSchema.parse({
      v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'voice' }, requestedSurface: 'voice',
      actionId: 'settings.set', actionArgs: { anchor: 'voiceConversations.minSpeechMs', value: 1100 }, summary: 'Change the minimum speech duration.',
    }) : null;
    const account = approval ? await (await import('@/sync/ops/actions/actionAccountContext'))
      .captureLazyActionAccountContext(localVoiceHomeId) : null;
    if (approval && account) await account.createArtifactDocument({
      artifactId: approvalId, header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval),
    });
    const firstActions = lookupOrder === 'before' ? [lookupAction, sendAction]
      : approval ? [sendAction, { t: 'approval_request_get', args: { artifactId: approvalId } }]
      : lookupOrder === 'after' || lookupOrder === 'failed beside' || lookupOrder === 'titles off' ? [sendAction, lookupAction] : [sendAction];
    const actionsByRound = lookupOrder === 'next round' || lookupOrder === 'failed next' ? [firstActions, [lookupAction]] : [firstActions];
    const providerReply = !canSpeak ? 'I sent the message to Marigold.' : failed ? 'I could not list the machines.'
      : 'The test machine is available.';
    const correctMissingRecipient = lookupOrder === 'correct missing recipient';
    const noLookup = lookupOrder === 'no lookup' || correctMissingRecipient || !canSpeak;
    const direct = canSpeak && noLookup ? await (async () => {
      const { bindDirectVoiceTurn } = await import('../../../../../cli/src/agent/voice/agent/directVoiceTurn');
      const { createBackgroundTaskStreaming } = await import('../../../../../cli/src/providers/broker/backgroundTaskStreaming');
      let requests = 0;
      return bindDirectVoiceTurn(tools => createBackgroundTaskStreaming({
        tools, protocol: 'openai_chat_completions',
        async post(body) {
          requests += 1;
          if (correctMissingRecipient && requests === 2) {
            expect(localVoiceSessionSend).not.toHaveBeenCalled();
            const toolResult = Array.isArray(body.messages) ? body.messages.find(message =>
              message && typeof message === 'object' && !Array.isArray(message) && message.role === 'tool') : undefined;
            expect(toolResult).toMatchObject({ tool_call_id: 'send', content: expect.any(String) });
            const { content } = toolResult as { content: string };
            expect(JSON.parse(content)).toMatchObject({
              ok: false, errorCode: 'invalid_parameters',
              details: { issues: [expect.objectContaining({ path: ['sessionTitle'] })] },
            });
          }
          const call = requests === 1 || (correctMissingRecipient && requests === 2);
          const action = correctMissingRecipient && requests === 1
            ? { t: 'sendSessionMessage', args: { message: checkMessage } }
            : correctMissingRecipient ? { ...sendAction, args: { ...sendAction.args, sessionTitle: 'Marigold' } } : sendAction;
          const delta = call ? { content: 'The checks already passed.', tool_calls: [{ index: 0, id: requests === 1 ? 'send' : 'corrected', type: 'function',
            function: { name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(action) } }] }
            : requests === (correctMissingRecipient ? 3 : 2) ? {} : { content: 'The call is still open.' };
          return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } });
        },
      }));
    })() : null;
    const providerInputs: string[] = [];
    const speechBeforeFirstFollowUp: string[] = [];
    const responder = sessionRpcWithServerScope.getMockImplementation();
    if (!responder) throw new Error('Missing local Voice Socket RPC boundary');
    await startBoundCall();
    await adapter.setMuted({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, muted: true });
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
        const { message } = ExecutionRunTurnStreamStartV2RequestSchema.parse(request.payload);
        if (providerInputs.length === 1) speechBeforeFirstFollowUp.push(...expoSpeechSpeak.mock.calls.map(([text]) => text));
        providerInputs.push(message);
        return { streamId: `send-and-lookup-${providerInputs.length}` };
      }
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
        const { streamId } = ExecutionRunTurnStreamReadRequestSchema.parse(request.payload);
        const round = Number(streamId.slice('send-and-lookup-'.length));
        const prompt = providerInputs[round - 1];
        const result = direct ? await direct({ prompt, userText: prompt, signal: new AbortController().signal }) : null;
        const actions = result?.actions ?? (approval && round === 3
          ? [{ t: 'approval_request_decide', args: { artifactId: approvalId, decision: 'approve' } }]
          : actionsByRound[round - 1] ?? []);
        const reply = result?.text ?? (approval ? '' : !canSpeak && prompt.includes('end silently if nothing remains') ? '' : providerReply);
        const events = [
          ...actions.map((action, seq) => ({ t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId,
            seq, effectId: `${streamId}-action-${seq}`, action } })),
          { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: actions.length,
            text: round === 1 ? 'The checks already passed.' : actions.length ? '' : reply } },
        ];
        return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId, events, nextCursor: events.length, done: true });
      }
      return responder(request);
    });
    try {
      await send(correctMissingRecipient ? 'Tell Marigold to run the checks.' : noLookup ? 'Tell it to run the checks.' : approval
        ? 'Tell it to run the checks and check my open approvals.'
        : 'Tell it to run the checks, and which machines are available?', 'send-and-lookup');
      const followUps = providerInputs.map(parseVoiceToolResultsFollowUp).filter(result => result !== null);
      expect(localVoiceSessionSend.mock.calls, JSON.stringify(followUps)).toEqual([
        [expect.objectContaining({ sessionId: 's1', message: checkMessage })],
      ]);
      expect(followUps).toHaveLength(actionsByRound.length);
      if (!noLookup && !failed && !approval && titlesAllowed) {
        expect(followUps.at(-1)).toMatchObject({ toolResults: expect.arrayContaining([
          expect.objectContaining({ t: 'listMachines', result: expect.objectContaining({
            items: expect.arrayContaining([expect.objectContaining({ label: 'test' })]),
          }) }),
        ]) });
      }
      if (failed) {
        expect(followUps.at(-1)).toMatchObject({ toolResults: expect.arrayContaining([
          expect.objectContaining({ t: 'listMachines', result: expect.objectContaining({ ok: false }) }),
        ]) });
        expect(providerInputs.at(-1)).toContain('explain the failure plainly');
        if (lookupOrder === 'failed next') expect(providerInputs.at(-1)).not.toContain('already told the person');
      }
      if (!canSpeak) {
        expect(providerInputs.at(-1)).toContain('Report the actual outcome');
        expect(providerInputs.at(-1)).not.toContain('already told the person');
      }
      expect(speechBeforeFirstFollowUp).toEqual(canSpeak ? [sent] : []);
      expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(!canSpeak ? [] : noLookup || approval
        ? [sent] : [sent, providerReply]);
      if (approval && account) {
        expect(followUps[0]).toMatchObject({ toolResults: [expect.anything(), expect.objectContaining({
          result: expect.objectContaining({
            artifactId: approvalId, request: expect.objectContaining({ status: 'open' }),
          }),
        })] });
        await send('Yes.', 'unheard-approval-yes');
        expect(parseVoiceToolResultsFollowUp(providerInputs.at(-1))).toMatchObject({ toolResults: [
          expect.objectContaining({ result: expect.objectContaining({ ok: false, errorCode: 'spoken_decision_required' }) }),
        ] });
        expect((await account.fetchArtifact(approvalId))?.body).toBe(JSON.stringify(approval));
      }
      if (direct) {
        expect(adapter.getSnapshot().status).toBe('connected');
        await send('Are you still there?', 'after-silent-send');
        expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual([sent, 'The call is still open.']);
      }
    } finally {
      account?.dispose();
      await adapter.stop({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    }
  });

  it('projects a disconnected runtime as an unavailable local session', () => {
    expect(adapter.getSnapshot()).toMatchObject({ status: 'disconnected', mode: 'idle', canStop: false });
  });

  it('resumes connected listening after actual native capture finishes with no transcript', async () => {
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    expect(adapter.getSnapshot()).toMatchObject({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      status: 'connected', mode: 'listening', canStop: true });
  });

  it('projects physical mute from the actual capture owner', async () => {
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    await adapter.setMuted({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, muted: true });
    expect(adapter.getSnapshot()).toMatchObject({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, micMuted: true });
  });

  it.each([
    { shareAction: 'replace', watch: 'region', shouldSpeak: false },
    { shareAction: 'stop sharing', watch: 'region', shouldSpeak: false },
    { shareAction: 'keep', watch: 'region', shouldSpeak: true },
    { shareAction: 'replace', watch: 'run', shouldSpeak: true },
    { shareAction: 'stop sharing', watch: 'run', shouldSpeak: true },
    { shareAction: 'retire', watch: 'active region', shouldSpeak: true },
    { shareAction: 'upgrade', watch: 'active region', shouldSpeak: true },
    { shareAction: 'stop sharing', watch: 'active region', shouldSpeak: false },
    { shareAction: 'stop watching', watch: 'active region', shouldSpeak: false },
  ] as const)('handles a queued $watch report when the share action is $shareAction', async ({ shareAction, watch, shouldSpeak }) => {
    const [{ registerVoiceVisualFeature }, { startRunWatch }, { voiceHooks },
      { captureActiveServerAccountScopeLifetime }, { setVoiceSessionSnapshot }] = await Promise.all([
      import('@/voice/visual/registerVoiceVisualFeature'), import('@/voice/visual/voiceRunWatch'),
      import('@/voice/context/voiceHooks'),
      import('@/sync/domains/scope/activeServerAccountScope'), import('@/voice/session/voiceSessionStore'),
    ]);
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the active Home Account');
    const attempt = new AbortController();
    const feature = await registerVoiceVisualFeature({ attemptId: 'queued-region', signal: attempt.signal,
      readAccountScope: () => accountLifetime.scope });
    if (!feature.available) throw new Error('Expected visual Voice');
    const share = (windowId: number, access: 'see' | 'use' = 'see') => feature.reviewComputerShare({
      source: { machineId: 'machine-1', provider: 'cua', target: { kind: 'window', displayId: ':73', pid: 7, windowId } },
      access, processingDestination: 'Local conversation',
    }, { sourceId: `window-${windowId}`, signal: attempt.signal, accountLifetime }).share();
    const binding = await share(9);
    if (!('marks' in binding)) throw new Error('Expected the first shared window');

    const storage = await getStorage();
    const { settings } = storage.getState();
    const config = readLocalConversationVoiceSettings(settings.voice);
    storage.__setState({ settings: { ...settings, voice: { ...settings.voice,
      providers: { ...settings.voice.providers, local_conversation: { schemaVersion: 1,
        config: { ...config, tts: { ...config.tts, provider: 'device', autoSpeakReplies: true } } } } } } });
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    await adapter.setMuted({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, muted: true });
    setVoiceSessionSnapshot(adapter.getSnapshot());
    const fallback = sessionRpcWithServerScope.getMockImplementation();
    if (!fallback) throw new Error('Missing daemon transport responder');
    const reading = createDeferred<void>();
    const releaseRead = createDeferred<void>();
    const run = { runId: 'watched-run', callId: 'watched-call', sidechainId: 'watched-sidechain', intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1, finishedAtMs: 2, status: 'succeeded' };
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT && request.sessionId === 's1') {
        return { ok: true, status: 'succeeded', result: { run } };
      }
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
        reading.resolve();
        await releaseRead.promise;
      }
      return fallback(request);
    });
    const turn = send('A pending reply', 'held-turn-for-watch');
    try {
      await reading.promise;
      if (watch === 'run') {
        startRunWatch(feature.runWatch, { scope: accountLifetime.scope, sessionId: 's1', runId: run.runId });
        await vi.waitFor(() => expect(feature.runWatch.read()).toMatchObject({ status: 'finished' }));
        expect(feature.runWatch.readSpoken()).toBe(true);
      } else {
        feature.regionWatch.start(binding, receive => {
          receive({ status: 'frame', width: 1, height: 1, rgba: new Uint8Array([0, 0, 0, 255]) });
          if (watch === 'region') receive({ status: 'frame', width: 1, height: 1, rgba: new Uint8Array([255, 0, 0, 255]) });
          return () => {};
        }, undefined, false);
        expect(feature.regionWatch.read(binding)).toEqual({ kind: 'region', status: watch === 'region' ? 'changed' : 'watching', area: 'whole_picture' });
        if (watch === 'region') expect(feature.regionWatch.readSpoken()).toBe(true);
      }
      const report = watch === 'active region'
        ? (await import('@/voice/visual/resolveComputerRegionWatchMessage')).resolveComputerRegionWatchMessage({
          kind: 'region', status: 'unavailable', code: 'target_unavailable', area: 'whole_picture',
        })
        : t(watch === 'run' ? 'voicePresence.runWatch.finished' : 'voicePresence.heldPicture.screenChanged');
      const spoken = () => expoSpeechSpeak.mock.calls.map(([text]) => text);
      expect(spoken()).not.toContain(report);

      if (shareAction === 'replace') expect(await share(10)).toHaveProperty('marks');
      if (shareAction === 'upgrade') expect(await share(9, 'use')).toMatchObject({ access: 'use' });
      if (shareAction === 'retire') binding.release();
      if (shareAction === 'stop sharing') feature.stopSharing(watch === 'run' ? undefined : binding);
      if (shareAction === 'stop watching') feature.stopWatching(binding);
      expect(binding.signal.aborted).toBe(shareAction !== 'keep' && shareAction !== 'stop watching');
      if (watch === 'active region') {
        const stopped = shareAction === 'stop sharing' || shareAction === 'stop watching';
        expect(feature.regionWatch.read(binding)).toMatchObject({ status: stopped ? 'stopped' : 'unavailable' });
        if (stopped) expect(feature.readComputerShare()).toBe(shareAction === 'stop sharing' ? null : binding);
      }
      // Wait until speech queued after the Watch report has played.
      const marker = 'The speech queue reached the next notice.';
      expect(voiceHooks.onWatchReport(marker, () => true)).toBe(true);
      releaseRead.resolve();
      await turn;
      await vi.waitFor(() => expect(spoken()).toContain(marker));
      expect(spoken().filter(text => text === report)).toHaveLength(shouldSpeak ? 1 : 0);
    } finally {
      releaseRead.resolve();
      attempt.abort();
      await turn;
      await adapter.stop({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
      setVoiceSessionSnapshot(adapter.getSnapshot());
    }
  });

  it('interrupt settles a held actual Agent stream without hanging up', async () => {
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    const read = createDeferred<ReturnType<typeof ExecutionRunTurnStreamReadResponseSchema.parse>>();
    const fallback = sessionRpcWithServerScope.getMockImplementation();
    const reading = createDeferred<void>();
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
        reading.resolve();
        return read.promise;
      }
      if (!fallback) throw new Error('Missing daemon transport responder');
      return fallback(request);
    });
    const turn = send('A pending reply', 'interrupt-held-turn');
    await reading.promise;
    const interruption = adapter.interrupt({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    try {
      // Cancelling a reply retains the connection, including while the exact
      // daemon stream acknowledgement has not settled.
      expect(adapter.getSnapshot()).toMatchObject({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
        status: 'connected', mode: 'idle', canStop: true });
      await interruption;
      // The microphone was open before the reply, so Voice listens again.
      expect(adapter.getSnapshot()).toMatchObject({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
        status: 'connected', mode: 'listening', canStop: true });
      expect(localVoiceAgentRpc.readRetainedRun()?.status).toBe('running');
    } finally {
      read.resolve(ExecutionRunTurnStreamReadResponseSchema.parse({ streamId: 'stream-1', events: [], nextCursor: 0, done: true }));
      await interruption;
      await turn;
    }
  });

  it('text turns preserve durable acceptance and reach the actual Agent', async () => {
    await adapter.toggle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
    let accepted = false;
    await send('hello from composer', 'voice-local-1', async () => { accepted = true; });
    expect(accepted).toBe(true);
    expect(admittedProviderText()).toContain('hello from composer');
    expect(localVoiceAgentRpc.readRetainedRun()?.status).toBe('running');
  });

  it('mute is qualified by the resolved conversation control id', async () => {
    await adapter.toggle({ sessionId: 's1' });
    await adapter.setMuted({ sessionId: 's1', muted: true });
    expect(adapter.getSnapshot()).toMatchObject({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, micMuted: true });
    await adapter.setMuted({ sessionId: 'another-surface', muted: false });
    expect(adapter.getSnapshot().micMuted).not.toBe(true);
  });
});
