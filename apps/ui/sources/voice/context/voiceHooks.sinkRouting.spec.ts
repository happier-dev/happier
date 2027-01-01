import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readVoiceHostText } from '@/voice/session/types';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import { ExecutionRunTurnStreamStartRequestSchema, ExecutionRunTurnStreamStartResponseSchema, ExecutionRunTurnStreamReadResponseSchema, type ExecutionRunTurnStreamStartRequest } from '@happier-dev/protocol/execution/runs/index';
import { readStoredSessionMessages } from '@happier-dev/session-core/messages';
import { createStandaloneVoicePolicyHarness, prepareStandaloneVoicePolicyHarness } from '@/dev/testkit/harness/standaloneVoicePolicyHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRetainedVoiceAgentRpcBoundary } from '@/dev/testkit/harness/voiceAgentRpcBoundary';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import type { VoiceSession } from '@/realtime/types';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { createSessionFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForTestEvent } from '@/dev/testkit';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { DELIVERY_MUTE_HTTP_PATHS_V1, ChangeDeliveryMuteRequestV1Schema, followDeliveryMuteScopeKeyV1, type FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';

await prepareStandaloneVoicePolicyHarness();

const { storage } = await import('@/sync/domains/state/storage');
const { useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore');
const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');

const realtimeState = {
  started: false,
  hostAuthoredContext: 'session_context' as 'session_context' | 'current_ui_only',
  session: null as Pick<VoiceSession, 'sendContextualUpdate' | 'sendTextMessage'> | null,
};
const localProviderTurns = vi.fn<(input: ExecutionRunTurnStreamStartRequest) => void>();
const { createCurrentUiContextAutomaticUpdateProjector, voiceHooks } = await import('./voiceHooks');
const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getVoiceContextSinkForSession } = await import('./getVoiceContextSinkForSession');
const { executeSessionFollowAction } = await import('@/sync/api/session/sessionFollowApi');
const { readAccountDeliveryMutedScopes } = await import('@/activity/source/accountDeliveryMutes');
let TEST_SERVER_ID: string;
let fixture: Awaited<ReturnType<typeof createStandaloneVoicePolicyHarness>>;
let activation: Awaited<ReturnType<typeof fixture.activateLocalAgent>> | undefined;
let otherHomes: ReturnType<typeof createHomeGovernanceHarness> | undefined;
const CONTEXT_QUEUE_PROBE = 'CONTEXT_QUEUE_PROBE';
let cleanProbeMessage: string;
let mutedScopes: FollowDeliveryMuteScopeV1[];
let muteReads: number;
let lateReplies: Map<string, Readonly<{ localId: string; text: string }>>;
let lateReplyReads: string[];
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');

function readLateReplyFixture(path: string): Response | null {
  const match = /^\/v([12])\/sessions\/([^/]+)\/messages(?=\/|\?|$)/.exec(path);
  const localIdSegment = /\/by-local-id\/([^/?]+)$/.exec(path)?.[1];
  const reply = match?.[2] ? lateReplies.get(localIdSegment ?? match[2]) : undefined;
  if (localIdSegment) lateReplyReads.push(localIdSegment);
  if (!reply || !match?.[2]) return null;
  const { localId, text } = reply;
  const sessionId = match[2];
  const input = {
    id: `${sessionId}-input`, seq: 1, localId, sidechainId: null, messageRole: 'user',
    createdAt: 1, updatedAt: 1, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'What happened?' } } },
  };
  if (match[1] === '2' && path.endsWith(`/by-local-id/${localId}`)) {
    const turnId = `${sessionId}-turn`;
    return Response.json({ message: { ...input, acceptedTurnId: turnId,
      turn: { turnId, status: 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
        transcriptAnchors: { startUserMessageSeq: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 } } } });
  }
  if (match[1] !== '1') return null;
  const final = {
    id: `${sessionId}-answer`, seq: 2, localId: null, sidechainId: null, messageRole: 'agent', createdAt: 2, updatedAt: 2,
    content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'text', text } } } },
  };
  const after = Number(new URL(path, 'https://fixture.test').searchParams.get('afterSeq') ?? 0);
  return Response.json({ messages: [input, final].filter(row => row.seq > after), hasMore: false, nextAfterSeq: null });
}

async function probeLocalTurn(): Promise<string> {
  const callCount = localProviderTurns.mock.calls.length;
  await voiceAgentSessions.sendTurn(VOICE_AGENT_GLOBAL_SESSION_ID, CONTEXT_QUEUE_PROBE);
  expect(localProviderTurns).toHaveBeenCalledTimes(callCount + 1);
  const [request] = localProviderTurns.mock.calls[callCount]!;
  expect(request.displayMessage ?? request.message).toBe(CONTEXT_QUEUE_PROBE);
  return request.message;
}

