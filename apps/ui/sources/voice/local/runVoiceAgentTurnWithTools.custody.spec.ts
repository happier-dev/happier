import { afterAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  getStorage, registerLocalVoiceEngineHarnessHooks, warmLocalVoiceEngineHarnessGraph,
  localVoicePendingEnqueue, sessionRpcWithServerScope,
  localVoiceHomeId, acknowledgeLocalVoicePendingEnqueue, loadLocalVoiceEngineWithCompatState,
  replaceLocalVoiceSessionHttpSeed, setLocalVoiceHttpResponder,
  machineRpcWithServerScope,
} from './localVoiceEngine.testHarness';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { createDeferred, createSessionFixture } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { ExecutionRunTurnStreamStartV2RequestSchema, ExecutionRunTurnStreamStartResponseSchema,
  ExecutionRunTurnStreamReadRequestSchema, ExecutionRunTurnStreamReadResponseSchema,
  ExecutionRunTurnStreamCancelRequestSchema, ExecutionRunTurnStreamCancelResponseSchema,
  type ExecutionRunTurnStreamEvent } from '@happier-dev/protocol/execution/runs/streaming';
import type { VoiceAssistantAction } from '@happier-dev/protocol/voice/actions';
import { parseVoiceToolResultsFollowUp } from '@happier-dev/protocol/voice/toolResultsChannel';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { CURRENT_UI_CONTEXT_READ_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { VoiceRealtimeToolDelivery } from '@happier-dev/protocol/voice/realtime/events';
import { VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';
import { t } from '@/text';

const restoreHarness = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarness());
const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
const { voiceSessionBindingManager } = await import('@/voice/binding/voiceConversationBindingRuntime');
const { runVoiceAgentTurnWithTools } = await import('./runVoiceAgentTurnWithTools');
const { getRetainedLocalVoiceEffectOutcomes, clearRetainedLocalVoiceEffectOutcomes } =
  await import('@/voice/tools/localVoiceEffectOutcomeCustody');

type Turn = (streamId: string) => readonly ExecutionRunTurnStreamEvent[];
let turns: Turn[];
let turnIndex = 0;
const outputs = new Map<string, readonly ExecutionRunTurnStreamEvent[]>();
let malformedReply = false;
let refuseNextStart = false;
const wireTurns: Array<ReturnType<typeof ExecutionRunTurnStreamStartV2RequestSchema.parse>> = [];

function finalEvent(streamId: string, seq = 0, text = 'Done.'): ExecutionRunTurnStreamEvent {
  return { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq, text } };
}
function queueFinal(text = 'Done.') {
  turns.push(streamId => [finalEvent(streamId, 0, text)]);
}
function queueAction(effectId: string, action: VoiceAssistantAction, replayCount = 1) {
  turns.push(streamId => [
    ...Array.from({ length: replayCount }, (): ExecutionRunTurnStreamEvent => ({
      t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 0, effectId, action },
    })),
    finalEvent(streamId, 1, 'Working on it.'),
  ]);
}
function queueSend(effectId: string, message: string, args: Record<string, unknown> = {}, replayCount = 1) {
  queueAction(effectId, { t: 'sendSessionMessage', args: { sessionTitle: null, ...args, message } }, replayCount);
}
function targetPendingRequests(sessionId = 's1') {
  return localVoicePendingEnqueue.mock.calls.map(([request]) => request).filter(request => request.sessionId === sessionId);
}