async function bindLocalTarget(conversationSessionId = 'voice-conversation-1'): Promise<void> {
  voiceSessionBindingStore.getState().bind({
    adapterId: 'local_conversation',
    controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
    conversationSessionId,
    conversationSessionAddress: { serverId: TEST_SERVER_ID, sessionId: conversationSessionId },
    transcriptMode: 'native_session',
    targetSessionAddress: { serverId: TEST_SERVER_ID, sessionId: 's1' },
    updatedAt: 1,
  });
  // A clean bound turn includes routing guidance. Observe it at the real
  // daemon boundary before delivering the lifecycle event under test.
  cleanProbeMessage = await probeLocalTurn();
  localProviderTurns.mockClear();
}

function announcementTexts(sessionId: string): string[] {
  return readStoredSessionMessages(storage.getState(), sessionId).flatMap(message =>
    message.kind === 'agent-text' ? [message.text] : []);
}

describe('voiceHooks sink routing', () => {
  beforeEach(async () => {
    mutedScopes = [];
    muteReads = 0;
    lateReplies = new Map();
    lateReplyReads = [];
    const daemon = await createRetainedVoiceAgentRpcBoundary({
      handleOtherRpc: async (method, input) => {
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START) {
          localProviderTurns(ExecutionRunTurnStreamStartRequestSchema.parse(input));
          return ExecutionRunTurnStreamStartResponseSchema.parse({ streamId: 'context-stream' });
        }
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) return ExecutionRunTurnStreamReadResponseSchema.parse({
          streamId: 'context-stream', events: [{ t: 'done', assistantText: 'Probe reply', actions: [] }], nextCursor: 1, done: true });
        throw new Error(`Unexpected context Agent RPC: ${method}`);
      },
    });
    fixture = await createStandaloneVoicePolicyHarness({ mode: 'off',
      existingSession: createSessionFixture({ id: 'voice-conversation-1', active: true, activeAt: Date.now(), metadata: {
        path: '/voice', host: 'voice.test', flavor: 'claude',
        ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
        agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
      } }),
      sessions: ['s1', 's2', 'voice-hidden-s1'].map(id => createSessionFixture({ id, active: true, activeAt: Date.now(),
        metadata: { path: '/voice', host: 'voice.test', flavor: 'claude',
          agentRuntimeCapabilitiesV1: { localControl: { supported: true } } } })),
      dispatch: daemon.dispatch,
      handleRequest: async (path, init) => {
        if (path !== DELIVERY_MUTE_HTTP_PATHS_V1.account) return readLateReplyFixture(path);
        if (init?.method === 'PUT') {
          mutedScopes = [...mutedScopes, ChangeDeliveryMuteRequestV1Schema.parse(JSON.parse(String(init.body))).scope];
          return Response.json({ changed: true, disposition: 'muted' });
        }
        if (init?.method === 'DELETE') {
          const removed = followDeliveryMuteScopeKeyV1(ChangeDeliveryMuteRequestV1Schema.parse(JSON.parse(String(init.body))).scope);
          mutedScopes = mutedScopes.filter(scope => followDeliveryMuteScopeKeyV1(scope) !== removed);
          return Response.json({ changed: true, disposition: 'unmuted' });
        }
        muteReads += 1;
        return Response.json({ scopes: mutedScopes });
      },
    });
    TEST_SERVER_ID = getActiveServerSnapshot().serverId;
  });
  afterEach(async () => {
    try {
      if (voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID)) {
        // An accidental second foreground Follow queue is observable on the next
        // real provider turn, even if it produced no immediate transport call.
        expect(await probeLocalTurn()).toBe(cleanProbeMessage);
      }
    } finally {
      await activation?.dispose();
      activation = undefined;
      voiceSessionBindingStore.setState({ bindingsByConversationSessionId: {},
        runtimeBindingsByConversationSessionId: {}, persistedBindingsByConversationSessionId: {} });
      voiceHooks.onVoiceStopped();
      await otherHomes?.reset();
      otherHomes = undefined;
      await fixture?.dispose();
    }
  });
  beforeEach(async () => {
    resetVoiceAdapterRegistryForTests();
    registerVoiceAdapters([{
      id: 'happier.voice.elevenlabs/realtime-elevenlabs',
      engineKind: 'realtime',
      start: async () => {},
      stop: async () => {},
      toggle: async () => {},
      interrupt: async () => {},
      setMuted: async () => {},
      sendContextUpdate: ({ update }) => realtimeState.session?.sendContextualUpdate(update),
      sendContextText: ({ text }) => realtimeState.session?.sendTextMessage(text),
      resolveContextChannel: () => realtimeState.session ? {
        hostAuthoredContext: realtimeState.hostAuthoredContext,
        sendContextualUpdate: (update) => realtimeState.session?.sendContextualUpdate(update),
        sendTextMessage: (text) => realtimeState.session?.sendTextMessage(readVoiceHostText(text).text),
      } : null,
      getSnapshot: () => ({
        adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs', sessionId: 'realtime-s1',
        status: realtimeState.started ? 'connected' : 'disconnected', mode: 'idle', canStop: realtimeState.started,
      }),
    }, createLocalConversationVoiceAdapter()]);
    voiceSessionBindingStore.setState({
      bindingsByConversationSessionId: {},
      runtimeBindingsByConversationSessionId: {},
      persistedBindingsByConversationSessionId: {},
    });
    localProviderTurns.mockClear();
    cleanProbeMessage = CONTEXT_QUEUE_PROBE;
    realtimeState.started = false;
    realtimeState.hostAuthoredContext = 'session_context';
    realtimeState.session = null;
    voiceHooks.onVoiceStopped();
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: TEST_SERVER_ID, sessionId: 's1' });
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([{ serverId: TEST_SERVER_ID, sessionId: 's1' }]);
    setVoiceSessionSnapshot({
      adapterId: null,
      sessionId: null,
      status: 'disconnected',
      mode: 'idle',
      canStop: false,
    });

    const localConversationDefaults = readLocalConversationVoiceSettings(settingsDefaults.voice);
    const liveSessions = {
      s1: createSessionFixture({ id: 's1', serverId: TEST_SERVER_ID, active: true, activeAt: Date.now(), metadata: {
        path: '/tmp/project', host: 'localhost', flavor: 'claude',
        agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
        summary: { text: 'Session summary', updatedAt: Date.now() },
      } }),
      s2: createSessionFixture({ id: 's2', serverId: TEST_SERVER_ID, active: true, activeAt: Date.now(), metadata: {
        path: '/tmp/other-project', host: 'localhost', flavor: 'claude',
        agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
        summary: { text: 'Other session summary', updatedAt: Date.now() },
      } }),
    };
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...settingsDefaults.voice,
          providerId: 'local_conversation',
          privacy: {
            shareSessionSummary: true,
            shareRecentMessages: true,
            recentMessagesCount: 3,
            shareToolNames: true,
            sharePermissionRequests: true,
            shareDeviceInventory: true,
            shareFilePaths: false,
            shareToolArgs: false,
          },
          providers: {
            ...settingsDefaults.voice.providers,
            local_conversation: {
              schemaVersion: 1,
              config: {
                ...localConversationDefaults,
                conversationMode: 'agent',
              },
            },
          },
        },
      },
      sessions: {
        ...state.sessions,
        'voice-hidden-s1': createSessionFixture({ id: 'voice-hidden-s1', serverId: TEST_SERVER_ID }),
        ...liveSessions,
      },
      sessionListRowsByServerId: {
        [TEST_SERVER_ID]: liveSessions,
      },
      ordinarySessionListMembershipByServerId: {
        [TEST_SERVER_ID]: ['s1', 's2'],
      },
      sessionMessages: {
        ...state.sessionMessages,
        s1: createSessionMessagesFixture(),
        s2: createSessionMessagesFixture(),
        'voice-conversation-1': createSessionMessagesFixture(),
        'voice-hidden-s1': createSessionMessagesFixture(),
      },
    }));
    activation = await fixture.activateLocalAgent();
    expect(activation.controller.isAgentActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(true);
    // These cases decide whether a canonical binding is available independently
    // from an already running Agent; positive cases install their exact binding.
    voiceSessionBindingStore.getState().unbind(fixture.sessionId);
  });

  it.each([
    { order: 'without a Watch', timeline: [] },
    { order: 'timeout before a running Watch', timeline: ['watch'] },
    { order: 'timeout before a refused Watch', timeline: ['watch', 'refuse'] },
    { order: 'running Watch before timeout', timeline: ['watch', 'send'] },
    { order: 'two Sessions finishing in reverse order', timeline: ['watch', 'second', 'finish'] },
  ] as const)('reports exact late answers once after $order', async ({ timeline }) => {
    const sendTextMessage = vi.fn<(text: string) => void>();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate: vi.fn(), sendTextMessage };
    setVoiceSessionSnapshot({ adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1', status: 'connected', mode: 'idle', canStop: true });

    const first = { serverId: TEST_SERVER_ID, sessionId: 's1' };
    const second = { serverId: TEST_SERVER_ID, sessionId: 's2' };
    const account = captureActiveServerAccountScopeLifetime();
    if (!account) throw new Error('Expected the active test Account');

    function timeOut(address: typeof first) {
      const track = voiceHooks.trackSessionMessageSend(address, account!);
      const settle = voiceHooks.onSessionReplyAwaited(address);
      const outcome = { ok: false, errorCode: 'session_reply_timeout',
        details: { admission: { status: 'accepted', localId: `${address.sessionId}-spoken-input` } } };
      track(outcome);
      settle?.(outcome);
    }
    const steps: readonly string[] = timeline;
    if (!steps.includes('send')) timeOut(first);
    for (const step of steps) {
      if (step === 'watch') voiceHooks.onSessionWatch(first, undefined, 'watching');
      if (step === 'refuse') voiceHooks.onSessionWatch(first, undefined, null);
      if (step === 'send') timeOut(first);
      if (step === 'second') {
        voiceHooks.onSessionWatch(second, undefined, 'watching');
        timeOut(second);
      }
      if (step === 'finish') voiceHooks.onSessionWatch(first, undefined, 'told');
    }
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: TEST_SERVER_ID, sessionId: 'elsewhere' });
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([]);
    expect(sendTextMessage).not.toHaveBeenCalled();

    const cases = [
      ...(steps.includes('second') ? [{ address: second, name: 'Other session summary', answer: 'The build passed.' }] : []),
      { address: first, name: 'Session summary', answer: 'The migration failed.' },
    ];
    for (const { address, answer } of cases) {
      const localId = `${address.sessionId}-spoken-input`;
      lateReplies.set(address.sessionId, { localId, text: answer });
      lateReplies.set(localId, { localId, text: answer });
      await voiceHooks.onReady(address);
    }

    expect(sendTextMessage.mock.calls.map(([text]) => text)).toEqual(cases.map(({ name, answer }) =>
      expect.stringMatching(new RegExp(`in “${name}”[^]*${answer}`))));
  });

  it('says whose late answer it is when Local speaks two of them', async () => {
    await bindLocalTarget();
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      status: 'connected', mode: 'listening', canStop: true });
    const account = captureActiveServerAccountScopeLifetime();
    if (!account) throw new Error('Expected the active test Account');
    const addresses = ['s1', 's2'].map(sessionId => ({ serverId: TEST_SERVER_ID, sessionId }));
    for (const address of addresses) {
      const localId = `${address.sessionId}-spoken-input`;
      voiceHooks.trackSessionMessageSend(address, account)({ status: 'accepted', localId });
      lateReplies.set(address.sessionId, { localId, text: 'Done.' });
      lateReplies.set(localId, { localId, text: 'Done.' });
    }
    for (const address of addresses) await voiceHooks.onReady(address);
    await vi.waitFor(() => expect(announcementTexts('voice-conversation-1'))
      .toEqual(['Session summary: Done.', 'Other session summary: Done.']));
  });

  it('reads each owed input once and reports their shared turn once across overlapping Ready events', async () => {
    const sendTextMessage = vi.fn<(text: string) => void>();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate: vi.fn(), sendTextMessage };
    setVoiceSessionSnapshot({ adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1', status: 'connected', mode: 'idle', canStop: true });
    const address = { serverId: TEST_SERVER_ID, sessionId: 's1' };
    const account = captureActiveServerAccountScopeLifetime();
    if (!account) throw new Error('Expected the active test Account');

    const inputIds = ['first', 'second', 'third'];
    lateReplies.set(address.sessionId, { localId: 'first', text: 'Finished.' });
    for (const localId of inputIds) {
      voiceHooks.trackSessionMessageSend(address, account)({ status: 'accepted', localId });
      lateReplies.set(localId, { localId, text: 'Finished.' });
    }
    await Promise.all(inputIds.map(() => voiceHooks.onReady(address)));
    expect(lateReplyReads).toEqual(inputIds);
    expect(sendTextMessage.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining('Finished.')]);
  });

  it('does not route ready updates when local agent mode is selected without a canonical binding', async () => {

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' });
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('does not fall back to a stale remote voice session while local agent mode is selected without a canonical binding', async () => {
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' });
    expect(localProviderTurns).not.toHaveBeenCalled();
    expect(sendContextualUpdate).not.toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalled();
  });

  it.each(['changed answer', 'stored answer'] as const)('includes the %s in the remote Ready announcement', async (source) => {
    const answer = { kind: 'agent-text', id: 'completed-answer', localId: null,
      text: 'Implemented the change and updated the tests.', createdAt: 2 } as const;
    if (source === 'stored answer') {
      storage.setState(state => ({
        sessionMessages: {
          ...state.sessionMessages,
          s1: createSessionMessagesFixture({
            messageIdsOldestFirst: [answer.id],
            messagesById: { [answer.id]: answer },
          }),
        },
      }));
    }
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        },
      },
    }));
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'speaking',
      canStop: true,
    });

    const changed = source === 'stored answer' ? [createToolCallMessageFixture({ createdAt: 1 })] : [answer];
    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' }, changed);

    expect(sendTextMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(answer.text));
  });

  it('silences muted background and current Sessions until unmuted, while an explicit watch still reports', async () => {
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'listening',
      canStop: true,
    });
    const receiver = { kind: 'account' } as const;
    const serverId = TEST_SERVER_ID;
    const foreground = { serverId, sessionId: 's1' };
    const background = { serverId, sessionId: 's2' };
    const backgroundScope = { kind: 'source', source: { kind: 'session', sessionId: background.sessionId } } as const;
    const foregroundScope = { kind: 'sender_session', sessionId: foreground.sessionId } as const;
    const message = { kind: 'agent-text', id: 'report', localId: null, text: 'Work report.', createdAt: 2 } as const;

    await voiceHooks.onMessages(background, [message]);
    expect(sendContextualUpdate).toHaveBeenCalled();
    sendContextualUpdate.mockClear();
    for (const scope of [backgroundScope, foregroundScope]) {
      expect(await executeSessionFollowAction({ actionId: 'session.delivery.mute.set', input: { receiver, scope }, serverId }))
        .toMatchObject({ kind: 'ok', value: { disposition: 'muted' } });
    }
    expect(await readAccountDeliveryMutedScopes({ serverId, accountId: 'account-a' }))
      .toEqual([backgroundScope, foregroundScope]);
    const readsBeforeAnnouncements = muteReads;
    for (const address of [background, foreground]) {
      await voiceHooks.onMessages(address, [message]);
      await voiceHooks.onAgentRequest(address, 'permission', 'permission', 'Read', {});
      await voiceHooks.onReady(address, [message]);
      await voiceHooks.onTurnFailed(address, 'turn failed');
      expect(sendContextualUpdate).not.toHaveBeenCalled();
      expect(sendTextMessage).not.toHaveBeenCalled();
    }
    expect(muteReads).toBe(readsBeforeAnnouncements);

    expect(voiceHooks.onWatchReport('Explicit watch report', () => true)).toBe(true);
    expect(sendTextMessage).toHaveBeenCalledWith(expect.stringContaining('Explicit watch report'));
    sendTextMessage.mockClear();

    expect(await executeSessionFollowAction({
      actionId: 'session.delivery.mute.remove', input: { receiver, scope: foregroundScope }, serverId,
    })).toMatchObject({ kind: 'ok', value: { disposition: 'unmuted' } });
    await voiceHooks.onReady(foreground, [{ ...message, id: 'after-unmute', text: 'Later report after unmuting.' }]);
    expect(sendTextMessage).toHaveBeenCalledWith(expect.stringContaining('Later report after unmuting.'));
    sendTextMessage.mockClear();
    sendContextualUpdate.mockClear();
    await voiceHooks.onMessages(background, [{ ...message, id: 'still-muted' }]);
    expect(sendContextualUpdate).not.toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalled();
  });

  it('falls back to stored recent agent-text content when the ready event arrives without a fresh batch', async () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        },
      },
    }));
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'speaking',
      canStop: true,
    });

    storage.setState((state: any) => ({
      ...state,
      sessionMessages: {
        ...state.sessionMessages,
        s1: {
          messageIdsOldestFirst: ['m1', 'm2'],
          messagesById: {
            m1: { id: 'm1', kind: 'user-text', text: 'Please inspect this.', createdAt: 1 },
            m2: { id: 'm2', kind: 'agent-text', text: 'I found the root cause in the session sync path.', createdAt: 2 },
          },
          messagesMap: {
            m1: { id: 'm1', kind: 'user-text', text: 'Please inspect this.', createdAt: 1 },
            m2: { id: 'm2', kind: 'agent-text', text: 'I found the root cause in the session sync path.', createdAt: 2 },
          },
        },
      },
    }));

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' });

    expect(sendTextMessage).toHaveBeenCalledWith(
      expect.stringContaining('I found the root cause in the session sync path.'),
    );
  });

  it('does not route to realtime from selected settings alone while the canonical voice snapshot is disconnected', async () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        },
      },
    }));
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'agent-text',
      text: 'Should not route through a disconnected realtime owner.',
      createdAt: 2,
    } as any]);

    expect(sendContextualUpdate).not.toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalled();
  });

  it('does not route to agent when agent is inactive', async () => {
    voiceSessionBindingStore.getState().bind(activation!.binding);
    await voiceAgentSessions.stop(VOICE_AGENT_GLOBAL_SESSION_ID);

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' });

    expect(getVoiceContextSinkForSession('s1')).toBeNull();
    expect(announcementTexts('voice-conversation-1')).toEqual([]);
  });

  it('does not fall back to a stale remote voice session when local agent mode is selected but inactive', async () => {
    voiceSessionBindingStore.getState().bind(activation!.binding);
    await voiceAgentSessions.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' });
    expect(localProviderTurns).not.toHaveBeenCalled();
    expect(sendContextualUpdate).not.toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalled();
  });

  it('prefers the active realtime owner over newly selected local-agent settings during ready-event routing', async () => {
    await bindLocalTarget();
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'speaking',
      canStop: true,
    });

    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'agent-text',
      text: 'The coding assistant finished the review.',
      createdAt: 1,
    } as any]);

    expect(sendTextMessage).toHaveBeenCalledWith(
      expect.stringContaining('The coding assistant finished the review.'),
    );
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('prefers the active local-agent owner over newly selected realtime settings during ready-event routing', async () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        },
      },
    }));
    await bindLocalTarget();
    setVoiceSessionSnapshot({
      adapterId: 'local_conversation',
      sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      status: 'connected',
      mode: 'listening',
      canStop: true,
    });

    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'agent-text',
      text: 'The coding assistant finished the review.',
      createdAt: 1,
    } as any]);
    // The connected owner's completion is spoken without another Agent turn,
    // including after the selected provider changes.
    await waitForTestEvent(storage.subscribe, () => {
      expect(announcementTexts('voice-conversation-1')).toEqual(['The coding assistant finished the review.']);
    });
    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(sendContextualUpdate).not.toHaveBeenCalled();
  });

  it('leaves local ready catch-up to daemon turn admission', async () => {
    await bindLocalTarget();

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' });
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('routes non-target session updates when other-session voice updates are enabled', async () => {
    await bindLocalTarget();

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's2' }, [{
      kind: 'agent-text', id: 'other-completion', localId: null, createdAt: 2, text: 'Unrelated background result.',
    }]);
    expect(announcementTexts('voice-conversation-1')).toEqual([]);
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('keeps a reply of the active target as context while it works, and speaks once when it has finished', async () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        },
      },
    }));
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'speaking',
      canStop: true,
    });

    const address = { serverId: TEST_SERVER_ID, sessionId: 's1' };
    const reply = (text: string, createdAt: number) => [{ kind: 'agent-text', text, createdAt } as any];
    // What the Session already held when it opened is never announced as if it had just happened.
    const failedRun = [{ kind: 'tool-call', id: 'run', localId: null, createdAt: 0, children: [], tool: { name: 'SubAgentRun', state: 'completed',
      input: { intent: 'review' }, createdAt: 0, startedAt: 0, completedAt: 0, description: null,
      result: { status: 'failed', summary: 'The old check failed.', error: { code: 'invalid_output' } } } } as any];
    await voiceHooks.onMessages(address, failedRun, { alreadyThere: true });
    expect(sendContextualUpdate).toHaveBeenCalledWith(expect.stringContaining('The old check failed.'));
    await voiceHooks.onMessages(address, reply('I will wait for the first check.', 1));
    await voiceHooks.onMessages(address, reply('The review is finished.', 2));

    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(sendContextualUpdate).toHaveBeenCalledWith(expect.stringContaining('I will wait for the first check.'));
    expect(sendContextualUpdate).toHaveBeenCalledWith(expect.stringContaining('The review is finished.'));

    await voiceHooks.onReady(address, reply('The review is finished.', 2));
    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    expect(sendTextMessage).toHaveBeenCalledWith(expect.stringContaining('The review is finished.'));
  });

  it('routes active-target assistant replies to local voice as deterministic foreground announcements only', async () => {
    await bindLocalTarget();

    const completion = [{
      kind: 'agent-text',
      text: 'The coding assistant needs approval.',
      createdAt: 1,
    } as any];
    await voiceHooks.onMessages({ serverId: TEST_SERVER_ID, sessionId: 's1' }, completion);
    expect(announcementTexts('voice-conversation-1')).toEqual([]);
    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' }, completion);

    await waitForTestEvent(storage.subscribe, () => {
      expect(announcementTexts('voice-conversation-1')).toEqual(expect.arrayContaining([expect.stringContaining('The coding assistant needs approval.')]));
    });
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('announces failed sub-agent run summaries immediately in the bound hidden voice conversation', async () => {
    await bindLocalTarget('voice-hidden-s1');

    await voiceHooks.onMessages({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'tool-call',
      id: 'tool_1',
      localId: null,
      createdAt: 1,
      children: [],
      tool: {
        name: 'SubAgentRun',
        state: 'completed',
        input: { intent: 'review' },
        createdAt: 1,
        startedAt: 1,
        completedAt: 2,
        description: null,
        result: {
          status: 'failed',
          summary: 'Invalid review output (expected strict JSON).',
          error: { code: 'invalid_output' },
        },
      },
    } as any]);

    await waitForTestEvent(storage.subscribe, () => {
      expect(announcementTexts('voice-hidden-s1')).toEqual(expect.arrayContaining([expect.stringContaining('Invalid review output (expected strict JSON).')]));
    });
  });

  it('mirrors active-target assistant replies into the bound hidden voice conversation for hands-free follow-up', async () => {
    await bindLocalTarget('voice-hidden-s1');

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'agent-text',
      text: 'What do you want handled in this workspace?',
      createdAt: 1,
    } as any]);

    await waitForTestEvent(storage.subscribe, () => {
      expect(announcementTexts('voice-hidden-s1')).toEqual(expect.arrayContaining([expect.stringContaining('What do you want handled in this workspace?')]));
    });
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('treats the bound local target session as the primary action session without retaining background context when the target store is stale', async () => {
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress(null);
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([]);
    await bindLocalTarget('voice-hidden-s1');

    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'agent-text',
      text: 'Choose one of the onboarding options.',
      createdAt: 1,
    } as any]);

    await waitForTestEvent(storage.subscribe, () => {
      expect(announcementTexts('voice-hidden-s1')).toEqual(expect.arrayContaining([expect.stringContaining('Choose one of the onboarding options.')]));
    });
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('announces permission requests immediately without retaining a second detailed-request queue', async () => {
    await bindLocalTarget();

    await voiceHooks.onAgentRequest({ serverId: TEST_SERVER_ID, sessionId: 's1' }, 'req_1', 'permission', 'Bash', { command: 'rm -rf /tmp/x' });

    await waitForTestEvent(storage.subscribe, () => {
      expect(announcementTexts('voice-conversation-1')).toEqual(expect.arrayContaining([expect.stringContaining('needs permission')]));
    });
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('announces non-target user-action requests in the local hidden voice conversation when other-session updates are enabled', async () => {
    await bindLocalTarget();

    await voiceHooks.onAgentRequest({ serverId: TEST_SERVER_ID, sessionId: 's2' }, 'req_2', 'user_action', 'AskUserQuestion', {
      prompt: 'Pick a shape',
      answers: [{ value: 'circle', title: 'Circle' }, { value: 'square', title: 'Square' }],
    });

    await waitForTestEvent(storage.subscribe, () => {
      expect(announcementTexts('voice-conversation-1')).toEqual(expect.arrayContaining([expect.stringContaining('needs your input')]));
    });
    expect(localProviderTurns).not.toHaveBeenCalled();
  });

  it('leaves non-target Session catch-up to daemon turn admission', async () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        },
      },
    }));
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'speaking',
      canStop: true,
    });
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: TEST_SERVER_ID, sessionId: 'other-session' });

    await voiceHooks.onMessages({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'agent-text',
      text: 'Background session reply.',
      createdAt: 1,
    } as any]);

    expect(sendContextualUpdate).toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('Background session reply.'),
    );
  });
  it('withholds host-authored session context from a provider whose Agent runtime owns the prompt, while keeping authorized current-UI metadata', async () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
          privacy: { ...state.settings.voice.privacy, currentUiContextMode: 'automatic' },
        },
      },
    }));
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.hostAuthoredContext = 'current_ui_only';
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'listening',
      canStop: true,
    });

    voiceHooks.onSessionFocus({ serverId: TEST_SERVER_ID, sessionId: 's1' }, { summary: { text: 'Session summary' } } as any);
    await voiceHooks.onMessages({ serverId: TEST_SERVER_ID, sessionId: 's1' }, [{
      kind: 'agent-text',
      text: 'Stored transcript content.',
      createdAt: 1,
    } as any]);

    expect(sendContextualUpdate).not.toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalled();

    voiceHooks.onCurrentUiContextChanged(
      's1',
      { navigation: { area: 'app', screen: 'home' }, commands: [] } as any,
      createCurrentUiContextAutomaticUpdateProjector(),
    );

    expect(sendContextualUpdate).toHaveBeenCalledTimes(1);
    expect(sendContextualUpdate.mock.calls[0]?.[0]).toContain('CURRENT UI CONTEXT');
  });

  it('withholds announced stored-session text from a provider whose Agent runtime owns the prompt', async () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        },
      },
    }));
    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.hostAuthoredContext = 'current_ui_only';
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'speaking',
      canStop: true,
    });
    storage.setState((state: any) => ({
      ...state,
      sessionMessages: {
        ...state.sessionMessages,
        s1: {
          messageIdsOldestFirst: ['m1', 'm2'],
          messagesById: {
            m1: { id: 'm1', kind: 'user-text', text: 'Please inspect this.', createdAt: 1 },
            m2: { id: 'm2', kind: 'agent-text', text: 'I found the root cause in the session sync path.', createdAt: 2 },
          },
          messagesMap: {
            m1: { id: 'm1', kind: 'user-text', text: 'Please inspect this.', createdAt: 1 },
            m2: { id: 'm2', kind: 'agent-text', text: 'I found the root cause in the session sync path.', createdAt: 2 },
          },
        },
      },
    }));

    // An announced ready/assistant update is stored-session context whichever
    // transport the sink offers, so the text-turn channel must withhold it too.
    await voiceHooks.onReady({ serverId: TEST_SERVER_ID, sessionId: 's1' });

    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(sendContextualUpdate).not.toHaveBeenCalled();
  });

  it('routes duplicate-id lifecycle events only by their exact Home and fails closed for a bare id', async () => {
    const homeA = { serverId: TEST_SERVER_ID, sessionId: 'same' };
    otherHomes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(otherHomes);
    const otherServerId = await otherHomes.addHome({ name: 'Home B', serverUrl: 'https://voice-home-b.example.test', active: false });
    otherHomes.answer(otherServerId, DELIVERY_MUTE_HTTP_PATHS_V1.account, { body: { scopes: [] } });
    const homeB = { serverId: otherServerId, sessionId: 'same' };
    const metadataA = { path: '/home-a', host: 'home-a.test', summary: { text: 'Home A session', updatedAt: 1 } };
    const metadataB = { path: '/home-b', host: 'home-b.test', summary: { text: 'Home B session', updatedAt: 1 } };
    storage.setState(state => ({
      sessions: {
        ...state.sessions,
        same: createSessionFixture({ id: homeA.sessionId, serverId: homeA.serverId, metadata: metadataA }),
      },
      sessionListRowsByServerId: {
        ...state.sessionListRowsByServerId,
        [homeA.serverId]: {
          ...state.sessionListRowsByServerId[homeA.serverId],
          same: createSessionListRenderableSessionFixture({ id: homeA.sessionId, serverId: homeA.serverId, metadata: metadataA }),
        },
        [homeB.serverId]: {
          same: createSessionListRenderableSessionFixture({
            id: homeB.sessionId,
            serverId: homeB.serverId,
            metadata: metadataB,
            viewer: createSessionViewerFixture({ follow: { follows: true, notificationLevel: 'important', includeInVoice: true } }),
          }),
        },
      },
      ordinarySessionListMembershipByServerId: {
        ...state.ordinarySessionListMembershipByServerId,
        [homeA.serverId]: [...(state.ordinarySessionListMembershipByServerId[homeA.serverId] ?? []), homeA.sessionId],
        [homeB.serverId]: [homeB.sessionId],
      },
    }));
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress(homeA);
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([homeA]);

    const sendContextualUpdate = vi.fn();
    const sendTextMessage = vi.fn();
    realtimeState.started = true;
    realtimeState.session = { sendContextualUpdate, sendTextMessage };
    setVoiceSessionSnapshot({
      adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      sessionId: 'realtime-s1',
      status: 'connected',
      mode: 'listening',
      canStop: true,
    });

    voiceHooks.onSessionFocus(homeB);
    await voiceHooks.onMessages(homeB, [{ kind: 'agent-text', id: 'changed', localId: null, text: 'Only Home B changed.', createdAt: 1 }]);
    await voiceHooks.onReady(homeB, [{ kind: 'agent-text', id: 'ready', localId: null, text: 'Home B is ready.', createdAt: 2 }]);

    expect(useVoiceTargetStore.getState().lastFocusedSessionAddress).toEqual(homeB);
    expect(useVoiceTargetStore.getState().primaryActionSessionAddress).toEqual(homeA);
    expect(useVoiceTargetStore.getState().voiceLiveContextSessionAddresses).toEqual([homeA]);
    expect([...sendContextualUpdate.mock.calls, ...sendTextMessage.mock.calls].flat().join('\n'))
      .toContain('Home B');
    expect([...sendContextualUpdate.mock.calls, ...sendTextMessage.mock.calls].flat().join('\n'))
      .not.toContain('Home A');

    sendContextualUpdate.mockClear();
    sendTextMessage.mockClear();
    const focusedBeforeAmbiguousEvent = useVoiceTargetStore.getState().lastFocusedSessionAddress;
    Reflect.apply(voiceHooks.onSessionFocus, voiceHooks, ['same']);
    await Reflect.apply(voiceHooks.onMessages, voiceHooks, ['same', [{
      kind: 'agent-text',
      text: 'Ambiguous update must not escape.',
      createdAt: 3,
    }]]);
    await Reflect.apply(voiceHooks.onReady, voiceHooks, ['same', [{
      kind: 'agent-text',
      text: 'Ambiguous ready must not escape.',
      createdAt: 4,
    }]]);

    expect(useVoiceTargetStore.getState().lastFocusedSessionAddress).toEqual(focusedBeforeAmbiguousEvent);
    expect(sendContextualUpdate).not.toHaveBeenCalled();
    expect(sendTextMessage).not.toHaveBeenCalled();
  });
});