describe('runVoiceAgentTurnWithTools local effect custody', () => {
  registerLocalVoiceEngineHarnessHooks();
  beforeEach(() => {
    turns = []; turnIndex = 0; outputs.clear(); wireTurns.length = 0; malformedReply = false;
    refuseNextStart = false;
    // Configure only daemon wire leaves; retained ensure/list/get/stop and every
    // other Session method still use the incumbent authenticated boundary.
    const incumbent = sessionRpcWithServerScope.getMockImplementation();
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
        wireTurns.push(ExecutionRunTurnStreamStartV2RequestSchema.parse(request.payload));
        if (refuseNextStart) {
          refuseNextStart = false;
          return { ok: false, error: 'Test Run is busy', errorCode: 'execution_run_busy' };
        }
        const streamId = 'canonical-turn-' + turnIndex++;
        const turn = turns.shift();
        if (!turn) throw new Error('Unexpected additional custody provider turn');
        outputs.set(streamId, turn(streamId));
        return ExecutionRunTurnStreamStartResponseSchema.parse({ streamId });
      }
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
        const input = ExecutionRunTurnStreamReadRequestSchema.parse(request.payload);
        if (malformedReply) {
          // Deliberately malformed daemon wire input: the actual client's strict
          // reader, rather than this fixture, must refuse an absent effect id.
          return { streamId: input.streamId, events: [{ t: 'voice_output', output: {
            v: 1, kind: 'side_effect', turnId: input.streamId, seq: 0,
            action: { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Must not send' } },
          } }], nextCursor: 1, done: true };
        }
        const events = outputs.get(input.streamId);
        if (!events) throw new Error('Unknown custody stream');
        return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId: input.streamId,
          events: input.cursor === 0 ? events : [], nextCursor: events.length, done: true });
      }
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL) {
        ExecutionRunTurnStreamCancelRequestSchema.parse(request.payload);
        return ExecutionRunTurnStreamCancelResponseSchema.parse({ ok: true });
      }
      if (!incumbent) throw new Error('Retained daemon boundary unavailable');
      return incumbent(request);
    });
  });

  afterEach(async () => {
    await voiceAgentSessions.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
    clearRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID);
  });

  async function prepareSession() {
    await loadLocalVoiceEngineWithCompatState();
    const storage = await getStorage();
    const settings = storage.getState().settings;
    const cfg = readLocalConversationVoiceSettings(settings.voice);
    storage.__setState({ settings: { ...settings, voice: { ...settings.voice, providers: {
      ...settings.voice.providers, local_conversation: { schemaVersion: 1, config: {
        ...cfg, conversationMode: 'agent', agent: { ...cfg.agent, agentSource: 'session', prewarmOnConnect: false },
        streaming: { ...cfg.streaming, enabled: true, ttsEnabled: false },
      } },
    } } } });
    const binding = await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation',
      controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, requestedTargetSessionId: 's1' });
    expect(binding?.targetSessionAddress).toEqual({ serverId: localVoiceHomeId, sessionId: 's1' });
    expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).streaming.enabled).toBe(true);
  }

  function run(userText = 'do it', options: Partial<Parameters<typeof runVoiceAgentTurnWithTools>[0]> = {}) {
    return runVoiceAgentTurnWithTools({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText,
      durableLocalId: 'custody-input-' + wireTurns.length, currentToolSessionId: 's1',
      currentToolSessionAddress: { serverId: localVoiceHomeId, sessionId: 's1' },
      voiceAgentSessions, ...options });
  }

  it.each(['off', 'on_demand', 'automatic'] as const)('projects current File facts to the Local provider with See and use set to %s', async mode => {
    await prepareSession();
    const storage = await getStorage();
    const setMode = (currentUiContextMode: typeof mode) => {
      const settings = storage.getState().settings;
      storage.__setState({
        settings: { ...settings, voice: { ...settings.voice, privacy: { ...settings.voice.privacy, currentUiContextMode } } },
      });
      expect(readVoicePrivacySettings(storage.getState().settings).currentUiContextMode).toBe(currentUiContextMode);
    };
    setMode(mode === 'off' ? 'on_demand' : mode);
    const { registerFileViewActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
    const unregister = registerFileViewActionOwner('local-provider-file-view', () => ({
      tabId: 'file:private.ts', active: true, serverId: localVoiceHomeId, accountId: 'account-a',
      mode: 'changes', blame: true, availableModes: ['view', 'changes'],
      blameAvailable: true, changesScopeAvailable: false, set: () => false,
    }));
    try {
      queueAction('read-current-file', { t: 'action_execute', args: { actionId: 'file.view.get', input: {} } });
      queueFinal('Done.');
      await run('How is the current File displayed?', {
        onToolResults: ({ toolResults }) => {
          expect(toolResults[0]?.result).toMatchObject({ ok: true, result: { mode: 'changes', blame: true } });
          // Withdraw an admitted read's disclosure before the provider receives it.
          if (mode === 'off') setMode('off');
        },
      });
      expect(wireTurns).toHaveLength(2);
      const followUp = wireTurns[1]?.displayMessage ?? wireTurns[1]?.message;
      expect(parseVoiceToolResultsFollowUp(followUp)).toMatchObject({
        toolResults: [{ t: 'action_execute', args: null, result: mode === 'off'
          ? { ok: false, errorCode: 'privacy_disabled' }
          : { ok: true, result: { mode: 'changes', blame: true } } }],
      });
      expect(followUp).not.toContain('private.ts');
      if (mode === 'off') expect(followUp).not.toContain('"mode":"changes"');
    } finally { unregister(); }
  });

  it.each([
    { transport: 'Local', withdraw: true },
    { transport: 'Local', withdraw: false },
    { transport: 'realtime', withdraw: true },
    { transport: 'realtime', withdraw: false },
  ] as const)('projects a completed current-view read to $transport with withdrawal=$withdraw', async ({ transport, withdraw }) => {
    await prepareSession();
    const storage = await getStorage();
    const setMode = (currentUiContextMode: 'off' | 'on_demand') => {
      const settings = storage.getState().settings;
      storage.__setState({
        settings: { ...settings, voice: { ...settings.voice, privacy: { ...settings.voice.privacy, currentUiContextMode } } },
      });
    };
    setMode('on_demand');
    const marker = 'Silver compass view';
    const navigation = { area: 'workspace', screen: 'workspace', title: marker };
    const currentUiContext = {
      readCurrentUiContext: () => ({ navigation, commands: [] }),
      resolveCurrentUiCommand: () => null,
      subscribe: () => () => {},
    };
    const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
    const unregister = registerCurrentUiContextActionPort(() => currentUiContext);
    const actionId = CURRENT_UI_CONTEXT_READ_ACTION_ID;
    const toolName = getActionSpec(actionId).bindings!.voiceClientToolName!;
    const calls = [
      { t: toolName, args: {} },
      { t: VOICE_ACTION_EXECUTE_TOOL_NAME, args: { actionId, input: {} } },
    ];
    try {
      if (transport === 'Local') {
        turns.push(streamId => [
          ...calls.map((action, seq): ExecutionRunTurnStreamEvent => ({
            t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq, effectId: 'view-' + seq, action },
          })),
          finalEvent(streamId, calls.length),
        ]);
        queueFinal();
        await run('What is in this view?', {
          onToolResults: ({ toolResults }) => {
            expect(toolResults.map(entry => entry.result)).toMatchObject([
              { navigation }, { ok: true, result: { navigation } },
            ]);
            if (withdraw) setMode('off');
          },
        });
        expect(wireTurns).toHaveLength(2);
        const wire = wireTurns[1]?.displayMessage ?? wireTurns[1]?.message;
        const withheld = { ok: false, errorCode: 'privacy_disabled' };
        expect(parseVoiceToolResultsFollowUp(wire)).toMatchObject({ toolResults: withdraw
          ? [{ result: withheld }, { result: withheld }]
          : [{ result: { navigation } }, { result: { ok: true, result: { navigation } } }] });
        if (withdraw) expect(wire).not.toContain(marker);
        return;
      }

      const { createRealtimeToolBarrierForVoiceHandlers } = await import('@/voice/tools/defaultRealtimeToolBarrier');
      const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
      const handlers = createVoiceToolHandlers({ resolveSessionId: () => 's1', currentServerId: localVoiceHomeId, currentUiContext });
      const execute = handlers[VOICE_ACTION_EXECUTE_TOOL_NAME]!;
      const siblingReady = createDeferred<void>();
      const releaseSibling = createDeferred<void>();
      const viewProjected = createDeferred<void>();
      let preferenceReads = 0;
      const submitResults = vi.fn(async (_id: string, _results: readonly VoiceRealtimeToolDelivery[]) => {});
      const barrier = createRealtimeToolBarrierForVoiceHandlers({
        handlers: {
          ...handlers,
          [VOICE_ACTION_EXECUTE_TOOL_NAME]: async (args, context) => {
            const result = await execute(args, context);
            if (context?.callId === 'sibling') {
              siblingReady.resolve();
              await releaseSibling.promise;
            }
            return result;
          },
        },
        readRedactionPrefs: () => {
          // Redaction reads the current preferences after each real handler has settled.
          // While the sibling is held, only the named current-view result can project.
          if (++preferenceReads === 1) viewProjected.resolve();
          return readVoicePrivacySettings(storage.getState().settings);
        },
        submitResults,
        continueResponse: async () => {},
      });
      const responseId = 'current-view';
      const pending = barrier.run({ responseId, calls: calls.map(({ t: name, args }, order) => ({
        v: 1, responseId, callId: order === 0 ? 'named' : 'sibling', toolName: name, order, arguments: args,
      })) });
      try {
        expect(await Promise.race([
          Promise.all([viewProjected.promise, siblingReady.promise]).then(() => 'waiting for sibling'),
          pending.then(result => result.status),
        ])).toBe('waiting for sibling');
        expect(submitResults).not.toHaveBeenCalled();
        if (withdraw) setMode('off');
        releaseSibling.resolve();
        expect((await pending).status).toBe('submitted');
        const delivered = submitResults.mock.calls[0]?.[1];
        const withheld = { ok: false, errorCode: 'privacy_disabled' };
        expect(delivered).toMatchObject(withdraw
          ? [{ output: withheld }, { output: withheld }]
          : [{ output: { navigation } }, { output: { ok: true, result: { navigation } } }]);
        if (withdraw) expect(JSON.stringify(delivered)).not.toContain(marker);
      } finally {
        releaseSibling.resolve();
        barrier.dispose();
        await pending;
      }
    } finally { unregister(); }
  });

  it('presents the created Session outcome instead of the model follow-up narration', async () => {
    await prepareSession();
    queueAction('create-outcome', { t: 'spawnSession', args: {
      executionTarget: { serverId: localVoiceHomeId, machineId: 'machine-1' },
      directory: { kind: 'path', path: '/project' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } });
    queueFinal('I found the Session creation action.');
    const result = await run('create a Session');
    expect(result.totalActions).toBe(1);
    expect(result.toolResultBatches[0]?.[0]?.result, JSON.stringify(result.toolResultBatches))
      .toMatchObject({ ok: true, type: 'success' });
    expect(result.assistantTurns).toHaveLength(1);
    expect(result.assistantTurns[0]).toBe(t('voiceSurface.sessionCreated'));
    expect(result.assistantTurns[0]).not.toContain('creation action');
  });

  it('retains the created working Session through a cold Home continuation and sends the next implicit message there', async () => {
    await prepareSession();
    const storage = await getStorage();
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    const { useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore');
    const originalBinding = await voiceSessionBindingManager.syncTargetSession({
      controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, targetSessionAddress: null,
    });
    if (!originalBinding) throw new Error('Expected Home conversation binding');
    const target = { serverId: localVoiceHomeId, sessionId: 'created-coding-session' };
    const incumbent = machineRpcWithServerScope.getMockImplementation();
    let creationCount = 0;
    machineRpcWithServerScope.mockImplementation(async request => {
      if (request.method !== RPC_METHODS.SESSION_SPAWN_NEW) {
        if (!incumbent) throw new Error('Expected Machine boundary');
        return incumbent(request);
      }
      const input = SessionSpawnNewInputV2Schema.parse(request.payload);
      creationCount += 1;
      storage.getState().applySessions([createSessionFixture({ id: target.sessionId, serverId: target.serverId,
        active: true, activeAt: Date.now(),
        metadata: { machineId: input.executionTarget.machineId, path: '/project', host: 'test', flavor: 'claude' },
      })]);
      return SessionSpawnNewResultV1Schema.parse({ type: 'success', disposition: 'created', sessionId: target.sessionId,
        executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
        initialInput: { status: 'notRequested' },
      });
    });
    queueAction('create-working-session', { t: 'spawnSession', args: {
      executionTarget: { serverId: localVoiceHomeId, machineId: 'machine-1' },
      directory: { kind: 'path', path: '/project' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } });
    queueFinal();
    const created = await run('create a Session', { currentToolSessionAddress: null, currentToolSessionId: null });
    expect(created.toolResultBatches[0]?.[0]?.result).toMatchObject({ ok: true, type: 'success', sessionId: target.sessionId });
    // The new Session opens beside the answer; the reload comes after that.
    await vi.waitFor(() => expect(useVoiceTargetStore.getState().primaryActionSessionAddress).toEqual(target));
    await voiceAgentSessions.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
    clearRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID);

    // Reload discards every device-only target and binding. The next Start
    // hydrates the same conversation from the real metadata HTTP owner.
    voiceSessionBindingStore.setState({ bindingsByConversationSessionId: {}, runtimeBindingsByConversationSessionId: {},
      persistedBindingsByConversationSessionId: {} });
    useVoiceTargetStore.setState({ primaryActionSessionAddress: null, lastFocusedSessionAddress: null });
    storage.setState(current => ({ sessions: Object.fromEntries(Object.entries(current.sessions)
      .filter(([id]) => id !== originalBinding.conversationSessionId)), sessionListRowsByServerId: {} }));
    const restored = await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation',
      controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, requestedTargetServerId: localVoiceHomeId,
      conversationSelection: { kind: 'continue', conversationSessionAddress: originalBinding.conversationSessionAddress },
    });
    expect(restored?.targetSessionAddress).toEqual(target);
    expect(creationCount).toBe(1);

    localVoicePendingEnqueue.mockImplementation(async request => acknowledgeLocalVoicePendingEnqueue(request));
    queueSend('follow-up-current-session', 'create another file');
    queueFinal();
    const followUp = await run('ask it to create another file', {
      currentToolSessionAddress: restored?.targetSessionAddress,
      currentToolSessionId: restored?.targetSessionAddress?.sessionId ?? null,
    });
    expect(followUp.toolResultBatches[0]?.[0]?.result).toMatchObject({ ok: true });
    expect(targetPendingRequests(target.sessionId)).toHaveLength(1);
    expect(creationCount).toBe(1);
  });

  it.each([
    { name: 'person direct write ON', turnOrigin: 'person', canApproveRequests: true, lookup: false, expected: 'executed' },
    { name: 'person lookup then write ON', turnOrigin: 'person', canApproveRequests: true, lookup: true, expected: 'executed' },
    { name: 'unsolicited follow-up turn ON', turnOrigin: 'synthetic', canApproveRequests: true, lookup: true, expected: 'approval' },
    { name: 'reply that goes on after a tap ON', turnOrigin: 'synthetic', continuesPersonTurn: true, canApproveRequests: true, lookup: true, expected: 'approval' },
    { name: 'person lookup then write OFF', turnOrigin: 'person', canApproveRequests: false, lookup: true, expected: 'approval' },
  ] as const)('preserves approval authority for the whole turn: $name', async ({ turnOrigin, canApproveRequests, lookup, expected, ...turn }) => {
    await prepareSession();
    if ('continuesPersonTurn' in turn) {
      queueFinal();
      await run('fill in the form', { turnOrigin: 'person' });
    }
    const storage = await getStorage();
    storage.__setState({ settings: { ...storage.getState().settings,
      voice: { ...storage.getState().settings.voice, canApproveRequests } } });
    const settings = storage.getState().settings;
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      status: 'connected', mode: 'listening', canStop: true });
    let created!: () => void;
    const approval = new Promise<'approval'>(resolve => { created = () => resolve('approval'); });
    setLocalVoiceHttpResponder(async request => {
      if (request.path === '/v2/account/settings' && request.method === 'GET') {
        return Response.json({ version: 1, content: { t: 'plain', v: settings } });
      }
      if (request.path === '/v1/artifacts' && request.method === 'POST') created();
      return undefined;
    });
    if (lookup) queueAction('read-before-write', { t: 'settings_get', args: { anchor: 'voiceConversations.minSpeechMs' } });
    queueAction('origin-setting', { t: 'settings_set', args: { anchor: 'voiceConversations.minSpeechMs', value: 1100 } });
    queueFinal();
    const controller = new AbortController();
    const pending = run('set minimum speech to 1100', { signal: controller.signal,
      turnOrigin, ...turn,
      playHostText: async () => ({ status: 'completed' as const }) });
    try {
      const result = await Promise.race([approval, pending.then(() => 'executed' as const)]);
      expect(result).toBe(expected);
      if (expected === 'executed') {
        const outcome = await pending;
        expect(outcome.toolResultBatches[lookup ? 1 : 0]?.[0]?.result, JSON.stringify(outcome.toolResultBatches))
          .toMatchObject({ ok: true, value: 1100 });
      }
    } finally {
      controller.abort(); await pending.catch(() => {}); resetVoiceSessionStoreForTests();
    }
  });

  it('reads Account settings from the bound Voice Home without a coding Session target', async () => {
    await prepareSession();
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    const binding = voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID);
    if (!binding) throw new Error('Expected an admitted Voice conversation');
    voiceSessionBindingStore.getState().bind({ ...binding, targetSessionAddress: null });
    const storage = await getStorage();
    const expected = readLocalConversationVoiceSettings(storage.getState().settings.voice).handsFree.endpointing.minSpeechMs;
    queueAction('read-voice-setting', { t: 'settings_get', args: { anchor: 'voiceConversations.minSpeechMs' } });
    queueFinal();
    const result = await run('read the saved minimum speech duration', {
      currentToolSessionAddress: null, currentToolSessionId: null,
    });
    expect(result.toolResultBatches[0]?.[0]?.result).toMatchObject({
      ok: true, anchor: 'voiceConversations.minSpeechMs', value: expected,
    });
    expect(targetPendingRequests()).toEqual([]);
  });

  it('forwards accepted canonical output from every tool round', async () => {
    await prepareSession();
    turns.push(streamId => [
      { t: 'voice_output', output: { v: 1, kind: 'display_status', turnId: streamId, seq: 0, statusId: 'status-0', text: 'Working' } },
      { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 1,
        effectId: 'read-sessions', action: { t: 'listSessions', args: { limit: 1 } } } },
      finalEvent(streamId, 2, 'Checking.'),
    ]);
    turns.push(streamId => [
      { t: 'voice_output', output: { v: 1, kind: 'display_status', turnId: streamId, seq: 0, statusId: 'status-1', text: 'Finishing' } },
      finalEvent(streamId, 1),
    ]);
    const observedTurnIds: string[] = [];
    const result = await run('check sessions', { onOutputEvent: async ({ event }) => {
      if (event.kind === 'display_status') observedTurnIds.push(event.turnId);
    } });
    expect(observedTurnIds).toEqual(['canonical-turn-0', 'canonical-turn-1']);
    expect(wireTurns).toHaveLength(2);
    expect(result.toolResultBatches[0]?.[0]).toMatchObject({ t: 'listSessions' });
    expect(targetPendingRequests()).toEqual([]);
  });

  it('cancels a later Session send when the same response is refused by the Browser owner', async () => {
    await prepareSession();
    localVoicePendingEnqueue.mockImplementation(async request => acknowledgeLocalVoicePendingEnqueue(request));
    turns.push(streamId => [
      { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 0,
        effectId: 'unshared-browser', action: { t: 'action_execute',
          args: { actionId: 'browser.automation.click', input: {
            payload: { reviewedClick: { locator: 'submit', field: { locator: 'field', value: 'ready' } } }, timeoutMs: 1000,
          } } } } },
      { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 1,
        effectId: 'following-send', action: { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Must not send' } } } },
      finalEvent(streamId, 2),
    ]);
    queueFinal();
    const outcome = await run();
    expect(outcome.toolResultBatches[0]).toMatchObject([
      { result: { ok: false, errorCode: 'target_unavailable' } },
      { result: { ok: false, errorCode: 'tool_cancelled' } },
    ]);
    expect(targetPendingRequests()).toEqual([]);
    expect(getRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID).has('following-send')).toBe(false);
  });


  it('refuses a malformed canonical wire effect without a stable id before outward mutation', async () => {
    await prepareSession();
    queueFinal(); malformedReply = true;
    await expect(run('send it')).rejects.toThrow('invalid_rpc_response');
    expect(targetPendingRequests()).toEqual([]);
    expect(getRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID).size).toBe(0);
  });

  it('retains and reports a completed canonical effect when abort fires at the handler completion boundary', async () => {
    await prepareSession();
    const controller = new AbortController();
    localVoicePendingEnqueue.mockImplementation(async request => {
      if (request.sessionId !== 's1') return acknowledgeLocalVoicePendingEnqueue(request);
      controller.abort();
      const { body } = request;
      return Response.json({ requestedAction: body.requestedAction, pending: { localId: body.localId } });
    });
    queueSend('effect-completed', 'Do it once');
    const onToolResults = vi.fn(async () => undefined);
    const result = await run('do it', { signal: controller.signal, onToolResults });
    expect(targetPendingRequests()).toHaveLength(1);
    expect(onToolResults).toHaveBeenCalledWith({ turnIndex: 0, toolResults: [expect.objectContaining({
      t: 'sendSessionMessage', result: expect.objectContaining({ ok: true }),
    })] });
    expect(result.toolResultBatches).toEqual([
      [expect.objectContaining({ t: 'sendSessionMessage', result: expect.objectContaining({ ok: true }) })],
    ]);
    voiceAgentSessions.appendAttemptContextUpdate(VOICE_AGENT_GLOBAL_SESSION_ID, 'Queued context for the next turn.');
    queueFinal('It was sent.');
    await run('Did you do it?');
    expect(wireTurns).toHaveLength(2);
    expect(wireTurns[1]?.message).toContain('Queued context for the next turn.');
    expect(wireTurns[1]?.message).toContain('"status":"accepted"');
    expect(wireTurns[1]?.message.match(/"t":"sendSessionMessage"/g)).toHaveLength(1);
    expect(targetPendingRequests()).toHaveLength(1);
  });

  it('carries the completed send into the next input when Stop wins during continuation preparation', async () => {
    await prepareSession();
    const controller = new AbortController();
    queueSend('effect-completed-before-continuation', 'Run the build once');
    await expect(run('Start the build.', {
      signal: controller.signal,
      onToolResults: () => {
        // The current turn can start preparing the continuation before the next
        // microtask interrupts it. The stream-start request must never reach the Home.
        queueMicrotask(() => queueMicrotask(() => controller.abort()));
      },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(wireTurns).toHaveLength(1);
    expect(targetPendingRequests()).toHaveLength(1);

    refuseNextStart = true;
    await expect(run('What did you do?')).rejects.toThrow('Test Run is busy');

    queueFinal('The build request was queued.');
    await run('What did you do?');
    for (const replay of wireTurns.slice(1, 3)) {
      expect(replay.message.match(/"status":"accepted"/g)).toHaveLength(1);
      expect(replay.message).toContain('"interruptedEffectId":"effect-completed-before-continuation"');
      expect(replay.message).toContain('What did you do?');
    }
    queueFinal('Waiting for the build.');
    await run('What is happening now?');
    expect(wireTurns).toHaveLength(4);
    expect(wireTurns[3]?.message).not.toContain('effect-completed-before-continuation');
    expect(targetPendingRequests()).toHaveLength(1);
  });

  it('executes one action when a canonical stable effect is replayed in the same stream', async () => {
    await prepareSession(); queueSend('effect-same-stream', 'Do it once', {}, 2); queueFinal();
    const result = await run();
    expect(targetPendingRequests()).toHaveLength(1);
    expect(targetPendingRequests()[0]?.body).toMatchObject({
      content: { t: 'plain', v: { content: { text: 'Do it once' } } }, requestedAction: { v: 1, kind: 'steer_if_active' },
    });
    expect(result.totalActions).toBe(1); expect(result.toolResultBatches).toHaveLength(1);
  });

  it('reuses a retained canonical effect outcome across replay without rerunning the handler', async () => {
    await prepareSession();
    queueSend('effect-replay', 'Do it once'); queueFinal();
    const first = await run('first');
    queueSend('effect-replay', 'Do it once'); queueFinal('Done again.');
    const replay = await run('replay');
    expect(targetPendingRequests()).toHaveLength(1);
    expect(replay.toolResultBatches[0]).toEqual(first.toolResultBatches[0]);
  });

  it('retains more than 8,192 sequential stable local effect outcomes for the active session', async () => {
    await prepareSession();
    const retainedOutcomes = getRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID);
    for (let index = 0; index < 8_192; index++) retainedOutcomes.set('effect-' + index, {
      fingerprint: 'settled-effect-' + index, outcome: Promise.resolve({
        result: { t: 'sendSessionMessage', args: { message: 'Message ' + index }, result: { ok: true } },
        permitsNextEffect: true,
      }),
    });
    queueSend('effect-8192', 'Message 8192'); queueFinal();
    const result = await run('send all');
    expect(result.toolResultBatches[0]?.at(-1)).toMatchObject({ t: 'sendSessionMessage', result: { ok: true } });
    expect(targetPendingRequests()).toHaveLength(1);
    expect(retainedOutcomes).toHaveLength(8_193);
  }, 180_000);

  it('releases retained effect outcomes when the owning local Voice session stops', async () => {
    await prepareSession(); queueSend('effect-after-stop', 'Do it once'); queueFinal();
    await run('first');
    const { stopLocalVoiceAgent } = await import('./localVoiceEngine');
    await stopLocalVoiceAgent(VOICE_AGENT_GLOBAL_SESSION_ID);
    expect(getRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID).size).toBe(0);
    queueSend('effect-after-stop', 'Do it once'); queueFinal('Done after restart.');
    await run('after restart');
    expect(targetPendingRequests()).toHaveLength(2);
  });

  it('fails closed when one canonical effect identity is reused with different arguments', async () => {
    await prepareSession(); queueSend('effect-conflict', 'First mutation'); queueFinal();
    await run('first');
    queueSend('effect-conflict', 'Different mutation'); queueFinal('Conflict noted.');
    const replay = await run('conflict');
    expect(targetPendingRequests()).toHaveLength(1);
    expect(replay.toolResultBatches[0]?.[0]).toMatchObject({ t: 'sendSessionMessage',
      result: { ok: false, errorCode: 'tool_call_identity_conflict' } });
  });

  it.each([false, true])('reports pending admission as unknown when HTTP cannot prove completion (abort: %s)', async abortAfterDispatch => {
    await prepareSession();
    const controller = new AbortController();
    localVoicePendingEnqueue.mockImplementation(async request => {
      if (request.sessionId !== 's1') return acknowledgeLocalVoicePendingEnqueue(request);
      if (abortAfterDispatch) controller.abort();
      // The Home responded, but the write lacks an authoritative Pending row
      // receipt. The actual sender must retain unknown custody without turning
      // this request-level ambiguity into a whole-Home connectivity outage.
      return Response.json({ requestedAction: request.body.requestedAction });
    });
    queueSend('effect-unknown', 'Maybe sent');
    if (!abortAfterDispatch) queueFinal();
    const result = await run('send it', { signal: controller.signal });
    expect(targetPendingRequests()).toHaveLength(1);
    expect(result.toolResultBatches[0]?.[0]).toMatchObject({ t: 'sendSessionMessage',
      result: { ok: true, status: 'outcomeUnknown', code: 'session_input_pending', localId: expect.any(String) } });
    queueSend('effect-unknown', 'Maybe sent'); queueFinal();
    const replay = await run('retry');
    expect(targetPendingRequests()).toHaveLength(1);
    expect(replay.toolResultBatches[0]).toEqual(result.toolResultBatches[0]);
  });

  it('presents the independent answer once beside an uncertain Session send', async () => {
    await prepareSession();
    localVoicePendingEnqueue.mockImplementation(async request => request.sessionId === 's1'
      ? Response.json({ requestedAction: request.body.requestedAction })
      : acknowledgeLocalVoicePendingEnqueue(request));
    queueSend('mixed-uncertain-send', 'Run the tests and report the status.', { reply: 'none' });
    const answer = 'Seven plus five is twelve.';
    turns.push(streamId => [
      { t: 'voice_output', output: { v: 1, kind: 'speech_segment', turnId: streamId, seq: 0,
        segmentId: 'mixed-answer', text: answer } },
      finalEvent(streamId, 1, answer),
    ]);
    const delivered: string[] = [];
    const result = await run('Ask the Session to run the tests and tell me what seven plus five is.', {
      onOutputEvent: ({ effects }) => {
        for (const effect of effects) if (effect.kind === 'speak') delivered.push(effect.text);
      },
      onAssistantTurn: ({ assistantText }) => { delivered.push(assistantText); },
    });
    expect(targetPendingRequests()).toHaveLength(1);
    expect(result.toolResultBatches[0]?.[0]).toMatchObject({
      result: { ok: true, status: 'outcomeUnknown', code: 'session_input_pending' },
    });
    expect(delivered).toEqual(result.assistantTurns);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(t('session.askRecord.unsure'));
    expect(delivered[0]).toContain(answer);
    expect(delivered[0]?.split(answer)).toHaveLength(2);
    expect(wireTurns[1]?.message).toContain('Answer only questions independent of the send');
  });

  it('acknowledges a queued message without predicting approval', async () => {
    await prepareSession();
    queueSend('delegated-write', 'Write the requested file.', { reply: 'none' });
    queueFinal('The session needs your approval before running a terminal command.');
    const spoken: string[] = [];
    const streamed: string[] = [];
    const result = await run('ask the session to write the file', {
      onAssistantTurn: async ({ assistantText }) => { spoken.push(assistantText); },
      onOutputEvent: async output => {
        for (const effect of output.effects) if (effect.kind === 'speak') streamed.push(effect.text);
      },
    });
    expect(targetPendingRequests()).toHaveLength(1);
    expect(result.toolResultBatches[0]?.[0]?.result).toMatchObject({ ok: true, status: 'accepted' });
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toBe(t('voiceSurface.sessionSendQueued', {}));
    expect([...spoken, ...streamed].join(' ')).not.toMatch(/approv|permission|terminal command/i);
    expect(result.assistantTurns).toEqual(spoken);
  });

  it.each([false, true])('refuses the Voice carrier as a message target with working target bound=%s', async (bound) => {
    await prepareSession();
    const workingAddress = { serverId: localVoiceHomeId, sessionId: 's1' };
    queueSend('valid-working-target-send', 'Create another file');
    queueFinal();
    const accepted = await run('ask the coding Session to create another file', {
      currentToolSessionAddress: workingAddress, currentToolSessionId: workingAddress.sessionId,
    });
    expect(accepted.toolResultBatches[0]?.[0]?.result).toMatchObject({ ok: true, status: 'accepted' });
    expect(targetPendingRequests()).toHaveLength(1);

    const binding = await voiceSessionBindingManager.syncTargetSession({
      controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      targetSessionAddress: bound ? { serverId: localVoiceHomeId, sessionId: 's1' } : null,
    });
    if (!binding) throw new Error('Expected Voice conversation binding');
    const { buildSystemSessionMetadataV1 } = await import('@happier-dev/protocol/sessions/control/contract');
    const { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } = await import('@happier-dev/protocol/voice/sessionBinding');
    const carrierTitle = 'Voice carrier';
    const storage = await getStorage();
    const carrier = createSessionFixture({ id: binding.conversationSessionId, serverId: localVoiceHomeId,
      active: true, metadata: { summary: { text: carrierTitle, updatedAt: 1 }, path: '', host: '',
        ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }) } });
    storage.getState().applySessions([carrier]);
    replaceLocalVoiceSessionHttpSeed(carrier.id,
      SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(carrier).session));
    const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
    const tools = createVoiceToolHandlers({
      voiceSessionBinding: binding, currentSessionAddress: binding.conversationSessionAddress,
      resolveSessionId: () => binding.conversationSessionId,
    });
    const direct = JSON.parse(await tools.sendSessionMessage({ sessionTitle: null, message: 'Create another file' }, {
      serverId: localVoiceHomeId, callId: 'direct-carrier-send',
    }));
    expect(direct).toMatchObject({ ok: false, errorCode: 'voice_conversation_target_forbidden' });
    const named = JSON.parse(await tools.sendSessionMessage({ sessionTitle: carrierTitle, message: 'Create another file' }, {
      serverId: localVoiceHomeId, callId: 'named-carrier-send',
    }));
    expect(named).toMatchObject({ ok: false });
    expect(targetPendingRequests(binding.conversationSessionId)).toHaveLength(0);
    expect(targetPendingRequests()).toHaveLength(1);
  });

  it.each([
    { name: 'the person may only view', refusal: { error: 'forbidden', code: 'session_access_forbidden' },
      reason: 'session.pendingMessages.admissionRejected.steerAccessRequired' },
    { name: 'the Home refuses for another reason', refusal: { error: 'forbidden' }, reason: 'errors.permissionDenied' },
  ] as const)('says that nothing was sent to a shared Session and why: $name', async ({ refusal, reason }) => {
    await prepareSession();
    const storage = await getStorage();
    const listed = createSessionFixture({ id: 's1', serverId: localVoiceHomeId, active: true, presence: 'online',
      accessLevel: 'view', canApprovePermissions: false, metadataLayoutVersion: 1, metadata: { path: '', host: '' }, ownerMetadataView: null });
    storage.getState().applySessions([listed]);
    replaceLocalVoiceSessionHttpSeed('s1',
      SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(listed).session));
    // The Home decides from the share; the App only passes its answer on.
    localVoicePendingEnqueue.mockImplementation(async () => Response.json(refusal, { status: 403 }));
    queueSend('view-only-send', 'Create another file');
    queueFinal();
    const outcome = await run('tell it to create another file');
    expect(outcome.assistantTurns).toEqual([`${t('session.askRecord.notSent')}. ${t(reason)}`]);
    // The person is signed in: the App must not ask for a new sign-in.
    expect(storage.getState().syncError).toBeNull();
  });

  it.each([
    { name: 'ordinary direct native Session', carrier: false },
    { name: 'carrier as the captured recipient', carrier: true },
  ])('admits the exact resolved message recipient for $name', async ({ carrier }) => {
    await prepareSession();
    const binding = await voiceSessionBindingManager.syncTargetSession({
      controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      targetSessionAddress: { serverId: localVoiceHomeId, sessionId: 's1' },
    });
    if (!binding) throw new Error('Expected Voice conversation binding');
    const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
    const tools = createVoiceToolHandlers({
      voiceSessionBinding: carrier ? binding : { ...binding, transcriptMode: 'native_session', conversationSessionId: 's1',
        conversationSessionAddress: { serverId: localVoiceHomeId, sessionId: 's1' } },
      currentSessionAddress: carrier ? binding.conversationSessionAddress : { serverId: localVoiceHomeId, sessionId: 's1' },
      resolveSessionId: () => 's1',
    });
    const result = JSON.parse(await tools.sendSessionMessage!({ sessionTitle: null, message: 'Create another file' }, {
      serverId: localVoiceHomeId, callId: 'direct-session-send',
    }));
    expect(result).toMatchObject(carrier
      ? { ok: false, errorCode: 'voice_conversation_target_forbidden' }
      : { ok: true, status: 'accepted' });
    expect(targetPendingRequests(binding.conversationSessionId)).toHaveLength(0);
    expect(targetPendingRequests()).toHaveLength(carrier ? 0 : 1);
  });

  it.each([
    { scenario: 'asks for the recipient', firstAccepted: false, asksRecipient: true },
    { scenario: 'reports the accepted send before asking for the other recipient', firstAccepted: true, asksRecipient: true },
    { scenario: 'reports a queued native-only send', firstAccepted: true, asksRecipient: false },
  ])('$scenario instead of speaking a false native send confirmation', async ({ firstAccepted, asksRecipient }) => {
    await prepareSession();
    const storage = await getStorage();
    const state = storage.getState();
    const cedar = createSessionFixture({ ...state.sessions.s1, metadata: { ...state.sessions.s1.metadata!,
      name: 'Cedar', summary: { text: 'Cedar', updatedAt: 1 } } });
    storage.__setState({ sessions: { ...state.sessions, s1: cedar } });
    replaceLocalVoiceSessionHttpSeed('s1',
      SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(cedar).session));
    const [{ createVoiceRunActionReverseHandler }, { beginLocalVoiceSpokenDecisionLedger }] = await Promise.all([
      import('@/voice/agent/voiceRunActionReverseHandler'),
      import('@/sync/ops/actions/voiceActionApprovalAuthority'),
    ]);
    const active = beginLocalVoiceSpokenDecisionLedger();
    const receive = async (id: string, input: unknown) => {
      const handle = voiceAgentSessions.readVoiceAgentHandle(VOICE_AGENT_GLOBAL_SESSION_ID);
      if (!handle) throw new Error('Expected the admitted Voice Run');
      return createVoiceRunActionReverseHandler(handle, VOICE_AGENT_GLOBAL_SESSION_ID)({
        v: 1, actionId: 'session.message.send', input,
        voiceRun: { runId: handle.voiceAgentId, sessionId: handle.rpcSessionId,
          turnId: 'native-turn', occurrenceId: id, actionRequestId: id },
      }, { signal: new AbortController().signal });
    };
    const incumbent = sessionRpcWithServerScope.getMockImplementation()!;
    const falseConfirmation = 'I sent that message to Marigold Ridge.';
    const nativeSpeech: string[] = [];
    const presented = vi.fn();
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2 && wireTurns.length === 0) {
        if (firstAccepted) {
          const sent = await receive('native-send-accepted', { sessionTitle: null, message: 'Check the build.' });
          expect(sent.execution).toMatchObject({ ok: true, result: { status: 'accepted' } });
        }
        if (asksRecipient) {
          const first = await receive('native-send-unmatched', { sessionTitle: 'marigoldridge', message: 'The orange card is ready' });
          expect(first.execution).toMatchObject({ ok: false, errorCode: 'session_not_found' });
          const retry = await receive('native-send-retry', { sessionTitle: null, sessionId: 's1', message: 'The orange card is ready' });
          expect(retry.execution).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
        }
      }
      return incumbent(request);
    });
    try {
      turns.push(streamId => [
        { t: 'voice_output', output: { v: 1, kind: 'speech_segment', turnId: streamId, seq: 0,
          segmentId: 'native-send-speech', text: falseConfirmation } },
        finalEvent(streamId, 1, falseConfirmation),
      ]);
      const words = [
        ...(firstAccepted ? ['Tell this Session to check the build.'] : []),
        ...(asksRecipient ? ['Tell Marigold Ridge the orange card is ready.'] : []),
      ].join(' ');
      const result = await run(words, {
        onAssistantTurn: presented,
        onOutputEvent: ({ effects }) => {
          for (const effect of effects) {
            if (effect.kind === 'speak' || effect.kind === 'persist_final') nativeSpeech.push(effect.text);
          }
        },
      });
      expect(targetPendingRequests()).toHaveLength(firstAccepted ? 1 : 0);
      expect(nativeSpeech).toEqual([]);
      const question = `${t('session.askRecord.notSent')}. ${t('errors.sessionNotSelected')}`;
      const readout = [
        ...(firstAccepted ? [t('voiceSurface.sessionSendQueued', { title: 'Cedar' })] : []),
        ...(asksRecipient ? [question] : []),
      ].join('. ');
      expect(result.assistantTurns).toEqual([readout]);
      expect(presented).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ assistantText: readout }));

      queueFinal('What else would you like to do?');
      expect((await run('Never mind.')).assistantTurns).toEqual(['What else would you like to do?']);
    } finally {
      active.dispose();
    }
  });

  it.each([2, 0, undefined])('reads the host count after a native Voice Turn Stop (%s)', async (continuingHelperCount) => {
    await prepareSession();
    const { createVoiceRunActionReverseHandler } = await import('@/voice/agent/voiceRunActionReverseHandler');
    const incumbent = sessionRpcWithServerScope.getMockImplementation()!;
    const receipt = { requested: true, ...(continuingHelperCount === undefined ? {} : { continuingHelperCount }) };
    const stop = vi.fn(() => receipt);
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === 'abort') return stop();
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2 && wireTurns.length === 0) {
        const handle = voiceAgentSessions.readVoiceAgentHandle(VOICE_AGENT_GLOBAL_SESSION_ID);
        if (!handle) throw new Error('Expected the admitted Voice Run');
        const result = await createVoiceRunActionReverseHandler(handle, VOICE_AGENT_GLOBAL_SESSION_ID)({
          v: 1, actionId: 'session.turn.cancel', input: { sessionId: 's1' },
          voiceRun: { runId: handle.voiceAgentId, sessionId: handle.rpcSessionId,
            turnId: 'native-turn', occurrenceId: 'native-stop', actionRequestId: 'native-stop' },
        }, { signal: new AbortController().signal });
        expect(result.execution).toMatchObject({ ok: true, result: receipt });
      }
      return incumbent(request);
    });
    queueFinal('Stopped.');

    const result = await run('Stop the current turn.');

    expect(stop).toHaveBeenCalledOnce();
    const stopped = `${t('sessionWork.states.stopped')}.`;
    const speech = continuingHelperCount ? `${stopped} ${t('sessionWork.strip.stillWorking', { count: continuingHelperCount })}.` : stopped;
    expect(result.assistantTurns).toEqual([speech]);
  });

  it('asks after an invented target ID and sends once when the person answers in the same conversation', async () => {
    await prepareSession();
    queueSend('first-target-send', 'Reply MAPLE.', { reply: 'none' });
    queueFinal();
    const first = await run('tell this session to reply maple');
    expect(first.toolResultBatches[0]?.[0]?.result).toMatchObject({ ok: true, status: 'accepted' });
    expect(targetPendingRequests()).toHaveLength(1);

    // RUN98: the provider combined the real target's prefix with its carrier's suffix.
    queueSend('invented-target-send', 'Reply CEDAR.', { sessionId: 'cmw8g2fvf002nmcyaoup36tyj', reply: 'none' });
    queueSend('unnamed-retry', 'Reply CEDAR.', { reply: 'none' });
    queueFinal('Which Session did you mean?');
    const second = await run('tell the other session to reply cedar');
    expect(second.toolResultBatches[0]?.[0]?.result).toMatchObject({
      ok: false, errorCode: 'invalid_parameters', details: { nextStep: expect.stringContaining('Ask which Session') },
    });
    expect(second.toolResultBatches[1]?.[0]?.result).toMatchObject({
      ok: false, errorCode: 'voice_tool_requires_user_input',
    });
    expect(targetPendingRequests()).toHaveLength(1);

    queueSend('corrected-target-send', 'Reply CEDAR.', { reply: 'none' });
    queueFinal();
    const third = await run('This open session, please.');
    expect(third.toolResultBatches[0]?.[0]?.result).toMatchObject({ ok: true, status: 'accepted' });
    expect(targetPendingRequests()).toHaveLength(2);
    expect(new Set(wireTurns.map(turn => turn.runId)).size).toBe(1);
  });

  it.each([
    ['named', false], ['named', true], ['generic', false], ['generic', true],
  ] as const)('continues a local send batch only after acceptance (%s, rejected=%s)', async (route, rejected) => {
    await prepareSession();
    if (rejected) localVoicePendingEnqueue.mockResolvedValueOnce(Response.json({ code: 'session_input_invalid' }, { status: 422 }));
    turns.push(streamId => [
      ...['First message', 'Second message'].map((message, seq): ExecutionRunTurnStreamEvent => ({
        t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq, effectId: 'send-' + seq,
          action: route === 'named' ? { t: 'sendSessionMessage', args: { sessionTitle: null, message } }
            : { t: 'action_execute', args: { actionId: 'session.message.send', input: { sessionTitle: null, message } } } },
      })),
      finalEvent(streamId, 2),
    ]);
    queueFinal();
    const result = await run('Send those messages');
    const receipt = rejected ? { status: 'rejected', code: 'session_input_invalid' } : { status: 'accepted' };
    expect(result.toolResultBatches[0]?.[0]?.result).toMatchObject(
      route === 'named' ? { ok: true, ...receipt } : { ok: true, result: receipt });
    expect(targetPendingRequests()).toHaveLength(rejected ? 1 : 2);
  });

  it('sends both Local messages before the first awaited reply settles', async () => {
    await prepareSession();
    const storage = await getStorage();
    const { machines } = storage.getState();
    storage.__setState({ machines: { ...machines, 'machine-1': { ...machines['machine-1']!,
      operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] } },
    } } });
    const first = createDeferred<void>();
    localVoicePendingEnqueue.mockImplementation(async request => {
      if (request.sessionId === 's1' && targetPendingRequests().length === 1) await first.promise;
      return acknowledgeLocalVoicePendingEnqueue(request);
    });
    turns.push(streamId => [
      ...['Review the build', 'Check the logs'].map((message, seq): ExecutionRunTurnStreamEvent => ({
        t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq, effectId: 'wait-send-' + seq,
          action: { t: 'sendSessionMessage', args: { sessionTitle: null, message, reply: 'wait' } } },
      })),
      finalEvent(streamId, 2),
    ]);
    queueFinal();
    const result = run('Send both messages and wait for the answers.');
    try {
      await vi.waitFor(() => expect(targetPendingRequests()).toHaveLength(2));
    } finally {
      first.resolve();
      await result;
    }
    expect((await result).toolResultBatches[0]?.map(entry => entry.result)).toEqual([
      expect.objectContaining({ ok: true, status: 'accepted' }),
      expect.objectContaining({ ok: true, status: 'accepted' }),
    ]);
  });

  it.each(['approve', 'reject'] as const)('leaves later Local writes behind a pending question answer (%s)', async decision => {
    await prepareSession();
    const storage = await getStorage();
    const current = storage.getState();
    const settings = { ...current.settings, voice: { ...current.settings.voice, canApproveRequests: false } };
    const session = createSessionFixture({ ...current.sessions.s1, agentState: {
      ...current.sessions.s1.agentState,
      requests: { req_plan: { tool: 'ExitPlanMode', kind: 'user_action', arguments: {} } },
    } });
    storage.__setState({ settings, sessions: { ...current.sessions, s1: session } });
    replaceLocalVoiceSessionHttpSeed('s1',
      SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(session).session));
    const { executeOwnMachineApprovalDecisionBoundary } = await import('@/dev/testkit/harness/approvalInbox');
    const answer = vi.fn(async () => ({ ok: true }));
    setLocalVoiceHttpResponder(async request => {
      if (request.path === '/v2/account/settings' && request.method === 'GET') {
        return Response.json({ version: 1, content: { t: 'plain', v: settings } });
      }
      if (request.path === '/v1/actions/approval.request.decide') {
        return Response.json(await executeOwnMachineApprovalDecisionBoundary({
          serverId: localVoiceHomeId, machineId: session.metadata!.machineId!, body: request.body,
          sessionUserActionAnswer: answer,
        }));
      }
      return undefined;
    });
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      status: 'connected', mode: 'listening', canStop: true });
    turns.push(streamId => [
      { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 0, effectId: 'tap-answer',
        action: { t: 'action_execute', args: { actionId: 'session.user_action.answer',
          input: { sessionId: 's1', requestId: 'req_plan', decision: 'approve' } } } } },
      { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 1, effectId: 'dependent-send',
        action: { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Continue after approval' } } } },
      finalEvent(streamId, 2),
    ]);
    queueFinal();
    const { beginLocalVoiceSpokenDecisionLedger, resolveVoiceSpokenDecisionRequestKey } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const { ledger, dispose } = beginLocalVoiceSpokenDecisionLedger();
    ledger.beginPersonTurn();
    ledger.recordRequestObserved(resolveVoiceSpokenDecisionRequestKey('session.user_action.answer',
      { sessionId: 's1', requestId: 'req_plan' }, localVoiceHomeId)!);
    ledger.markReadoutFinished();
    const speechTurnSeq = ledger.beginPersonTurn();
    try {
      const outcome = await run('Approve the plan', { speechTurnSeq });
      const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
      const { splitVoiceApprovalAsk } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
      const raw = outcome.toolResultBatches[0]?.[0]?.result;
      expect(raw).toMatchObject({ ok: true, result: { voiceApprovalGuidance: 'tap_required' } });
      const { body } = splitVoiceApprovalAsk((raw as { result: Record<string, unknown> }).result);
      const receipt = ActionApprovalRequestCreatedResultSchema.parse(body);
      expect(answer).not.toHaveBeenCalled();
      expect(targetPendingRequests()).toHaveLength(0);
      const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
      const result = await createDefaultActionExecutor().execute('approval.request.decide', { artifactId: receipt.artifactId, decision },
        { surface: 'ui', serverId: localVoiceHomeId });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' } });
      expect(answer).toHaveBeenCalledTimes(decision === 'approve' ? 1 : 0);
      if (decision === 'approve') expect(answer).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 's1', requestId: 'req_plan', decision: 'approve',
      }));
      expect(targetPendingRequests()).toHaveLength(0);
    } finally {
      dispose();
      resetVoiceSessionStoreForTests();
    }
  });

  it('preserves a known Home admission refusal instead of misreporting outcome_unknown', async () => {
    await prepareSession();
    localVoicePendingEnqueue.mockResolvedValueOnce(Response.json({
      code: 'session_input_target_unavailable',
    }, { status: 422 }));
    queueSend('effect-known-failure', 'Cannot dispatch');
    queueFinal();
    const result = await run('send it');
    expect(targetPendingRequests()).toHaveLength(1);
    expect(result.toolResultBatches[0]?.[0]).toMatchObject({ t: 'sendSessionMessage',
      result: { ok: true, status: 'rejected', code: 'session_input_target_unavailable' } });
  });

  it.each([false, true])('speaks the named recipient question once (same-turn retry: %s)', async (retries) => {
    await prepareSession();
    const question = 'Did you mean Willow Plan?';
    const modelAnswer = `I couldn't find that Session. ${question}`;
    queueSend('misheard-recipient', 'Check the crimson envelope.', { sessionTitle: 'willow blend', reply: 'none' });
    if (retries) {
      queueSend('guessed-recipient', 'Check the crimson envelope.', { reply: 'none' });
    }
    turns.push(streamId => [
      { t: 'voice_output', output: { v: 1, kind: 'speech_segment', turnId: streamId, seq: 0,
        segmentId: 'recipient-question', text: modelAnswer } },
      finalEvent(streamId, 1, modelAnswer),
    ]);

    const spoken: string[] = [];
    const result = await run('Tell Willow Blend to check the crimson envelope.', {
      onOutputEvent: ({ effects }) => {
        for (const effect of effects) if (effect.kind === 'speak') spoken.push(effect.text);
      },
      onAssistantTurn: ({ assistantText }) => { spoken.push(assistantText); },
    });
    expect(result.toolResultBatches[0]?.[0]?.result).toMatchObject({ ok: false, errorCode: 'session_not_found' });
    if (retries) {
      expect(result.toolResultBatches[1]?.[0]?.result)
        .toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
    }
    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
    expect(spoken).toEqual([question]);
    expect(result.assistantTurns).toEqual([question]);
  });

  it('speaks only the outcome-informed follow-up when the Home refuses a send', async () => {
    await prepareSession();
    localVoicePendingEnqueue.mockResolvedValueOnce(Response.json({
      code: 'session_input_target_unavailable',
    }, { status: 422 }));
    queueSend('effect-truthful-failure', 'Cannot dispatch');
    queueFinal('Sent. The session needs approval.');
    const spoken: string[] = [];
    const result = await run('send it', {
      onAssistantTurn: async ({ assistantText }) => {
      // The non-streaming TTS consumer awaits this callback before continuing.
      expect(parseVoiceToolResultsFollowUp(wireTurns.at(-1)?.displayMessage ?? wireTurns.at(-1)?.message)).toMatchObject({
        toolResults: [expect.objectContaining({ t: 'sendSessionMessage', result: expect.objectContaining({ ok: true, status: 'rejected', code: 'session_input_target_unavailable' }) })],
      });
      expect(targetPendingRequests()).toHaveLength(1);
      spoken.push(assistantText);
    } });
    expect(spoken).toEqual([t('session.askRecord.notSent')]);
    expect(result.assistantTurns).toEqual(spoken);
  });
});
